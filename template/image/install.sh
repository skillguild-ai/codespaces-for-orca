#!/bin/bash
# The last step when the image is built, as root (devcontainer.json names this folder as a feature).
# It prepares what Orca must find from the first moment, because Orca can connect before any other script runs.
# DESKTOP and CHROME are the two options in devcontainer.json, true or false.
# The first argument is only for the tests: a folder that stands for /.
set -e
root=${1:-}
home=${_REMOTE_USER_HOME:?} # the person's home folder, which the devcontainer tool names
image=$root/usr/local/share/orca-template # what start.sh and desktop.sh look for
here=$(cd "$(dirname "$0")" && pwd)

# A rebuild makes the home folder new and leaves /workspaces alone. So the folders of Orca and of the agent
# tools are links to there. In ~/orca, Orca makes its workspaces and projects. start.sh makes the folders that
# the links point to. Only folders: a program that replaces a file whole would break a link to it.
keep() { # keep <link> <name of the folder>
  [ -e "$1" ] || [ -L "$1" ] || ln -s "$root/workspaces/.orca-home/$2" "$1"
}
for folder in .orca .orca-remote .claude .codex .copilot .gemini orca; do keep "$home/$folder" "$folder"; done

# Git's sign-in for other repositories. Here and not in the repository, where another branch could lack it.
install -d "$image"
install -m 755 "$here/git-sign-in.sh" "$image/git-sign-in.sh"

packages() { DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 install -y --no-install-recommends "$@"; }

# Ubuntu's own packages. Of novnc only the files: the package would bring an old Node into everybody's PATH.
desktop() {
  packages tigervnc-standalone-server tigervnc-tools xauth jwm xterm python3-websockify xprintidle
  (cd "$work" && apt-get -o Acquire::Retries=3 download novnc && dpkg -x novnc_*.deb novnc)
  cp "$here/jwmrc" "$image/jwmrc"
  cp -R "$work/novnc/usr/share/novnc" "$image/novnc" # the last: it says that the desktop is there
}

# From Google, which has no packages at Ubuntu. Its package adds Google's list, for the updates in start.sh.
# Chrome's own folder has its sign-ins in websites, so a rebuild leaves it alone too. Its cache lies elsewhere.
chrome() {
  curl -fsSL --proto '=https' --retry 3 --retry-max-time 300 --connect-timeout 30 --max-time 300 -o "$work/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
  packages "$work/chrome.deb"
  [ -d "$home/.config" ] || install -d -o "$_REMOTE_USER" "$home/.config"
  keep "$home/.config/google-chrome" google-chrome
  touch "$image/chrome"
}

# An option that fails must not fail the image: nobody could use that Codespace. start.sh tells it.
option() {
  local log=$work/$1.log
  # A shell of its own: in a function behind `if` or `||`, bash forgets `set -e`.
  set +e
  (set -e && "$1") >"$log" 2>&1
  local code=$?
  set -e
  cat "$log"
  [ "$code" -eq 0 ] && return
  mkdir -p "$image/failed"
  LC_ALL=C tr '\r' '\n' <"$log" | tail -n 20 |
    LC_ALL=C awk 'length > 1000 { $0 = "(a long line is left out here)" } { print }' >"$image/failed/$1"
}

if [ "$DESKTOP" = true ] || [ "$CHROME" = true ]; then
  work=$(mktemp -d)
  chmod 755 "$work" # apt reads there as a user of its own
  apt-get -o Acquire::Retries=3 update || true # when it fails, the installation says so
  if [ "$DESKTOP" = true ]; then option desktop; fi
  if [ "$CHROME" = true ]; then option chrome; fi
  if [ -e "$image/jwmrc" ] && [ ! -e "$image/chrome" ]; then sed -i.old '/google-chrome/d' "$image/jwmrc" && rm "$image/jwmrc.old"; fi
  rm -rf "$work" "$root"/var/lib/apt/lists/*
fi

# Orca ties its folder to this id, and takes a new, empty one when the id is another than before. With an
# empty file it stays with ~/.orca. A changed image could bring another id, so there is none.
# The package systemd writes one when it is installed or upgraded, also later and by anybody. So apt empties
# the file after each installation. Chrome and the desktop need no id.
mkdir -p "$root/etc/apt/apt.conf.d"
echo "DPkg::Post-Invoke { \": >$root/etc/machine-id\"; };" >"$root/etc/apt/apt.conf.d/90orca-machine-id"
: >"$root/etc/machine-id"
