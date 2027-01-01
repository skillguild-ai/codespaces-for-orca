// Issue 49: missing connection counts and 45-second in-progress replies in server tests.
// Seam: makeServerPlace + the real program bin/server.js over standard input and output, with stand-ins for
// `gh`, `orca` and `ssh`. Tests simulate real wall-clock passage with zero sleep by shifting the shared
// `small github/clock runs since` marker backward when (and only when) it exists.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { codeIn, makeServerPlace, PERSONS_CONFIG, planIn, tells, test, WORDS } from './helpers/server-place.js';
import { atEnd, SECOND, until } from './helpers/world.js';
import { onStop } from './helpers/waiting.js';

const OTHER = 'octo-person/other';
const UNSEEN = 'octo-person/not-there';
const NOT_CHECKED = /\bnot (?:\w+ )?checked\b|\b(?:could|can) ?not (?:be )?check(?:ed)?\b/i;

/** What the check script says on the Codespace (core/access.sh). */
const WORKS = { access: 1, read: true, push: true, reason: null, said: null };
const ONLY_READS = { ...WORKS, push: false, reason: 'not-allowed', said: 'Write access not granted.' };
const NO_TOKEN = { ...WORKS, read: false, push: false, reason: 'no-token' };

const plain = (text) => text.replace(/\s+/g, ' ').toLowerCase();
const shQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
const clockRunsSincePath = (place) => path.join(place.world.root, 'small github', 'clock runs since');

/**
 * Simulates `ms` of real wall-clock passage without sleeping by shifting the shared `clock runs since` marker
 * backward if (and only if) the small GitHub clock is running. Returns whether the marker existed and was shifted.
 */
function simulateWallClockPassage(place, ms) {
  const marker = clockRunsSincePath(place);
  if (!fs.existsSync(marker)) return false;
  const text = fs.readFileSync(marker, 'utf8').trim();
  const since = Number(text);
  assert.ok(Number.isFinite(since), `numeric clock runs since marker: ${JSON.stringify(text)}`);
  const temp = `${marker}.shift-${process.pid}`;
  fs.writeFileSync(temp, String(since - ms));
  fs.renameSync(temp, marker);
  return true;
}

/** Asserts the check text appears in `text` (and records the verification connection, as server-access.test.js does). */
async function hasCheck(place, text, repository = OTHER) {
  const check = await place.core().checkAccess(place.ours.name, repository, { connection: [path.join(place.world.root, 'ssh')] });
  assert.ok(plain(text).includes(plain(check.text)), `expected check text "${check.text}" in:\n${text}`);
}

const STOP_WAIT_ARRAY = new Int32Array(new SharedArrayBuffer(4));

/**
 * Cleanup-only synchronous wait used exclusively inside `onStop` teardown so held stand-ins observe
 * `over` / `release-<point>` and finish exiting before `place.world.root` is removed. Never used to
 * decide any test pass or fail.
 */
function waitBrieflyForCleanExit(isSettled, maxMs = 500, stepMs = 5) {
  const maxTicks = Math.ceil(maxMs / stepMs);
  for (let tick = 0; tick < maxTicks && !isSettled(); tick += 1) {
    Atomics.wait(STOP_WAIT_ARRAY, 0, 0, stepMs);
  }
}

/**
 * Wraps `makeServerPlace` with synchronous `onStop` teardown (disarmed in `atEnd`) so an interrupt
 * (`SIGINT`/`SIGTERM`, even sent directly to the test process) marks `over`, releases all gates/holds,
 * stops only live started server handles, waits briefly for active held stand-ins to finish exiting
 * cleanly while `place.world.root` is still on disk, and then removes `place.world.root`.
 */
