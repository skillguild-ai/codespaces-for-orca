# Which agent tools are signed in on a Codespace. It runs there, sent over a connection on standard
# input, like check.sh:
#
#   ssh <host> bash -ls < core/sign-ins.sh
#
# The last line that it prints is one JSON object (design.md, "Sign-ins on the Codespace"). It asks
# the tools themselves, without a message to a model. It changes one thing: when the account that
# Orca uses is not signed in and another one is, it makes that one the account in use. It prints no
# address, name or token, and starts no sign-in and no agent.
#
# SIGN_INS_SECONDS: how long it may take as a whole. It needs jq and timeout. Bash 3.2 is enough.
# shellcheck shell=bash

# Everything is in functions, so that a script that arrives cut off does nothing.
main() {
  exec </dev/null
  set -o pipefail
  export LC_ALL=C
  # With these, a tool would tell of another sign-in than the one that it is asked for.
  unset CLAUDE_CONFIG_DIR CODEX_HOME

  local tool
  for tool in jq timeout; do
    command -v "$tool" >/dev/null || { echo "$tool is not there" >&2 && return 1; }
  done
  local now
  read_clock
  deadline=$((now + ${SIGN_INS_SECONDS:-60}))
  orca="$HOME/.orca/cli/bin/orca"

  # Side by side, so that one that hangs takes no time from the others.
  {
    ask_orcas_tool claude &
    ask_orcas_tool codex &
    ask_antigravity &
    ask_copilot &
    wait
  } | jq -cs '{signIns: 1, tools: add}'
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

# Runs a command for at most 15 seconds, and never past the end of the whole look. Without an input,
# or it could read the list that the loop around it goes through.
limited() {
  local seconds=15 now left
  if [[ ${CODESPACES_FOR_ORCA_STEP_SECONDS:-} =~ ^[1-9][0-9]*$ ]]; then
    seconds=$((10#$CODESPACES_FOR_ORCA_STEP_SECONDS))
  fi
  read_clock
  left=$((deadline - now))
  ((left >= 1)) || return 124
  ((seconds <= left)) || seconds=$left
  local start=${EPOCHREALTIME:-$now} pid code
  [ -z "${CODESPACES_FOR_ORCA_CLOCK:-}" ] || start=$now
  timeout -k 2 "$seconds" "$@" </dev/null 2>/dev/null &
  pid=$!
  wait "$pid"
  code=$?
  # timeout runs in a process group of its own, with the command. When the time ran out, all that is left of
  # it is ended here: the timeout of uutils (Ubuntu 26.04) sends its KILL to the command only. A 124 or 137
  # that the command returned by itself, before its time, leaves alone what it started on purpose.
  if timed_out "$code" && ran_out "$start" "$seconds"; then kill -KILL -- "-$pid" 2>/dev/null; fi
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

timed_out() { [ "$1" -eq 124 ] || [ "$1" -eq 137 ]; }

find_program() {
  local found
  found=$(type -P "$1") || found="$HOME/.local/bin/$1"
  [ -f "$found" ] && [ -x "$found" ] && printf '%s\n' "$found"
}

# tell <tool> <program> <signedIn> <how> <account> <selected> <reason>. Nothing, or null, for what is not known.
tell() {
  jq -cn --arg tool "$1" --arg program "$2" --argjson signedIn "$3" --arg how "$4" --arg account "$5" --argjson selected "$6" --arg reason "$7" '
    def text: if . == "" then null else . end;
    {($tool): {program: ($program | text), signedIn: $signedIn, how: ($how | text), account: ($account | text), selected: $selected, reason: ($reason | text)}}'
}

# ---------------------------------------------------------------- Claude Code and Codex

# Orca keeps accounts of its own for these two, each in a folder of its own. Asked without that
# folder, the tool tells only of the sign-in outside Orca, which Orca calls `system`.
ask_orcas_tool() {
  local tool=$1 program answer accounts active account home status unknown='' found=''
  program=$(find_program "$tool") || { tell "$tool" '' false '' '' null '' && return; }
  [ -x "$orca" ] || { tell "$tool" "$program" null '' '' null orca-not-there && return; }

  answer=$(limited "$orca" account list --agent "$tool" --json)
  status=$?
  if [ $status -ne 0 ]; then
    timed_out $status && status=timed-out || status=orca-gave-no-answer
    tell "$tool" "$program" null '' '' null "$status"
    return
  fi
  # The one in use first, then the newest, then the one outside Orca.
  if ! accounts=$(jq -er '
    if .ok == true and (.result | has("activeAccountId")) and (.result.accounts | type) == "array" then .result else error("shape") end
    | (.activeAccountId // "system") as $active
    | if .activeAccountId == null or any(.accounts[]; .id == $active) then . else error("shape") end
    | [{id: "system"}] + (.accounts | sort_by(.createdAt)) | reverse
    | sort_by(.id != $active)[]
    | if .id | test("^[A-Za-z0-9-]+$") then . else error("shape") end
    | [.id, (.needsSignIn == true), (.home // "" | tostring)] | join("\t")' <<<"$answer" 2>/dev/null); then
    tell "$tool" "$program" null '' '' null not-understood
    return
  fi

  active=${accounts%%$'\t'*}
  while IFS=$'\t' read -r account needs home; do
    [ "$needs" = false ] || continue
    is_signed_in "$tool" "$program" "$account" "$home"
    status=$?
    [ $status -ne 0 ] || { found=$account && break; }
    [ $status -eq 1 ] && continue
    unknown=$([ $status -eq 2 ] && echo not-understood || echo timed-out)
    # Whether the one in use is good is not known: then none is put in its place.
    [ "$account" != "$active" ] || break
  done <<<"$accounts"

  if [ -z "$found" ]; then
    if [ -n "$unknown" ]; then tell "$tool" "$program" null '' '' null "$unknown"; else tell "$tool" "$program" false asked '' null ''; fi
  elif [ "$found" = "$active" ] || select_account "$tool" "$found"; then
    tell "$tool" "$program" true asked "$found" true ''
  else
    tell "$tool" "$program" true asked "$found" false not-selected
  fi
}

# Gives 0 for yes, 1 for no, 2 for an answer that is not understood, 3 for none in time.
is_signed_in() {
  local tool=$1 program=$2 account=$3 home=$4 setting=() answer status
  if [ "$tool" = codex ]; then
    [ "$account" = system ] || setting=("CODEX_HOME=$HOME/.orca/codex-accounts/$account/home")
    limited env ${setting[@]+"${setting[@]}"} "$program" login status >/dev/null
    status=$?
    timed_out $status && return 3
    [ $status -le 1 ] && return $status
    return 2
  fi
  case $home in /*) ;; *) home="$HOME/.orca/claude-profiles/$account/home" ;; esac
  # As Orca does it: this variable would count before the sign-in of its account.
  [ "$account" = system ] || setting=(-u CLAUDE_CODE_OAUTH_TOKEN "CLAUDE_CONFIG_DIR=$home")
  # It ends with an error when it is not signed in, and gives its answer all the same.
  answer=$(limited env ${setting[@]+"${setting[@]}"} "$program" auth status)
  timed_out $? && return 3
  case $(jq -c '.loggedIn' <<<"$answer" 2>/dev/null) in
    true) return 0 ;;
    false) return 1 ;;
    *) return 2 ;;
  esac
}

select_account() {
  limited "$orca" account select --agent "$1" --account "$2" --json |
    jq -e --arg id "$2" '.ok == true and (.result | has("activeAccountId")) and (.result.activeAccountId // "system") == $id' >/dev/null 2>&1
}

# ---------------------------------------------------------------- Antigravity and GitHub Copilot

ask_antigravity() {
  local program status help ended file
  program=$(find_program agy) || { tell antigravity '' false '' '' null '' && return; }
  # It writes its help to the standard error, which `limited` drops.
  help=$(limited bash -c 'exec "$0" login --help 2>&1' "$program")
  ended=$?
  # Right after a start the tools update themselves and answer late. That is never a "no".
  timed_out $ended && tell antigravity "$program" null '' '' null timed-out && return
  if grep -q -e '--status' <<<"$help"; then
    limited "$program" login --status >/dev/null
    status=$?
    if [ $status -le 1 ]; then
      tell antigravity "$program" "$([ $status -eq 0 ] && echo true || echo false)" asked '' null ''
    else
      tell antigravity "$program" null '' '' null "$(timed_out $status && echo timed-out || echo not-understood)"
    fi
    return
  fi
  # An older one cannot be asked. That the file is there is only a sign.
  for file in antigravity-oauth-token-unified antigravity-oauth-token; do
    [ -s "$HOME/.gemini/antigravity-cli/$file" ] && tell antigravity "$program" true file '' null '' && return
  done
  if [ $ended -eq 0 ]; then tell antigravity "$program" false file '' null ''; else tell antigravity "$program" null '' '' null not-understood; fi
}

# It has no command that tells it. Without a keychain it keeps its token in its own settings, when
# the person says yes to that. Where in the file is not documented, so this looks for its form.
ask_copilot() {
  local program found=false folders
  program=$(find_program copilot) || { tell copilot '' false '' '' null '' && return; }
  # The places where Orca looks too.
  folders=("$HOME/.copilot")
  case ${XDG_CONFIG_HOME-} in /*) folders+=("$XDG_CONFIG_HOME/copilot") ;; esac
  case ${COPILOT_HOME-} in /*) folders=("$COPILOT_HOME") ;; esac
  grep -qE '(^|[^A-Za-z0-9])(gh[a-z]_|github_pat_)[A-Za-z0-9_]{20,}' "${folders[@]/%//config.json}" 2>/dev/null && found=true
  tell copilot "$program" $found file '' null ''
}

main "$@"
