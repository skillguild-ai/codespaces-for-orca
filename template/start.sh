#!/bin/bash
# Runs at each start of the Codespace (devcontainer.json).
#
#   start.sh home   only the folders that a rebuild leaves alone
#   start.sh        the folders and git's sign-in, then the keeper, the desktop and the setup, all in the background
#   start.sh setup  the setup itself: the agent tools, then your own commands, then Chrome
#   start.sh own    your own commands once more, by hand
#
# What runs or failed stands in a note, one file for each thing, in /workspaces/.orca-keeper/notes.
# The first line is "running" or "failed". A note goes away when the thing went well.
# What each step printed is in <tool>.log, chrome.log and own.log beside the notes, until the step went well.
# desktop.log has what the desktop's programs print, and keeper.log a line for each minute of the keeper.
unset CDPATH
here=$(cd "$(dirname "$0")" && pwd)
# This folder is .devcontainer/orca in /workspaces/<repository>, or in a linked worktree of it.
common=$(unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR; git -C "$here/../.." rev-parse --git-common-dir 2>/dev/null)
case $common in
  .git | */.git) workspaces=$(cd "$here/../.." && cd "$common/../.." && pwd) ;;
  *) workspaces=$(cd "$here/../../.." && pwd) ;;
esac
kept=$workspaces/.orca-home # beside the repository, never in it
state=$workspaces/.orca-keeper
image=${ORCA_TEMPLATE_IMAGE:-/usr/local/share/orca-template} # what image/install.sh made (another one only for the tests)

# note <what> <running|failed> <text>
note() {
  printf '%s\n%s\n' "$2" "$3" >"$state/notes/.$1" && mv -f "$state/notes/.$1" "$state/notes/$1"
}

done_with() { rm -f "$state/notes/$1"; }

# new_log <what>: an empty log that only you can read, because a program can print a secret.
new_log() { install -m 600 /dev/null "$state/$1.log"; }

# ended <what> <exit code>. Only whole lines go into the note: half a secret would not be known for one
# when the plugin takes the secrets out.
ended() {
  local log=$state/$1.log
  if [ "$2" -eq 0 ]; then
    done_with "$1"
    rm -f "$log"
  else
    note "$1" failed "exit code $2"$'\n'"$(LC_ALL=C tr '\r' '\n' <"$log" | tail -n 20 |
      LC_ALL=C awk 'length > 1000 { $0 = "(a long line is left out here)" } { print }')"
  fi
}

# The image has links in the home folder (image/install.sh). Here are the folders that they point to.
# Where something else than the link stands, nothing is moved: it is only told.
home() {
  local folder said='' left=''
  mkdir -p "$state/notes" && chmod 700 "$state" # first: the keeper needs no more than this
  for folder in "$kept" "$HOME/.local/bin"; do
    mkdir -p "$folder" 2>/dev/null || said+="${said:+$'\n'}The folder $folder cannot be made."
  done
  chmod 700 "$kept"
  for folder in .orca .orca-remote .claude .codex .copilot .gemini orca; do
    mkdir -p "$kept/$folder" 2>/dev/null && chmod 700 "$kept/$folder"
    [ -d "$kept/$folder" ] && [ "$HOME/$folder" -ef "$kept/$folder" ] || left+=" ~/$folder"
  done
  if [ -e "$image/chrome" ]; then
    mkdir -p "$kept/google-chrome" 2>/dev/null && chmod 700 "$kept/google-chrome"
    [ -d "$kept/google-chrome" ] && [ "$HOME/.config/google-chrome" -ef "$kept/google-chrome" ] || left+=' ~/.config/google-chrome'
    # Chrome does not open a folder that a computer of another name has locked, and a rebuild can change the
    # name. After a start of the Codespace nobody has it open.
    pgrep -u "$(id -u)" -x chrome >/dev/null || rm -f "$kept/google-chrome/Singleton"{Lock,Socket,Cookie}
  fi
  [ -z "$left" ] || said+=${said:+$'\n'}"A rebuild will not keep these, because they are no links to a folder in $kept:$left"
  if [ -z "$said" ]; then done_with home; else note home failed "$said"; fi
}

