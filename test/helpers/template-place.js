// What the tests of the template share: a temporary Codespace. It has a folder of workspaces with
// one repository that holds a copy of template/, and a home folder of its own. The scripts are the
// real ones, run by a real bash. In front of the system's programs stand:
//   curl   the real curl, sent to servers of this test: one with the makers' install scripts, one
//          that takes the keeper's call. Nothing reaches a network.
//   sleep  as it is, but a minute is as short as the test wants it, and so is everything else above
//          2 seconds. `said/starts` has how long it should have been.
//   date   as it is, but once the test has set the clock (`clockAt`), "now" is that time.
//   flock  as it is, and it writes down each call that can wait for its lock (`lockWaits`). Written
//          in perl where the system has none (macOS).
//   setsid   written in perl so every detached session is tracked and ends with the test.
//   apt-get, dpkg, sudo   nothing is installed and nobody becomes root. The packages are made up.
//   pgrep  sees only what the test started with `runs`: this computer can have a real Chrome.
// The programs of the desktop are in desktop-place.js.
// Every process of the place is ended with the test, also those that left their parents.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { bothLists, SCRIPT as CHECK } from './check-place.js';
import { endsWithTheRun, note, noted, onStop } from './waiting.js';
import { atEnd, temporaryFolder } from './world.js';

const run = promisify(execFile);
const TEMPLATE = fileURLToPath(new URL('../../template', import.meta.url));
const SYSTEM = '/usr/bin:/bin:/usr/sbin:/sbin';
const onSystemIn = (name, dirs = SYSTEM) => dirs.split(':').map((folder) => path.join(folder, name)).find((file) => fs.existsSync(file));
export const onSystem = (name) => onSystemIn(name, SYSTEM);
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** The name in `agent-tools`, the program, and where the maker's installer is. */
export const TOOLS = {
  claude: { program: 'claude', address: 'https://claude.ai/install.sh' },
  codex: { program: 'codex', address: 'https://chatgpt.com/codex/install.sh' },
  antigravity: { program: 'agy', address: 'https://antigravity.google/cli/install.sh' },
  copilot: { program: 'copilot', address: 'https://gh.io/copilot-install' },
};
/** Where Google's package of Chrome is, and what is in the one of this test. */
export const CHROME_PACKAGE = 'https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb';
const CHROME_TEXT = 'the package google-chrome-stable';
/** The state folder of the template, in the folder of the workspaces. */
export const STATE = '.orca-keeper';
export const KEPT = ['.orca', '.orca-remote', '.claude', '.codex', '.copilot', '.gemini', 'orca'];
export const NOTIFY = '/Codespaces.Grpc.CodespaceHostService.v1.CodespaceHost/NotifyCodespaceOfClientActivity';

/** Waits for a condition, never for a fixed time, and with no deadline: see waiting.js. */
export async function waitFor(condition, what) {
  const done = note(what);
  try {
    for (;;) {
      const value = await condition();
      if (value) return value;
      await pause(50);
    }
  } finally {
    done();
  }
}

/**
 * All processes of this computer that are not dead: { pid, parent, group, command, marked, state, wchan }. `state` is
 * the letter of the system (S: it sleeps until something comes, such as the end of a child). `wchan`, only on Linux
 * and only where it can be read, names what it sleeps in, such as do_wait; elsewhere it is ''.
 */
async function everyProcess(mark) {
  if (process.platform !== 'linux') {
    const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,ppid=,pgid=,stat=,command='], { maxBuffer: 64 * 1024 ** 2 });
    return stdout.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter((found) => found && !found[4].startsWith('Z'))
      .map(([, pid, parent, group, stat, command]) => ({ pid: +pid, parent: +parent, group: +group, command, marked: command.includes(mark), state: stat[0], wchan: '' }));
  }
  const found = [];
  for (const pid of fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const read = (part) => fs.readFileSync(`/proc/${pid}/${part}`, 'utf8');
      const [state, parent, group] = read('stat').replace(/^.*\) /s, '').split(' ');
      if (state === 'Z') continue;
      const command = read('cmdline').replaceAll('\0', ' ');
      let marked = command.includes(mark);
      try {
        marked ||= read('environ').includes(mark);
      } catch {} // it belongs to somebody else
      let wchan = '';
      try {
        wchan = read('wchan').trim().replace(/^0$/, ''); // 0: the system does not say
      } catch {} // it cannot be read here
      found.push({ pid: +pid, parent: +parent, group: +group, command, marked, state, wchan });
    } catch {} // it ended meanwhile
  }
  return found;
}

