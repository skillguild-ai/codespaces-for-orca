// Issue 82: deterministic regression and acceptance tests for fallback `timeout` monotonic
// clock handling and `xprintidle` non-negative clamping under `desktop.sh` when system
// `timeout` is absent.
// Seams: `makeDesktopPlace(t, { systemPath })`, `makeTemplatePlace(t, { systemPath })`,
// fallback `bin/timeout`, stand-in `bin/xprintidle`, and `template/desktop.sh`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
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

/**
 * Creates a temporary system directory symlinking tools from `dirs` EXCEPT `timeout`,
 * registering synchronous cleanup on both normal test end (`atEnd`) and `SIGTERM`/`SIGINT`
 * interruption (`onStop`).
 */
function makeNoTimeoutDir(t, dirs = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-no-timeout-')));
  const remove = () => fs.rmSync(dir, { recursive: true, force: true });
  const disarm = onStop(remove);
  atEnd(t, () => {
    disarm();
    remove();
  });

  const linked = new Set();
  const linkDir = (folder) => {
    let entries;
    try {
      entries = fs.readdirSync(folder);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name === 'timeout' || linked.has(name)) continue;
      fs.symlinkSync(path.join(folder, name), path.join(dir, name));
      linked.add(name);
    }
  };
  for (const folder of dirs) linkDir(folder);
  for (const tool of ['jq', 'git', 'curl', 'bash', 'sh']) {
    if (linked.has(tool)) continue;
    const found = findOnPath(process.env.PATH, tool);
    if (found) {
      fs.symlinkSync(found, path.join(dir, tool));
      linked.add(tool);
    }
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
  my $ticks_file = $ENV{CLOCK_JUMP_TICKS_FILE};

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

  my $read_offset = sub {
    return 0 unless defined $offset_file && -e $offset_file;
    local $!;
    open my $fh, '<', $offset_file or return 0;
    my $raw = <$fh>;
    close $fh;
    return 0 unless defined $raw && $raw =~ /^\\s*(\\d+)\\s+([+-]?\\d+(?:\\.\\d+)?)\\s*$/;
    return ($1 == $$) ? ($2 + 0) : 0;
  };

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

  no warnings 'redefine', 'prototype';
  *Time::HiRes::time = sub () {
    my $val = $orig_time->();
    $record_tick->('time');
    return $val + $read_offset->();
  };
  *Time::HiRes::gettimeofday = sub () {
    my $off = $read_offset->();
    $record_tick->('gettimeofday');
    if (wantarray) {
      my ($s, $us) = $orig_gettimeofday->();
      my $t = $s + $us / 1_000_000 + $off;
      my $ns = int($t);
      $ns-- if $t < $ns;
      my $nus = int(($t - $ns) * 1_000_000 + 0.5);
      if ($nus >= 1_000_000) {
        $ns++;
        $nus -= 1_000_000;
      }
      return ($ns, $nus);
    }
    return scalar($orig_gettimeofday->()) + $off;
  };
  *Time::HiRes::clock_gettime = sub (;$) {
    my $clk = @_ ? $_[0] : Time::HiRes::CLOCK_REALTIME();
    my $val = @_ ? $orig_clock_gettime->($clk) : $orig_clock_gettime->();
    $record_tick->("clock_gettime:$clk");
    return $realtime{$clk} ? ($val + $read_offset->()) : $val;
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
 * fallback `bin/timeout`. It injects PID-scoped wall-clock offsets into `Time::HiRes::time`,
 * `gettimeofday`, and `CLOCK_REALTIME` while leaving monotonic clocks untouched, and records
 * poll ticks across all `Time::HiRes` clock/sleep functions so tests never hang once
 * `bin/timeout` switches away from `Time::HiRes::time()`.
 */
function installClockJumpHook(place) {
  const libDir = place.at('said', 'perl-lib');
  const offsetFile = place.at('said', 'clock-jump-offset');
  const ticksFile = place.at('said', 'clock-jump-ticks');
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
      CLOCK_JUMP_TICKS_FILE: ticksFile,
    },
    clearTicks: () => fs.rmSync(ticksFile, { force: true }),
    clearOffset: () => fs.rmSync(offsetFile, { force: true }),
    jumpPidBy: (pid, seconds) => place.write(offsetFile, `${pid} ${seconds}\n`),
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
  test('sub-run: desktop place with noTimeoutDir runs until SIGTERM', async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t);
    const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
    const desktop = place.desktop();
    const up = await place.up();
    const runningPids = (await place.processes()).map((each) => each.pid);
    mark('ready', {
      root: place.root,
      noTimeoutDir,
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
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      Object.assign(place.env, hook.env);

      place.desktop();
      const before = await place.up();

      const watchSleep = place.holdSleeps('10');
      atEnd(t, () => watchSleep.letGo());
      await waitFor(() => watchSleep.held().length >= 1, 'desktop.sh to pause between watch() iterations');

      hook.clearTicks();
      const firstReached = place.at('said', 'first-xprintidle-reached');
      place.does(
        'xprintidle',
        `if [ "$server" = ${before[SERVER]} ]; then
  if [ ! -e '${firstReached}' ]; then
    echo "$$" > '${firstReached}'
    ${place.waitsFor('release-first-xprintidle')}
  fi
  ${place.timeIsUp()}
fi`,
      );
      atEnd(t, () => place.letGo('release-first-xprintidle'));

      watchSleep.letGo();

      let timeoutPid = null;
      await waitFor(() => {
        if (!fs.existsSync(firstReached)) return false;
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
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeTemplatePlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      const reached = place.at('said', 'gated-cmd-reached');
      const cmdScript = place.at('said', 'gated-cmd.sh');
      place.program(
        cmdScript,
        `echo "$$" > '${reached}'\n${place.waitsFor('release-gated-cmd')}\necho completed`,
      );
      atEnd(t, () => place.letGo('release-gated-cmd'));

      const run = place.launch('timeout', ['-k', '1', '5', 'sh', cmdScript], { env: hook.env });
      let settled = false;
      run.ended.then(() => {
        settled = true;
      });

      await waitFor(
        () => settled || (fs.existsSync(reached) && hook.ticksFor(run.pid) >= 2),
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

    // AC2 (backward jump + SIGALRM): fallback bin/timeout still terminates a command on SIGALRM
    // with exit code 124 and records the limit when Time::HiRes::time() jumps backward -60s.
    test('fallback timeout still terminates a command on SIGALRM with exit 124 and records the limit under a -60s backward Time::HiRes::time() jump', async (t) => {
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeTemplatePlace(t, { systemPath: noTimeoutDir });
      assertFallbackTimeout(place, noTimeoutDir);

      const hook = installClockJumpHook(place);
      const reached = place.at('said', 'timeup-cmd-reached');
      const cmdScript = place.at('said', 'timeup-cmd.sh');
      place.program(
        cmdScript,
        `echo "$$" > '${reached}'\n${place.waitsFor('release-timeup-cmd')}\n${place.timeIsUp()}`,
      );
      atEnd(t, () => place.letGo('release-timeup-cmd'));

      const run = place.launch('timeout', ['-k', '1', '5', 'sh', cmdScript], { env: hook.env });
      let settled = false;
      run.ended.then(() => {
        settled = true;
      });

      await waitFor(
        () => settled || (fs.existsSync(reached) && hook.ticksFor(run.pid) >= 2),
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
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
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
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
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
      const noTimeoutDir = makeNoTimeoutDir(t);
      const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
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

    // AC5: interrupting a desktop run with noTimeoutDir via SIGTERM exits 143, leaves zero
    // surviving processes, and synchronously removes noTimeoutDir.
    test('stopping a desktop run with noTimeoutDir via SIGTERM exits 143, leaves zero surviving processes, and removes noTimeoutDir synchronously', async (t) => {
      const run = await startRun(t, '../../template-timeout-limits-race.test.js', {
        ISSUE82_TEARDOWN_SUBRUN: '1',
      });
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
        fs.rmSync(ready.noTimeoutDir, { recursive: true, force: true });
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

      assert.equal(fs.existsSync(ready.noTimeoutDir), true, `noTimeoutDir (${ready.noTimeoutDir}) must exist before SIGTERM`);
      assert.equal(isGroupThere(ready.desktopPid), true, `desktop process group (${ready.desktopPid}) must be alive before SIGTERM`);

      run.stop();
      const ended = await run.end();
      assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `stopped run must exit 143\n${run.shown()}`);
      assert.equal(
        fs.existsSync(ready.noTimeoutDir),
        false,
        `noTimeoutDir (${ready.noTimeoutDir}) must be removed synchronously on SIGTERM`,
      );

      await until(
        () => !isGroupThere(ready.desktopPid) && !ready.pids.some(isThere),
        `desktop process group (${ready.desktopPid}) and processes (${ready.pids}) to exit after SIGTERM`,
      );
      assert.equal(isGroupThere(ready.desktopPid), false, `desktop process group (${ready.desktopPid}) survived SIGTERM`);
      for (const pid of ready.pids) {
        assert.equal(isThere(pid), false, `desktop process (${pid}) survived SIGTERM`);
      }
      if (guards.length > 0) {
        await until(() => !guards.some(isThere), `guards (${guards}) to exit after SIGTERM`);
      }
    });
  });
}
