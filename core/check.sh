# One look at a Codespace. It runs there, sent over a connection on standard input:
#
#   ssh <host> bash -ls < core/check.sh
#
# `-l` because only a login shell there has the sign-in for git. The last line that it prints is one
# JSON object (design.md, "Work that is not pushed"). It only reads. The one exception is `git fetch`,
# which brings commits and touches no branch, no setting and not FETCH_HEAD. A part that cannot be
# looked at is null or `known: false`, and stands in `notSeen` with the reason: it never looks like
# "nothing there".
#
# Arguments: the folders to look for repositories in. Without any: /workspaces and the home folder.
# CHECK_SECONDS: how long it may take as a whole.
#
# It needs git 2.43, jq and timeout. The plugin's template need not be there; when it is, its part is
# told too. Bash 3.2 is enough, so that the tests run on a Mac too. No list goes into
# an argument of a program: it could be too long.
# shellcheck shell=bash

# Everything is in functions, so that a script that arrives cut off does nothing.
main() {
  exec </dev/null
  set -o pipefail
  export LC_ALL=C GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false SSH_ASKPASS=false SSH_ASKPASS_REQUIRE=never GCM_INTERACTIVE=never
  export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_NAMESPACE

  local tool
  for tool in jq timeout; do
    command -v "$tool" >/dev/null && continue
    printf '{"check":1,"startedAt":null,"endedAt":null,"repositories":null,"agents":null,"bots":null,"terminals":null,"lastKeyAt":null,"desktop":null,"template":null,"notSeen":[{"what":"everything","where":null,"reason":"no-%s"}]}\n' "$tool"
    return
  done

  local seconds=${CHECK_SECONDS:-90} now
  read_clock
  deadline=$((now + seconds))
  # What waits for Orca or a server gets only a share: one that hangs must leave time for the rest.
  share=$((seconds < 5 ? 1 : seconds > 100 ? 20 : seconds / 5))
  started=$(date +%s)
  orca="$HOME/.orca/cli/bin/orca"
  [ $# -gt 0 ] || set -- /workspaces "$HOME"

  # Each part prints lines of JSON, one after the other, and {"done": <part>} when it could look.
  { look_at_agents; look_at_bots; look_at_terminals; look_at_desktop "$@"; look_at_template "$@"; look_at_repositories "$@"; } | put_together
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

# Runs a command for at most this many seconds, and never past the end of the whole look.
limited() {
  local seconds=$1 now left
  shift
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

why() { if timed_out "$1"; then echo timed-out; else echo not-readable; fi; }

# miss <what> <where, or nothing> <reason>
miss() {
  jq -cn --arg what "$1" --arg where "$2" --arg reason "$3" \
    '{notSeen: {what: $what, where: (if $where == "" then null else $where end), reason: $reason}}'
}

# ---------------------------------------------------------------- Orca

# ask_orca <part> <filter> <arguments...>: the filter turns Orca's answer into lines, or fails.
ask_orca() {
  local part=$1 filter=$2 answer lines status
  shift 2
  if [ ! -x "$orca" ]; then
    miss "$part" '' orca-not-there
    return
  fi
  answer=$(limited "$share" "$orca" "$@" --json 2>/dev/null)
  status=$?
  if timed_out $status; then
    miss "$part" '' timed-out
  elif [ $status -ne 0 ]; then
    miss "$part" '' orca-gave-no-answer
  elif lines=$(jq -ce "$filter" <<<"$answer" 2>/dev/null); then
    printf '%s\n' "$lines"
  else
    miss "$part" '' answer-not-understood
  fi
}

# Agent by agent: Orca's word for a workspace as a whole can hide a working agent behind a waiting
# one. `confirmed` is false for a state that Orca only remembers from before a restart.
# `worktree ps` leaves out the workspaces that Orca's sidebar hides. `agent list` has them, but not all
# the facts. So put_together takes from it only the agents that the first list has not, and what it does
# not say is null.
look_at_agents() {
  local common='
    def text: if type == "string" then . else null end;
    def each: if type == "array" then .[] else error("shape") end;
    def state: if IN(.state; "working", "blocked", "waiting", "done") then .state else "unknown" end;
    def rest: (if .truncated == true then {notSeen: {what: "agents", where: null, reason: "list-shortened"}} else empty end), {done: "agents"};
    if .ok == true then .result else error("shape") end |'
  ask_orca agents "$common"'
    (.worktrees | each | .path as $workspace | .agents | each | {agent: {
      tool: (.agentType | text // "unknown"),
      name: (.conversationName // .displayName | text),
      state: state,
      since: (if (.stateStartedAt | type) == "number" then .stateStartedAt / 1000 | floor | todate else null end),
      confirmed: (.restoredUnconfirmed != true),
      workspace: ($workspace | text),
      address: (.address | text)
    }, paneKey: (.paneKey // null), live: (.hasLivePty != false)}), rest' worktree ps --limit 10000
  ask_orca agents "$common"'
    (.agents | each | {agent: {
      tool: (.agent | text // "unknown"),
      name: (.title | text),
      state: state,
      since: null,
      confirmed: null,
      workspace: null,
      address: null
    }, paneKey: (.paneKey // null), live: true, second: true}), rest' agent list
}

# The list also has the bots of paired servers (`server`) and of paired computers (`clients`).
look_at_bots() {
  ask_orca bots '
    if .ok == true and (.result.bots | type) == "array" and all(.result.bots[]; [.name, .id | type] == ["string", "string"])
    then
      (.result.bots[] | select(.server == null) | {bot: {name, id, agent: (.agent | if type == "string" then . else null end), paused: (.paused == true)}}),
      {done: "bots"}
    else error("shape") end' bot list
}

# Linux moves the read time of a terminal with each key that the program in it reads, in steps of
# about 8 seconds, and not with output. Whose terminal it is stands in the environment of its first
# process: Orca gives each terminal a handle. Every terminal is told, also one that is not Orca's.
look_at_terminals() {
  if [ ! -d /proc/self/fd ] || [ ! -d /dev/pts ]; then
    miss terminals '' not-on-this-system
    return
  fi
  local device read_at lines
  lines=$(terminals)
  for device in /dev/pts/[0-9]*; do
    [ -e "$device" ] || continue
    # The terminals inside a container have numbers of their own, so a device can have two lines. Orca's counts.
    read_at=$(stat -c %X "$device" 2>/dev/null) &&
      jq -cn --arg device "$device" --argjson readAt "$read_at" --arg lines "$lines" '
        def text: if . == "" then null else . end;
        [$lines | split("\n")[] | split("\t") | select(.[0] == $device)]
        | (sort_by(.[1] == "true", .[1] == "false") | last // [null, "null", null, "", ""]) as [$_, $orca, $runs, $address, $pane]
        | {
            terminal: {
              device: $device,
              lastReadAt: ($readAt | todate),
              orca: ($orca | fromjson),
              address: ($address | text),
              program: ($runs | if . == null then . else . == "program" end)
            },
            paneKey: ($pane | text),
            holdsAgent: ($runs == "agent")
          }' ||
      miss terminal "$device" not-readable
  done
  echo '{"done":"terminals"}'
}

# A line for each terminal whose first process lives: the device, whether it is Orca's (null: cannot be read),
# what is in front there (no, program or agent), and Orca's two names for it. That first process, the shell,
# leads a session with its own number, and Linux tells which group of processes is in front. When it is not
# that of the shell, a program runs; when one of the four agent tools is in front, the terminal is an agent's. A job
# in the background is not in front. No process is started for a look: there can be thousands of them.
# The keeper of the template has the same lines.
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

# ---------------------------------------------------------------- the template

# The folder that the plugin's template keeps beside the repositories.
state_folder() {
  local folder
  for folder; do [ ! -d "$folder/.orca-keeper" ] || { echo "$folder/.orca-keeper" && return; }; done
  return 1
}

# template/desktop.sh holds the lock as long as the desktop runs, and gives desktop-input the time of the
# last key or mouse movement. So nobody has to ask the screen here, which could hang.
look_at_desktop() {
  local state on=false at=''
  if state=$(state_folder "$@"); then
    if ! ls "$state" >/dev/null 2>&1; then
      miss desktop '' not-readable
      return
    fi
    if [ -e "$state/desktop.lock" ]; then
      if ! command -v flock >/dev/null; then
        miss desktop '' no-flock
        return
      fi
      flock -n "$state/desktop.lock" true 2>/dev/null
      case $? in
        0) ;;
        1) on=true ;;
        *) miss desktop '' not-readable && return ;;
      esac
    fi
    at=$(date -r "$state/desktop-input" +%s 2>/dev/null)
  fi
  jq -cn --argjson on "$on" --arg at "$at" '
    {desktop: {$on, lastInputAt: (if $at == "" then null else [$at | tonumber, (now | floor)] | min | todate end)}}, {done: "desktop"}'
}

# What the plugin's template keeps beside the repositories (template/start.sh, template/keeper.sh):
# until when the Codespace must stay on, since when no program runs, the end of the keeper's log, and what
# runs or failed.
look_at_template() {
  local state written until='' quiet='' lines
  if ! state=$(state_folder "$@"); then
    miss template '' template-not-there
    return
  fi
  # The rules of the keeper: in the future, at most 12 hours from now and from when it was written.
  if written=$(date -r "$state/settings.json" +%s 2>/dev/null); then
    until=$(jq -sr --argjson written "$written" '
      if length == 1 then .[0] else empty end | select(.programsCount | IN(null, true, false)) | .stayOnUntil | . as $text | fromdate
      | select(todate == $text and . > now and . <= now + 43200 and . <= $written + 43200) | $text' "$state/settings.json" 2>/dev/null)
  fi
  quiet=$(no_program_since "$state/keeper.log" 2>/dev/null)
  if lines=$({ ls "$state" >/dev/null && tell_log && tell_notes; } 2>/dev/null); then
    jq -sc --arg until "$until" --arg quiet "$quiet" '
      def text: if . == "" then null else . end;
      {template: {stayOnUntil: ($until | text), noProgramSince: ($quiet | text), keeperLog: map(.line // empty), notes: map(.note // empty)}},
      {done: "template"}' <<<"$lines"
  else
    miss template '' not-readable
  fi
}

# The time of the first line of the unbroken row at the end of the keeper's log, up to now, that says each
# minute that no program runs in a terminal. A program that ended leaves no other trace.
no_program_since() {
  jq -Rnr 'reduce inputs as $line (null;
      ([$line | capture("^(?<at>[0-9T:-]{19}Z) .*; program in a terminal: no(;|$)").at | fromdate?] | first) as $at
      | if $at == null then null elif . != null and $at >= .at and $at - .at <= 300 then .at = $at else {since: $at, $at} end)
    | select(. != null and now - .at <= 300) | .since | todate' "$1"
}

tell_log() { [ ! -e "$state/keeper.log" ] || tail -n 60 "$state/keeper.log" | jq -Rc '{line: .}'; }

tell_notes() {
  local note
  [ ! -e "$state/notes" ] || ls "$state/notes" >/dev/null || return
  for note in "$state"/notes/*; do
    [ -e "$note" ] || continue
    # A note can go away in this moment: then the thing went well.
    written=$(date -r "$note" +%s) && jq -Rsc --arg what "${note##*/}" --argjson since "$written" 'split("\n") | {note: {
      $what,
      state: (if .[0] == "running" then "running" else "failed" end),
      since: ($since | todate),
      text: (.[1:] | join("\n") | rtrimstr("\n"))
    }}' "$note" || [ ! -e "$note" ] || return
  done
}

# ---------------------------------------------------------------- repositories

# git_in <seconds> <folder> <arguments...>. The settings keep git from starting a watcher, a hook or
# a clean-up. Filters, credential helpers and the like stay: real work hangs on them (design.md).
git_in() {
  local seconds=$1 folder=$2
  shift 2
  limited "$seconds" git -C "$folder" -c core.fsmonitor=false -c core.hooksPath=/dev/null \
    -c gc.auto=0 -c maintenance.auto=false -c fetch.writeCommitGraph=false -c log.showSignature=false "$@"
}

# First all the places, then one repository after the other.
look_at_repositories() {
  local version folder found folders=() checkouts=() git_folders=() seen=()
  if ! version=$(git version 2>/dev/null); then
    miss repositories '' no-git
    return
  fi
  if ! [[ $version =~ ([0-9]+)\.([0-9]+) ]] || ((BASH_REMATCH[1] * 1000 + BASH_REMATCH[2] < 2043)); then
    miss repositories '' git-too-old
    return
  fi
  for folder; do
    find_repositories "$folder"
  done
  # The checkouts first: a git folder does not always know where its checkout is.
  for found in ${checkouts[@]+"${checkouts[@]}"} ${git_folders[@]+"${git_folders[@]}"}; do
    look_once "$found"
  done
  echo '{"done":"repositories"}'
}

# A folder that holds `.git` is a checkout. A file HEAD beside the folders `objects` and `refs` is
# that of a repository, wherever it lies: a bare one, or that of a submodule inside a `.git`.
find_repositories() {
  local folder found
  if ! folder=$(cd -P -- "$1" 2>/dev/null && pwd -P); then
    miss folder "$1" "$([ -d "$1" ] && echo not-readable || echo not-there)"
    return
  fi
  folders+=("$folder")
  while IFS= read -r -d '' found; do
    case $found in
      /*/.git) checkouts+=("${found%/.git}") ;;
      /*/HEAD) [ ! -d "${found%/HEAD}/objects" ] || [ ! -d "${found%/HEAD}/refs" ] || git_folders+=("${found%/HEAD}") ;;
      *) name_unread_folders "$folder" "${found%% *}" "${found#* }" ;; # how `find` ended, and what it said
    esac
  done < <({
    said=$(limited 30 find "$folder" -path "$folder/lost+found" -prune -o \( -name .git -o -type f -name HEAD \) -print0 2>&1 >&4)
    printf '%s %s\0' "$?" "$said"
  } 4>&1)
}

# name_unread_folders <folder> <how find ended> <what it complained about>
name_unread_folders() {
  local line
  if timed_out "$2"; then miss folder "$1" timed-out; fi
  while IFS= read -r line; do
    case $line in
      '' | *': No such file or directory') ;; # it went away while find was looking
      *': Permission denied')
        line=${line#find: } line=${line%: Permission denied}
        miss folder "$(sed "s/^['\"\`]\(.*\)['\"]\$/\1/" <<<"$line")" not-readable
        ;;
      *) miss folder "$1" not-readable ;;
    esac
  done <<<"$3"
}

# Tells the repository of this checkout or git folder, if it was not told before.
look_once() {
  local at=$1 common tree one
  # The git folder of a submodule says where its checkout is. That one may be gone.
  if [ ! -e "$at/.git" ] && tree=$(git config -f "$at/config" core.worktree 2>/dev/null); then
    at=$(cd -P -- "$at" && cd -P -- "$tree" 2>/dev/null && pwd -P) || at=$1
  fi
  # Without the ceiling, git would take a broken .git for a part of the repository above it.
  common=$(GIT_WORK_TREE=$at GIT_CEILING_DIRECTORIES=${at%/*} git_in 10 "$at" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) &&
    common=$(cd -P -- "$common" 2>/dev/null && pwd -P) || {
    miss repository "$at" "$(why $?)"
    return
  }
  # One entry for each: a name can hold a line break.
  for one in ${seen[@]+"${seen[@]}"}; do [ "$one" != "$common" ] || return; done
  seen+=("$common")
  look_at_repository "$at" "$common"
}

# look_at_repository <a checkout or the git folder> <the git folder>. All lines about it have its path
# as `in`. It runs in a shell of its own, because of the environment.
look_at_repository() (
  local at=$1 common=$2 here='' top='' field path head branch heads=() trees=() status ssh
  # git names the main checkout of a submodule wrongly: when we stand in it, we know better.
  # A linked checkout has a git folder of its own.
  [ ! "$(GIT_WORK_TREE=$at git_in 10 "$at" rev-parse --absolute-git-dir 2>/dev/null)" -ef "$common" ] || top=$at
  # What is asked of the repository must not depend on a checkout, which may be gone.
  export GIT_DIR=$common GIT_WORK_TREE=$common
  ssh=${GIT_SSH_COMMAND:-$(git_in 10 "$common" config --get core.sshCommand 2>/dev/null)}
  export GIT_SSH_COMMAND="${ssh:-ssh} -o BatchMode=yes -o ConnectTimeout=10 -o ControlMaster=no"

  while IFS= read -r -d '' field; do
    case $field in
      'worktree '*)
        path=${field#worktree } branch=''
        [ -n "$here" ] || { path=${top:-$path} && here=$path; }
        ;;
      'HEAD '*) head=${field#HEAD } ;;
      'branch '*) branch=${field#branch refs/heads/} ;;
      detached) heads+=("$head") && trees+=("$path") ;;
      '') look_at_worktree "$path" "$branch" ;;
      [0-9]*) status=$field ;;
    esac
  done < <(git_in 10 "$common" worktree list --porcelain -z 2>/dev/null; printf '%s\0' "$?")
  if [ "$status" -ne 0 ]; then
    miss repository "${here:-$at}" "$(why "$status")"
    return
  fi
  look_at_stashes
  look_at_commits
)

# Files that are not committed. A repository inside the checkout ends with a slash: it is told on its
# own, unless nobody searched here.
look_at_worktree() {
  local path=$1 branch=$2 files folder searched=false
  # The checkout was deleted, or this is the git folder itself: there are no files.
  if [ ! -d "$path" ] || [ "$path" -ef "$common" ]; then return; fi
  if [ "$(unset GIT_DIR GIT_WORK_TREE && git_in 10 "$path" rev-parse --is-inside-work-tree 2>/dev/null)" = false ]; then return; fi
  for folder in "${folders[@]}"; do
    case $path/ in "$folder"/*) searched=true ;; esac
  done
  files=$(unset GIT_DIR GIT_WORK_TREE && git_in 30 "$path" status --porcelain=v1 -z --no-renames --untracked-files=all --ignore-submodules=dirty 2>/dev/null |
    jq -Rsc --argjson searched "$searched" 'split("\u0000")
      | map(select(. != "" and ($searched and startswith("?? ") and endswith("/") | not)) | .[3:]) | {count: length, names: .[:20]}') || {
    miss files "$path" "$(why $?)"
    files=null
  }
  jq -c --arg in "$here" --arg path "$path" --arg branch "$branch" \
    '{in: $in, worktree: {path: $path, branch: (if $branch == "" then null else $branch end), files: .}}' <<<"$files"
}

look_at_stashes() {
  local list status
  git_in 10 "$common" show-ref --exists refs/stash >/dev/null 2>&1
  status=$?
  if [ $status -eq 2 ]; then return; fi # there is none
  if [ $status -eq 0 ]; then
    list=$(git_in 10 "$common" log -g --format='%ct %gs' refs/stash -- 2>/dev/null)
    status=$?
    # There is one at least, also when the list is lost.
    jq -Rc --arg in "$here" 'capture("^(?<at>[0-9]+) (?<message>.*)$")
      | {in: $in, stash: {message, at: (.at | tonumber | if . > 0 then todate else null end)}}' <<<"${list:-0 }"
  fi
  if [ $status -ne 0 ]; then miss stashes "$here" "$(why $status)"; fi
}

# Commits that are in no branch, tag or pull request on the other side, as it is right now.
look_at_commits() {
  local remotes name url reason refs all tips='' counted='' failed=''
  remotes=$(git_in 10 "$common" remote 2>/dev/null) &&
    refs=$(git_in 10 "$common" for-each-ref --format='%(objectname) %(refname)' refs/heads refs/tags 2>/dev/null) &&
    all=$(cut -d ' ' -f 1 <<<"$refs" && printf '%s\n' ${heads[@]+"${heads[@]}"}) || {
    miss commits "$here" "$(why $?)"
    return
  }
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    url='' reason=''
    if compare_with "$name"; then
      counted=1
    else
      reason=${reason:-$(why $?)}
      # What lies in another folder of this Codespace goes with it.
      [ "$reason" = here ] || {
        failed=1
        miss commits "$here" "$reason"
        # What the last fetch saw is better than nothing, for the names. `known` stays false.
        tips+=$(git_in 10 "$common" for-each-ref --format='^%(objectname)' "refs/remotes/$name/" 2>/dev/null)$'\n'
      }
    fi
    # An address can hold a user name and a token: everything up to the last @ goes, and what follows
    # a question mark.
    jq -cn --arg in "$here" --arg name "$name" --arg url "$url" --arg reason "$reason" '{in: $in, remote: {
      name: $name,
      address: ($url | sub("^[A-Za-z0-9+.-]+://"; "") | sub("^.*@"; ""; "s") | sub("[?#].*$"; ""; "s")),
      answered: ($reason == "")
    }}'
  done <<<"$remotes"
  if [ -z "$counted$failed" ]; then
    failed=1
    miss commits "$here" "$([ -n "$remotes" ] && echo remote-is-on-this-computer || echo no-remote)"
  fi
  tell_commits || {
    miss commits "$here" "$(why $?)"
    failed=1
  }
  jq -cn --arg in "$here" --arg failed "$failed" '{in: $in, compared: ($failed == "")}'
}

# compare_with <remote>: adds the commits that it has, as "^<commit>", to `tips`. When it fails, it
# may say why in `reason`.
compare_with() {
  local theirs have left missing
  url=$(git_in 10 "$common" config --get-all "remote.$1.url" 2>/dev/null) && [ -n "$url" ] || return
  url=${url%%$'\n'*}
  is_away "$url" || { reason=here && return 1; }
  theirs=$(git_in "$share" "$common" ls-remote -- "$1" 2>&1 </dev/null) || {
    reason=$(why_git_failed $? "$theirs")
    return 1
  }
  theirs=$(sed -nE $'s/^([0-9a-f]{40,64})\t(refs\/(heads|tags)\/.*|refs\/pull\/[0-9]+\/head)$/\\1 \\2/p' <<<"$theirs") &&
    have=$(present "$theirs" '^refs/(heads|tags)/') && left=$(count_without "$tips$have" "$all") || return
  if [ "$left" -gt 0 ]; then
    # Fetches the newest commit of each branch that is not here. By commit, because with thousands of names git gets slow.
    missing=$(printf '%s\n' "$have" "$theirs" |
      awk '/^\^/ { have[substr($1, 2)]; next } $2 ~ "^refs/heads/" && !($1 in have) { print $1 }') || return
    if [ -n "$missing" ]; then
      git_in $((share * 3)) "$common" fetch --quiet --no-tags --refmap= --no-write-fetch-head --no-prune \
        --no-recurse-submodules --no-auto-maintenance --stdin -- "$1" <<<"$missing" >/dev/null 2>&1 || {
        reason=$(why_git_failed $? '')
        return 1
      }
      have=$(present "$theirs" '^refs/(heads|tags)/') && left=$(count_without "$tips$have" "$all") || return
    fi
    # There can be thousands of pull requests, so they are asked only for what is still left.
    [ "$left" -eq 0 ] || have+=$'\n'$(present "$theirs" '^refs/pull/') || return
  fi
  tips+=$have$'\n'
}

# Is this address on another computer?
is_away() {
  local host='' this_one='^(localhost|127\.[0-9.]+|\[::1\]|0\.0\.0\.0)$'
  local with_scheme='^([A-Za-z0-9+.-]+)://([^/]*@)?(\[[^]]*\]|[^/:]*)' without='^([^/:]*@)?(\[[^]]*\]|[^/:]+):'
  if [[ $1 =~ $with_scheme ]]; then
    [ "${BASH_REMATCH[1]}" = file ] || host=${BASH_REMATCH[3]}
  elif [[ $1 =~ $without ]]; then
    host=${BASH_REMATCH[2]}
  fi
  [ -n "$host" ] && ! [[ $host =~ $this_one ]]
}

why_git_failed() {
  if timed_out "$1"; then
    echo timed-out
  elif grep -qiE 'authentication failed|could not read (username|password)|permission denied|terminal prompts disabled|HTTP 40[13]|error: 40[13]' <<<"$2"; then
    echo sign-in-refused
  elif grep -qiE 'repository .*not found|does not appear to be a git repository|does not exist' <<<"$2"; then
    echo remote-not-found
  else
    echo fetch-failed
  fi
}

# present <"<commit> <name>" lines> <pattern for the name>: those whose commit is here, as "^<commit>".
present() {
  awk -v names="$2" '$2 ~ names { print $1 }' <<<"$1" | git_in 20 "$common" cat-file --batch-check='%(objectname) here' 2>/dev/null |
    sed -n 's/^\([0-9a-f]*\) here$/^\1/p'
}

# count_without <"^commit" lines> <"commit" lines>: how many commits only the last have.
count_without() {
  if ! [[ $2 =~ [0-9a-f] ]]; then echo 0 && return; fi
  # git would stop reading at an empty line.
  printf '%s\n' "$2" "$1" | sed '/^$/d' | git_in 20 "$common" rev-list --count --stdin 2>/dev/null
}

tell_commits() {
  local count branches commit ref i
  count=$(count_without "$tips" "$all") || return
  [ "$count" -gt 0 ] || return 0
  branches=$(sed -n 's/^\([0-9a-f]*\) refs\/heads\/.*$/^\1/p' <<<"$refs") || return
  while read -r commit ref; do
    case $ref in
      refs/heads/*) tell_ref branch "${ref#refs/heads/}" "$commit" "$tips" || return ;;
      refs/tags/*) tell_ref tag "${ref#refs/tags/}" "$commit" "$tips$branches" || return ;;
    esac
  done <<<"$refs"
  for ((i = 0; i < ${#heads[@]}; i += 1)); do
    tell_ref loose "${trees[i]}" "${heads[i]}" "$tips$branches" || return
  done
}

# tell_ref <kind> <name> <commit> <"^commit" lines>
tell_ref() {
  local count
  count=$(count_without "$4" "$3") || return
  [ "$count" -eq 0 ] || jq -cn --arg in "$here" --arg kind "$1" --arg name "$2" --arg commit "$3" --argjson commits "$count" \
    '{in: $in, kind: $kind, name: $name, commit: $commit, commits: $commits}'
}

# ---------------------------------------------------------------- the answer

# Names, messages and addresses are text by others: what looks like a token goes, and so do the
# known tokens of this Codespace and a user name or password in an address.
put_together() {
  jq -cs --argjson started "$started" '
    def clean:
      reduce (["GH_TOKEN", "GITHUB_TOKEN"][] | $ENV[.] // "" | select(length >= 10)) as $token (.; split($token) | join("[token removed]"))
      | gsub("ghs_[A-Za-z0-9._-]{36,}|(gh[pour]_|github_pat_)[A-Za-z0-9_]{36,}"; "[token removed]")
      | gsub("://[^/\\s]*@"; "://");
    . as $lines
    | def part($done; $key): if any($lines[]; .done == $done) then [$lines[] | select(has($key))] else null end;
      (part("agents"; "agent") | if . == null then null else
        [.[] | select(.second | not) | .paneKey | strings] as $there
        | map(select((.second | not) or (.paneKey | IN($there[]) | not)))
      end) as $agents
    | part("terminals"; "terminal") as $terminals
    | def same($terminal): (.agent.address != null and .agent.address == $terminal.terminal.address) or (.paneKey != null and .paneKey == $terminal.paneKey);
      # An agent that is not in the list, or that may have a terminal but has no name for it, can be in any.
      (any($lines[]; .notSeen.what == "agents") or any($agents // [] | .[]; .live and (.agent.address // .paneKey // "") == "")) as $unsure
    | {
        check: 1,
        startedAt: ($started | todate),
        endedAt: (now | floor | todate),
        repositories: (part("repositories"; "in") | if . == null then null else group_by(.in) | map(
          map(.worktree // empty) as $worktrees
          | def refs($kind): map(select(.kind == $kind));
            {
              path: .[0].in,
              known: any(.[]; .compared == true),
              remotes: map(.remote // empty),
              worktrees: $worktrees,
              branches: refs("branch") | map({name, commits, checkedOut: (.name as $name | any($worktrees[]; .branch == $name))}),
              tags: refs("tag") | map({name, commits}),
              looseCommits: refs("loose") | map({commit, commits, worktree: .name}),
              stashes: map(.stash // empty)
            }) end),
        # Cut only after the cleaning: half a token would not be known for one. Of a note the end stays, where
        # the error is.
        agents: ($agents | if . == null then null else map(.agent | .name |= if . == null then . else clean[:100] end) end),
        bots: (part("bots"; "bot") | if . == null then null else map(.bot) end),
        terminals: ($terminals | if . == null then null else map(. as $terminal
          | ([$agents // [] | .[] | select(same($terminal)) | .agent.tool] | first) as $tool
          | .terminal + {
              agent: (if .holdsAgent or $tool != null then true elif .terminal.orca != true or $unsure then null else false end),
              tool: $tool
            }
          # An idle agent is a program too, so this is told only where no agent is.
          | if .agent != false then .program = null else . end) end),
        desktop: (part("desktop"; "desktop") | if . == null then null else first.desktop end),
        template: (part("template"; "template") | if . == null then null else first.template | .notes |= map(.text |= clean[-2000:]) end),
        lastKeyAt: ([$terminals // [] | .[] | .terminal | select(.orca == true) | .lastReadAt] | max),
        notSeen: ([$lines[] | .notSeen // empty] | unique)
      }
    | walk(if type == "string" then clean else . end)'
}

main "$@"
exec true # and not `exit`, with which a login shell would still run the person's .bash_logout
