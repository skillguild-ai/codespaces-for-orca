#!/bin/bash
# Gives git a sign-in for other repositories on the Codespace's GitHub host.
#
# GitHub's own helper on a Codespace gives git the Codespace's token for every repository, also for those
# that this token does not reach. If you stored a token of your own as the Codespaces secret
# OTHER_REPOS_TOKEN (or GH_TOKEN), this one gives git yours there, and only there. It asks GitHub which of
# the two may push or read, so a token of yours that is over takes nothing away that works without it.
#
# It also gives the Codespace's own token to programs that lack it, such as Orca's own buttons for git. That
# is no new right: the file below has it, and each program of yours here can read that file.
#
# start.sh writes this helper into your git settings. Git calls it with get, store or erase. Your token is
# never in a command line, a file or an output but git's own.
#
#   git-sign-in.sh state                    no-token, valid, not-valid or not-known: how your own token is
#   git-sign-in.sh theirs <entry> <word>    asks a helper that you set yourself, as git would do it
#
# GitHub keeps the secrets in this file, one NAME=<base64> a line, and changes it within seconds after a
# secret changed [tested 2026-12-23, documented nowhere]. Without the file, the environment counts.
export LC_ALL=C
secrets=${ORCA_TEMPLATE_SECRETS:-/workspaces/.codespaces/shared/.env-secrets} # another one only for the tests

# secret <name>: read as data, never run. The last line with the name counts.
secret() {
  local line found=''
  if [ -r "$secrets" ]; then
    while IFS= read -r line || [ -n "$line" ]; do
      case $line in "$1="*) found=${line#*=} ;; esac # base64 can end in a = of its own
    done <"$secrets"
    found=$(set -o pipefail && printf '%s' "$found" | base64 -d 2>/dev/null | tr -d '\0') || found=''
  else
    found=${!1}
  fi
  printf '%s' "${found//[[:space:]]/}"
}

# answer <sign-in> <address>: the number of GitHub's answer. The sign-in goes to curl on its standard input.
answer() {
  printf 'header = "Authorization: %s"\n' "$1" |
    curl -q -sL --proto '=https' --max-time 5 -o /dev/null -w '%{http_code}' -K - "$2" 2>/dev/null
}

# may <token> <push|read>: the first question of git itself. GitHub answers it with 200 only if the right is there.
may() {
  local service=git-upload-pack basic
  [ -n "$1" ] || return
  [ "$2" = read ] || service=git-receive-pack
  basic=$(printf '%s:%s' "$name" "$1" | base64 | tr -d '\n')
  [ "$(answer "Basic $basic" "https://$github_host/$path.git/info/refs?service=$service")" = 200 ]
}

give() { [ -z "$1" ] || printf 'username=%s\npassword=%s\n' "$name" "$1"; }

# GitHub's helper, which git asks next, needs both of these.
github_answers() { [ -n "$GITHUB_TOKEN" ] && [ -n "$GITHUB_SERVER_URL" ]; }
give_own() { github_answers || give "$own"; }

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

read_github_origin() {
  local server expected key configured_host=''
  local list=$HOME/.local/state/orca-template/git-sign-in
  local valid_host='^(github\.com|[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ghe\.com)$'
  # Git may run outside the Codespace's login environment, but startup's include still names its host.
  if [ -e "$list" ]; then
    key=$(git config --file "$list" --name-only --get-regexp '^credential\.https://[^/]+\.usehttppath$') || return 1
    configured_host=${key#credential.https://}
    configured_host=${configured_host%.usehttppath}
    [[ $configured_host =~ $valid_host ]] || return 1
  fi
  server=$(lower "${GITHUB_SERVER_URL:-https://${configured_host:-github.com}}")
  [[ $server == https://* ]] || return 1
  github_host=${server#https://}
  github_host=${github_host%/}
  [[ $github_host =~ $valid_host ]] || return 1
  [[ -z $configured_host || $github_host == "$configured_host" ]] || return 1
  expected=https://api.$github_host
  github_api=$(lower "${GITHUB_API_URL:-$expected}")
  github_api=${github_api%/}
  [ "$github_api" = "$expected" ]
}

get() {
  local line protocol='' host='' path='' whole repository
  while IFS= read -r line && [ -n "$line" ]; do
    case $line in
      protocol=*) protocol=$(lower "${line#*=}") ;;
      host=*) host=$(lower "${line#*=}") ;;
      path=*) path=$(lower "${line#*=}") ;;
    esac
  done
  [ "$protocol" = https ] && [ "$host" = "$github_host" ] || return
  whole=${path#/}
  [[ $whole =~ ^([a-z0-9._-]+)/([a-z0-9._-]+)(/.*)?$ ]] || return # after the name, git-lfs has more
  path=${BASH_REMATCH[1]}/${BASH_REMATCH[2]%.git}
  # A part with only dots would lead to another place than the name says.
  [ -n "${path#*/}" ] && [[ ! /$whole/$path/ =~ /[.]+/ ]] || return

  repository=${GITHUB_REPOSITORY:-$(secret GITHUB_REPOSITORY)}
  if [ "$path" = "$(lower "$repository")" ]; then
    give_own
  elif [ -z "$yours" ] && github_answers; then
    return
  elif may "$own" push || { ! may "$yours" push && may "$own" read; }; then
    give_own
  else
    give "$yours"
  fi
}

state() {
  [ -n "$yours" ] || { echo no-token && return; }
  [[ $yours =~ ^[A-Za-z0-9_]+$ ]] || { echo not-valid && return; } # no token of GitHub, and no text for curl
  case $(answer "Bearer $yours" "$github_api/user") in
    200) echo valid ;;
    401) echo not-valid ;;
    *) echo not-known ;;
  esac
}

# theirs <entry of credential.helper> <get|store|erase>. Without the path: git's own `store` finds no entry for a
# whole host when it is asked for a path. And a token from here does not go into a file of theirs.
theirs() {
  local input command
  input=$(cat)
  case $2 in store | erase) [[ $'\n'$input$'\n' != *$'\n'username=$name$'\n'* ]] || return 0 ;; esac
  case $1 in
    '!'*) command=${1#!} ;;
    /*) command=$1 ;;
    *) command="git credential-$1" ;;
  esac
  printf '%s\n' "$input" | sed '/^path=/d' | sh -c "$command $2"
}

name=x-access-token
case ${1:-} in
  get | state) ;;
  theirs)
    theirs "$2" "$3"
    exit
    ;;
  *) exit 0 ;;
esac
if ! read_github_origin; then
  [ "$1" != state ] || echo not-known
  exit 0
fi
yours=$(secret OTHER_REPOS_TOKEN)
yours=${yours:-$(secret GH_TOKEN)}
own=${GITHUB_TOKEN:-$(secret GITHUB_TOKEN)}
"$1"
exit 0 # another code would only make git complain
