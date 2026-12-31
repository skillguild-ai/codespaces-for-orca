// The programs of the desktop, for the tests of the template: a temporary Codespace as in
// template-place.js, where these stand in front of the system's. Each writes its start and its words
// into `said/starts`, and `does(<name>, <sh>)` makes it do something else first.
//   Xtigervnc       makes the socket that it is told to make and stays. As the real one, it does not
//                   start beside another one for the same display. SLOW in its environment: it begins
//                   to count the idle time and to answer only once the test has said so (`serverAnswers`),
//                   from then on at once.
//   xprintidle      milliseconds since the last input that the test made with `inputAt`, or since the
//                   server started. Both go by the clock of the test once it is set (`clockAt`). As jwm,
//                   it needs a running server, its display and its -auth file, and waits while that one
//                   does not answer yet. `does('answer', <sh>)` runs when it knows its answer and has
//                   not told it.
//   websockify, jwm   stay
//   tigervncpasswd  -f: changes the first 8 bytes of its input so that they can be changed back
//   xauth           keeps what it is told in its file
//   dbus-*, su, runuser   only write down that they were called
//   setpriv, touch  only on macOS: it has no setpriv, and its touch does not know -d @<seconds>
// Nothing listens on a port and no real X server is touched.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeTemplatePlace, waitFor } from './template-place.js';

export const SERVER = 'Xtigervnc';
export const THREE = [SERVER, 'websockify', 'jwm'];
const MAC = process.platform !== 'linux';

const SERVER_PROGRAM = `const fs = require('node:fs'), net = require('node:net'), path = require('node:path');
const [state, began, clock, answer, ...args] = process.argv.slice(2);
const now = () => (fs.existsSync(clock) ? Number(fs.readFileSync(clock, 'utf8')) : Date.now());
const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const counts = (from) => {
  fs.writeFileSync(state + '.new', [process.pid, from, after('-auth')].join(' ') + '\\n');
  fs.renameSync(state + '.new', state);
};
const ready = () => {
  if (process.env.SLOW) {
    counts(0); // it is there and does not answer
    const waits = setInterval(() => {
      if (!fs.existsSync(answer)) return;
      clearInterval(waits);
      answers(now());
    }, 50);
    return;
  }
  answers(began);
};
const answers = (from) => {
  counts(from);
  if (after('-displayfd')) fs.writeSync(Number(after('-displayfd')), '1\\n');
};
if (process.env.STUBBORN) process.on('SIGTERM', () => {});
setInterval(() => {}, 60_000);
const socket = after('-rfbunixpath');
if (!socket) ready();
else {
  process.chdir(path.dirname(socket)); // the name of a socket must be short
  fs.rmSync(path.basename(socket), { force: true });
  net.createServer().listen(path.basename(socket), () => {
    fs.chmodSync(path.basename(socket), parseInt(after('-rfbunixmode') ?? '0600', 8));
    ready();
  });
}
`;

