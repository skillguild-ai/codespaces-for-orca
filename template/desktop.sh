#!/bin/bash
# Runs the small desktop: the screen (Xtigervnc), the window manager (jwm), and the way to it from a browser
# (websockify with noVNC), which listens on 127.0.0.1 only. What ends is started again.
#
#   desktop.sh <folder for its files> <folder of the image>    start.sh starts it
#
# The password is made here. It lies in the home folder, so a rebuild makes a new one, and only the plugin's
# panel shows it. In the folder for its files are
#   desktop.lock    held as long as this runs
#   desktop-input   its time is when the last key or mouse movement was: so the plugin knows whether somebody
#                   is there. An open tab alone moves nothing.
#   desktop.log     what the programs print
state=$1
image=${2:-${ORCA_TEMPLATE_IMAGE:-/usr/local/share/orca-template}}
own=$HOME/.local/state/orca-template/desktop
export DISPLAY=:1 XAUTHORITY=$own/xauthority

main() {
  local pause=5 screen='' since helper ended rest
  helper=('' '') # jwm and websockify
  exec 9>>"$state/desktop.lock"
  flock -w 3 9 || exit 0 # another one runs. The plugin's look can hold it for a moment
  mkdir -p "$own" && chmod 700 "$own"
  while :; do
    install -m 600 /dev/null "$state/desktop.log"
    if make_password && start_screen; then
      pause=5
      watch
    else
      note 'The desktop does not start.'
    fi
    end "${helper[@]}" "$screen"
    sleep "$pause" 9>&-
    pause=$((pause * 2 > 300 ? 300 : pause * 2))
  done
}

# Eight letters and digits: VNC looks at no more. The server's own form of it can be turned back, so both
# files are only for this user.
make_password() (
  umask 077 # in brackets: what the person starts in the desktop must not have it
  [[ $(cat "$own/password" 2>/dev/null) =~ ^[A-Za-z0-9]{8}$ ]] ||
    LC_ALL=C tr -dc A-Za-z0-9 </dev/urandom | head -c 8 >"$own/password"
  chmod 600 "$own/password"
  tigervncpasswd -f <"$own/password" >"$own/server-password" 2>>"$state/desktop.log"
)

# run <program...>: in the background. It ends with this script, also when this is killed, and does not hold the lock.
run() { setpriv --pdeathsig TERM "$@" </dev/null >>"$state/desktop.log" 2>&1 9>&- & }

start_screen() {
  local try seconds
  # The key with which programs reach the screen. By standard input: a command line can be seen by others.
  printf 'add :1 . %s\n' "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')" | xauth -q source - 2>>"$state/desktop.log"
  rm -f "$own/screen"
  # What a stop of the Codespace left behind can name a program that is another one now.
  pgrep -x 'Xtigervnc|Xvnc|Xvfb|Xorg' >/dev/null || rm -f /tmp/.X1-lock /tmp/.X11-unix/X1
  run Xtigervnc :1 -auth "$XAUTHORITY" -nolisten tcp -rfbport -1 -rfbunixpath "$own/screen" -rfbunixmode 0600 \
    -SecurityTypes VncAuth -PasswordFile "$own/server-password" -geometry 1440x900 -depth 24
  screen=$!
  for try in {1..60}; do
    if seconds=$(idle); then
      # When its time without input began. On a cold disk that is some seconds after its start.
      since=$(($(date +%s) - seconds))
      return
    fi
    kill -0 "$screen" 2>/dev/null || return 1
    sleep 0.5 9>&-
  done
  return 1
}

# How many seconds ago the last input was.
idle() {
  local ms
  exec 9>&- # this runs in $( ), and must not hold the lock while it waits
  ms=$(timeout -k 1 5 xprintidle 2>/dev/null) && [[ $ms =~ ^[0-9]+$ ]] && echo $((ms / 1000))
}

# Until the screen ends, or does not answer three times in a row.
watch() {
  local silent=0 seconds now last
  ended=(0 0) rest=(0 0)
  while kill -0 "$screen" 2>/dev/null; do
    keep 0 jwm -f "$image/jwmrc"
    keep 1 websockify --web "$image/novnc" --unix-target "$own/screen" 127.0.0.1:6080
    tell_ended
    now=$(date +%s) # before the question: its answer can take seconds
    if seconds=$(idle); then
      silent=0 last=$((now - seconds))
      # Without any input the time runs from the start of the screen, and a start is no input.
      [ "$last" -le $((since + 3)) ] || noted "$last"
    else
      silent=$((silent + 1))
      [ "$silent" -lt 3 ] || { echo 'The screen does not answer.' >>"$state/desktop.log" && return; }
    fi
    sleep 10 9>&-
  done
}

# keep <place in helper> <program...>: starts it when it does not run. From the third end in a row on the time
# between two tries grows, from one look to the 30 of 5 minutes. The screen stays: an agent's Chrome can be there.
keep() {
  local at=$1 times
  shift
  if alive "${helper[at]}"; then
    ended[at]=0
    return
  fi
  if [ -n "${helper[at]}" ]; then
    helper[at]=''
    times=$((ended[at] < 7 ? ended[at] + 1 : 7))
    ended[at]=$times
    rest[at]=$((times < 3 ? 0 : times < 7 ? (1 << (times - 2)) - 1 : 29))
  fi
  if [ "${rest[at]}" -gt 0 ]; then
    rest[at]=$((rest[at] - 1))
  else
    run "$@" && helper[at]=$!
  fi
}

# A note as long as one of them ended three times in a row and was not seen running since.
tell_ended() {
  local names=''
  [ "${ended[0]}" -lt 3 ] || names=jwm
  [ "${ended[1]}" -lt 3 ] || names+=${names:+ and }websockify
  if [ -n "$names" ]; then
    note "The desktop runs, but this ended several times in a row: $names. Without websockify no browser can show the desktop, and without jwm it has no menu."
  else
    rm -f "$state/notes/desktop"
  fi
}

alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }

# noted <time in seconds>. Only forward.
noted() {
  [ "$1" -le "$(date -r "$state/desktop-input" +%s 2>/dev/null || echo 0)" ] || touch -d "@$1" "$state/desktop-input"
}

end() {
  local pid
  for pid; do alive "$pid" && kill "$pid" 2>/dev/null; done
  sleep 1 9>&-
  for pid; do alive "$pid" && kill -KILL "$pid" 2>/dev/null; done
  wait
  helper=('' '') screen='' # their numbers can belong to others soon
}

note() { # note <what is wrong>
  mkdir -p "$state/notes"
  printf 'failed\n%s It is tried again.\n%s\n' "$1" "$(LC_ALL=C tr '\r' '\n' <"$state/desktop.log" | tail -n 20 |
    LC_ALL=C awk 'length > 1000 { $0 = "(a long line is left out here)" } { print }')" >"$state/notes/.desktop" && mv -f "$state/notes/.desktop" "$state/notes/desktop"
}

main
