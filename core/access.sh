# Can git on a Codespace read this repository, and push to it. It runs there, sent over a connection on
# standard input, like check.sh:
#
#   ssh <host> bash -ls < core/access.sh
#
# The last line that it prints is one JSON object (design.md, "A token for other repositories"). It changes
# nothing, there or on GitHub: a dry push asks GitHub for the right to push and then stops. No token is in
# what it prints.
#
# ACCESS_REPOSITORY: owner/name. ACCESS_HOST: GitHub host (defaults to github.com).
# ACCESS_SECONDS: how long it may take as a whole. It needs git, jq and timeout. Bash 3.2 is enough.
# shellcheck shell=bash

# Everything is in functions, so that a script that arrives cut off does nothing.
main() {
  exec </dev/null
  export LC_ALL=C GIT_TERMINAL_PROMPT=0 GIT_ASKPASS='' SSH_ASKPASS=''
  unset LANGUAGE
  local host=${ACCESS_HOST-github.com}
  local valid_host='^(github\.com|[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ghe\.com)$'
  if [[ ! $host =~ $valid_host ]]; then
    echo 'ACCESS_HOST is not a supported GitHub host.' >&2
    return 1
  fi
  local tool
  for tool in git jq timeout; do
    command -v "$tool" >/dev/null || { echo "$tool is not there" >&2 && return 1; }
  done
  local now
  read_clock
  deadline=$((now + ${ACCESS_SECONDS:-60}))
  if ! matches_origin "$host"; then
    echo "The Codespace's GitHub origin conflicts with the selected host $host." >&2
    return 1
  fi
  folder=$(mktemp -d) || return
  trap 'rm -rf -- "${folder:?}"' EXIT

  local address="https://$host/$ACCESS_REPOSITORY" read=false push=false reason='' said=''
  limited git ls-remote "$address" >/dev/null 2>"$folder/read"
  local read_code=$?
  [ "$read_code" -ne 0 ] || read=true
  try_push "$address" >/dev/null 2>"$folder/push"
  local push_code=$?
  [ "$push_code" -ne 0 ] || push=true

  if [ "$read" = false ]; then
    reason=$(why "$folder/read" "$read_code" "$host")
    said=$(said "$folder/read")
  elif [ "$push" = false ]; then
    reason=$(why "$folder/push" "$push_code" "$host")
    said=$(said "$folder/push")
  fi
  jq -cn --argjson read "$read" --argjson push "$push" --arg reason "$reason" --arg said "$said" '
    def text: if . == "" then null else . end;
    {access: 1, read: $read, push: $push, reason: ($reason | text), said: ($said | text)}'
}

# Compare the selected host with both the process URLs and the host recorded by template startup.
matches_origin() {
  local host=$1 server api key
  local list=$HOME/.local/state/orca-template/git-sign-in
  server=$(printf '%s' "${GITHUB_SERVER_URL:-}" | tr '[:upper:]' '[:lower:]')
  api=$(printf '%s' "${GITHUB_API_URL:-}" | tr '[:upper:]' '[:lower:]')
  [[ -z $server || ${server%/} == "https://$host" ]] || return 1
  [[ -z $api || ${api%/} == "https://api.$host" ]] || return 1
  [ -e "$list" ] || return 0
  key=$(limited git config --file "$list" --name-only --get-regexp '^credential\.https://[^/]+\.usehttppath$') || return 1
  [ "$key" = "credential.https://$host.usehttppath" ]
}