/** Whether the process group of this number still has a member. */
function groupLives(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// A detached process group is ended by the stop work of the test that started it (`endsWithTheRun`), and also when
// that test is gone with no stop work at all, as after a SIGKILL: a guard apart from both groups reads a pipe whose
// other end only the test holds. When that pipe ends without "done", the guard kills the group. The scripts of the
// template cannot watch such a pipe themselves. A gate in front of the command lets it run only once the guard is
// there: until then the command waits for "go" on its fd 3, which also only the test holds, and ends if that pipe
// ends first. So nothing of the group runs unguarded. The command keeps the pid and the group of the gate (exec).
const GATE = fileURLToPath(new URL('./gate.pl', import.meta.url));
const PERL = '/usr/bin/perl';
const GUARD = 'read -r word; [ "$word" = done ] || kill -s KILL -- "-$1" 2>/dev/null; exit 0';
const GUARD_NAME = 'guard-of-group';
const PLACE_GUARD_NAME = 'guard-of-place';
// Watches a template place for a SIGKILL of its test process without invoking a shell: on EOF without "done",
// place-guard.js marks `stopped` and kills every tracked detached group and leftover process in two passes.
const PLACE_GUARD = fileURLToPath(new URL('./place-guard.js', import.meta.url));

/** The guards that watch a process group `target` or a template place `target` (`place.root`): their pids. */
export async function guardsOf(target) {
  const { stdout } = await run('/bin/ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 64 * 1024 ** 2 });
  const escaped = String(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const guard = new RegExp(`^\\s*(\\d+)\\s.*\\s(?:${GUARD_NAME}|${PLACE_GUARD_NAME}) ${escaped}$`);
  return stdout.split('\n').map((line) => guard.exec(line)).filter(Boolean).map(([, pid]) => Number(pid));
}

/**
 * Spawns `command` as a process group of its own that ends with the test (t), at a stop of the run, and when this
 * process is gone without any stop work. Gives { child, done }: `done` ends what is left of the group and takes all
 * three back, for when the group is over. `options` are those of spawn, `stdio` with three entries at most.
 */
function startOwned(t, command, args, { stdio = ['ignore', 'pipe', 'pipe'], ...options } = {}) {
  const child = spawn(PERL, [GATE, command, ...args], { ...options, detached: true, stdio: [...stdio, 'pipe'] });
  const gate = child.stdio[3];
  gate.on('error', () => {}); // the command can be gone already
  let guard = null;
  try {
    guard = spawn('/bin/sh', ['-c', GUARD, GUARD_NAME, String(child.pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { PATH: SYSTEM } });
  } catch {} // no guard: the gate ends the command below
  guard?.on('error', () => {}).unref();
  guard?.stdin.on('error', () => {}).unref();
  // Once the test has ended the group itself, the guard goes, so that it kills no number that another group has
  // taken since. atEnd runs its work last first: this comes after the kill at the end, and so it does at a stop.
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    guard?.stdin.end('done\n');
  };
  atEnd(t, release);
  const ends = endsWithTheRun(t, child.pid, atEnd);
  const disarm = onStop(release);
  // Only once the guard is there does the command run. Without one, it ends at the gate (exit 125).
  if (guard?.pid) gate.end('go\n');
  else gate.end();
  return {
    child,
    done: () => {
      ends();
      disarm();
      release();
    },
  };
}

/** These processes and all that they started. */
function withChildren(all, isFirst) {
  const pids = new Set(all.filter(isFirst).map((each) => each.pid));
  for (let before = -1; before !== pids.size; ) {
    before = pids.size;
    for (const each of all) if (pids.has(each.parent)) pids.add(each.pid);
  }
  return all.filter((each) => pids.has(each.pid));
}

export const FLOCK = `#!/usr/bin/perl
# flock [-s] [-n | -w <seconds>] <open descriptor> | <file> <command...>
use strict; use Fcntl ':flock';
$^F = 255; # what is opened here is handed on to the command
my ($wait, $kind) = (-1, LOCK_EX);
while (@ARGV && $ARGV[0] =~ /^-/) {
  my $option = shift;
  if ($option eq '-n') { $wait = 0 } elsif ($option eq '-w') { $wait = shift } elsif ($option eq '-s') { $kind = LOCK_SH } elsif ($option ne '-x') { die "flock: $option is not in this stand-in\\n" }
}
my $what = shift;
my $lock;
if (@ARGV) { open($lock, '>>', $what) or exit 66 } else { open($lock, '>&=', $what) or do { warn "flock: $what: bad file descriptor\\n"; exit 65 } }
if ($wait < 0) { flock($lock, $kind) or exit 65 }
else {
  my $end = time + $wait;
  until (flock($lock, $kind | LOCK_NB)) { exit 1 if time >= $end; select(undef, undef, undef, 0.05) }
}
exit 0 unless @ARGV;
exit(system(@ARGV) >> 8);
`;
const TIMEOUT = (ownerPid, stopped) => `#!/usr/bin/perl
# timeout [-f|--foreground] [-k|--kill-after <duration>] [-p|--preserve-status] [-s|--signal <sig>] [-v|--verbose] <duration> <command...>
use strict; use warnings;
use POSIX qw(setpgid WNOHANG ENOENT);
use Time::HiRes ();
my $MONO_CLOCK = eval { Time::HiRes::CLOCK_MONOTONIC() };
my $HAS_MONO = defined($MONO_CLOCK) && defined(eval { Time::HiRes::clock_gettime($MONO_CLOCK) });
sub now_s { return $HAS_MONO ? Time::HiRes::clock_gettime($MONO_CLOCK) : Time::HiRes::time() }
sub parse_duration {
  my ($raw) = @_;
  return undef unless defined $raw && $raw =~ /^([0-9]+(?:\\.[0-9]+)?)([smhd])?$/;
  my %mult = (s => 1, m => 60, h => 3600, d => 86400);
  return ($1 + 0) * $mult{$2 || 's'};
}
sub parse_signal {
  my ($raw) = @_;
  return undef unless defined $raw && length($raw);
  return int($raw) if $raw =~ /^\\d+$/;
  $raw =~ s/^SIG//i;
  return uc($raw);
}
my ($grace, $signal, $foreground, $preserve) = (undef, 'TERM', 0, 0);
while (@ARGV) {
  my $arg = $ARGV[0];
  last if $arg !~ /^-/ || $arg eq '-';
  shift @ARGV;
  last if $arg eq '--';
  if ($arg eq '-k' || $arg eq '--kill-after') { exit 125 unless @ARGV; $grace = parse_duration(shift @ARGV); exit 125 unless defined $grace }
  elsif ($arg =~ /^-k(.+)$/ || $arg =~ /^--kill-after=(.+)$/) { $grace = parse_duration($1); exit 125 unless defined $grace }
  elsif ($arg eq '-s' || $arg eq '--signal') { exit 125 unless @ARGV; $signal = parse_signal(shift @ARGV); exit 125 unless defined $signal }
  elsif ($arg =~ /^-s(.+)$/ || $arg =~ /^--signal=(.+)$/) { $signal = parse_signal($1); exit 125 unless defined $signal }
  elsif ($arg eq '-f' || $arg eq '--foreground') { $foreground = 1 }
  elsif ($arg eq '-p' || $arg eq '--preserve-status') { $preserve = 1 }
  elsif ($arg eq '-v' || $arg eq '--verbose') {}
  else { exit 125 }
}
exit 125 unless @ARGV >= 2;
my $duration = parse_duration(shift @ARGV);
exit 125 unless defined $duration;
my @cmd = @ARGV;
setpgid(0, 0) unless $foreground;
my ($alarms, $forwarded) = (0, undef);
$SIG{ALRM} = sub { $alarms++ };
$SIG{TERM} = sub { $forwarded = 'TERM' };
$SIG{INT}  = sub { $forwarded = 'INT' };
$SIG{HUP}  = sub { $forwarded = 'HUP' };
$SIG{CHLD} = sub {};
my $child = fork();
exit 125 unless defined $child;
if ($child == 0) {
  $SIG{$_} = 'DEFAULT' for qw(ALRM TERM INT HUP CHLD);
  exec { $cmd[0] } @cmd;
  exit($! == ENOENT ? 127 : 126);
}
my $deadline = $duration > 0 ? now_s() + $duration : undef;
my ($termed, $termed_at, $timed_out, $killed, $status) = (0, undef, 0, 0, 0);
while (1) {
  my $r = waitpid($child, WNOHANG);
  if ($r == $child) { $status = $?; last }
  if ($r == -1) { $status = 0; last }
  if (!kill(0, ${ownerPid}) || -e ${quoted(stopped)}) {
    kill('KILL', $child); waitpid($child, 0);
    kill('KILL', -$$) unless $foreground;
    exit 137;
  }
  if (defined $forwarded) {
    my $sig = $forwarded; $forwarded = undef;
    if ($foreground) { kill($sig, $child) }
    else { local $SIG{$sig} = 'IGNORE'; kill($sig, -$$) }
  }
  my $now = now_s();
  if (!$termed && ($alarms >= 1 || (defined $deadline && $now >= $deadline))) {
    $termed = 1; $timed_out = 1; $termed_at = $now;
    if ($foreground) { kill($signal, $child) }
    else { local $SIG{$signal} = 'IGNORE'; kill($signal, -$$) }
  } elsif ($termed && defined $grace && !$killed && ($alarms >= 2 || $now >= $termed_at + $grace)) {
    $killed = 1;
    kill('KILL', $child); waitpid($child, 0);
    kill('KILL', -$$) unless $foreground;
    exit 137;
  }
  select(undef, undef, undef, 0.01);
}
if ($timed_out && !$foreground) { local $SIG{$signal} = 'IGNORE'; kill($signal, -$$) }
exit 137 if $killed;
exit 124 if $timed_out && !$preserve;
exit(128 + ($status & 127)) if $status & 127;
exit($status >> 8);
`;
const SETSID = (said, pids, stopped) => `#!/usr/bin/perl
# setsid [-f] <command...>
use strict; use Fcntl qw(:DEFAULT); use POSIX ();
my $apart = @ARGV && $ARGV[0] =~ /^(-f|--fork)$/ ? shift : 0;
exit 0 if ! -d ${quoted(said)} || -e ${quoted(stopped)} || !kill(0, ${process.pid});
if ($apart || getpgrp == $$) { my $child = fork; defined $child or die; exit 0 if $child }
POSIX::setsid();
if (sysopen(my $out, ${quoted(pids)}, O_WRONLY | O_APPEND | O_CREAT, 0600)) {
  syswrite($out, "$$\\n");
  close $out;
}
exit 0 if ! -d ${quoted(said)} || -e ${quoted(stopped)} || !kill(0, ${process.pid});
exec @ARGV or exit 127;
`;

/**
 * `callPort`: where the keeper's call goes. Without it, a free port, and curl is sent there; with
 * it, curl is the system's own with nothing in between.
 */
export async function makeTemplatePlace(t, { callPort, systemPath = SYSTEM } = {}) {
  const sysTool = (name) => onSystemIn(name, systemPath) ?? onSystem(name);
  const root = fs.realpathSync(await temporaryFolder(t));
  const at = (...names) => path.join(root, ...names);
  const [work, bin, said, pids, stopped, leftFile, hangingFile] = [
    at('workspaces'), at('bin'), at('said'), at('said', 'pids'), at('said', 'stopped'), at('said', 'left'), at('said', 'hanging'),
  ];
  const repo = path.join(work, 'hello');
  const copy = path.join(repo, '.devcontainer/orca');
  const state = path.join(work, STATE);
  const imageFolder = at('usr/local/share/orca-template');
  for (const folder of [at('home'), at('tmp'), at('etc/apt/apt.conf.d'), at('as-root'), bin, said, copy]) fs.mkdirSync(folder, { recursive: true });
  // While there is no template yet, each test says which script it misses.
  if (fs.existsSync(TEMPLATE)) fs.cpSync(TEMPLATE, copy, { recursive: true });

  const env = {
    PATH: `${bin}:${systemPath}`,
    HOME: at('home'),
    TMPDIR: at('tmp'),
    // The person's settings of git are in HOME, because start.sh writes there.
    GIT_CONFIG_SYSTEM: at('etc/gitconfig'),
    ORCA_TEMPLATE_IMAGE: imageFolder,
    // Whatever would still go out ends here.
    http_proxy: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
  };

  /** A file that is whole at every moment, also when a script reads it just now. */
  const write = (file, text, { mode = 0o644, writtenAt } = {}) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const beside = at('tmp', `new-${path.basename(file)}`);
    fs.writeFileSync(beside, text, { mode });
    if (writtenAt !== undefined) fs.utimesSync(beside, writtenAt, writtenAt);
    fs.renameSync(beside, file);
    return file;
  };
  const program = (file, body) => write(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1) : []);

  // ---- Processes

  // What this file started, and what left its parent through the stand-ins for setsid and sudo.
  const started = new Set();
  const stoppedPids = new Set();
  const validPids = (file) => linesOf(file).filter((line) => /^[1-9]\d*$/.test(line)).map(Number).filter((pid) => pid > 1 && pid !== process.pid);
  const pidLives = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return error.code === 'EPERM';
    }
  };
  /** What a stand-in left running on purpose, and nobody waits for. */
  const leftRunning = () => linesOf(leftFile).map(Number);
  const trackedGroups = () => [...new Set([...started, ...validPids(pids)])];
  const trackedSingles = () => [...new Set([...validPids(leftFile), ...validPids(hangingFile)])].filter((pid) => !stoppedPids.has(pid));
  const killTracked = () => {
    for (const group of trackedGroups()) {
      for (const target of [-group, group]) {
        try {
          process.kill(target, 'SIGKILL');
        } catch {} // it is gone
      }
    }
    for (const pid of trackedSingles()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {} // it is gone
    }
  };
  const trackedLives = () => trackedGroups().some((group) => groupLives(group) || pidLives(group)) || trackedSingles().some(pidLives);
  const markStopped = () => {
    try {
      fs.writeFileSync(stopped, '');
    } catch {} // the folder can be gone
  };

  let placeGuard = null;
  try {
    placeGuard = spawn(process.execPath, [PLACE_GUARD, PLACE_GUARD_NAME, root], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { PATH: SYSTEM },
    });
  } catch {}
  placeGuard?.on('error', () => {}).unref();
  placeGuard?.stdin.on('error', () => {}).unref();
  let guardReleased = false;
  const releaseGuard = () => {
    if (guardReleased) return;
    guardReleased = true;
    placeGuard?.stdin.end('done\n');
  };
  // atEnd runs last-first: releaseGuard runs after endPlace (and before temporaryFolder removes root).
  atEnd(t, releaseGuard);

  const processes = async (listProcesses = everyProcess) => {
    const known = new Set([...started, ...validPids(pids), ...trackedSingles()]);
    return withChildren(
      await listProcesses(root),
      (each) => each.pid !== process.pid && each.pid !== placeGuard?.pid && (each.marked || known.has(each.pid) || known.has(each.group)),
    );
  };
  const isKeeper = (each) => /keeper\.sh/.test(each.command);
  const isDesktop = (each) => /desktop\.sh/.test(each.command);
  const withoutTheirOwn = (all) => all.filter((each) => !all.some((other) => other.pid === each.parent));
  /** The keepers, without what they started themselves. */
  const keepers = async () => withoutTheirOwn((await processes()).filter(isKeeper));
  /** The same for desktop.sh. */
  const desktops = async () => withoutTheirOwn((await processes()).filter(isDesktop));
  /** Waits until exactly one keeper is left, and gives it: one too many needs a moment to give up. */
  const oneKeeper = () =>
    waitFor(async () => {
      const all = await keepers();
      return all.length === 1 && all[0];
    }, 'exactly one keeper to run');
  /** As when the Codespace stops: every process is gone at once. */
  const stop = async ({ listProcesses = everyProcess } = {}) => {
    await waitFor(() => {
      killTracked();
      return !trackedLives();
    }, 'all tracked processes of the test to end');
    for (const pid of trackedSingles()) stoppedPids.add(pid);
    started.clear();
    if (fs.existsSync(pids)) fs.writeFileSync(pids, '');
    await waitFor(async () => {
      const left = await processes(listProcesses);
      for (const { pid } of left) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {} // it is gone
      }
      return left.length === 0;
    }, 'all processes of the test to end');
  };
  const disarmStop = onStop(() => {
    markStopped();
    killTracked();
    killTracked();
    releaseGuard();
  });
  atEnd(t, async () => {
    disarmStop();
    markStopped();
    await stop();
  });

  /**
   * Starts a program in a process group of its own. `ended` gives { code, output, ms }. From its start on, the group
   * is ended at once when the run is stopped, at the end of the test, and when this process is gone without any stop
   * work (startOwned), until nothing of it is left: a program that the test killed, or that ended, can leave members
   * behind, which stay its own. What leaves the group on purpose, as the keeper, the setup, the desktop and sudo's
   * child do through `setsid` and `sudo`, is tracked by the place and ended on stop, at the end of the test, and by
   * the place guard after a SIGKILL of this process.
   */
  const launch = (command, args, { stdin = 'ignore', env: more = {} } = {}) => {
    const startedAt = Date.now();
    const { child, done } = startOwned(t, command, args, { cwd: repo, env: { ...env, ...more }, stdio: [stdin, 'pipe', 'pipe'] });
    started.add(child.pid);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (output += text));
    child.stdin?.on('error', () => {}); // nobody has to read it
    const ended = once(child, 'close').then(([code]) => {
      if (!groupLives(child.pid)) {
        started.delete(child.pid);
        done(); // nothing of it is left, so its number is no longer ours
      }
      return { code, output, ms: Date.now() - startedAt };
    });
    return { pid: child.pid, stdin: child.stdin, ended };
  };

  // ---- Servers

  const listen = async (server, port) => {
    const open = new Set();
    server.on('connection', (socket) => open.add(socket.on('close', () => open.delete(socket)).on('error', () => {})));
    // A fixed port can still be in use by the same test in another checkout.
    await waitFor(() => new Promise((resolve, reject) => {
      const failed = (error) => (error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
      server.once('error', failed).listen(port, '127.0.0.1', () => resolve(server.off('error', failed)));
    }), `port ${port} to be free`);
    const close = () => new Promise((resolve) => {
      server.close(resolve);
      for (const socket of open) socket.destroy();
    });
    atEnd(t, close);
    return { port: server.address().port, close };
  };

  // What each maker's address gives: { status, body }, `cut` when the connection breaks after it, and
  // `leadsTo` when it leads on to an address with http://. There, everything answers with `plain`.
  const sites = {};
  const downloads = [];
  const makers = await listen(http.createServer((request, response) => {
    response.setHeader('content-type', 'text/plain; charset=utf-8');
    // The package is a good one here too, so that whoever takes it has it installed.
    if (request.url.startsWith('http://') && request.url.endsWith('.deb')) return response.end(CHROME_TEXT);
    if (request.url.startsWith('http://')) return response.end(`echo ran >> ${quoted(at('said', 'plain'))}\n${installer('claude')}`);
    const address = `https:/${request.url}`;
    const moved = address.startsWith('https://moved.example/') && address.replace('https://moved.example/', 'https://');
    downloads.push({ address, headers: request.headers });
    const tool = address === CHROME_PACKAGE ? 'chrome' : Object.keys(TOOLS).find((name) => TOOLS[name].address === (moved || address));
    if (!tool) return response.writeHead(404).end('there is nothing here\n');
    // The short address of GitHub leads to another one.
    if (tool === 'copilot' && !moved) return response.writeHead(302, { location: `/moved.example/${address.slice('https://'.length)}` }).end();
    const { status = 200, body, cut, leadsTo } = sites[tool];
    if (leadsTo) return response.writeHead(302, { location: leadsTo }).end();
    if (!cut) return response.writeHead(status).end(body);
    response.writeHead(status, { 'content-length': body.length + 1000 });
    response.write(body, () => response.destroy());
  }), 0);

  // The place that takes the keeper's call. `github` says what it answers.
  const github = { status: 200, grpcStatus: '0', where: 'trailer', silent: false };
  const calls = [];
  const host = http2.createServer();
  host.on('sessionError', () => {});
  host.on('stream', (stream, headers) => {
    const chunks = [];
    stream.on('error', () => {});
    stream.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      calls.push({ headers: { ...headers }, body: Buffer.concat(chunks) });
      const { status, grpcStatus, where, silent } = github;
      if (silent) return;
      const word = grpcStatus === null ? {} : { 'grpc-status': grpcStatus };
      const first = { ':status': status, 'content-type': 'application/grpc' };
      if (where === 'header') return stream.respond({ ...first, ...word }, { endStream: true });
      stream.respond(first, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers(word));
      stream.end(Buffer.alloc(5)); // an empty message
    });
  });
  const taker = await listen(host, callPort ?? 0);

  // ---- Stand-ins

  // A line of sh for a stand-in: what the test gave to `does` for this name runs here.
  const doesFirst = (name) => `[ ! -e ${quoted(said)}/do-${name} ] || . ${quoted(said)}/do-${name}`;
  if (callPort === undefined) {
    write(path.join(bin, 'curl'), `#!/bin/bash
words=() maker='' limited=''
for word; do
  case $word in
    http://127.0.0.1:16634/*) word=http://127.0.0.1:${taker.port}/\${word#http://127.0.0.1:16634/} ;;
    https://*) maker=1 word=http://127.0.0.1:${makers.port}/\${word#https://} ;;
    http://*) echo "$word" >> ${quoted(at('said', 'refused'))}; exit 7 ;;
    =https) limited=1 word==http,https ;; # the value of --proto or --proto-redir
  esac
  words+=("$word")
done
# The makers are asked directly. An address with http:// that one of them leads to is reached through
# this proxy, so only when the call is not limited to https.
if [ "$maker" ]; then
  export no_proxy=127.0.0.1
  [ "$limited" ] || export http_proxy=http://127.0.0.1:${makers.port}
fi
${doesFirst('curl')}
exec ${quoted(sysTool('curl'))} "\${words[@]}"
`, { mode: 0o755 });
  }
  // When nobody tests any more, a keeper or a desktop.sh that was left over ends here.
  const minute = write(at('said', 'minute'), '0.3\n');
  // With a file hold-sleep-<its words>, it waits at its entry until the test lets it go (holdSleeps).
  program(path.join(bin, 'sleep'), `
dead() { [ ! -d ${quoted(said)} ] || [ -e ${quoted(stopped)} ] || ! kill -0 ${process.pid} 2>/dev/null; }
if [ -e ${quoted(said)}/hold-sleep-"$*" ]; then
  echo "$$" >> ${quoted(said)}/held-sleep-"$*"
  while [ ! -e ${quoted(said)}/go-sleep-$$ ]; do
    if dead; then kill -9 "$PPID" 2>/dev/null; exit 1; fi
    ${quoted(sysTool('sleep'))} 0.1
  done
fi
[ "$*" != 60 ] || echo 60 >> ${quoted(at('said', 'sleeps'))}
case "$*" in *m) seconds=$((\${1%m} * 60)) ;; *) seconds=\${1%s} ;; esac
case $seconds in '' | *[!0-9]*) seconds=0 ;; esac
if [ $# = 1 ] && [ "$seconds" -gt 2 ]; then
  printf 'sleep\\t%s\\t%s\\037\\n' "$$" "$seconds" >> ${quoted(at('said', 'starts'))}
  printf '%s\\t%s\\n' "$PPID" "$seconds" >> ${quoted(at('said', 'sleep-parents'))}
  if dead; then kill -9 "$PPID" 2>/dev/null; exit 1; fi
  exec ${quoted(sysTool('sleep'))} "$(cat ${quoted(minute)})"
fi
if dead; then kill -9 "$PPID" 2>/dev/null; exit 1; fi
exec ${quoted(sysTool('sleep'))} "$@"`);
  // Each call that does not give up at once can wait for another one: its process group and its words.
  const flock = onSystemIn('flock', systemPath) ?? write(at('said', 'flock.pl'), FLOCK, { mode: 0o755 });
  program(path.join(bin, 'flock'), `case " $* " in *' -n '* | *' --nonblock '*) ;; *) printf '%s\\t%s\\n' "$(ps -o pgid= -p $$ | tr -d ' ')" "$*" >> ${quoted(at('said', 'lock-waits'))} ;; esac
exec ${quoted(flock)} "$@"`);
  if (!onSystemIn('timeout', systemPath)) write(path.join(bin, 'timeout'), TIMEOUT(process.pid, stopped), { mode: 0o755 });
  write(path.join(bin, 'setsid'), SETSID(said, pids, stopped), { mode: 0o755 });
  // Once the test has set the clock, `date` tells its time, in whole seconds as the real one. What asks for the time of
  // a file or of a given moment goes to the real one.
  const clock = at('said', 'clock');
  program(path.join(bin, 'date'), `if [ -e ${quoted(clock)} ]; then
  case " $* " in *' -r'* | *' --reference'* | *' -d'* | *' --date'* | *' -f'* | *' --file'*) ;; *)
    seconds=$(($(cat ${quoted(clock)}) / 1000))
    exec ${onSystem('date')} ${process.platform === 'linux' ? '-d "@$seconds"' : '-r "$seconds"'} "$@" ;;
  esac
fi
exec ${onSystem('date')} "$@"`);

  // ---- Packages, root, and the names of programs

  // As apt-get: without the lists that "update" brings, no package is found, and a file needs a slash
  // in its name. What is installed at the build writes a machine-id, as the package systemd does. An
  // update of one source alone removes the lists of all others, unless it is told not to.
  const lists = quoted(at('var/lib/apt/lists/all'));
  write(path.join(bin, 'apt-get'), `#!/bin/bash
line="$*" command='' names=()
while [ $# -gt 0 ]; do
  case $1 in
    -o | -c | -t | --option | --config-file | --target-release) shift ;;
    -*) ;;
    *) if [ "$command" ]; then names+=("$1"); else command=$1; fi ;;
  esac
  shift
done
case "$command \${names[*]}" in
  install*.deb*) what=chrome ;;
  install*tigervnc*) what=desktop ;;
  *google-chrome-stable*) what=newer-chrome ;;
  "download novnc"*) what=novnc ;;
  *) what=$command ;;
esac
echo "$what: $line" >> ${quoted(at('said', 'apt-get'))}
if [ -z "$BY_SUDO" ] && [ "$command" = install ]; then echo fedcba9876543210fedcba9876543210 > ${quoted(at('etc/machine-id'))}; fi
${doesFirst('$what')}
if [ "$BY_SUDO" ]; then
  case $(echo "$line" | tr A-Z a-z) in # to apt, both are the same
    *list-cleanup=0* | *list-cleanup=false* | *--no-list-cleanup*) ;;
    *sourceparts*) [ "$what" != update ] || rm -f ${quoted(at('var/lib/apt/lists'))}/* ;;
  esac
  exit 0
fi
if [ "$command" = update ]; then mkdir -p ${quoted(at('var/lib/apt/lists'))} && : > ${lists}; exit; fi
[ -e ${lists} ] || { echo "E: Unable to locate package \${names[0]}" >&2; exit 100; }
if [ "$what" = novnc ]; then echo 'the package novnc' > novnc_1%3a1.3.0-2_all.deb; exit; fi
for name in "\${names[@]}"; do
  case $name in
    */*.deb) [ "$(cat "$name")" = ${quoted(CHROME_TEXT)} ] || { echo "E: $name is no package" >&2; exit 100; } ;;
    *.deb) echo "E: Unable to locate package $name" >&2; exit 100 ;;
  esac
done
echo "all of it is installed"
`, { mode: 0o755 });
  // The folders and names are those in Ubuntu's package novnc 1:1.3.0-2.
  const unpack = write(path.join(bin, 'dpkg'), `#!/bin/bash
echo "$*" >> ${quoted(at('said', 'dpkg'))}
case $1 in
  --print-architecture) echo amd64; exit ;;
  -x | --extract) ;;
  *) echo "dpkg: $1 is not in this stand-in" >&2; exit 2 ;;
esac
[ "$(cat "$2")" = 'the package novnc' ] || { echo "dpkg-deb: error: '$2' is not a Debian format archive" >&2; exit 2; }
files=$3/usr/share/novnc
mkdir -p "$files/app" "$files/core" "$files/utils" "$3/usr/share/doc/novnc"
echo '<title>noVNC</title>' > "$files/vnc.html"
cp "$files/vnc.html" "$files/vnc_lite.html"
ln -sf vnc.html "$files/vnc_auto.html"
echo '// ui' > "$files/app/ui.js"
echo '// rfb' > "$files/core/rfb.js"
echo '# proxy' > "$files/utils/novnc_proxy"
${doesFirst('dpkg')}
`, { mode: 0o755 });
  fs.symlinkSync(unpack, path.join(bin, 'dpkg-deb'));
  // Nobody but root can kill what runs as root: it has a process group of its own here, gets a TERM from
  // sudo as the real one hands it on, and lives on when sudo is killed.
  write(path.join(bin, 'sudo'), `#!/bin/bash
echo "$*" >> ${quoted(at('said', 'sudo'))}
while :; do
  case $1 in -u | -g) shift 2 ;; -*) shift ;; *) break ;; esac
done
set -m
BY_SUDO=1 bash -c '
  echo "$$" >> "$1"
  [ -d "$2" ] && [ ! -e "$3" ] && kill -0 "$4" 2>/dev/null || exit 0
  shift 4
  exec env "$@"
' _ ${quoted(pids)} ${quoted(said)} ${quoted(stopped)} ${process.pid} "$@" &
child=$!
trap 'kill -TERM -- "-$child" 2>/dev/null' TERM
while :; do
  wait "$child"
  code=$?
  kill -0 "$child" 2>/dev/null || exit $code
done
`, { mode: 0o755 });
  // Only root gives a file to somebody else. These two stand in front only while the image is built.
  const owners = quoted(at('said', 'owners'));
  program(at('as-root/chown'), `echo "chown $*" >> ${owners}`);
  write(at('as-root/install'), `#!/bin/bash
echo "install $*" >> ${owners}
words=()
while [ $# -gt 0 ]; do
  case $1 in -o | -g | --owner | --group) shift ;; -o* | -g* | --owner=* | --group=*) ;; *) words+=("$1") ;; esac
  shift
done
exec ${onSystem('install')} "\${words[@]}"
`, { mode: 0o755 });

  // Each line of `named` is a pid, a name and a command. On Linux the real pgrep looks: a program is
  // called there by the name of its file. macOS takes the name behind a link, so this looks itself.
  const named = write(at('said', 'named'), '');
  write(path.join(bin, 'pgrep'), process.platform === 'linux' ? `#!/bin/bash
code=1
while read -r pid rest; do
  if grep -q "^$pid " ${quoted(named)}; then echo "$pid\${rest:+ $rest}"; code=0; fi
done < <(${onSystem('pgrep')} "$@")
exit $code
` : `#!/bin/bash
exact='' full=''
while [ $# -gt 1 ]; do
  case $1 in
    -[uUPgGt]) shift ;;
    -[a-z]*)
      case $1 in *x*) exact=1 ;; esac
      case $1 in *f*) full=1 ;; esac ;;
  esac
  shift
done
code=1
while read -r pid name command; do
  kill -0 "$pid" 2>/dev/null || continue
  [ -z "$full" ] || name=$command
  if [ "$exact" ]; then [[ $name =~ ^($1)$ ]] || continue; else [[ $name =~ $1 ]] || continue; fi
  echo "$pid"
  code=0
done < ${quoted(named)}
exit $code
`, { mode: 0o755 });

  atEnd(t, () => assert.deepEqual(linesOf(at('said', 'refused')), [], 'no other address and no other command of Orca was used'));

  // ---- The agent tools

  const did = at('said', 'did');
  /**
   * The text of an agent tool. `update` is what its command `update` does; by default a newer version
   * takes its place. `works` can also be what runs before it answers to --version.
   */
  const toolText = (name, { version = '1.0.0', update, works = true } = {}) => {
    const newer = at('said', `newer-${name}`);
    if (version !== '2.0.0') write(newer, toolText(name, { version: '2.0.0' }), { mode: 0o755 });
    return `#!/bin/sh
echo "${name} $*" >> ${quoted(did)}
case "$1" in
  --version)
    ${works === true ? '' : works || 'echo "it is broken" >&2; exit 1'}
    echo "${name} ${version}" ;;
  update)
    env > ${quoted(at('said', `${name}-update.env`))}
    cat > ${quoted(at('said', `${name}-update.input`))}
    ${update ?? `cp ${quoted(newer)} "$0.new" && mv "$0.new" "$0"`} ;;
esac
`;
  };
  /** An install script as a maker has it. `first` runs before anything is installed, `last` after it. */
  const installer = (tool, { first = '', last = '', ...how } = {}) => {
    const { program: name } = TOOLS[tool];
    const text = write(at('said', `program-${tool}`), toolText(name, how), { mode: 0o755 });
    return `#!/bin/sh
echo "${tool} install" >> ${quoted(did)}
env > ${quoted(at('said', `${tool}-install.env`))}
${first}
to="$HOME/.local/bin/${name}"
${tool === 'antigravity' ? 'if [ -e "$to" ]; then echo "agy is there already"; exit 0; fi' : ''}
mkdir -p "$HOME/.local/bin"
cp ${quoted(text)} "$to.new" && mv -f "$to.new" "$to"
cat > ${quoted(at('said', `${tool}-install.input`))}
${last}
`;
  };
  for (const tool of Object.keys(TOOLS)) sites[tool] = { body: installer(tool) };
  sites.chrome = { body: CHROME_TEXT };

  let texts = 0;
  const place = {
    root, at, work, repo, copy, state, env, write, program, processes, keepers, desktops, oneKeeper, stop, launch, sites, installer,
    downloads, imageFolder, doesFirst, github, calls, closeGitHub: taker.close,
    get home() {
      return env.HOME;
    },
    /**
     * From now on "now" is this moment, in milliseconds since 1970, for `date` and for the stand-ins of the desktop
     * (desktop-place.js), until the test sets another. Before that, they tell the computer's time. Gives the moment.
     */
    clockAt: (ms) => {
      write(clock, `${Math.floor(ms)}\n`);
      return Math.floor(ms);
    },
    /** The moment of the clock that the test set, or null. */
    clockIs: () => (fs.existsSync(clock) ? Number(fs.readFileSync(clock, 'utf8')) : null),
    /** For a stand-in: sh that moves the clock that the test set on by these milliseconds. */
    movesClock: (ms) => `echo "$(($(cat ${quoted(clock)}) + ${Math.floor(ms)}))" > ${quoted(`${clock}.new`)} && mv -f ${quoted(`${clock}.new`)} ${quoted(clock)}`,
    /** sh that prints "now" in milliseconds: the clock that the test set, or the computer's. */
    NOW_MS: `if [ -e ${quoted(clock)} ]; then cat ${quoted(clock)}; else ${process.platform === 'linux' ? `${onSystem('date')} +%s%3N` : `perl -MTime::HiRes=time -e 'printf "%d", time * 1000'`}; fi`,
    /** The calls of flock that can wait for their lock, in their order: { group, words }. `group` is the process group. */
    lockWaits: () => linesOf(at('said', 'lock-waits')).map((line) => line.split('\t')).map(([group, words]) => ({ group: Number(group), words })),
    /** The real sleep, for a stand-in that waits or never answers. */
    SLEEP: onSystem('sleep'),
    /** For a stand-in that waits until the test lets it go on. */
    waitsFor: (name) => `while [ ! -e ${quoted(at('said', name))} ]; do [ -d ${quoted(said)} ] && [ ! -e ${quoted(stopped)} ] && kill -0 ${process.pid} 2>/dev/null || exit 1; ${onSystem('sleep')} 0.1; done`,
    letGo: (name) => write(at('said', name), ''),
    /**
     * From now on each `sleep <words>` waits at its entry, before it does anything, until the test lets it go.
     * `held()` gives the pids of those that came there, in their order. `letGo()` lets them go, and holds no more.
     */
    holdSleeps(words) {
      const hold = at('said', `hold-sleep-${words}`);
      const held = () => linesOf(at('said', `held-sleep-${words}`)).map(Number);
      write(hold, '');
      return {
        held,
        letGo() {
          fs.rmSync(hold, { force: true });
          for (const pid of held()) write(at('said', `go-sleep-${pid}`), '');
        },
      };
    },
    /**
     * A trace for the shells of a run: bash writes each command, as it names it, just before it runs it. `env` goes into
     * the environment of the run (BASH_ENV, which every bash reads first), `commands()` gives the lines so far.
     */
    traced() {
      texts += 1;
      const file = at('said', `trace-${texts}`);
      const first = write(at('said', `trace-${texts}.sh`), `codespaces_for_orca_trace=${quoted(file)}
set -o functrace
trap 'printf "%s\\n" "$BASH_COMMAND" >> "$codespaces_for_orca_trace" 2>/dev/null || :' DEBUG
`);
      return { env: { BASH_ENV: first }, commands: () => linesOf(file) };
    },
    /**
     * For a stand-in that never ends. The time of the command `timeout` that it runs under is over at
     * once: SIGALRM tells that to `timeout`, which then does all the rest as it does it later. With
     * no such command it hangs. `stubborn` does not listen to the first signal, so it must be killed.
     * The command with its limit is kept in `marks('limits')`.
     */
    timeIsUp: ({ stubborn = false } = {}) => `
${stubborn ? "trap '' TERM" : ''}
above=$$ limit=''
while [ "$above" -gt 1 ]; do
  if [ -r /proc/$$/stat ]; then
    words=$(tr '\\0' ' ' < "/proc/$above/cmdline"); next=$(sed 's/.*) //' "/proc/$above/stat" | cut -d ' ' -f 2)
  else
    words=$(ps -o args= -p "$above"); next=$(($(ps -o ppid= -p "$above")))
  fi
  first=\${words%% *}
  rest=\${words#"\$first"}
  rest=\${rest#"\${rest%%[! ]*}"}
  second=\${rest%% *}
  case \$first in timeout | */timeout) limit=\$words; break ;; esac
  case \$second in */timeout) limit=\$rest; break ;; esac
  above=$next
done
echo "$limit" >> ${quoted(at('said', 'limits'))}
while :; do
  [ -z "$limit" ] || kill -ALRM "$above"
  ${onSystem('sleep')} 1
done`,
    /**
     * For the stand-in of curl: the server takes the call and then sends nothing more. The time is over
     * at once when curl was given one for the whole call or for a standstill. A limit for the
     * connection alone does not end it.
     */
    standsStill() {
      return `case " $* " in *' --max-time '* | *' -m '* | *' --speed-time '* | *' -y '*) echo 'curl: (28) Operation timed out' >&2; exit 28 ;; esac
${place.timeIsUp()}`;
    },
    /** For a stand-in that leaves a program running in the background, tied to nothing but what it inherits. */
    LEAVES: `${onSystem('sleep')} 600 </dev/null >/dev/null 2>&1 & echo $! >> ${quoted(at('said', 'left'))}`,
    leftRunning,
    /**
     * Spawns a process group outside `launch`, with spawn's options: it ends at once when the run is stopped, when the
     * test ends, and when this process is gone without any stop work. Gives { child, done }; call `done` once the
     * group is over, which ends what is left of it and takes all that back.
     */
    startOwned: (command, args, options) => startOwned(t, command, args, options),
    /** For a stand-in that prints this text. */
    prints(text) {
      const file = at('said', `text-${(texts += 1)}`);
      write(file, text);
      return `cat ${quoted(file)}`;
    },
    mark: (name) => quoted(at('said', name)),
    marks: (name) => linesOf(at('said', name)),
    saidBy: (name) => fs.readFileSync(at('said', name), 'utf8'),

    script(name) {
      const file = path.join(copy, name);
      assert.ok(fs.existsSync(file), `template/${name} is there`);
      return file;
    },
    /**
     * Runs a command to its end. It must not wait for what goes on in the background, such as the keeper, which
     * runs until the test ends it: one that waits for it never ends, and the guard of the run names it (waiting.js).
     */
    async ends(command, args, { stdin, ...options } = {}) {
      const child = launch(command, args, { ...options, stdin: stdin === undefined ? 'ignore' : 'pipe' });
      if (stdin !== undefined) child.stdin.write(stdin); // and it stays open
      const ended = await noted(child.ended, `the end of "${args.join(' ')}" and of its output, which must not wait for what goes on in the background`);
      child.stdin?.destroy();
      assert.equal(ended.code, 0, `"${args.join(' ')}" ends with exit code 0: ${ended.output}`);
      return { ...ended, pid: child.pid };
    },
    /**
     * As when the image is built: the links in the home folder. The argument is this test's own
     * folder. Without it the script would empty the /etc/machine-id of this computer.
     */
    async image({ desktop, chrome } = {}) {
      fs.writeFileSync(at('etc/machine-id'), '0123456789abcdef0123456789abcdef\n');
      await place.ends('bash', [place.script('image/install.sh'), root], {
        env: {
          ORCA_TEMPLATE_IMAGE: undefined, // the first argument says already where everything goes
          PATH: `${at('as-root')}:${env.PATH}`,
          _REMOTE_USER: 'octo',
          _REMOTE_USER_HOME: env.HOME,
          // As the devcontainer tool gives the options of a feature.
          ...(desktop !== undefined && { DESKTOP: String(desktop) }),
          ...(chrome !== undefined && { CHROME: String(chrome) }),
        },
      });
    },
    /** Puts a file into the folder of the image, as install.sh leaves it there. */
    imageHas: (name, text = '') => write(path.join(imageFolder, name), text),
    /** What apt-get was asked: [{ what, line }]. `what` is update, desktop, novnc, chrome or newer-chrome. */
    apt: () => linesOf(at('said', 'apt-get')).map((each) => /^(\S+): (.*)$/.exec(each)).map(([, what, line]) => ({ what, line })),
    /** From now on this stand-in runs these lines of sh first. With null it is as before. */
    does: (name, sh) => (sh === null ? fs.rmSync(at('said', `do-${name}`)) : write(at('said', `do-${name}`), `${sh}\n`)),
    /** Starts a program of this name, for `pgrep`. Gives its pid. */
    async runs(name, ...args) {
      const file = at('programs', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(onSystem('bash'), file);
      const { pid } = launch(file, [write(at('said', 'stays'), `while :; do ${onSystem('sleep')} 1; done\n`), ...args]);
      fs.appendFileSync(named, `${pid} ${name} ${[file, ...args].join(' ')}\n`);
      if (process.platform === 'linux') await waitFor(() => fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim() === name.slice(0, 15), `${name} to run`);
      return pid;
    },
    makeHome: () => place.ends('bash', [place.script('start.sh'), 'home']),
    start: (options) => place.ends('bash', [place.script('start.sh')], options),
    /** Waits until nothing runs but the keeper, the desktop and what was left running on purpose: the setup is over. */
    settled: () => {
      let left = [];
      return waitFor(async () => {
        const all = await processes();
        const kept = new Set(withChildren(all, (each) => isKeeper(each) || isDesktop(each)).map((each) => each.pid));
        left = all.filter((each) => !kept.has(each.pid) && !leftRunning().includes(each.pid));
        return left.length === 0;
      }, () => `the setup to end; these still run: ${JSON.stringify(left)}`);
    },
    async startAndSettle(options) {
      await place.start(options);
      await place.settled();
    },
    /** As a rebuild: image, container and home folder are new. The workspaces stay. */
    async rebuild(options) {
      await stop();
      env.HOME = fs.mkdtempSync(at('home-'));
      for (const folder of [imageFolder, at('var')]) fs.rmSync(folder, { recursive: true, force: true });
      await place.image(options);
    },

    choose: (...lines) => write(place.script('agent-tools'), lines.map((line) => `${line}\n`).join('')),
    own: (...lines) => write(place.script('own.sh'), lines.map((line) => `${line}\n`).join('')),
    /** Puts a tool into the home folder, as if it had been installed before. With `link`, as a link to it. */
    has(name, { link = false, ...how } = {}) {
      const file = path.join(env.HOME, '.local/bin', name);
      if (!link) return write(file, toolText(name, how), { mode: 0o755 });
      const real = write(path.join(env.HOME, '.local/share', name, 'the-old-one'), toolText(name, how), { mode: 0o755 });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.symlinkSync(real, file);
      return file;
    },
    /** What it answers to --version, or null. */
    async version(name) {
      const file = path.join(env.HOME, '.local/bin', name);
      return fs.existsSync(file) ? (await run(file, ['--version'], { env })).stdout.trim() : null;
    },
    /** What the installers and tools were asked, without the question for the version. */
    did: () => linesOf(did).filter((line) => !line.endsWith('--version')).sort(),
    /** All notes: { <what>: { state, text } }. */
    notes() {
      const folder = path.join(state, 'notes');
      const notes = {};
      for (const what of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
        try {
          const [first, ...rest] = fs.readFileSync(path.join(folder, what), 'utf8').split('\n');
          notes[what] = { state: first, text: rest.join('\n') };
        } catch (error) {
          if (error.code !== 'ENOENT') throw error; // it went away just now
        }
      }
      return notes;
    },
    states: () => Object.fromEntries(Object.entries(place.notes()).map(([what, note]) => [what, note.state])),
    async gitStatus() {
      return (await run('git', ['-C', repo, 'status', '--porcelain', '--ignored', '--untracked-files=all'], { env })).stdout;
    },

    // ---- The keeper

    /** How long "a minute" is, in seconds. */
    minuteIs: (seconds) => write(minute, `${seconds}\n`),
    sleeps: () => linesOf(at('said', 'sleeps')).length,
    /**
     * Orca's answer: an object, a text as it is, or { sh } to do something else. `list` is the same
     * for its second list of the agents; without it, that one agrees with the first.
     */
    orca(answer, list) {
      const file = path.join(env.HOME, '.orca/cli/bin/orca');
      if (answer === null) return fs.rmSync(file);
      const [first, second] = bothLists(answer, list)
        .map((each) => each.sh ?? `cat <<'END OF THE ANSWER'\n${typeof each === 'string' ? each : JSON.stringify(each)}\nEND OF THE ANSWER`);
      // The keeper and `check` ask for the agents in two ways. `check` also asks for the bots, which
      // do not matter here.
      return program(file, `case "$*" in
  "worktree ps --json --limit 10000" | "worktree ps --limit 10000 --json")
${first}
;;
  "agent list --json")
${second}
;;
  "bot list --json") exit 1 ;;
  *) echo "orca $*" >> ${quoted(at('said', 'refused'))}; exit 64 ;;
esac`);
    },
    /** For an Orca that never answers: `hanging()` gives its processes. */
    HANG: `echo $$ >> ${quoted(at('said', 'hanging'))}; exec ${onSystem('sleep')} 600`,
    hanging: () => linesOf(at('said', 'hanging')).map(Number),
    keeper(options) {
      fs.mkdirSync(state, { recursive: true });
      return launch('bash', [place.script('keeper.sh'), state], options);
    },
    log: () => linesOf(path.join(state, 'keeper.log')),
    /**
     * The next `count` lines of the log. The round that is under way now does not count: it may have begun before a change.
     * Each round writes its line and only then begins its minute (`sleeps`). So once enough rounds began their minute
     * since, a line that is still missing never comes, and that fails here.
     */
    async next(count = 1) {
      const from = place.log().length + 1;
      // Counted after the log was read. The first minute that begins from now on can be that of a line read just now.
      const rounds = place.sleeps();
      const enough = rounds + count + 2;
      await waitFor(() => {
        if (place.log().length >= from + count) return true;
        if (place.sleeps() < enough) return false;
        const log = place.log(); // read again: its lines were written before these minutes began
        assert.ok(log.length >= from + count, `${place.sleeps() - rounds} rounds of the keeper began their minute, but only ${Math.max(0, log.length - from + 1)} of the ${count + 1} lines that they write came into the log, which ends with: ${log.slice(-3).join(' | ')}`);
        return true;
      }, () => `${count} more lines in the log, which ends with: ${place.log().slice(-3).join(' | ')}`);
      return place.log().slice(from, from + count).map((line) => {
        assert.match(line, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ ./, 'each line begins with a time');
        return line.slice(21);
      });
    },
    /** Writes settings.json: an object, or a text as it is. */
    settings: (value, options) => write(path.join(state, 'settings.json'), typeof value === 'string' ? value : `${JSON.stringify(value)}\n`, options),
    stayOn: (seconds, options) => place.settings({ stayOnUntil: utc(seconds) }, options),

    /** One look with core/check.sh. Gives its answer. */
    async look() {
      const looking = run('bash', [CHECK, work], { env: { ...env, CHECK_SECONDS: '40' }, cwd: root });
      return JSON.parse((await looking).stdout.trimEnd().split('\n').at(-1));
    },
  };

  const git = (...args) => run('git', ['-C', repo, '-c', 'user.name=Octo Person', '-c', 'user.email=octo@example.com', ...args], { env });
  await git('init', '-q');
  place.commit = async () => {
    await git('add', '-A');
    await git('commit', '-q', '--allow-empty', '-m', 'as it is');
  };
  await place.commit();
  return place;
}

