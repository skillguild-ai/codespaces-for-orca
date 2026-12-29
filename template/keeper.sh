#!/bin/bash
# Keeps the Codespace on while an agent works. GitHub stops a Codespace after its idle time when nobody
# is connected, also in the middle of work. So once a minute this asks Orca's server here which agents
# are at work, and only then tells GitHub that somebody is active. It does the same while a set time runs,
# and while a program runs in a terminal, when you want that to count. settings.json says so, as
# {"programsCount": true, "stayOnUntil": "2026-12-22T21:00:00Z"}. The plugin writes it.
# GitHub's limit of 12 hours stays.
#
#   keeper.sh <folder for its files>    start.sh starts it. Each minute gives a line in keeper.log.
state=$1
umask 077

keep() {
  exec 9>"$state/keeper.lock"
  flock -w 3 9 || exit 0 # another one runs
  write 'keeper starts'
  # 9>&- : what the keeper starts must not hold the lock when the keeper is gone. The brackets matter: for
  # a function alone, bash keeps a copy of 9.
  while :; do
    (look) 9>&-
    sleep 60 9>&-
  done
}

# Each line begins with what happened, so that the plugin can later tell why a Codespace stopped:
# "call ok", "call failed (<what came back>)", "nobody at work" or "Orca did not answer".
look() {
  local agents states count until program='' damaged='' answer='nobody at work'
  agents=$(agents_here)
  states=$(states <<<"$agents") || answer='Orca did not answer' states='not known' agents=''
  read -r count until < <(settings)
  if [ "$count" = damaged ]; then count=false damaged='; settings damaged'; fi
  if [ "$count" = true ]; then program=$(program_runs <<<"$agents"); fi
  if [ -n "$until" ] || [ "$program" = yes ] || [[ " $states" == *" working="* ]]; then answer=$(call_github); fi
  write "$answer; agents: ${states:-none}${program:+; program in a terminal: $program}${until:+; stay on until $until}$damaged"
}

# All agents here, as {"whole": true, "agents": [...]}. `worktree ps` leaves out the workspaces that Orca's
# sidebar hides, and `agent list` some facts. So both are asked, and the second adds what the first has not.
# Not whole: one of them gave no usable answer, or cut its list off.
agents_here() {
  {
    ask_orca '.worktrees | each | .agents | each' worktree ps --limit 10000
    ask_orca '.agents | each' agent list
  } | jq -cs '
    [.[0].agents[].paneKey | strings] as $there
    | {whole: all(.[]; .whole), agents: (.[0].agents + [.[1].agents[] | select(.paneKey | IN($there[]) | not)])}'
}

# ask_orca <where in the answer the agents are> <arguments...>
ask_orca() {
  local where=$1
  shift
  { timeout -k 5 20 "$HOME/.orca/cli/bin/orca" "$@" --json 2>/dev/null </dev/null || echo failed; } | jq -ces "
    def each: if type == \"array\" then .[] else error end;
    if length == 1 and .[0].ok == true then .[0].result else error end
    | {whole: (.truncated != true), agents: [($where) | {state, address, paneKey, hasLivePty}]}" 2>/dev/null ||
    echo '{"whole":false,"agents":[]}'
}

# The states of all agents, such as "waiting=1 working=2". Fails when somebody unseen may be at work: the
# list is not whole, or a state cannot be read, and nobody in the rest is at work.
# Agent by agent: Orca's word for a whole workspace can hide a working agent behind a waiting one.
states() {
  jq -er '[.agents[].state] as $states
    | (.whole != true or any($states[]; type != "string")) as $unsure
    | if $unsure and all($states[]; . != "working") then error else $states | map(strings) end
    | group_by(.) | map("\(.[0])=\(length)") | join(" ")' 2>/dev/null
}