export async function makeDesktopPlace(t, options = {}) {
  const place = await makeTemplatePlace(t, options);
  const { at, program, write, doesFirst, NOW_MS: NOW } = place;
  const bin = (name) => at('bin', name);
  const said = (name) => `'${at('said', name)}'`;
  place.imageHas('novnc/vnc.html', '<title>noVNC</title>\n');
  place.imageHas('jwmrc', '<JWM></JWM>\n');

  // ---- Stand-ins

  write(at('said', 'server-program.cjs'), SERVER_PROGRAM);
  write(at('said', 'stays'), 'while :; do /bin/sleep 1; done\n');
  const STAYS = `exec bash ${said('stays')}`;
  const tells = (name) => `
line=$(printf '${name}\\t%s\\t' "$$")
for word; do line="$line$word$(printf '\\037')"; done
printf '%s\\n' "$line" >> ${said('starts')}`;
  // $server and $began are those of the server that runs, for what a test gives to `does` too.
  const CONNECTS = `
server='' began='' auth=''
[ ! -e ${said('server')} ] || read -r server began auth < ${said('server')}
while kill -0 "$server" 2>/dev/null && [ "$began" = 0 ]; do /bin/sleep 0.1; read -r server began auth < ${said('server')}; done
kill -0 "$server" 2>/dev/null || { echo 'cannot open the display: no server' >&2; exit 1; }
case $DISPLAY in :1 | :1.0 | unix:1) ;; *) echo "cannot open the display '$DISPLAY'" >&2; exit 1 ;; esac
[ "\${XAUTHORITY:-$HOME/.Xauthority}" = "$auth" ] || { echo 'the server does not know this XAUTHORITY' >&2; exit 1; }`;

  program(bin(SERVER), `began=$(${NOW})
${tells(SERVER)}
${doesFirst('server')}
other=''
[ ! -e ${said('server')} ] || read -r other rest < ${said('server')}
if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then echo '(EE) Server is already active for display 1' >&2; exit 1; fi
exec '${process.execPath}' ${said('server-program.cjs')} ${said('server')} "$began" ${said('clock')} ${said('server answers')} "$@"`);
  program(bin('websockify'), `${tells('websockify')}\ntrap 'echo "$$" >> ${said('exited')}' EXIT\n${doesFirst('websockify')}\necho "$$" >> ${said('ready')}\n${STAYS}`);
  program(bin('jwm'), `${tells('jwm')}\ntrap 'echo "$$" >> ${said('exited')}' EXIT\n${CONNECTS}\n${doesFirst('jwm')}\necho "$$" >> ${said('ready')}\n${STAYS}`);
  program(bin('xprintidle'), `echo asked >> ${said('asked')}
${tells('xprintidle')}
${CONNECTS}
${doesFirst('xprintidle')}
last=$began
[ ! -e ${said('input')} ] || last=$(cat ${said('input')})
[ "$last" -gt "$began" ] || last=$began
idle=$(($(${NOW}) - last))
[ "$idle" -ge 0 ] || idle=0
${doesFirst('answer')}
echo "$idle"
echo "$server" >> ${said('answered')}`);
  program(bin('tigervncpasswd'), `${tells('tigervncpasswd')}
[ "$*" = -f ] || { echo 'only -f is in this stand-in' >&2; exit 1; }
IFS= read -r password || [ -n "$password" ] || exit 1
[ \${#password} -ge 6 ] || { echo 'Password must be at least 6 characters' >&2; exit 1; }
printf %s "$password" | head -c 8 | LC_ALL=C tr '\\000-\\377' '\\200-\\377\\000-\\177'`);
  program(bin('xauth'), `umask 077
${tells('xauth')}
file=\${XAUTHORITY:-$HOME/.Xauthority} words=$* before=''
for word; do
  [ "$before" != -f ] || file=$word
  before=$word
done
case $words in
  *' -' | -) cat >> "$file" ;;
  *) echo "$words" >> "$file" ;;
esac`);
  for (const name of ['dbus-launch', 'dbus-daemon', 'dbus-run-session', 'dbus-uuidgen', 'su', 'runuser']) program(bin(name), `${tells(name)}\nexit 1`);
  if (MAC) {
    program(bin('setpriv'), `while :; do
  case $1 in
    --pdeathsig) shift 2 ;;
    --pdeathsig=*) shift ;;
    --) shift; break ;;
    -*) echo "setpriv: $1 is not in this stand-in" >&2; exit 1 ;;
    *) break ;;
  esac
done
exec "$@"`);
    write(bin('touch'), `#!/usr/bin/perl
# touch -d @<seconds> [-m] [-c] <file...>. Everything else is for the system's own.
my (@files, $time); my $create = 1; my @all = @ARGV;
while (@all) {
  my $word = shift @all;
  if ($word =~ /^(?:-[mc]*d|--date=?)(.*)$/) { $time = $1 eq '' ? shift @all : $1 }
  elsif ($word eq '-c') { $create = 0 } elsif ($word eq '-m' || $word eq '--') {} else { push @files, $word }
}
exec '/usr/bin/touch', @ARGV unless defined $time && $time =~ /^\\@(\\d+(?:\\.\\d+)?)$/;
my $at = $1;
for my $file (@files) {
  if (!-e $file) { next unless $create; open(my $new, '>>', $file) or die "touch: $file: $!\\n"; close $new }
  utime $at, $at, $file or die "touch: $file: $!\\n";
}
`, { mode: 0o755 });
  }

  // ---- What the test sees

  const starts = (name) => place.marks('starts').map((line) => line.split('\t')).filter(([each]) => each === name)
    .map(([, pid, words]) => ({ pid: Number(pid), args: words.split('\x1f').slice(0, -1) }));
  /** The pids of those of the three that run now. */
  const running = async () => {
    const alive = new Set((await place.processes()).map((each) => each.pid));
    return Object.fromEntries(THREE.map((name) => [name, starts(name).map((each) => each.pid).filter((pid) => alive.has(pid))]));
  };
  const runningByPid = async () => {
    const sleepParents = place.marks('sleep-parents');
    const started = Object.fromEntries(THREE.map((name) => [name, starts(name)]));
    const procs = new Map((await place.processes()).map((each) => [each.pid, each]));
    const now = Object.fromEntries(THREE.map((name) => [name, started[name].map((each) => each.pid).filter((pid) => procs.has(pid))]));
    return { now, procs, started, sleepParents };
  };
  const answers = (pid) => place.marks('answered').filter((each) => Number(each) === pid).length;
  const readyPids = () => new Set(place.marks('ready').map(Number));
  const exitedPids = () => new Set(place.marks('exited').map(Number));
  const serverNow = () => fs.readFileSync(at('said', 'server'), 'utf8').split(' ');
  const launchedDesktops = [];
  const desktopSleeps = (desktopPids, sleepParents = place.marks('sleep-parents')) => sleepParents
    .map((line) => line.split('\t'))
    .filter(([ppid, seconds]) => desktopPids.has(Number(ppid)) && Number(seconds) !== 10).length;
  const desktopLogTail = () => {
    const file = path.join(place.state, 'desktop.log');
    if (!fs.existsSync(file)) return '';
    return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-20).join('\n');
  };
  const diagnostics = (now) => {
    const parts = [
      `running: ${JSON.stringify(now)}`,
      `starts: ${JSON.stringify(Object.fromEntries([...THREE, 'xprintidle'].map((name) => [name, starts(name).length])))}`,
      `answers: ${place.marks('answered').length}`,
    ];
    const note = place.notes().desktop;
    if (note) parts.push(`notes/desktop (${note.state}): ${note.text.trim()}`);
    const log = desktopLogTail();
    if (log) parts.push(`desktop.log:\n${log}`);
    const exited = launchedDesktops.filter((each) => each.ended !== null);
    if (exited.length > 0) {
      const last = exited.at(-1).ended;
      parts.push(`desktop.sh exit code: ${last.code}${last.output.trim() ? `\ndesktop.sh output:\n${last.output.trim()}` : ''}`);
    }
    return parts.join('\n');
  };

  const input = path.join(place.state, 'desktop-input');
  return Object.assign(place, {
    starts, running, input,
    /** Starts desktop.sh, as start.sh does it. */
    desktop() {
      fs.mkdirSync(place.state, { recursive: true });
      const run = place.launch('bash', [place.script('desktop.sh'), place.state]);
      const entry = { pid: run.pid, ended: null };
      run.ended.then((result) => (entry.ended = result));
      launchedDesktops.push(entry);
      return run;
    },
    /**
     * Waits until exactly one of each of the three runs, none of them one of `before`, and the
     * server has told its idle time. Gives their pids by name. Fails with diagnostics when
     * desktop.sh exits or repeatedly completes failed startup attempts for the server or a helper.
     * Optional `onPoll` runs at the end of each completed poll pass that did not settle `up()`.
     */
    async up(before = [], { onPoll } = {}) {
      let now;
      const { procs: initialProcs, started: initialStarted, sleepParents: initialSleepParents } = await runningByPid();
      const desktopPids = new Set(launchedDesktops.map((each) => each.pid));
      const noteDesktopPids = (procs) => {
        for (const proc of procs.values()) {
          if (/desktop\.sh/.test(proc.command)) desktopPids.add(proc.pid);
        }
      };
      noteDesktopPids(initialProcs);
      const initialServerStarts = initialStarted[SERVER].length;
      const alreadyDeadServers = new Set(initialStarted[SERVER].map((each) => each.pid).filter((pid) => !initialProcs.has(pid)));
      const initialDesktopSleeps = desktopSleeps(desktopPids, initialSleepParents);
      const initialHelperStarts = { websockify: initialStarted.websockify.length, jwm: initialStarted.jwm.length };
      await waitFor(async () => {
        const { now: current, procs, started, sleepParents } = await runningByPid();
        now = current;
        noteDesktopPids(procs);
        const ready = readyPids();
        const exited = exitedPids();
        const helperUp = (name) => {
          const pid = now[name][0];
          if (pid === undefined || exited.has(pid)) return false;
          if (ready.has(pid)) return true;
          const cmd = procs.get(pid)?.command ?? '';
          return cmd !== '' && !cmd.startsWith('(') && !cmd.includes(bin(name));
        };
        const allUp = THREE.every((name) => now[name].length === 1 && !before.includes(now[name][0]))
          && answers(now[SERVER][0]) > 0
          && helperUp('websockify')
          && helperUp('jwm');
        if (allUp) return true;

        if (launchedDesktops.length > 0 && launchedDesktops.every((each) => each.ended !== null) && (await place.desktops()).length === 0) {
          const last = launchedDesktops.at(-1).ended;
          assert.fail(`desktop.sh exited before bringing up the desktop (code ${last.code})\n${diagnostics(now)}`);
        }
        const failedServersSinceUp = started[SERVER]
          .filter((each) => !before.includes(each.pid) && !alreadyDeadServers.has(each.pid) && !procs.has(each.pid) && answers(each.pid) === 0).length;
        if (failedServersSinceUp >= 2) {
          assert.fail(`desktop.sh failed to start ${SERVER} after ${failedServersSinceUp} completed attempts\n${diagnostics(now)}`);
        }
        if (now[SERVER].length === 0 && started[SERVER].length === initialServerStarts && desktopSleeps(desktopPids, sleepParents) >= initialDesktopSleeps + 2) {
          assert.fail(`desktop.sh failed before starting ${SERVER}\n${diagnostics(now)}`);
        }
        for (const name of ['websockify', 'jwm']) {
          const aliveSet = new Set(now[name]);
          const failedSinceUp = started[name].slice(initialHelperStarts[name])
            .filter((each) => !aliveSet.has(each.pid) && !ready.has(each.pid)).length;
          if (failedSinceUp >= 3) {
            assert.fail(`desktop.sh failed to keep ${name} running (${failedSinceUp} failed starts)\n${diagnostics(now)}`);
          }
        }
        onPoll?.();
        return false;
      }, () => `one of each of the three programs to run and to answer; these run: ${JSON.stringify(now)}`);
      return Object.fromEntries(THREE.map((name) => [name, now[name][0]]));
    },
    /** Waits until the server that runs now was asked so many times more and has answered. */
    async looks(count = 3) {
      const pid = Number(serverNow()[0]);
      const from = answers(pid);
      await waitFor(() => answers(pid) >= from + count, `${count} more answers of xprintidle`);
    },
    /** When the server that runs now was started, in milliseconds. */
    began: () => Number(serverNow()[1]),
    /** The clock of the test moves on to the moment when this server has run so long: only then an input differs from its start. */
    hasRun(seconds) {
      assert.notEqual(place.clockIs(), null, 'the clock of the test is set');
      return place.clockAt(Math.max(place.clockIs(), place.began() + seconds * 1000));
    },
    /** A server with SLOW begins to count and to answer now. */
    serverAnswers: () => place.letGo('server answers'),
    /** The last key or mouse movement was at this moment. */
    inputAt: (ms) => write(at('said', 'input'), `${Math.round(ms)}\n`),
    /** The time of change of desktop-input, or null. */
    seenInput: () => fs.statSync(input, { throwIfNoEntry: false })?.mtimeMs ?? null,
    /** Whether somebody else could take the lock of the desktop now. */
    async lockIsFree() {
      const { code, output } = await place.launch('flock', ['-n', path.join(place.state, 'desktop.lock'), 'true']).ended;
      assert.ok(code === 0 || code === 1, `flock: ${code} ${output}`);
      return code === 0;
    },
    async end(pid, signal = 'SIGKILL') {
      process.kill(pid, signal);
      await waitFor(async () => !(await place.processes()).some((each) => each.pid === pid), `the process ${pid} to be gone`);
    },
  });
}