# Git's sign-in for the Codespace's GitHub host, in a file of its own that your settings include: first our
# helper, then GitHub's own from the settings of the system, then the ones that you set for all addresses.
# The empty entry clears git's list, in which GitHub's stands first. A sign-in of your own for that host
# or an empty entry that removes GitHub's helper takes precedence.
sign_in() (
  export LC_ALL=C
  local server host host_pattern
  local valid_host='^(github\.com|[a-z0-9]([a-z0-9-]*[a-z0-9])?\.ghe\.com)$'
  server=$(printf '%s' "${GITHUB_SERVER_URL:-https://github.com}" | tr '[:upper:]' '[:lower:]')
  [[ $server == https://* ]] || exit
  host=${server#https://}
  host=${host%/}
  [[ $host =~ $valid_host ]] || exit
  # Git matches the host without case, but its config queries preserve subsection case.
  host_pattern=$(awk -v host="$host" 'BEGIN {
    for (i = 1; i <= length(host); i++) {
      char = substr(host, i, 1)
      if (char ~ /[a-z]/) printf "[%s%s]", char, toupper(char)
      else if (char == ".") printf "\\."
      else printf "%s", char
    }
  }')
  key=credential.https://$host ours=$image/git-sign-in.sh list=$HOME/.local/state/orca-template/git-sign-in
  files=("${XDG_CONFIG_HOME:-$HOME/.config}/git/config" "$HOME/.gitconfig") # as git reads them
  [ -x "$ours" ] || exit
  exec 9>"$state/sign-in.lock"
  flock -n 9 || exit # another start does it

  # A line "<file><tab><name> <value>" for each of your settings with such a name, in git's order.
  settings() { (cd / && git config --show-scope --show-origin --get-regexp "$1") | sed -n $'s/^global\tfile://p'; }
  leave_out() {
    local file
    for file in "${files[@]}"; do
      [ ! -e "$file" ] || git config --file "$file" --fixed-value --unset-all include.path "$list"
    done
  }
  if settings "^credential\.([Hh][Tt][Tt][Pp][Ss]://)?([^/]*@)?$host_pattern(:443)?(/.*)?\.helper$" | grep -vF "$list"$'\t' ||
    settings '^credential\.helper$' | grep 'credential\.helper *$'; then
    leave_out
    rm -f "$list"
    exit
  fi >/dev/null

  mkdir -p "${list%/*}" && rm -f "$list.new"
  add() { git config --file "$list.new" --add "$key.$1" "$2"; }
  add useHttpPath true && # or git does not say which repository it is
    add helper '' && add helper "$ours" &&
    while IFS= read -r helper; do add helper "$helper" || exit; done < <(git config --system --get-all credential.helper) &&
    while IFS= read -r helper; do
      add helper "$(printf '%q theirs %q' "$ours" "${helper#*$'\t'credential.helper }")" || exit
    done < <(settings '^credential\.helper$') &&
    mv -f "$list.new" "$list" || exit

  # Our line comes after your helpers, or git asks those itself too, and gives them our token to keep. So it is
  # written at the end of the file: git would put it under the first [include] that is there.
  [[ $(settings "^credential\.(https://$host_pattern\.)?helper$" | tail -n 1) != "$list"$'\t'* ]] || exit
  leave_out
  file=${files[1]}
  [ -e "$file" ] || [ ! -e "${files[0]}" ] || file=${files[0]}
  [ -z "$(tail -c 1 "$file" 2>/dev/null)" ] || echo >>"$file"
  printf '[include]\n\tpath = %s\n' "$list" >>"$file"
)

# The container ends what still hangs on this command when it returns. `setsid -f` cuts that tie, and
# the wait for the keeper gives both the time for it.
background() {
  local try
  # Before the setup, which can write it, and only when none runs: that one's note would be lost.
  flock -n "$state/setup.lock" rm -f "$state/notes/desktop"
  setsid -f bash "$here/start.sh" setup </dev/null >/dev/null 2>&1
  setsid -f bash "$here/keeper.sh" "$state" </dev/null >/dev/null 2>&1
  [ ! -e "$image/novnc" ] || setsid -f bash "$here/desktop.sh" "$state" "$image" </dev/null >/dev/null 2>&1
  for try in {1..25}; do
    # The keeper holds this lock as long as it lives.
    flock -n "$state/keeper.lock" true || { done_with keeper && return; }
    sleep 0.2
  done
  note keeper failed 'The keeper did not start: the Codespace will stop while agents work and nobody is connected.'
}

setup() {
  local name names unknown='' tools=''
  exec 9>"$state/setup.lock"
  flock -n 9 || return # it runs already
  export PATH="$HOME/.local/bin:$PATH"
  for name in agent-tools claude codex antigravity copilot chrome; do done_with "$name"; done
  [ -r "$here/agent-tools" ] || note agent-tools failed "$here/agent-tools cannot be read, so no tool was looked after."
  names=$(sed 's/#.*//' "$here/agent-tools" | tr -s ' \t\r' '\n' | sort -u)
  for name in desktop chrome; do
    if [ -e "$image/failed/$name" ]; then
      note "$name" failed "It could not be installed when the image was built. A rebuild tries it again."$'\n'"$(<"$image/failed/$name")"
    fi
  done
  # 9>&- : what a tool leaves running must not hold the lock. In brackets where it is not in the background:
  # for a function alone, bash keeps a copy of 9.
  while read -r name; do
    case $name in
      claude | codex | antigravity | copilot) tool "$name" 9>&- & tools+=" $!" ;;
      ?*) unknown+=" $name" ;;
    esac
  done <<<"$names"
  [ -z "$unknown" ] || note agent-tools failed "Not a tool that this template knows:$unknown"
  # shellcheck disable=SC2086 # one word for each
  [ -z "$tools" ] || wait $tools
  [ -e "$ran" ] || (own) 9>&-
  # The last: apt lets only one at it, and your own commands may need it.
  if [ -e "$image/chrome" ]; then (chrome) 9>&-; fi
}

# Chrome does not update itself: its package leaves that to a daily job, and nothing here runs one.
chrome() {
  local list=/etc/apt/sources.list.d/google-chrome.sources
  note chrome running ''
  new_log chrome
  # `timeout` runs as root too: only root can kill what sudo started when it does not listen.
  {
    sudo -n timeout -k 10 5m apt-get update -o "Dir::Etc::sourcelist=$list" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0 &&
      sudo -n DEBIAN_FRONTEND=noninteractive timeout -k 10 15m apt-get install -y --only-upgrade google-chrome-stable
  } </dev/null >"$state/chrome.log" 2>&1
  ended chrome $?
}

# A tool that is not there comes from its maker's installer. One that is there updates itself with its
# own command: Orca starts some of them with their automatic updates switched off.
tool() {
  local name=$1 program=$HOME/.local/bin/$1 installer=$state/$1.install shell=bash url
  case $name in
    claude) url=https://claude.ai/install.sh ;;
    codex) url=https://chatgpt.com/codex/install.sh shell=sh ;;
    antigravity) url=https://antigravity.google/cli/install.sh program=$HOME/.local/bin/agy ;;
    copilot) url=https://gh.io/copilot-install ;;
  esac
  note "$name" running ''
  new_log "$name"
  (
    unset GITHUB_TOKEN GH_TOKEN # the makers' programs need none
    export CODEX_NON_INTERACTIVE=1
    works "$program" >/dev/null
    if [ $? -eq 1 ]; then install_tool; else timeout -k 10 15m "$program" update; fi && works "$program"
  ) </dev/null >"$state/$name.log" 2>&1
  ended "$name" $?
  rm -f "$installer"
}

