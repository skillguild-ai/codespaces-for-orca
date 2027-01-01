// Issue 82: deterministic regression and acceptance tests for fallback `timeout` monotonic
// clock handling and `xprintidle` non-negative clamping under `desktop.sh` when system
// `timeout` is absent.
// Seams: `makeDesktopPlace(t, { systemPath })`, `makeTemplatePlace(t, { systemPath })`,
// fallback `bin/timeout`, stand-in `bin/xprintidle`, and `template/desktop.sh`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeDesktopPlace, SERVER, THREE } from './helpers/desktop-place.js';
import { endsAlone, isGroupThere, isThere, startRun } from './helpers/stopped-run.js';
import { guardsOf, makeTemplatePlace, waitFor } from './helpers/template-place.js';
import { endsWithTheRun, onStop } from './helpers/waiting.js';
import { atEnd, isAlive, until } from './helpers/world.js';
import { mark } from './fixtures/run/mark.js';
import { endsWithItsOwner } from './fixtures/stop/owner.js';

const test = it;
const TEARDOWN_SUBRUN = process.env.ISSUE82_TEARDOWN_SUBRUN === '1';
const BASE_MS = Date.parse('2026-12-22T17:00:00.000Z');

/** Finds the first entry named `name` along a PATH string, or null. */
function findOnPath(pathEnv, name) {
  for (const dir of (pathEnv ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Real path of host `/usr/bin/timeout` if present on this machine, otherwise null. */
function hostUsrBinTimeoutRealPath() {
  try {
    return fs.realpathSync('/usr/bin/timeout');
  } catch {
    return null;
  }
}

/** Returns the current process group ID. */
function currentPgid() {
  if (process.platform === 'linux') {
    const stat = fs.readFileSync('/proc/self/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return Number(fields[2]);
  }
  return Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
}

/** Registers synchronous directory removal on SIGTERM/SIGINT; caller disarms after removal completes. */
function armDirRemovalOnStop(dir) {
  return onStop(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20 }));
}

const claimedWorkspaceRoots = new Set();
let baselineWorkspaceRoots = null;
let activeWorkspaceWatchers = 0;
let disarmUnclaimedCleanup = null;

/** Lists current `codespaces-for-orca-*` workspace roots in real `os.tmpdir()`, excluding `run.js` notes dirs. */
function listWorkspaceRoots() {
  const tmpDir = fs.realpathSync(os.tmpdir());
  let entries;
  try {
    entries = fs.readdirSync(tmpDir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.startsWith('codespaces-for-orca-') && !name.startsWith('codespaces-for-orca-notes-'))
    .map((name) => path.join(tmpDir, name));
}

/**
 * Watches for unclaimed `codespaces-for-orca-*` workspace directories created while an async
 * helper (such as `makeDesktopPlace`, `makeTemplatePlace`, or `startRun`) is in flight so
 * `SIGTERM`/`SIGINT` mid-initialization leaves zero orphaned directories, while already-claimed
 * roots are left to their own post-process-teardown `onStop` handlers.
 */
function watchUnclaimedWorkspaceRoots() {
  if (activeWorkspaceWatchers === 0) {
    baselineWorkspaceRoots = new Set(listWorkspaceRoots());
    disarmUnclaimedCleanup = onStop(() => {
      for (const dir of listWorkspaceRoots()) {
        if (baselineWorkspaceRoots.has(dir) || claimedWorkspaceRoots.has(dir)) continue;
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
      }
    });
  }
  activeWorkspaceWatchers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeWorkspaceWatchers -= 1;
    if (activeWorkspaceWatchers === 0) {
      disarmUnclaimedCleanup?.();
      disarmUnclaimedCleanup = null;
      baselineWorkspaceRoots = null;
    }
  };
}

/**
 * Runs a place factory (`makeDesktopPlace` or `makeTemplatePlace`) and keeps its workspace root
 * armed for synchronous `onStop` removal until AFTER `temporaryFolder(t)` has removed it in `atEnd`.
 */
async function makeCleanPlace(t, factory, options) {
  let root = null;
  let disarm = null;
  // Registered before `factory` so LIFO `atEnd` disarms only after `place.stop()` and `temporaryFolder(t)` finish.
  atEnd(t, () => {
    disarm?.();
    if (root !== null) claimedWorkspaceRoots.delete(root);
  });
  const releaseWatch = watchUnclaimedWorkspaceRoots();
  try {
    const place = await factory(t, options);
    root = place.root;
    claimedWorkspaceRoots.add(root);
    disarm = armDirRemovalOnStop(root);
    return place;
  } finally {
    releaseWatch();
  }
}

/** Creates a desktop place whose workspace root is also removed synchronously on SIGTERM/SIGINT. */
function makeCleanDesktopPlace(t, options) {
  return makeCleanPlace(t, makeDesktopPlace, options);
}

/** Creates a template place whose workspace root is also removed synchronously on SIGTERM/SIGINT. */
function makeCleanTemplatePlace(t, options) {
  return makeCleanPlace(t, makeTemplatePlace, options);
}

/**
 * Creates a temporary system directory symlinking tools from `dirs` EXCEPT `timeout`,
 * registering synchronous cleanup on `SIGTERM`/`SIGINT` interruption (`onStop`) and
 * non-blocking cleanup on normal test end (`atEnd`). Symlinks are created asynchronously
 * so the event loop stays responsive to `SIGTERM`/`SIGINT`.
 */
async function makeNoTimeoutDir(t, dirs = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
  const dir = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orca-no-timeout-')));
  const disarm = armDirRemovalOnStop(dir);
  atEnd(t, async () => {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20 });
    disarm();
  });

  const toLink = [];
  const linked = new Set();
  for (const folder of dirs) {
    let entries;
    try {
      entries = await fs.promises.readdir(folder);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name === 'timeout' || linked.has(name)) continue;
      toLink.push([path.join(folder, name), path.join(dir, name)]);
      linked.add(name);
    }
  }
  for (const tool of ['jq', 'git', 'curl', 'bash', 'sh']) {
    if (linked.has(tool)) continue;
    const found = findOnPath(process.env.PATH, tool);
    if (found) {
      toLink.push([found, path.join(dir, tool)]);
      linked.add(tool);
    }
  }
  for (let i = 0; i < toLink.length; i += 64) {
    await Promise.all(toLink.slice(i, i + 64).map(([src, dst]) => fs.promises.symlink(src, dst)));
  }
  assert.equal(fs.existsSync(path.join(dir, 'timeout')), false, 'simulated system dir must omit timeout');
  return dir;
}