# Sets `now` to the elapsed seconds, or from a test's clock file when CODESPACES_FOR_ORCA_CLOCK is set.
read_clock() {
  if [ -n "${CODESPACES_FOR_ORCA_CLOCK:-}" ]; then
    now=''
    IFS= read -r now <"$CODESPACES_FOR_ORCA_CLOCK" 2>/dev/null || [ -n "$now" ] || now=0
    [[ $now =~ ^[0-9]+$ ]] || now=0
    now=$((10#$now))
  else
    now=$SECONDS
  fi
}

# Runs a command for at most 25 seconds, and never past the end of the whole look.
limited() {
  local seconds=25 now left
  if [[ ${CODESPACES_FOR_ORCA_STEP_SECONDS:-} =~ ^[1-9][0-9]*$ ]]; then
    seconds=$((10#$CODESPACES_FOR_ORCA_STEP_SECONDS))
  fi
  read_clock
  left=$((deadline - now))
  ((left >= 1)) || return 124
  ((seconds <= left)) || seconds=$left
  local start=${EPOCHREALTIME:-$now} pid code
  [ -z "${CODESPACES_FOR_ORCA_CLOCK:-}" ] || start=$now
  # <&0, or bash gives a command in the background /dev/null as its input.
  timeout -k 2 "$seconds" "$@" <&0 &
  pid=$!
  wait "$pid"
  code=$?
  # timeout runs in a process group of its own, with the command. When the time ran out, all that is left of
  # it is ended here: the timeout of uutils (Ubuntu 26.04) sends its KILL to the command only. A 124 or 137
  # that the command returned by itself, before its time, leaves alone what it started on purpose.
  if [ "$code" -eq 124 ] || [ "$code" -eq 137 ] && ran_out "$start" "$seconds"; then kill -KILL -- "-$pid" 2>/dev/null; fi
  return "$code"
}

# ran_out <start> <seconds>: whether that many seconds went by since start, from the test clock when set,
# else a value of EPOCHREALTIME (bash 5, in microseconds) or SECONDS (bash 3.2, whole seconds: a 124 or 137
# of the command's own in the last second of its time counts as running out).
ran_out() {
  if [ -n "${CODESPACES_FOR_ORCA_CLOCK:-}" ]; then
    local now
    read_clock
    ((now - $1 >= $2))
  elif [ -n "${EPOCHREALTIME:-}" ]; then
    local now=${EPOCHREALTIME//[!0-9]/} began=${1//[!0-9]/}
    ((now - began >= $2 * 1000000))
  else
    ((SECONDS - $1 >= $2))
  fi
}

# From an empty repository, so nothing is cloned. The commit has some chance in it, and the branch has its number,
# so nobody has that branch. Over one that is there git would want --force, and that must not stand here in case
# --dry-run is ever lost.
try_push() {
  local tree commit
  git init -q "$folder/empty" && cd "$folder/empty" || return
  tree=$(git hash-object -t tree -w /dev/null) &&
    commit=$(git -c user.name=check -c user.email=check@example.invalid commit-tree -m "check $$ $RANDOM $RANDOM" "$tree") &&
    limited git push --dry-run --no-verify "$1" "$commit:refs/heads/codespaces-for-orca-check-$commit"
}

# why <what git told> <its exit code> <GitHub host>
why() {
  local helper first='' host=$3 host_pattern
  local host_helper="credential\.https://${host//./\\.}/?\.helper"
  case $2 in 124 | 137) echo not-reached && return ;; esac
  if grep -qE 'Could not resolve|Failed to connect|Couldn.t connect|timed out|returned error: 5[0-9][0-9]' "$1"; then
    echo not-reached && return
  fi
  # A sign-in of your own: the same rule as in sign_in() of the template's start.sh, which then writes
  # nothing. For the host-wide HTTPS key, where our list stands, the helpers count in git's order.
  host_pattern=$(awk -v host="$host" 'BEGIN {
    for (i = 1; i <= length(host); i++) {
      char = substr(host, i, 1)
      if (char ~ /[a-z]/) printf "[%s%s]", char, toupper(char)
      else if (char == ".") printf "\\."
      else printf "%s", char
    }
  }')
  if git config --show-scope --get-regexp "^credential\.([Hh][Tt][Tt][Pp][Ss]://)?([^/]*@)?$host_pattern(:443)?(/.*)?\.helper$" |
    grep -E $'^global\t' | grep -vqE $'^global\t'"$host_helper( |$)" ||
    git config --show-scope --get-regexp '^credential\.helper$' | grep -qE $'^global\tcredential\\.helper *$'; then
    echo other-helper && return
  fi
  while IFS= read -r helper; do
    # Git takes them in turn, and an empty one takes away those before it.
    if [ -z "$helper" ]; then first=''; else first=${first:-$helper}; fi
  done < <(git config --get-regexp "^$host_helper$" | sed 's/^[^ ]* *//')
  # Our list always ends with ours. So when an empty one comes last, it is one that you wrote, and start.sh
  # steps back for it too.
  if [ -z "$first" ] && git config --show-scope --get-regexp "^$host_helper$" | grep -qE $'^global\t'; then
    echo other-helper && return
  fi
  case $first in
    '' | */git-sign-in.sh) [ -f "$first" ] && [ -x "$first" ] || { echo no-helper && return; } ;;
    *) echo other-helper && return ;;
  esac
  case $(GITHUB_SERVER_URL="https://$host" GITHUB_API_URL="https://api.$host" limited "$first" state 2>/dev/null) in
    no-token) echo no-token ;;
    not-valid) echo not-valid ;;
    valid) echo not-allowed ;;
    not-known) echo not-known ;;
    *) echo not-reached ;;
  esac
}

# What GitHub said, or else git.
said() {
  local remote
  remote=$(sed -n 's/^remote: *//p' "$1" | tr '\n' ' ')
  if [ -n "${remote// /}" ]; then printf '%s' "${remote% }"; else sed -n 's/^fatal: *//p' "$1" | head -n 1; fi
}

main