async function makeCleanServerPlace(t, options) {
  const place = await makeServerPlace(t, options);
  const smallGitHub = path.join(place.world.root, 'small github');
  const startedServers = new Set();
  const baseServer = place.server;
  place.server = (who, serverOptions) => {
    const srv = baseServer(who, serverOptions);
    startedServers.add(srv);
    return srv;
  };

  const stopHooks = [];
  const onTestStop = (work) => {
    stopHooks.push(work);
  };

  const readCalls = () => {
    try {
      const raw = fs.readFileSync(path.join(smallGitHub, 'calls.jsonl'), 'utf8');
      const parsed = [];
      for (const line of raw.split('\n')) {
        if (!line) continue;
        try {
          parsed.push(JSON.parse(line));
        } catch {}
      }
      return parsed;
    } catch {
      return [];
    }
  };
  const isValidChildPid = (pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid;

  // Explicitly tracked active holds only: armed right before starting a held call and cleared as soon as
  // that call settles. On interrupt, each active hold is released via its marker and awaited until its
  // stand-in writes its exit marker (`calls.jsonl` `end` event for `gh`, or `look-done-*` for `ssh`)
  // before `place.world.root` is removed.
  const activeHolds = new Set();
  let lookHoldSeq = 0;

  const trackGhHold = (point) => {
    const reachedFile = path.join(smallGitHub, `reached-${point}`);
    const pidFile = path.join(smallGitHub, `pid-${point}`);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      place.world.release(point);
    };
    const hold = {
      release,
      isSettled() {
        if (!fs.existsSync(reachedFile) && !fs.existsSync(pidFile)) return true;
        let pid;
        try {
          pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        } catch {
          return true;
        }
        if (!isValidChildPid(pid)) return true;
        return readCalls().some((line) => line.event === 'end' && line.pid === pid);
      },
    };
    activeHolds.add(hold);
    atEnd(t, release);
    const clear = () => {
      activeHolds.delete(hold);
    };
    return { release, clear };
  };

  const trackLookHold = () => {
    lookHoldSeq += 1;
    const lookDone = path.join(place.world.root, `look-done-${lookHoldSeq}`);
    const reachedFile = path.join(smallGitHub, 'reached-look');
    const heldFile = path.join(smallGitHub, 'held-look');
    const binSsh = path.join(place.world.root, 'bin', 'ssh');
    const realSsh = path.join(place.world.root, 'ssh');
    const script = [
      '#!/bin/sh',
      'for word; do',
      '  if [ "$word" = -G ]; then',
      '    exec /usr/bin/ssh "$@"',
      '  fi',
      'done',
      `${shQuote(realSsh)} "$@"`,
      'rc=$?',
      `{ true > ${shQuote(lookDone)}; } 2>/dev/null || true`,
      'exit "$rc"',
      '',
    ].join('\n');
    const nextBinSsh = `${binSsh}.tracked`;
    fs.writeFileSync(nextBinSsh, script, { mode: 0o755 });
    fs.renameSync(nextBinSsh, binSsh);

    place.world.holdLook();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      place.world.release('look');
    };
    const hold = {
      release,
      isSettled() {
        if (fs.existsSync(lookDone)) return true;
        if (!fs.existsSync(reachedFile) && !fs.existsSync(heldFile)) return true;
        return false;
      },
    };
    activeHolds.add(hold);
    atEnd(t, release);
    const clear = () => {
      activeHolds.delete(hold);
    };
    return { release, clear };
  };

  const disarmStop = onStop(() => {
    try {
      place.world.mark('over');
    } catch {}
    for (const hook of stopHooks) {
      try {
        hook();
      } catch {}
    }
    for (const hold of [...activeHolds]) {
      try {
        hold.release();
      } catch {}
    }
    for (const srv of startedServers) {
      if (srv.exited()) continue;
      try {
        srv.kill().catch(() => {});
      } catch {}
    }
    waitBrieflyForCleanExit(() =>
      [...activeHolds].every((hold) => {
        try {
          return hold.isSettled();
        } catch {
          return true;
        }
      }),
    );
    try {
      fs.rmSync(place.world.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 10 });
    } catch {}
  });

  // `t.after` runs in FIFO order after `atEnd`'s single hook finishes removing `place.world.root`,
  // so `onStop` stays armed even if a signal arrives mid-teardown.
  t.after(() => {
    disarmStop();
  });

  return Object.assign(place, { onTestStop, trackGhHold, trackLookHold });
}