/** Verifies `place.env.PATH` resolves `timeout` to the fallback stand-in in `place.at('bin')`. */
function assertFallbackTimeout(place, noTimeoutDir) {
  const entries = (place.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  assert.ok(entries.includes(noTimeoutDir), `place.env.PATH must include systemPath (${noTimeoutDir}): ${place.env.PATH}`);
  const timeoutBin = findOnPath(place.env.PATH, 'timeout');
  assert.equal(timeoutBin, place.at('bin', 'timeout'), `expected fallback timeout at place bin, got ${timeoutBin}`);
  const hostTimeout = hostUsrBinTimeoutRealPath();
  if (hostTimeout) {
    assert.notEqual(fs.realpathSync(timeoutBin), hostTimeout, 'timeout must come from fallback stand-in, not host /usr/bin/timeout');
  }
}

const CLOCK_JUMP_PM = `package ClockJump;
use strict;
use warnings;

BEGIN {
  my $target = $ENV{CLOCK_JUMP_TARGET};
  return unless defined $target && $0 eq $target;

  require Fcntl;
  require Time::HiRes;

  my $offset_file = $ENV{CLOCK_JUMP_OFFSET_FILE};
  my $mono_offset_file = $ENV{CLOCK_JUMP_MONO_OFFSET_FILE};
  my $ticks_file = $ENV{CLOCK_JUMP_TICKS_FILE};
  my $freeze_file = $ENV{CLOCK_JUMP_FREEZE_FILE};

  my %realtime;
  for my $name (qw(
    CLOCK_REALTIME
    CLOCK_REALTIME_COARSE
    CLOCK_REALTIME_FAST
    CLOCK_REALTIME_PRECISE
    CLOCK_REALTIME_RAW
    CLOCK_TIMEOFDAY
  )) {
    my $val = eval { no strict 'refs'; &{"Time::HiRes::$name"}() };
    $realtime{$val} = 1 if defined $val;
  }

  my $is_frozen = sub {
    return defined $freeze_file && -e $freeze_file;
  };

  my $read_pid_offset = sub {
    my ($file) = @_;
    return 0 unless defined $file && -e $file;
    local $!;
    open my $fh, '<', $file or return 0;
    my $raw = <$fh>;
    close $fh;
    return 0 unless defined $raw && $raw =~ /^\\s*(\\d+)\\s+([+-]?\\d+(?:\\.\\d+)?)\\s*$/;
    return ($1 == $$) ? ($2 + 0) : 0;
  };
  my $read_offset = sub { $read_pid_offset->($offset_file) };
  my $read_mono_offset = sub { $read_pid_offset->($mono_offset_file) };

  my $record_tick = sub {
    my ($fn) = @_;
    return unless defined $ticks_file;
    local $!;
    if (sysopen(my $fh, $ticks_file, Fcntl::O_WRONLY() | Fcntl::O_APPEND() | Fcntl::O_CREAT(), 0600)) {
      syswrite($fh, "$$ $fn\\n");
      close $fh;
    }
  };

  my $orig_time = \\&Time::HiRes::time;
  my $orig_gettimeofday = \\&Time::HiRes::gettimeofday;
  my $orig_clock_gettime = \\&Time::HiRes::clock_gettime;
  my $orig_sleep = \\&Time::HiRes::sleep;
  my $orig_usleep = \\&Time::HiRes::usleep;
  my $orig_nanosleep = \\&Time::HiRes::nanosleep;

  my $frozen_wall;
  my %frozen_mono;

  my $split_time = sub {
    my ($t) = @_;
    my $ns = int($t);
    $ns-- if $t < $ns;
    my $nus = int(($t - $ns) * 1_000_000 + 0.5);
    if ($nus >= 1_000_000) {
      $ns++;
      $nus -= 1_000_000;
    }
    return ($ns, $nus);
  };

  no warnings 'redefine', 'prototype';
  *Time::HiRes::time = sub () {
    my $val = $orig_time->();
    $record_tick->('time');
    if ($is_frozen->()) {
      $frozen_wall = $val unless defined $frozen_wall;
      return $frozen_wall + $read_offset->();
    }
    return $val + $read_offset->();
  };
  *Time::HiRes::gettimeofday = sub () {
    my $off = $read_offset->();
    $record_tick->('gettimeofday');
    if ($is_frozen->()) {
      $frozen_wall = $orig_time->() unless defined $frozen_wall;
      my $t = $frozen_wall + $off;
      return wantarray ? $split_time->($t) : $t;
    }
    if (wantarray) {
      my ($s, $us) = $orig_gettimeofday->();
      return $split_time->($s + $us / 1_000_000 + $off);
    }
    return scalar($orig_gettimeofday->()) + $off;
  };
  *Time::HiRes::clock_gettime = sub (;$) {
    my $clk = @_ ? $_[0] : Time::HiRes::CLOCK_REALTIME();
    my $val = @_ ? $orig_clock_gettime->($clk) : $orig_clock_gettime->();
    $record_tick->("clock_gettime:$clk");
    if ($realtime{$clk}) {
      if ($is_frozen->()) {
        $frozen_wall = $val unless defined $frozen_wall;
        return $frozen_wall + $read_offset->();
      }
      return $val + $read_offset->();
    }
    if ($is_frozen->()) {
      $frozen_mono{$clk} = $val unless exists $frozen_mono{$clk};
      return $frozen_mono{$clk} + $read_mono_offset->();
    }
    return $val + $read_mono_offset->();
  };
  *Time::HiRes::sleep = sub (;@) {
    $record_tick->('sleep');
    return $orig_sleep->(@_);
  };
  *Time::HiRes::usleep = sub ($) {
    $record_tick->('usleep');
    return $orig_usleep->(@_);
  };
  *Time::HiRes::nanosleep = sub ($) {
    $record_tick->('nanosleep');
    return $orig_nanosleep->(@_);
  };
}

1;
`;

/**
 * Installs a Perl preload module inside `place.at('said', 'perl-lib')` scoped strictly to
 * fallback `bin/timeout`. While frozen (`freezeClocks()`), monotonic (`clock_gettime`
 * non-realtime) and wall-clock baselines are held steady so real elapsed time or OS
 * scheduling delays cannot trip the 5-second deadline while a gate is held. PID-scoped
 * offsets (`jumpPidBy`) apply only to wall-clock functions (`Time::HiRes::time`,
 * `gettimeofday`, and `CLOCK_REALTIME`), leaving monotonic clocks untouched, while poll
 * ticks are recorded across all `Time::HiRes` clock/sleep functions.
 */
function installClockJumpHook(place) {
  const libDir = place.at('said', 'perl-lib');
  const offsetFile = place.at('said', 'clock-jump-offset');
  const monoOffsetFile = place.at('said', 'clock-jump-mono-offset');
  const ticksFile = place.at('said', 'clock-jump-ticks');
  const freezeFile = place.at('said', 'clock-jump-freeze');
  place.write(path.join(libDir, 'ClockJump.pm'), CLOCK_JUMP_PM);

  const readTickLines = () => {
    if (!fs.existsSync(ticksFile)) return [];
    return fs.readFileSync(ticksFile, 'utf8').split('\n').slice(0, -1);
  };

  return {
    env: {
      PERL5LIB: libDir,
      PERL5OPT: '-MClockJump',
      CLOCK_JUMP_TARGET: place.at('bin', 'timeout'),
      CLOCK_JUMP_OFFSET_FILE: offsetFile,
      CLOCK_JUMP_MONO_OFFSET_FILE: monoOffsetFile,
      CLOCK_JUMP_TICKS_FILE: ticksFile,
      CLOCK_JUMP_FREEZE_FILE: freezeFile,
    },
    freezeClocks: () => place.write(freezeFile, '1\n'),
    unfreezeClocks: () => fs.rmSync(freezeFile, { force: true }),
    clearTicks: () => fs.rmSync(ticksFile, { force: true }),
    clearOffset: () => fs.rmSync(offsetFile, { force: true }),
    clearMonoOffset: () => fs.rmSync(monoOffsetFile, { force: true }),
    jumpPidBy: (pid, seconds) => place.write(offsetFile, `${pid} ${seconds}\n`),
    advanceMonoPidBy: (pid, seconds) => place.write(monoOffsetFile, `${pid} ${seconds}\n`),
    ticksFor: (pid) => {
      const prefix = `${pid} `;
      return readTickLines().filter((line) => line.startsWith(prefix)).length;
    },
    latestPid: () => {
      const lines = readTickLines();
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const match = /^(\d+)\s+/.exec(lines[i]);
        if (match) return Number(match[1]);
      }
      return null;
    },
  };
}

