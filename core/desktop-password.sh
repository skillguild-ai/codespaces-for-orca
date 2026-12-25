# Tells the password of this Codespace's desktop, or an empty one when there is none. core/desktop.js sends it
# over a connection on standard input. The last line that it prints is one JSON object.
# shellcheck shell=bash
password=$(cat "$HOME/.local/state/orca-template/desktop/password" 2>/dev/null)
[[ $password =~ ^[A-Za-z0-9]{8}$ ]] || password=''
printf '\n{"password":"%s"}\n' "$password"
exec true # and not `exit`, with which a login shell would still run the person's .bash_logout