/**
 * Gates `ssh -G` invocations in `place`'s `bin/ssh` behind a FIFO inside the test's own temp folder.
 * Excludes new readers by unlinking the FIFO while the keeper writer fd is still open, then wakes
 * already-open readers before closing the keeper fd. On interrupt, the wrapper exits cleanly without
 * calling `/usr/bin/ssh`.
 */
function gateSshResolve(t, place) {
  const gateFifo = path.join(place.world.root, 'ssh-g-gate.fifo');
  const gateReached = path.join(place.world.root, 'ssh-g-reached');
  const gateReleased = path.join(place.world.root, 'ssh-g-released');
  const gateStopped = path.join(place.world.root, 'ssh-g-stopped');
  const mkfifo = spawnSync('mkfifo', [gateFifo], { encoding: 'utf8' });
  assert.equal(mkfifo.status, 0, `mkfifo failed: ${mkfifo.stderr}`);

  let keeperFd = fs.openSync(gateFifo, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      fs.writeFileSync(gateReleased, '');
    } catch {}
    // Unlink before closing keeperFd so no concurrent shell can open the FIFO with zero writers.
    try {
      fs.rmSync(gateFifo, { force: true });
    } catch {}
    if (keeperFd !== null) {
      try {
        fs.writeSync(keeperFd, '\n'.repeat(16));
      } catch {}
      try {
        fs.closeSync(keeperFd);
      } catch {}
      keeperFd = null;
    }
  };
  const stop = () => {
    try {
      fs.writeFileSync(gateStopped, '');
    } catch {}
    release();
  };
  place.onTestStop(stop);
  atEnd(t, release);

  const binSsh = path.join(place.world.root, 'bin', 'ssh');
  const realSsh = path.join(place.world.root, 'ssh');
  const script = [
    '#!/bin/sh',
    'for word; do',
    '  if [ "$word" = -G ]; then',
    `    if [ ! -e ${shQuote(gateReleased)} ] && [ -d ${shQuote(place.world.root)} ]; then`,
    `      { true > ${shQuote(gateReached)}; } 2>/dev/null || true`,
    `      if [ ! -e ${shQuote(gateReleased)} ] && [ -d ${shQuote(place.world.root)} ]; then`,
    `        { read _ < ${shQuote(gateFifo)}; } 2>/dev/null || true`,
    '      fi',
    '    fi',
    `    if [ -e ${shQuote(gateStopped)} ] || [ ! -d ${shQuote(place.world.root)} ]; then exit 0; fi`,
    '    exec /usr/bin/ssh "$@"',
    '  fi',
    'done',
    `exec ${shQuote(realSsh)} "$@"`,
    '',
  ].join('\n');
  const nextBinSsh = `${binSsh}.gated`;
  fs.writeFileSync(nextBinSsh, script, { mode: 0o755 });
  fs.renameSync(nextBinSsh, binSsh);

  return {
    reached: () => fs.existsSync(gateReached),
    release,
  };
}

