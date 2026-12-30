#!/bin/bash
# The way of one SSH connection to a Codespace: the ProxyCommand in the plugin's block of
# ~/.ssh/config. Orca starts it for each try, about 42 times a minute while a Codespace is off.
#
#   connect.sh <record file> <name of the Codespace> <full path of gh> <private key>
#
# `gh` starts a stopped Codespace whenever it connects. So this goes on only when the plugin's
# record says "on" and GitHub says "Available", and it ends `gh` when the record no longer says "on".
# Nothing new goes on either before the plugin has checked the SSH configuration as it is now.
# Standard output is the connection: nothing else may be written there. For the bash 3.2 of macOS.
record=$1 name=$2 gh=$3 key=$4
id=${record##*/}
id=${id%.json}

unset GH_DEBUG DEBUG GH_FORCE_TTY CLICOLOR_FORCE GH_REPO GITHUB_API_URL GITHUB_SERVER_URL \
  VSCS_LOCATION VSCS_TARGET VSCS_TARGET_URL
export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1

# The two ends of the connection are 3 and 4 from here on, so that nothing else can touch them.
exec 3<&0 4>&1 </dev/null >/dev/null

child= relay= word= record_host= github_host=

finish() {
  trap - EXIT
  trap '' HUP INT TERM
  [ -z "$child$relay" ] && return
  kill $child $relay 2>/dev/null
  alive && read -t 1 -r _ <&5
  alive && kill -9 $child $relay 2>/dev/null
}
alive() { kill -0 $child 2>/dev/null || kill -0 $relay 2>/dev/null; }
trap finish EXIT
trap 'exit 1' HUP INT TERM

# The core writes one key on each line, with top-level keys after two spaces (core/store.js).
# Read all of it in one piece, so the power and the host always come from the same record.
look() {
  local text= power nl=$'\n' host_field=$'\n  "githubHost"' field=
  local valid_host='^[[:blank:]]*:[[:blank:]]*"(github\.com|[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ghe\.com)",?$'
  local LC_ALL=C
  word='not known, because its record is missing or damaged'
  record_host=
  [ -r "$record" ] && IFS= read -r -d '' text <"$record"
  [[ $text == "{$nl"*"$nl}$nl" ]] || return
  [[ $text == *"$nl  \"id\": $id"[,$nl]* || $text == *"$nl  \"id\": \"$id\""[,$nl]* ]] || return
  record_host=github.com
  if [[ $text == *"$host_field"* ]]; then
    record_host=
    field=${text#*"$host_field"}
    if [[ $field != *"$host_field"* && ${field%%"$nl"*} =~ $valid_host ]]; then
      record_host=${BASH_REMATCH[1]}
    fi
  fi
  for power in on off stopping; do
    [[ $text == *"$nl  \"power\": \"$power\""[,$nl]* ]] && word=$power && return
  done
}

refuse() {
  echo "$1" >&2
  exit 1
}

# Only for a new connection. The plugin leaves the path of the SSH configuration and its sum after each good check
# of this Codespace (core/connection.js). A sum and not the time: this bash compares whole seconds, and an older
# file that is put back keeps its time.
may_connect() {
  local file= sum= now=
  look
  [ "$word" = on ] || refuse "The Codespace $name is $word. Not connecting."
  [ -n "$record_host" ] || refuse "The Codespace $name has an invalid GitHub host in its record. Not connecting."
  [ -z "$github_host" ] || [ "$record_host" = "$github_host" ] || refuse "The GitHub host of the Codespace $name changed. Not connecting."
  { IFS= read -r file && read -r sum; } 2>/dev/null <"${record%.json}.checked"
  if [ -n "$sum" ]; then
    now=$(cksum 2>/dev/null <"$file") || refuse "The program cksum could not read $file. So nobody can tell whether it is as the plugin checked it for the Codespace $name. Not connecting."
    [ "$now" = "$sum" ] && return
  fi
  refuse "The SSH configuration or the record of the Codespace $name changed, and the plugin has not found the way there good since. Switch the plugin on, or wait a minute while it is on. When something is wrong, its panel says what. Not connecting."
}
may_connect
github_host=$record_host
export GH_HOST="$github_host"

# Optional test-only limits and clock; ssh never sets them.
limit_seconds=30
[[ ${CODESPACES_FOR_ORCA_CONNECT_LIMIT_SECONDS:-} =~ ^[1-9][0-9]*$ ]] && limit_seconds=$((10#$CODESPACES_FOR_ORCA_CONNECT_LIMIT_SECONDS))
max_rounds=32
[[ ${CODESPACES_FOR_ORCA_CONNECT_MAX_ROUNDS:-} =~ ^[1-9][0-9]*$ ]] && max_rounds=$((10#$CODESPACES_FOR_ORCA_CONNECT_MAX_ROUNDS))
round_seconds=1
[[ ${CODESPACES_FOR_ORCA_CONNECT_ROUND_SECONDS:-} =~ ^[1-9][0-9]*$ ]] && round_seconds=$((10#$CODESPACES_FOR_ORCA_CONNECT_ROUND_SECONDS))

read_clock() {
  if [ -n "${CODESPACES_FOR_ORCA_CLOCK:-}" ]; then
    now=
    IFS= read -r now <"$CODESPACES_FOR_ORCA_CLOCK" 2>/dev/null || [ -n "$now" ] || now=0
    [[ $now =~ ^[0-9]+$ ]] || now=0
    now=$((10#$now))
  else
    now=$SECONDS
  fi
}

# Nobody writes into this pipe (only a test's tick): reading it with a time limit waits a second without starting a process.
if [ -n "${CODESPACES_FOR_ORCA_CONNECT_TICK:-}" ]; then
  exec 5<>"$CODESPACES_FOR_ORCA_CONNECT_TICK" || exit 1
else
  pipe=${record%/*}/.connect.$$
  rm -f "$pipe"
  mkfifo -m 600 "$pipe" && exec 5<>"$pipe" || exit 1
  rm -f "$pipe"
fi
pause() {
  [ -z "${CODESPACES_FOR_ORCA_CONNECT_TRACE:-}" ] || echo pause >>"$CODESPACES_FOR_ORCA_CONNECT_TRACE"
  read -t "$round_seconds" -r _ <&5
}

# GitHub's answer counts only when `gh` also ended well, all within 30 seconds. Each round reads one
# line or waits a second, so that a signal is heard in between.
state= ended=
read_clock
if ((now < limit_seconds)); then
  exec 6< <(
    exec 3<&- 4>&- 5<&- 2>/dev/null
    "$gh" api --hostname "$github_host" "user/codespaces/$name" --jq .state &
    api_pid=$!
    echo "process $api_pid"
    if [ -n "${CODESPACES_FOR_ORCA_CONNECT_API_PIPE:-}" ]; then
      (while IFS= read -r _; do echo tick; done <>"$CODESPACES_FOR_ORCA_CONNECT_API_PIPE") &
      ticker=$!
      wait "$api_pid"
      rc=$?
      kill "$ticker" 2>/dev/null
      wait "$ticker" 2>/dev/null
      echo "ended $rc"
    else
      wait "$api_pid"
      echo "ended $?"
    fi
  )
  for ((round = 0; round < max_rounds; round++)); do
    [ -z "$child" ] || { read_clock; ((now < limit_seconds)) || break; }
    [ -z "${CODESPACES_FOR_ORCA_CONNECT_TRACE:-}" ] || echo "api $round" >>"$CODESPACES_FOR_ORCA_CONNECT_TRACE"
    read -t "$round_seconds" -r line <&6 || continue
    [ -n "${CODESPACES_FOR_ORCA_CONNECT_API_PIPE:-}" ] && [ "$line" = tick ] && continue
    case $line in
      'process '*) child=${line#process } ;;
      'ended '*) ended=${line#ended } && break ;;
      *) state=$line ;;
    esac
  done
  exec 6<&-
  [ -n "$ended" ] || [ -z "$child" ] || kill -9 $child 2>/dev/null
  [ "$ended" = 0 ] || state=
  child=
fi
[ "$state" = Available ] || refuse "GitHub says about the Codespace $name: ${state:-no answer}. Not starting it."
may_connect

# `cat` stands between ssh and `gh`, because its end shows that ssh is gone. Neither `gh` nor the
# parent of this script shows that: `gh` was once left behind, and with ControlPersist the ssh that
# started this script ends while the connection goes on.
cat <&3 3<&- 4>&- 5<&- | "$gh" codespace ssh -c "$name" --stdio -- -i "$key" >&4 3<&- 4>&- 5<&- &
child=$!
relay=$(jobs -p %+)
disown -a # or bash writes about each process that it ends
exec 3<&- 4>&-

while kill -0 $child 2>/dev/null; do
  look
  if [ "$word" != on ]; then
    echo "The Codespace $name is $word. The connection ends." >&2
    exit 1
  fi
  [ "$record_host" = "$github_host" ] || refuse "The GitHub host of the Codespace $name changed. The connection ends."
  if ! kill -0 $relay 2>/dev/null; then
    pause
    break
  fi
  pause
done
exit 0