/** Runs `xprintidle` directly against the running desktop server in `place`. */
function runXprintidle(place) {
  return place.launch('xprintidle', [], {
    env: {
      DISPLAY: ':1',
      XAUTHORITY: path.join(place.home, '.local/state/orca-template/desktop/xauthority'),
    },
  }).ended;
}

if (TEARDOWN_SUBRUN) {
  endsWithItsOwner();
  test('sub-run: desktop place with noTimeoutDir runs until signal', async (t) => {
    const noTimeoutDir = await makeNoTimeoutDir(t);
    const place = await makeCleanDesktopPlace(t, { systemPath: noTimeoutDir });
    const desktop = place.desktop();
    const up = await place.up();
    const runningPids = (await place.processes()).map((each) => each.pid);
    mark('ready', {
      root: place.root,
      noTimeoutDir,
      runPgid: currentPgid(),
      desktopPid: desktop.pid,
      pids: [...new Set([desktop.pid, ...Object.values(up), ...runningPids])],
    });
    return new Promise(() => setInterval(() => {}, 2 ** 30));
  });
} else {
  describe('issue #82: fallback timeout monotonic clock and xprintidle non-negative clamping', { concurrency: 3 }, () => {
    // AC1: End-to-end desktop.sh + fallback bin/timeout under a +10s forward CLOCK_REALTIME jump
    // during the first timed-out xprintidle check still records all 3 xprintidle timeout limits.
    test('desktop.sh under fallback timeout records all 3 xprintidle limits when Time::HiRes::time() jumps +10s during the first check', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanDesktopPlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      Object.assign(place.env, hook.env);

      place.desktop();
      const before = await place.up();

      const watchSleep = place.holdSleeps('10');
      atEnd(t, () => watchSleep.letGo());
      await waitFor(() => watchSleep.held().length >= 1, 'desktop.sh to pause between watch() iterations');

      hook.clearTicks();
      hook.freezeClocks();
      const firstReachedFile = place.at('said', 'first-xprintidle-reached');
      const firstReachedMark = place.mark('first-xprintidle-reached');
      place.does(
        'xprintidle',
        `if [ "$server" = ${before[SERVER]} ]; then
  if [ ! -e ${firstReachedMark} ]; then
    echo "$$" > ${firstReachedMark}
    ${place.waitsFor('release-first-xprintidle')}
  fi
  ${place.timeIsUp()}
fi`,
      );
      atEnd(t, () => place.letGo('release-first-xprintidle'));

      watchSleep.letGo();

      let timeoutPid = null;
      await waitFor(() => {
        if (!fs.existsSync(firstReachedFile)) return false;
        const pid = hook.latestPid();
        if (pid === null || hook.ticksFor(pid) < 2) return false;
        timeoutPid = pid;
        return true;
      }, 'first timed-out xprintidle check to enter gate after fallback timeout recorded its initial deadline');

      const ticksAtJump = hook.ticksFor(timeoutPid);
      hook.jumpPidBy(timeoutPid, 10);

      await waitFor(
        () => !isAlive(timeoutPid) || hook.ticksFor(timeoutPid) >= ticksAtJump + 5,
        `fallback timeout (${timeoutPid}) to either exit prematurely on the +10s jump or keep polling past it`,
      );

      hook.clearOffset();
      place.letGo('release-first-xprintidle');

      const after = await place.up(Object.values(before));

      for (const name of THREE) {
        assert.notEqual(after[name], before[name], `${name} restarted`);
      }
      const limits = place.marks('limits');
      const xprintidleLimits = limits.filter((line) => /\bxprintidle\b/.test(line));
      assert.ok(
        xprintidleLimits.length >= 3,
        `expected at least 3 recorded xprintidle timeout limits, got ${xprintidleLimits.length}: ${JSON.stringify(limits)}`,
      );
    });

    // AC2 (forward monotonic jump): fallback bin/timeout ignores a +10s forward Time::HiRes::time()
    // jump and lets a gated command finish with exit code 0 instead of prematurely exiting 124.
    test('fallback timeout ignores a +10s forward Time::HiRes::time() jump and lets a gated command exit 0', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanTemplatePlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      hook.freezeClocks();
      const reachedFile = place.at('said', 'gated-cmd-reached');
      const cmdScript = place.at('said', 'gated-cmd.sh');
      place.program(
        cmdScript,
        `echo "$$" > ${place.mark('gated-cmd-reached')}\n${place.waitsFor('release-gated-cmd')}\necho completed`,
      );
      atEnd(t, () => place.letGo('release-gated-cmd'));

      const run = place.launch('timeout', ['-k', '1', '5', 'sh', cmdScript], { env: hook.env });
      let settled = false;
      run.ended.then(() => {
        settled = true;
      });

      await waitFor(
        () => settled || (fs.existsSync(reachedFile) && hook.ticksFor(run.pid) >= 2),
        'gated command to start and fallback timeout to record its initial deadline and begin polling',
      );
      assert.equal(settled, false, 'fallback timeout must not exit before the clock jump is injected');

      const ticksAtJump = hook.ticksFor(run.pid);
      hook.jumpPidBy(run.pid, 10);

      await waitFor(
        () => settled || hook.ticksFor(run.pid) >= ticksAtJump + 5,
        'fallback timeout to complete poll iterations past the +10s jump or exit prematurely',
      );

      place.letGo('release-gated-cmd');
      const result = await run.ended;

      assert.equal(result.code, 0, `expected gated command to exit 0 across +10s wall-clock jump, got ${result.code}: ${result.output}`);
      assert.equal(result.output.trim(), 'completed', `expected command output "completed", got ${JSON.stringify(result.output)}`);
    });

    // AC2 (monotonic deadline expiry): fallback bin/timeout computes its deadline and current
    // time on the same monotonic clock — staying alive at +4s and terminating with exit 124
    // once monotonic time advances past the 5s limit (without SIGALRM or real-time sleeps).
    test('fallback timeout stays alive at +4s and terminates with exit 124 when monotonic time passes 5s', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanTemplatePlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      hook.freezeClocks();
      const reachedFile = place.at('said', 'mono-deadline-cmd-reached');
      const cmdScript = place.at('said', 'mono-deadline-cmd.sh');
      place.program(
        cmdScript,
        `echo "$$" > ${place.mark('mono-deadline-cmd-reached')}\n${place.waitsFor('release-mono-deadline-cmd')}\necho completed`,
      );
      atEnd(t, () => place.letGo('release-mono-deadline-cmd'));

      const run = place.launch('timeout', ['-k', '1', '5', 'sh', cmdScript], { env: hook.env });
      let settled = false;
      run.ended.then(() => {
        settled = true;
      });

      await waitFor(
        () => settled || (fs.existsSync(reachedFile) && hook.ticksFor(run.pid) >= 2),
        'gated command to start and fallback timeout to record its initial deadline and begin polling',
      );
      assert.equal(settled, false, 'fallback timeout must not exit before monotonic time advances');

      const ticksBeforeBoundary = hook.ticksFor(run.pid);
      hook.advanceMonoPidBy(run.pid, 4);
      await waitFor(
        () => settled || hook.ticksFor(run.pid) >= ticksBeforeBoundary + 5,
        'fallback timeout to poll past +4s monotonic advance without expiring early',
      );
      assert.equal(settled, false, 'fallback timeout must remain running at +4s (below the 5s deadline)');

      const ticksAtExpiry = hook.ticksFor(run.pid);
      hook.advanceMonoPidBy(run.pid, 5.5);
      await waitFor(
        () => settled || hook.ticksFor(run.pid) >= ticksAtExpiry + 40,
        'fallback timeout to terminate the gated command once monotonic time passes +5s',
      );

      const exitedOnExpiry = settled;
      place.letGo('release-mono-deadline-cmd');
      const result = await run.ended;

      assert.equal(
        exitedOnExpiry,
        true,
        `expected fallback timeout to terminate gated command once monotonic time reached +5.5s, but it kept polling and exited ${result.code}`,
      );
      assert.equal(result.code, 124, `expected monotonic deadline expiry exit code 124, got ${result.code}: ${result.output}`);
    });

    // AC2 (backward jump + SIGALRM): fallback bin/timeout still terminates a command on SIGALRM
    // with exit code 124 and records the limit when Time::HiRes::time() jumps backward -60s.
    test('fallback timeout still terminates a command on SIGALRM with exit 124 and records the limit under a -60s backward Time::HiRes::time() jump', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanTemplatePlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      hook.freezeClocks();
      const reachedFile = place.at('said', 'timeup-cmd-reached');
      const cmdScript = place.at('said', 'timeup-cmd.sh');
      place.program(
        cmdScript,
        `echo "$$" > ${place.mark('timeup-cmd-reached')}\n${place.waitsFor('release-timeup-cmd')}\n${place.timeIsUp()}`,
      );
      atEnd(t, () => place.letGo('release-timeup-cmd'));

      const run = place.launch('timeout', ['-k', '1', '5', 'sh', cmdScript], { env: hook.env });
      let settled = false;
      run.ended.then(() => {
        settled = true;
      });

      await waitFor(
        () => settled || (fs.existsSync(reachedFile) && hook.ticksFor(run.pid) >= 2),
        'timeIsUp command to start and fallback timeout to begin polling',
      );
      assert.equal(settled, false, 'fallback timeout must not exit before SIGALRM');

      const ticksAtJump = hook.ticksFor(run.pid);
      hook.jumpPidBy(run.pid, -60);

      await waitFor(
        () => settled || hook.ticksFor(run.pid) >= ticksAtJump + 3,
        'fallback timeout to poll past the -60s backward wall-clock jump',
      );

      place.letGo('release-timeup-cmd');
      const result = await run.ended;

      assert.equal(result.code, 124, `expected SIGALRM timeout exit code 124, got ${result.code}: ${result.output}`);
      const limits = place.marks('limits');
      assert.equal(limits.length, 1, `expected 1 recorded timeout limit, got: ${JSON.stringify(limits)}`);
      assert.match(limits[0], /timeout -k 1 5 sh /, `recorded limit should include timeout invocation: ${JSON.stringify(limits)}`);
    });

    // AC3: End-to-end desktop.sh + fallback bin/timeout under a backward clock step before
    // timeIsUp() still requires 3 timed-out checks and records at least 3 xprintidle limits.
    test('desktop.sh under fallback timeout records all 3 xprintidle limits after a backward clock step before timeIsUp()', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanDesktopPlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      place.clockAt(BASE_MS);
      place.desktop();
      const before = await place.up();
      assert.equal(place.began(), BASE_MS, 'server start time should match initial clock');

      let watchSleep = place.holdSleeps('10');
      atEnd(t, () => watchSleep.letGo());
      await waitFor(() => watchSleep.held().length >= 1, 'desktop.sh to pause at sleep 10 before backward clock step');

      const heldBefore = watchSleep.held().length;
      const answeredBefore = place.marks('answered').length;
      place.clockAt(BASE_MS - 100);

      watchSleep.letGo();
      watchSleep = place.holdSleeps('10');

      await waitFor(
        () => place.marks('answered').length > answeredBefore && watchSleep.held().length > heldBefore,
        'one watch() xprintidle check under backward clock step to complete and pause at the next sleep 10',
      );

      place.clockAt(BASE_MS);
      place.does('xprintidle', `if [ "$server" = ${before[SERVER]} ]; then\n${place.timeIsUp()}\nfi`);
      watchSleep.letGo();

      const after = await place.up(Object.values(before));

      for (const name of THREE) {
        assert.notEqual(after[name], before[name], `${name} restarted`);
      }
      const limits = place.marks('limits');
      const xprintidleLimits = limits.filter((line) => /\bxprintidle\b/.test(line));
      assert.ok(
        xprintidleLimits.length >= 3,
        `expected at least 3 recorded xprintidle timeout limits, got ${xprintidleLimits.length}: ${JSON.stringify(limits)}`,
      );
    });

    // AC4 (case 1 + positive contrast): direct bin/xprintidle clamps idle to '0' when clock
    // steps earlier than server start (`began`), while still reporting positive elapsed ms.
    test('xprintidle clamps idle time to 0 when the clock is earlier than server start', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanDesktopPlace(t, { systemPath: noTimeoutDir });
      place.clockAt(BASE_MS);
      place.desktop();
      await place.up();

      const watchSleep = place.holdSleeps('10');
      atEnd(t, () => watchSleep.letGo());
      await waitFor(() => watchSleep.held().length >= 1, 'desktop.sh watch() loop to pause before direct xprintidle checks');

      place.clockAt(BASE_MS + 150);
      const positive = await runXprintidle(place);
      assert.equal(positive.code, 0, `positive xprintidle check should exit 0: ${positive.output}`);
      assert.equal(positive.output.trim(), '150', 'positive elapsed time since server start should be reported');

      place.clockAt(BASE_MS - 250);
      const backward = await runXprintidle(place);
      assert.equal(backward.code, 0, `backward xprintidle check should exit 0: ${backward.output}`);
      assert.match(backward.output.trim(), /^[0-9]+$/, `xprintidle output must be non-negative digits, got ${JSON.stringify(backward.output.trim())}`);
      assert.equal(backward.output.trim(), '0', `expected idle clamped to '0' when clock < began, got ${JSON.stringify(backward.output.trim())}`);
    });

    // AC4 (cases 2 & 3): direct bin/xprintidle clamps idle to '0' when clock is earlier than
    // last input (`inputAt`), and prints positive elapsed ms ('400') when clock is after `inputAt`.
    test('xprintidle clamps idle time to 0 when the clock is earlier than last input and reports positive elapsed ms after input', async (t) => {
      const noTimeoutDir = await makeNoTimeoutDir(t);
      const place = await makeCleanDesktopPlace(t, { systemPath: noTimeoutDir });
      place.clockAt(BASE_MS);
      place.desktop();
      await place.up();

      const watchSleep = place.holdSleeps('10');
      atEnd(t, () => watchSleep.letGo());
      await waitFor(() => watchSleep.held().length >= 1, 'desktop.sh watch() loop to pause before direct xprintidle checks');

      place.inputAt(BASE_MS + 5000);
      place.clockAt(BASE_MS + 5400);
      const positive = await runXprintidle(place);
      assert.equal(positive.code, 0, `positive xprintidle check should exit 0: ${positive.output}`);
      assert.equal(positive.output.trim(), '400', 'expected 400ms elapsed since inputAt');

      place.clockAt(BASE_MS + 1000);
      const backward = await runXprintidle(place);
      assert.equal(backward.code, 0, `backward xprintidle check should exit 0: ${backward.output}`);
      assert.match(backward.output.trim(), /^[0-9]+$/, `xprintidle output must be non-negative digits, got ${JSON.stringify(backward.output.trim())}`);
      assert.equal(backward.output.trim(), '0', `expected idle clamped to '0' when clock < inputAt, got ${JSON.stringify(backward.output.trim())}`);
    });

    // AC5: interrupting a desktop run with noTimeoutDir via SIGTERM (143) or SIGINT (130)
    // leaves zero surviving processes, removes noTimeoutDir and place.root synchronously,
    // and leaves the isolated TMPDIR completely empty.
    for (const [signal, expectedCode] of [
      ['SIGTERM', 128 + os.constants.signals.SIGTERM],
      ['SIGINT', 128 + os.constants.signals.SIGINT],
    ]) {
      test(`stopping a desktop run with noTimeoutDir via ${signal} exits ${expectedCode}, leaves zero surviving processes, and leaves isolated TMPDIR empty`, async (t) => {
        const isolatedTmp = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'orca-issue82-tmp-')));
        let disarmIsolatedTmp = armDirRemovalOnStop(isolatedTmp);
        let marksDir = null;
        let disarmMarks = null;
        // Registered before `startRun` so LIFO `atEnd` disarms `onStop` only after `startRun`
        // stops the sub-run and `temporaryFolder(t)` / `rm` remove the directories.
        atEnd(t, async () => {
          await fs.promises.rm(isolatedTmp, { recursive: true, force: true, maxRetries: 20 });
          disarmIsolatedTmp?.();
          disarmMarks?.();
          if (marksDir !== null) claimedWorkspaceRoots.delete(marksDir);
        });

        const releaseWatch = watchUnclaimedWorkspaceRoots();
        atEnd(t, releaseWatch);

        const run = await startRun(t, '../../template-timeout-limits-race.test.js', {
          ISSUE82_TEARDOWN_SUBRUN: '1',
          TMPDIR: isolatedTmp,
        });
        disarmIsolatedTmp();
        disarmIsolatedTmp = armDirRemovalOnStop(isolatedTmp);
        marksDir = run.marks;
        claimedWorkspaceRoots.add(marksDir);
        disarmMarks = armDirRemovalOnStop(marksDir);

        const ready = await run.marked('ready');
        const guards = [
          ...(await guardsOf(ready.desktopPid)),
          ...(await guardsOf(ready.root)),
        ];

        endsWithTheRun(t, ready.desktopPid, atEnd);
        endsAlone(t, ready.desktopPid);
        for (const pid of ready.pids) endsAlone(t, pid);
        for (const guard of guards) endsAlone(t, guard);
        atEnd(t, async () => {
          fs.rmSync(ready.noTimeoutDir, { recursive: true, force: true, maxRetries: 20 });
          fs.rmSync(ready.root, { recursive: true, force: true, maxRetries: 20 });
          for (const target of [-ready.desktopPid, ready.desktopPid, ...ready.pids, ...guards]) {
            try {
              process.kill(target, 'SIGKILL');
            } catch {}
          }
          await until(
            () => !isGroupThere(ready.desktopPid) && !ready.pids.some(isThere) && !guards.some(isThere),
            'sub-run desktop processes and guards to be cleaned up',
          );
        });

        assert.equal(fs.existsSync(ready.noTimeoutDir), true, `noTimeoutDir (${ready.noTimeoutDir}) must exist before ${signal}`);
        assert.equal(fs.existsSync(ready.root), true, `place root (${ready.root}) must exist before ${signal}`);
        assert.equal(isGroupThere(ready.desktopPid), true, `desktop process group (${ready.desktopPid}) must be alive before ${signal}`);

        if (signal === 'SIGTERM') {
          run.stop();
        } else {
          assert.ok(
            ready.runPgid > 1 && ready.runPgid !== currentPgid(),
            `sub-run must have its own process group (${ready.runPgid})`,
          );
          process.kill(-ready.runPgid, signal);
        }

        const ended = await run.end();
        assert.equal(ended.code, expectedCode, `stopped run must exit ${expectedCode}\n${run.shown()}`);
        assert.equal(
          fs.existsSync(ready.noTimeoutDir),
          false,
          `noTimeoutDir (${ready.noTimeoutDir}) must be removed synchronously on ${signal}`,
        );
        assert.equal(
          fs.existsSync(ready.root),
          false,
          `place root (${ready.root}) must be removed synchronously on ${signal}`,
        );
        assert.deepEqual(
          fs.readdirSync(isolatedTmp),
          [],
          `isolated TMPDIR (${isolatedTmp}) must be completely empty after ${signal}`,
        );

        await until(
          () => !isGroupThere(ready.desktopPid) && !ready.pids.some(isThere),
          `desktop process group (${ready.desktopPid}) and processes (${ready.pids}) to exit after ${signal}`,
        );
        assert.equal(isGroupThere(ready.desktopPid), false, `desktop process group (${ready.desktopPid}) survived ${signal}`);
        for (const pid of ready.pids) {
          assert.equal(isThere(pid), false, `desktop process (${pid}) survived ${signal}`);
        }
        if (guards.length > 0) {
          await until(() => !guards.some(isThere), `guards (${guards}) to exit after ${signal}`);
        }
      });
    }
  });
}