describe('Issue 49: server fixture clock isolation for connection counts and replies', () => {
  test('default makeServerPlace keeps the simulated clock standing during codespace_access count sequence (45s in-progress path)', async (t) => {
    const place = await makeCleanServerPlace(t);
    const clockStart = place.world.now();

    // Iteration 1 + hasCheck records 2 connections.
    place.world.lookSays(WORKS);
    const firstText = tells(await place.ranger('codespace_access', { codespace: place.ours.name, repository: OTHER }));
    await hasCheck(place, firstText);
    assert.equal(place.world.looks().length, 2, `initial check and hasCheck record 2 connections; first response:\n${firstText}`);

    // Iteration 2: hold the first gh call and simulate 45s of wall-clock passage if the clock is running.
    place.world.lookSays(ONLY_READS);
    place.world.change((state) => {
      state.holdCall = { number: 1, when: 'before' };
    });
    const hold = place.trackGhHold('call');

    const secondCall = place.ranger('codespace_access', { codespace: place.ours.name, repository: OTHER, push: false });
    let secondAnswer;
    try {
      try {
        await place.world.reached('call', secondCall);
        const shifted = simulateWallClockPassage(place, 45 * SECOND);
        if (shifted) await secondCall;
      } finally {
        hold.release();
      }
      secondAnswer = await secondCall;
    } finally {
      hold.clear();
    }

    const secondText = tells(secondAnswer);
    assert.doesNotMatch(secondText, /\bunder way\b/i, `expected completed check, not in-progress reply:\n${secondText}`);
    assert.doesNotMatch(secondText, NOT_CHECKED, `expected completed check, not skipped check:\n${secondText}`);
    assert.equal(place.world.looks().length, 3, `expected 3 recorded connections; response was:\n${secondText}`);
    await hasCheck(place, secondText);
    assert.equal(place.world.now() - clockStart, 0, 'simulated clock should not advance from wall-clock passage');
  });

  test('default makeServerPlace prevents ssh -G 20s wall-clock timeout from silently dropping the 3rd connection', async (t) => {
    const place = await makeCleanServerPlace(t);
    const clockStart = place.world.now();

    // Iteration 1 + hasCheck records 2 connections.
    place.world.lookSays(WORKS);
    const firstText = tells(await place.ranger('codespace_access', { codespace: place.ours.name, repository: OTHER }));
    await hasCheck(place, firstText);
    assert.equal(place.world.looks().length, 2, `initial check and hasCheck record 2 connections; first response:\n${firstText}`);

    // Gate ssh -G for iteration 2 and simulate 20s of wall-clock passage if the clock is running.
    place.world.lookSays(ONLY_READS);
    const gate = gateSshResolve(t, place);
    const secondCall = place.ranger('codespace_access', { codespace: place.ours.name, repository: OTHER, push: false });
    let settled = false;
    secondCall.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    try {
      await until(() => {
        if (gate.reached()) return true;
        assert.ok(!settled, 'codespace_access ended before ssh -G reached the gate');
        return false;
      }, 'ssh -G to reach the FIFO gate');
      const shifted = simulateWallClockPassage(place, 20 * SECOND);
      if (shifted) await secondCall;
    } finally {
      gate.release();
    }

    const secondText = tells(await secondCall);
    assert.doesNotMatch(secondText, NOT_CHECKED, `expected completed check, not ssh -G timeout:\n${secondText}`);
    assert.equal(place.world.looks().length, 3, `expected 3 recorded connections; response was:\n${secondText}`);
    await hasCheck(place, secondText);
    assert.equal(place.world.now() - clockStart, 0, 'simulated clock should not advance from wall-clock passage');
  });

  test('default makeServerPlace prevents wall-clock leakage from causing a 45s in-progress reply on unseen-repository codespace_access', async (t) => {
    const place = await makeCleanServerPlace(t);
    const clockStart = place.world.now();

    place.world.lookSays(NO_TOKEN);
    place.world.change((state) => {
      state.holdCall = { number: 1, when: 'before' };
    });
    const hold = place.trackGhHold('call');

    const accessCall = place.ranger('codespace_access', { codespace: place.ours.name, repository: UNSEEN });
    let accessAnswer;
    try {
      try {
        await place.world.reached('call', accessCall);
        const shifted = simulateWallClockPassage(place, 45 * SECOND);
        if (shifted) await accessCall;
      } finally {
        hold.release();
      }
      accessAnswer = await accessCall;
    } finally {
      hold.clear();
    }

    const text = tells(accessAnswer, UNSEEN);
    assert.doesNotMatch(text, /\bunder way\b/i, `expected completed check for ${UNSEEN}, not in-progress reply:\n${text}`);
    assert.equal(place.world.looks().length, 1, `expected 1 recorded connection; response was:\n${text}`);
    await hasCheck(place, text, UNSEEN);
    assert.equal(place.world.now() - clockStart, 0, 'simulated clock should not advance from wall-clock passage');
  });

  test('default makeServerPlace prevents 35s wall-clock leakage plus 10s delete-poll wait from returning a 45s in-progress reply instead of SSH config diff', async (t) => {
    const place = await makeCleanServerPlace(t);
    place.writeConfig(place.config().replace('  ForwardAgent no\n', '  ForwardAgent no\n  Compression yes\n'));
    const plan = planIn(tells(await place.ranger('codespace_delete', { codespace: place.ours.name })));

    const clockBeforeYes = place.world.now();
    place.world.change((state) => {
      state.holdAt = 'DELETE';
    });
    const hold = place.trackGhHold('DELETE');

    const yesCall = place.ranger('codespace_yes', { plan, words: WORDS });
    let yesAnswer;
    try {
      try {
        await place.world.reached('DELETE', yesCall);
        simulateWallClockPassage(place, 35 * SECOND);
      } finally {
        hold.release();
      }
      yesAnswer = await yesCall;
    } finally {
      hold.clear();
    }

    const { text } = yesAnswer;
    assert.doesNotMatch(text ?? '', /\bunder way\b/i, `expected SSH config diff, not in-progress reply:\n${text}`);
    assert.match(text ?? '', /\+ +Compression yes/, `expected SSH config difference in:\n${text}`);
    assert.equal(place.onGitHub(), null);
    assert.deepEqual(place.hosts(), ['cs-one']);
    assert.equal(place.world.now() - clockBeforeYes, 10_000, 'simulated clock should advance by exactly 10_000 ms (2 x 5_000 ms delete-poll waits, +0 ms drift)');

    tells(await place.ranger('codespace_yes', { plan, words: WORDS, agreedTo: codeIn(text) }));
    assert.equal(place.config(), PERSONS_CONFIG);
    assert.deepEqual(place.orders(), ['DELETE']);
  });

  test('control: default makeServerPlace still enforces the 45-second Under way reply when simulated time advances explicitly', async (t) => {
    const place = await makeCleanServerPlace(t);
    place.world.lookSays(WORKS);
    const hold = place.trackLookHold();

    const call = ['ranger', 'codespace_access', { codespace: place.ours.name, repository: OTHER }, { fly: false }];
    const first = place.call(...call);
    let secondAnswer;
    try {
      try {
        await place.world.reached('look', first);
        place.world.pass(45 * SECOND);
        tells(await first, /\bunder way\b/i, 'codespace_access');

        const second = place.call(...call);
        hold.release();
        secondAnswer = await place.fly(() => second);
      } finally {
        hold.release();
      }
    } finally {
      hold.clear();
    }

    const text = tells(secondAnswer);
    assert.equal(place.world.looks().length, 1, `expected 1 recorded connection; response was:\n${text}`);
    await hasCheck(place, text);
  });

  test('control: explicit clockRuns: true still creates a running clock whose marker advances world.now()', async (t) => {
    const place = await makeCleanServerPlace(t, { clockRuns: true });
    assert.equal(fs.existsSync(clockRunsSincePath(place)), true, 'clockRuns: true should create the running-clock marker');

    const before = place.world.now();
    assert.equal(simulateWallClockPassage(place, 45 * SECOND), true, 'running-clock marker should be present and shifted');
    const elapsed = place.world.now() - before;
    assert.ok(elapsed >= 45 * SECOND, `expected world.now() to advance by at least 45_000 ms, got ${elapsed} ms`);
  });
});