/** A Codespace whose image is built: the links are there, and no script of the template ran yet. */
export async function makeCodespace(t, options = {}) {
  const place = await makeTemplatePlace(t, options);
  await place.image();
  return place;
}

/** Orca's answer with these agents, each in a state, in one workspace of this status. */
export const agents = (states, { status = 'inactive', truncated = false } = {}) => ({
  ok: true,
  result: {
    worktrees: [
      { workspaceKind: 'git', path: '/workspaces/empty', status: 'inactive', agents: [] },
      { workspaceKind: 'git', path: '/workspaces/hello', status, agents: states.map((state) => ({ agentType: 'claude', state, stateStartedAt: 1797967822000 })) },
    ],
    totalCount: 2,
    truncated,
  },
});

/** Seconds since 1970, this many hours and seconds from now. */
export const inSeconds = (hours, seconds = 0) => Math.floor(Date.now() / 1000) + hours * 3600 + seconds;
export const utc = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

/**
 * Damaged files settings.json, each with a word for it. In most of them the time itself, three
 * hours from now, would be good. `ran` is a file that no script may make.
 */
export function damagedSettings(ran) {
  const good = inSeconds(3);
  const time = utc(good);
  const until = (value) => JSON.stringify({ stayOnUntil: value });
  const [, day, hour, rest] = /^(.*T)(\d\d)(:.*)$/.exec(time);
  return {
    'empty': '',
    'no JSON': `stayOnUntil: ${time}\n`,
    'half an object': until(time).slice(0, -1),
    'something after the object': `${until(time)} and more\n`,
    'two objects': `${until(time)}\n${until(time)}\n`,
    'a list': `[${until(time)}]\n`,
    'only the text': `"${time}"\n`,
    'null instead of an object': 'null\n',
    'binary': '\0\x01\xff\n',
    'a number as the time': until(good),
    'digits as the time': until(String(good)),
    'a list as the time': until([time]),
    'milliseconds': until(time.replace('Z', '.000Z')),
    'another way to write UTC': until(time.replace('Z', '+00:00')),
    'no zone': until(time.slice(0, -1)),
    'a small z': until(time.toLowerCase().replace('t', 'T')),
    'a space in front': until(` ${time}`),
    'a line end behind': until(`${time}\n`),
    'an hour that does not exist': until(`${day}${Number(hour) + 24}${rest}`),
    'a word': until('tomorrow'),
    'a word for programsCount, beside a good time': JSON.stringify({ programsCount: 'yes', stayOnUntil: time }),
    'a number for programsCount, beside a good time': JSON.stringify({ programsCount: 1, stayOnUntil: time }),
    'a bad time beside a good programsCount': JSON.stringify({ programsCount: true, stayOnUntil: 'tomorrow' }),
    'a command': until(`$(touch ${ran})`),
    'a command in an index': until(`a[$(touch ${ran})]`),
  };
}