# yes, no or "not known": whether a program runs in a terminal of Orca without an agent. An idle agent is a
# program too, so its terminal does not count. An agent that is not in the list, or that may have a terminal
# but has no name for it, can be in any.
program_runs() {
  jq -er --arg terminals "$(terminals)" '
    def same($terminal): (.address // "") as $a | (.paneKey // "") as $p | ($a != "" and $a == $terminal.address) or ($p != "" and $p == $terminal.pane);
    .agents as $agents
    | (.whole != true or any($agents[]; .hasLivePty != false and (.address // .paneKey // "") == "")) as $unsure
    | [$terminals | split("\n")[] | select(. != "") | split("\t") | {orca: .[1], runs: .[2], address: .[3], pane: .[4]}
        | select(.orca == "true" and .runs != "agent") | select(. as $terminal | all($agents[]; same($terminal) | not))]
    | if length > 0 and $unsure then "not known" elif any(.[]; .runs == "program") then "yes" else "no" end' 2>/dev/null || echo 'not known'
}

# A line for each terminal whose first process lives: the device, whether it is Orca's (null: cannot be read),
# what is in front there (no, program or agent), and Orca's two names for it. That first process, the shell,
# leads a session with its own number, and Linux tells which group of processes is in front. When it is not
# that of the shell, a program runs; when one of the four agent tools is in front, the terminal is an agent's. A job
# in the background is not in front. No process is started for a look: there can be thousands of them.
# core/check.sh of the plugin has the same lines.
terminals() {
  local process stat group session terminal front runs orca address pane entry first second
  for process in /proc/[0-9]*; do
    stat=''
    { IFS= read -r -d '' stat <"$process/stat"; } 2>/dev/null
    read -r _ _ group session terminal front _ <<<"${stat##*) }" # behind the name, which can hold anything
    [ "$session" = "${process##*/}" ] && (((terminal >> 8 & 0xfff) == 136)) || continue
    orca=null address='' pane=''
    while IFS= read -r -d '' entry; do
      [ "$orca" = true ] || orca=false
      case $entry in
        ORCA_TERMINAL_HANDLE=?*) address=${entry#*=} orca=true ;;
        ORCA_PANE_KEY=?*) pane=${entry#*=} orca=true ;;
      esac
    done 2>/dev/null <"$process/environ"
    runs=no first='' second=''
    if [ "$front" -gt 0 ]; then
      [ "$front" = "$group" ] || runs=program
      { IFS= read -r -d '' first && IFS= read -r -d '' second; } 2>/dev/null <"/proc/$front/cmdline"
      case " ${first##*/} ${second##*/} " in *' claude '* | *' codex '* | *' copilot '* | *' agy '*) runs=agent ;; esac
    fi
    printf '/dev/pts/%s\t%s\t%s\t%s\t%s\n' "$((terminal & 0xff | terminal >> 12 & 0xfff00))" "$orca" "$runs" "$address" "$pane"
  done
}

# Whether running programs count, and the set time when there is one that still runs; or the word "damaged".
# A time counts up to 12 hours from now and from when the file was written. Names that nobody here knows do
# no harm.
settings() {
  local file=$state/settings.json written now
  [ -e "$file" ] || return
  written=$(date -r "$file" +%s) && now=$(date +%s) && jq -esr --argjson written "$written" --argjson now "$now" '
    if length != 1 or (.[0] | type) != "object" then error else .[0] end
    | (if .programsCount == null then false else .programsCount end) as $count
    | if ($count | type) != "boolean" then error else .stayOnUntil end
    | if . == null then "" else . as $text | fromdate
      | if todate != $text or . > $now + 43200 or . > $written + 43200 then error elif . > $now then $text else "" end end
    | "\($count) \(.)"' "$file" 2>/dev/null || echo damaged
}

# The call that `gh` makes while it is connected: gRPC, by hand. The body is one message with the
# client's name and what it did, behind its length. "token" is the plain word, as `gh` sends it.
call_github() {
  local said
  said=$(printf '\x00\x00\x00\x00\x11\x0a\x04orca\x12\x09keepAlive' |
    curl -sS -m 10 --noproxy '*' --http2-prior-knowledge -H 'content-type: application/grpc' -H 'te: trailers' -H 'authorization: Bearer token' \
      --data-binary @- -D - -o /dev/null \
      http://127.0.0.1:16634/Codespaces.Grpc.CodespaceHostService.v1.CodespaceHost/NotifyCodespaceOfClientActivity 2>&1 |
    grep -iE '^(HTTP/|grpc-|curl:)' | tr -d '\r' | tr '\n' ' ' | head -c 300)
  if [[ $said =~ ^HTTP/2\ 200\ .*grpc-status:\ *0\  ]]; then echo 'call ok'; else echo "call failed (${said% })"; fi
}

write() {
  local log=$state/keeper.log
  printf '%s %s\n' "$(date -u +%FT%TZ)" "$1" >>"$log"
  # About a day and a half stays.
  if (($(wc -l <"$log") > 3000)); then tail -n 2000 "$log" >"$log.new" && mv -f "$log.new" "$log"; fi
}

keep
