// A test-controlled stand-in for `timeout`, together with a clock file (`CODESPACES_FOR_ORCA_CLOCK`)
// and process stand-ins (`hang`, `stubborn`, `kept`). It lives in its own folder, outside the place's
// `bin/`, `tools/`, `home/`, `workspaces/`, `tmp/` and `github/`, so tests that omit `timeout` from PATH
// or compare files in the place see none of it.
//
// Nothing here waits on a real clock: time only advances when the test calls `expire(call)` or
// `killAfterGrace(call)` (or when a legacy `place.HANG` sends SIGALRM to `CODESPACES_FOR_ORCA_TIMEOUT_PID`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { onStop } from './waiting.js';
import { atEnd, isAlive, temporaryFolder, until } from './world.js';

const PERL = fs.existsSync('/usr/bin/perl') ? '/usr/bin/perl' : 'perl';
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

function writeAtomic(file, content) {
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function killSafe(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch {}
}

/**
 * The Perl `timeout` stand-in:
 * - Leads its own process group (`POSIX::setpgid(0, 0)`), matching GNU / uutils `timeout`.
 * - Parses `-k <grace>` / `--kill-after`, `-s <sig>` / `--signal`, `--preserve-status`, `--foreground`, `-v`, `--`.
 * - Records each call into `<callsDir>/<id>.json` and waits for the child without any wall-clock timer.
 * - On `<controlDir>/<id>.expire` or `SIGALRM`: atomically advances `<clockFile>` to `max(now, startClock + duration)`
 *   under `flock(<clockLock>)`, sends the configured signal (default TERM) to `$child`, and writes `<id>.termed`.
 * - On `<controlDir>/<id>.kill`: if `-k` was given, atomically advances `<clockFile>` to
 *   `max(now, startClock + duration + grace)` under `flock(<clockLock>)`, sends `SIGKILL` to `$child` ONLY
 *   (matching uutils `timeout` on Ubuntu 26.04, so only the script's `kill -KILL -- "-$pid"` kills grandchildren),
 *   and writes `<id>.killed`; if `-k` was not given, writes `<id>.nograce` and does not kill `$child`.
 */
function timeoutPerlScript({ clockFile, clockLock, seqFile, seqLock, callsDir, controlDir, ownerPid }) {
  const esc = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return `#!${PERL}
use strict;
use warnings;
use POSIX qw(setpgid WNOHANG ENOENT);
use Fcntl qw(:flock);

my $CLOCK_FILE  = '${esc(clockFile)}';
my $CLOCK_LOCK  = '${esc(clockLock)}';
my $SEQ_FILE    = '${esc(seqFile)}';
my $SEQ_LOCK    = '${esc(seqLock)}';
my $CALLS_DIR   = '${esc(callsDir)}';
my $CONTROL_DIR = '${esc(controlDir)}';
my $OWNER_PID   = ${ownerPid};

setpgid(0, 0);

sub parse_duration {
  my ($raw) = @_;
  return undef unless defined $raw && $raw =~ /^([0-9]+(?:\\.[0-9]+)?)([smhd])?$/;
  my ($num, $unit) = ($1 + 0, $2 || 's');
  my %mult = (s => 1, m => 60, h => 3600, d => 86400);
  return $num * $mult{$unit};
}

sub parse_signal {
  my ($raw) = @_;
  return undef unless defined $raw && length($raw);
  $raw =~ s/^SIG//i;
  return uc($raw);
}

sub json_str {
  my ($s) = @_;
  $s = '' unless defined $s;
  $s =~ s/\\\\/\\\\\\\\/g;
  $s =~ s/"/\\\\"/g;
  $s =~ s/\\x08/\\\\b/g;
  $s =~ s/\\x0c/\\\\f/g;
  $s =~ s/\\n/\\\\n/g;
  $s =~ s/\\r/\\\\r/g;
  $s =~ s/\\t/\\\\t/g;
  $s =~ s/([\\x00-\\x1f])/sprintf("\\\\u%04x", ord($1))/ge;
  return qq{"$s"};
}

sub write_atomic {
  my ($file, $content) = @_;
  my $tmp = "$file.tmp.$$";
  open(my $fh, '>', $tmp) or return;
  print $fh $content;
  close($fh);
  rename($tmp, $file);
}

sub read_int {
  my ($file) = @_;
  open(my $fh, '<', $file) or return 0;
  my $v = <$fh>;
  close($fh);
  return (defined $v && $v =~ /^\\s*(\\d+)\\s*$/) ? int($1) : 0;
}

sub next_id {
  open(my $lfh, '>>', $SEQ_LOCK) or die "seq lock: $!";
  flock($lfh, LOCK_EX);
  my $id = read_int($SEQ_FILE) + 1;
  write_atomic($SEQ_FILE, "$id\\n");
  flock($lfh, LOCK_UN);
  close($lfh);
  return $id;
}

sub advance_clock {
  my ($target) = @_;
  $target = int($target);
  open(my $lfh, '>>', $CLOCK_LOCK) or return;
  flock($lfh, LOCK_EX);
  my $cur = read_int($CLOCK_FILE);
  my $next = $target > $cur ? $target : $cur;
  write_atomic($CLOCK_FILE, "$next\\n");
  flock($lfh, LOCK_UN);
  close($lfh);
}

my $grace = undef;
my $signal = 'TERM';
my $preserve = 0;

while (@ARGV) {
  my $arg = $ARGV[0];
  last if $arg !~ /^-/ || $arg eq '-';
  shift @ARGV;
  last if $arg eq '--';
  if ($arg eq '-k' || $arg eq '--kill-after') {
    exit 125 unless @ARGV;
    $grace = parse_duration(shift @ARGV);
    exit 125 unless defined $grace;
  } elsif ($arg =~ /^-k(.+)$/ || $arg =~ /^--kill-after=(.+)$/) {
    $grace = parse_duration($1);
    exit 125 unless defined $grace;
  } elsif ($arg eq '-s' || $arg eq '--signal') {
    exit 125 unless @ARGV;
    $signal = parse_signal(shift @ARGV);
    exit 125 unless defined $signal;
  } elsif ($arg =~ /^-s(.+)$/ || $arg =~ /^--signal=(.+)$/) {
    $signal = parse_signal($1);
    exit 125 unless defined $signal;
  } elsif ($arg eq '--preserve-status') {
    $preserve = 1;
  } elsif ($arg eq '--foreground' || $arg eq '-v' || $arg eq '--verbose') {
    # Accepted for compatibility.
  } else {
    exit 125;
  }
}

exit 125 unless @ARGV >= 2;
my $duration = parse_duration(shift @ARGV);
exit 125 unless defined $duration;
my @cmd = @ARGV;

my $start_clock = read_int($CLOCK_FILE);
my $id = next_id();
my $parent_pid = $$;

my $alarmed = 0;
my $forwarded = undef;
$SIG{ALRM} = sub { $alarmed = 1; };
$SIG{TERM} = sub { $forwarded = 'TERM'; };
$SIG{INT}  = sub { $forwarded = 'INT'; };
$SIG{CHLD} = sub {};

my $child = fork();
exit 125 unless defined $child;

if ($child == 0) {
  $SIG{ALRM} = 'DEFAULT';
  $SIG{TERM} = 'DEFAULT';
  $SIG{INT}  = 'DEFAULT';
  $SIG{CHLD} = 'DEFAULT';
  $ENV{CODESPACES_FOR_ORCA_TIMEOUT_PID} = $parent_pid;
  exec { $cmd[0] } @cmd;
  exit($! == ENOENT ? 127 : 126);
}

my $argv_json = '[' . join(',', map { json_str($_) } @cmd) . ']';
my $grace_json = defined($grace) ? $grace : 'null';
my $call_json = sprintf(
  '{"id":%d,"pid":%d,"childPid":%d,"duration":%s,"grace":%s,"startClock":%d,"argv":%s}',
  $id, $parent_pid, $child, $duration, $grace_json, $start_clock, $argv_json
);
write_atomic("$CALLS_DIR/$id.json", "$call_json\\n");

my $expire_file  = "$CONTROL_DIR/$id.expire";
my $kill_file    = "$CONTROL_DIR/$id.kill";
my $termed_file  = "$CALLS_DIR/$id.termed";
my $killed_file  = "$CALLS_DIR/$id.killed";
my $nograce_file = "$CALLS_DIR/$id.nograce";
my $done_file    = "$CALLS_DIR/$id.done";

my $termed = 0;
my $killed = 0;
my $timed_out = 0;
my $status = 0;

while (1) {
  my $r = waitpid($child, WNOHANG);
  if ($r == $child) {
    $status = $?;
    last;
  }
  if ($r == -1) {
    $status = 0;
    last;
  }
  if (!kill(0, $OWNER_PID)) {
    kill('KILL', $child);
    waitpid($child, 0);
    exit 137;
  }
  if (defined $forwarded) {
    kill($forwarded, $child);
    $forwarded = undef;
  }
  if (!$termed && ($alarmed || -e $expire_file)) {
    $termed = 1;
    $timed_out = 1;
    advance_clock($start_clock + $duration);
    kill($signal, $child);
    write_atomic($termed_file, "1\\n");
  }
  if (!$killed && -e $kill_file) {
    $killed = 1;
    if (defined $grace) {
      $timed_out = 1;
      advance_clock($start_clock + $duration + $grace);
      kill('KILL', $child);
      write_atomic($killed_file, "1\\n");
    } else {
      write_atomic($nograce_file, "1\\n");
    }
  }
  select(undef, undef, undef, 0.002);
}

my $exit_code;
if ($killed && defined $grace) {
  $exit_code = 137;
} elsif ($timed_out && !$preserve) {
  $exit_code = 124;
} elsif ($status & 127) {
  $exit_code = 128 + ($status & 127);
} else {
  $exit_code = $status >> 8;
}

write_atomic($done_file, "$exit_code\\n");
exit $exit_code;
`;
}

const HANG_PERL = `#!${PERL}
use strict;
use warnings;
use POSIX qw(_exit);

my ($dir, $owner) = @ARGV;
my $pid = $$;
my $survived = "$dir/run-$pid.survived";
my $ready = "$dir/run-$pid.ready";

sub write_atomic {
  my ($file, $content) = @_;
  my $tmp = "$file.tmp.$$";
  open(my $fh, '>', $tmp) or return;
  print $fh $content;
  close($fh);
  rename($tmp, $file);
}

$SIG{USR1} = sub {
  write_atomic($survived, "1\\n");
  _exit(0);
};

write_atomic($ready, sprintf('{"pid":%d,"survivedFile":"%s"}'."\\n", $pid, $survived));
while (kill(0, $owner)) {
  select(undef, undef, undef, 0.2);
}
exit 0;
`;

const STUBBORN_PERL = `#!${PERL}
use strict;
use warnings;
use POSIX qw(_exit);

my ($dir, $owner) = @ARGV;
my $pid = $$;
my $termed = "$dir/run-$pid.termed";
my $parent_survived = "$dir/run-$pid.parent-survived";
my $child_survived = "$dir/run-$pid.child-survived";
my $child_ready = "$dir/run-$pid.child-ready";
my $ready = "$dir/run-$pid.ready";

sub write_atomic {
  my ($file, $content) = @_;
  my $tmp = "$file.tmp.$$";
  open(my $fh, '>', $tmp) or return;
  print $fh $content;
  close($fh);
  rename($tmp, $file);
}

$SIG{TERM} = sub { write_atomic($termed, "1\\n"); };
$SIG{HUP}  = 'IGNORE';
$SIG{INT}  = 'IGNORE';
$SIG{USR1} = sub {
  write_atomic($parent_survived, "1\\n");
  _exit(0);
};

my $gc = fork();
die "fork: $!" unless defined $gc;
if ($gc == 0) {
  open(STDIN, '<', '/dev/null');
  open(STDOUT, '>', '/dev/null');
  open(STDERR, '>', '/dev/null');
  $SIG{TERM} = 'IGNORE';
  $SIG{HUP}  = 'IGNORE';
  $SIG{INT}  = 'IGNORE';
  $SIG{USR1} = sub {
    write_atomic($child_survived, "1\\n");
    _exit(0);
  };
  write_atomic($child_ready, "$$\\n");
  while (kill(0, $owner)) {
    select(undef, undef, undef, 0.2);
  }
  _exit(0);
}

while (!-e $child_ready && kill(0, $owner)) {
  select(undef, undef, undef, 0.002);
}

write_atomic($ready, sprintf(
  '{"pid":%d,"grandchildPid":%d,"termedFile":"%s","parentSurvivedFile":"%s","childSurvivedFile":"%s"}'."\\n",
  $pid, $gc, $termed, $parent_survived, $child_survived
));

while (kill(0, $owner)) {
  select(undef, undef, undef, 0.2);
}
exit 0;
`;

const KEPT_PERL = `#!${PERL}
use strict;
use warnings;
use POSIX qw(_exit);

my ($dir, $owner, $code) = @ARGV;
my $gc = fork();
die "fork: $!" unless defined $gc;
if ($gc == 0) {
  open(STDIN, '<', '/dev/null');
  open(STDOUT, '>', '/dev/null');
  open(STDERR, '>', '/dev/null');
  my $ready = "$dir/child-$$.ready";
  my $tmp = "$ready.tmp.$$";
  if (open(my $fh, '>', $tmp)) {
    print $fh "$$\\n";
    close($fh);
    rename($tmp, $ready);
  }
  while (kill(0, $owner)) {
    select(undef, undef, undef, 0.2);
  }
  _exit(0);
}

my $child_ready = "$dir/child-$gc.ready";
while (!-e $child_ready && kill(0, $owner)) {
  select(undef, undef, undef, 0.002);
}
exit int($code);
`;

function watchSettled(caller) {
  if (!caller) return () => false;
  let settled = false;
  Promise.resolve(caller).then(
    () => { settled = true; },
    () => { settled = true; },
  );
  return () => settled;
}

export async function createScriptTimeout(t) {
  const root = fs.realpathSync(await temporaryFolder(t));
  const dir = path.join(root, 'bin');
  const callsDir = path.join(root, 'calls');
  const controlDir = path.join(root, 'control');
  const probesDir = path.join(root, 'probes');
  const scriptsDir = path.join(root, 'scripts');
  for (const folder of [dir, callsDir, controlDir, probesDir, scriptsDir]) fs.mkdirSync(folder);

  const clockFile = path.join(root, 'clock');
  const clockLock = path.join(root, 'clock.lock');
  const seqFile = path.join(root, 'seq');
  const seqLock = path.join(root, 'seq.lock');
  writeAtomic(clockFile, '0\n');
  writeAtomic(seqFile, '0\n');

  const timeoutBin = path.join(dir, 'timeout');
  fs.writeFileSync(
    timeoutBin,
    timeoutPerlScript({ clockFile, clockLock, seqFile, seqLock, callsDir, controlDir, ownerPid: process.pid }),
    { mode: 0o755 },
  );

  const hangScript = path.join(scriptsDir, 'hang.pl');
  const stubbornScript = path.join(scriptsDir, 'stubborn.pl');
  const keptScript = path.join(scriptsDir, 'kept.pl');
  fs.writeFileSync(hangScript, HANG_PERL, { mode: 0o755 });
  fs.writeFileSync(stubbornScript, STUBBORN_PERL, { mode: 0o755 });
  fs.writeFileSync(keptScript, KEPT_PERL, { mode: 0o755 });

  let probeSeq = 0;
  const trackedPids = new Set();

  function calls() {
    if (!fs.existsSync(callsDir)) return [];
    const list = [];
    for (const name of fs.readdirSync(callsDir)) {
      if (!name.endsWith('.json')) continue;
      const data = readJson(path.join(callsDir, name));
      if (!data) continue;
      const prefix = path.join(callsDir, String(data.id));
      const doneFile = `${prefix}.done`;
      const done = fs.existsSync(doneFile);
      const exitCode = done ? Number(fs.readFileSync(doneFile, 'utf8').trim()) : null;
      list.push({
        ...data,
        termed: fs.existsSync(`${prefix}.termed`),
        killed: fs.existsSync(`${prefix}.killed`),
        noGrace: fs.existsSync(`${prefix}.nograce`),
        done,
        exitCode,
      });
    }
    return list.sort((a, b) => a.id - b.id);
  }

  function cleanup() {
    for (const call of calls()) {
      killSafe(-call.pid, 'SIGKILL');
      killSafe(call.pid, 'SIGKILL');
      killSafe(call.childPid, 'SIGKILL');
    }
    if (fs.existsSync(probesDir)) {
      for (const entry of fs.readdirSync(probesDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.ready')) continue;
        const file = path.join(entry.parentPath, entry.name);
        const text = fs.readFileSync(file, 'utf8').trim();
        if (/^\d+$/.test(text)) {
          killSafe(Number(text), 'SIGKILL');
        } else {
          const info = readJson(file);
          if (info?.pid) killSafe(info.pid, 'SIGKILL');
          if (info?.grandchildPid) killSafe(info.grandchildPid, 'SIGKILL');
        }
      }
    }
    for (const pid of trackedPids) killSafe(pid, 'SIGKILL');
  }

  const disarmStop = onStop(cleanup);
  atEnd(t, () => {
    disarmStop();
    cleanup();
  });

  function reset() {
    writeAtomic(clockFile, '0\n');
    writeAtomic(seqFile, '0\n');
    for (const folder of [callsDir, controlDir]) {
      for (const name of fs.readdirSync(folder)) fs.rmSync(path.join(folder, name), { force: true });
    }
  }

  function readClock() {
    const raw = fs.existsSync(clockFile) ? fs.readFileSync(clockFile, 'utf8').trim() : '0';
    return /^\d+$/.test(raw) ? Number(raw) : 0;
  }

  function isActive(call) {
    const doneFile = path.join(callsDir, `${call.id}.done`);
    return !fs.existsSync(doneFile) && isAlive(call.pid);
  }

  async function waitForCall(predicate, description = 'a timeout call', { while: caller } = {}) {
    const settled = watchSettled(caller);
    return until(() => {
      const match = calls().find(predicate);
      if (match) return match;
      assert.ok(!settled(), `the script ended before ${description}`);
      return null;
    }, description);
  }

  async function waitForTerm(call, { while: caller } = {}) {
    const settled = watchSettled(caller);
    const termedFile = path.join(callsDir, `${call.id}.termed`);
    const doneFile = path.join(callsDir, `${call.id}.done`);
    await until(() => {
      if (fs.existsSync(termedFile)) return true;
      if (fs.existsSync(doneFile)) return true;
      assert.ok(!settled(), `the script ended before timeout sent TERM to call #${call.id}`);
      return false;
    }, `timeout to send TERM to call #${call.id}`);
  }

  async function expire(call) {
    writeAtomic(path.join(controlDir, `${call.id}.expire`), '1\n');
    await waitForTerm(call);
  }

  async function killAfterGrace(call) {
    writeAtomic(path.join(controlDir, `${call.id}.kill`), '1\n');
    const killedFile = path.join(callsDir, `${call.id}.killed`);
    const nograceFile = path.join(callsDir, `${call.id}.nograce`);
    const doneFile = path.join(callsDir, `${call.id}.done`);
    await until(
      () => fs.existsSync(killedFile) || fs.existsSync(nograceFile) || fs.existsSync(doneFile),
      `timeout to send KILL after grace to call #${call.id}`,
    );
    assert.ok(!fs.existsSync(nograceFile), `timeout call #${call.id} had no -k grace period`);
  }

  function hang() {
    probeSeq += 1;
    const probeDir = path.join(probesDir, `hang-${probeSeq}`);
    fs.mkdirSync(probeDir);
    const sh = `exec ${quoted(PERL)} ${quoted(hangScript)} ${quoted(probeDir)} ${process.pid}`;
    const entries = () =>
      fs.readdirSync(probeDir)
        .filter((name) => name.endsWith('.ready'))
        .map((name) => readJson(path.join(probeDir, name)))
        .filter(Boolean)
        .sort((a, b) => a.pid - b.pid);
    return {
      sh,
      entries,
      count: () => entries().length,
      async waitReady(n = 1, { while: caller } = {}) {
        const settled = watchSettled(caller);
        return until(() => {
          const list = entries();
          if (list.length >= n) return list;
          assert.ok(!settled(), `the script ended before ${n} hanging stand-in(s) became ready (got ${list.length})`);
          return null;
        }, `${n} hanging stand-in(s) to become ready`);
      },
      async assertEnded(label = 'hanging stand-in') {
        const list = entries();
        assert.ok(list.length > 0, `${label}: expected it to have been started`);
        for (const { pid, survivedFile } of list) {
          trackedPids.add(pid);
          killSafe(pid, 'SIGUSR1');
          await until(() => fs.existsSync(survivedFile) || !isAlive(pid), `${label} (${pid}) to answer probe or exit`);
          assert.ok(!fs.existsSync(survivedFile), `${label}: process ${pid} survived after the script finished`);
        }
      },
    };
  }

  function stubborn() {
    probeSeq += 1;
    const probeDir = path.join(probesDir, `stubborn-${probeSeq}`);
    fs.mkdirSync(probeDir);
    const sh = `exec ${quoted(PERL)} ${quoted(stubbornScript)} ${quoted(probeDir)} ${process.pid}`;
    const runs = () =>
      fs.readdirSync(probeDir)
        .filter((name) => name.endsWith('.ready'))
        .map((name) => readJson(path.join(probeDir, name)))
        .filter(Boolean)
        .sort((a, b) => a.pid - b.pid)
        .map((info) => ({
          ...info,
          async waitForTerm({ while: caller } = {}) {
            const settled = watchSettled(caller);
            await until(() => {
              if (fs.existsSync(info.termedFile)) return true;
              assert.ok(!settled(), `the script ended before stubborn process ${info.pid} received TERM`);
              return false;
            }, `stubborn process ${info.pid} to receive TERM`);
          },
        }));
    return {
      sh,
      runs,
      async waitReady(n = 1, { while: caller } = {}) {
        const settled = watchSettled(caller);
        return until(() => {
          const list = runs();
          if (list.length >= n) return list[n - 1];
          assert.ok(!settled(), `the script ended before stubborn stand-in #${n} became ready (got ${list.length})`);
          return null;
        }, `stubborn stand-in #${n} to become ready`);
      },
      async assertEnded(label = 'stubborn stand-in') {
        const list = runs();
        assert.ok(list.length > 0, `${label}: expected it to have been started`);
        for (const run of list) {
          trackedPids.add(run.pid);
          trackedPids.add(run.grandchildPid);
          killSafe(run.pid, 'SIGUSR1');
          killSafe(run.grandchildPid, 'SIGUSR1');
          await until(
            () => fs.existsSync(run.parentSurvivedFile) || !isAlive(run.pid),
            `${label} parent (${run.pid}) to answer probe or exit`,
          );
          await until(
            () => fs.existsSync(run.childSurvivedFile) || !isAlive(run.grandchildPid),
            `${label} grandchild (${run.grandchildPid}) to answer probe or exit`,
          );
          assert.ok(!fs.existsSync(run.parentSurvivedFile), `${label}: parent process ${run.pid} survived after the script finished`);
          assert.ok(
            !fs.existsSync(run.childSurvivedFile),
            `${label}: grandchild process ${run.grandchildPid} survived (script did not end its process group)`,
          );
        }
      },
    };
  }

  function kept(exitCode) {
    probeSeq += 1;
    const probeDir = path.join(probesDir, `kept-${probeSeq}`);
    fs.mkdirSync(probeDir);
    const sh = `exec ${quoted(PERL)} ${quoted(keptScript)} ${quoted(probeDir)} ${process.pid} ${exitCode}`;
    const pids = () =>
      fs.readdirSync(probeDir)
        .filter((name) => name.endsWith('.ready'))
        .map((name) => Number(fs.readFileSync(path.join(probeDir, name), 'utf8').trim()))
        .filter((pid) => Number.isInteger(pid) && pid > 0)
        .sort((a, b) => a - b);
    const kill = () => {
      for (const pid of pids()) killSafe(pid, 'SIGKILL');
    };
    return {
      sh,
      pids,
      assertAlive(expectedCount, message = `exit code ${exitCode}`) {
        const list = pids();
        for (const pid of list) trackedPids.add(pid);
        assert.equal(list.length, expectedCount, `${message}: expected ${expectedCount} kept child(ren), got ${list.length}`);
        assert.deepEqual(list.filter((pid) => !isAlive(pid)), [], `${message}: what it started still runs`);
      },
      kill,
    };
  }

  return {
    dir,
    clock: clockFile,
    readClock,
    reset,
    calls,
    isActive,
    waitForCall,
    waitForTerm,
    expire,
    killAfterGrace,
    hang,
    stubborn,
    kept,
  };
}