# 0: it runs. 1: it is not there or broken. 2: no answer in time, so the machine is busy and nothing is wrong
# with the tool.
works() {
  timeout -k 10 60 "$1" --version >/dev/null 2>&1
  case $? in
    0) ;;
    124 | 137) echo "$1 did not answer in time" && return 2 ;;
    *) echo "$1 does not run" && return 1 ;;
  esac
}

# With the names of tool(). What stands there goes away only when there is something that runs instead.
install_tool() {
  local old=$program.old code
  # Fetched whole first: a part of an installer must not run.
  curl -fsSL --proto '=https' --retry 2 --max-time 60 "$url" >"$installer" || return
  [ -s "$installer" ] || { echo "$url gave nothing" && return 1; }
  mv -f "$program" "$old" 2>/dev/null
  timeout -k 10 15m "$shell" "$installer"
  code=$?
  works "$program" >/dev/null
  [ $? -ne 1 ] || mv -f "$old" "$program" 2>/dev/null
  rm -f "$old"
  return $code
}

ran=$HOME/.local/state/orca-template/own-commands-ran # in the home folder: gone after a rebuild
own() {
  note own running ''
  new_log own
  (cd "$here/../.." && bash -e "$here/own.sh") </dev/null >"$state/own.log" 2>&1
  ended own $?
  mkdir -p "${ran%/*}" && touch "$ran"
}

case ${1:-} in
  home) (umask 077 && home) ;;
  setup) setup ;;
  own)
    [ -d "$state/notes" ] || { echo "Nothing was run: $state/notes is not there. Run it in the folder of the repository in /workspaces. If you are there, run bash .devcontainer/orca/start.sh first, without a word: it makes that folder." >&2; exit 1; }
    own && { cat "$state/notes/own" 2>/dev/null || echo 'Your commands went well.'; }
    ;;
  *) (umask 077 && home); sign_in; background ;;
# A command that fails here would keep the later ones from running. On the line of esac: bash reads the next line
# from the file only when it gets there, and the file may have changed meanwhile.
esac; exit 0
