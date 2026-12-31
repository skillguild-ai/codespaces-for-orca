// Issue 54: regression tests for missing system `timeout` (macOS < 27) in template/check test
// environments and bounded, informative failure of `desktop-place.js`'s `place.up()` without
// wall-clock timers.
// Seams: `makeTemplatePlace(t, { systemPath })`, `makeCodespace(t, { systemPath })`,
// `makeDesktopPlace(t, { systemPath })` + `place.up()`, and `makePlace(t, { systemDirs })` +
// `place.pathWithout(...)` driving the real `template/desktop.sh`, `template/start.sh`,
// `template/keeper.sh`, and `core/check.sh`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makePlace, reasons } from './helpers/check-place.js';
import { makeDesktopPlace, SERVER, THREE } from './helpers/desktop-place.js';
import { agents, makeCodespace, makeTemplatePlace, STATE, waitFor } from './helpers/template-place.js';
import { atEnd, isAlive } from './helpers/world.js';

const test = it;

/** Finds the first executable (or entry) named `name` along a PATH string, or null. */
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
 * Creates a temporary system directory symlinking tools from `dirs` EXCEPT `timeout`, simulating
 * macOS < 27 where `/usr/bin/timeout` does not exist.
 */
function makeNoTimeoutDir(t, dirs = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'], { probe = false } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orca-no-timeout-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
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
  // Ensure essential tools (never `timeout`) exist even on hosts where jq/git/curl live outside /usr/bin.
  for (const tool of ['jq', 'git', 'curl', 'bash', 'sh']) {
    if (linked.has(tool)) continue;
    const found = findOnPath(process.env.PATH, tool);
    if (found) {
      fs.symlinkSync(found, path.join(dir, tool));
      linked.add(tool);
    }
  }
  if (probe) {
    fs.writeFileSync(path.join(dir, 'orca-system-dir-probe'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  }
  assert.equal(fs.existsSync(path.join(dir, 'timeout')), false, 'simulated system dir must omit timeout');
  return dir;
}

/** Verifies `place.env.PATH` puts `${bin}` before `systemPath`, does not leak `/usr/bin`, and provides fallback `timeout`. */
function assertSystemPathHonored(place, noTimeoutDir) {
  const entries = (place.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  assert.ok(entries.includes(noTimeoutDir), `place.env.PATH must include systemPath (${noTimeoutDir}): ${place.env.PATH}`);
  assert.ok(!entries.includes('/usr/bin'), `place.env.PATH must not leak /usr/bin: ${place.env.PATH}`);
  const binIndex = entries.indexOf(place.at('bin'));
  const sysIndex = entries.indexOf(noTimeoutDir);
  assert.ok(binIndex !== -1 && binIndex < sysIndex, `place bin must precede systemPath in PATH: ${place.env.PATH}`);
  const timeoutBin = findOnPath(place.env.PATH, 'timeout');
  assert.ok(timeoutBin, `fallback timeout must exist on place.env.PATH: ${place.env.PATH}`);
  const hostTimeout = hostUsrBinTimeoutRealPath();
  if (hostTimeout) {
    assert.notEqual(fs.realpathSync(timeoutBin), hostTimeout, 'timeout must come from fallback stand-in, not host /usr/bin/timeout');
  }
}

/** Holds `lockFile` with another `flock` process until the returned async function releases it. */
async function holdLock(t, place, lockFile) {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const child = spawn('flock', [lockFile, process.execPath, '-e', 'process.stdout.write("held\\n"); setInterval(() => {}, 60_000)'], {
    env: place.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {} // already gone
    await closed;
  };
  atEnd(t, release);
  const [said] = await once(child.stdout, 'data');
  assert.equal(String(said), 'held\n');
  child.stdout.resume();
  return release;
}

/**
 * Races `upPromise` against an observable stall condition (no wall-clock timers).
 * If `upPromise` stays pending when `isStalled()` becomes true, `unblockIfStalled()` releases
 * the orphaned wait so the test fails cleanly with an assertion error instead of hanging.
 */
async function expectUpToReject(upPromise, isStalled, what, unblockIfStalled) {
  let settled = false;
  let outcome;
  const watchedUp = upPromise.then(
    (value) => {
      settled = true;
      outcome = { status: 'resolved', value };
    },
    (error) => {
      settled = true;
      outcome = { status: 'rejected', error };
    },
  );
  const stall = waitFor(async () => settled || (await isStalled()), what);

  await Promise.race([watchedUp, stall]);

  if (!settled) {
    settled = true;
    await stall;
    await unblockIfStalled();
    await watchedUp;
    assert.fail(`expected place.up() to reject (${what}), but it remained pending`);
  }

  await stall;

  if (outcome.status === 'resolved') {
    assert.fail(`expected place.up() to reject (${what}), but it resolved with ${JSON.stringify(outcome.value)}`);
  }
  return outcome.error;
}

describe('issue #54 (1): template test places without system timeout', { concurrency: 3 }, () => {
  // Requirement 1a: desktop startup under makeDesktopPlace with systemPath lacking timeout.
  test('makeDesktopPlace with systemPath lacking timeout honors systemPath and brings up the desktop', async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t);
    const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
    assertSystemPathHonored(place, noTimeoutDir);

    place.desktop();
    const up = await place.up();
    await place.looks();

    assert.deepEqual(Object.keys(up).sort(), [...THREE].sort());
    const counts = await place.running();
    for (const name of THREE) {
      assert.equal(counts[name].length, 1, `exactly one ${name} running`);
      assert.equal(counts[name][0], up[name], `${name} pid matches place.up()`);
    }
    assert.ok(place.marks('asked').length >= 1, 'xprintidle answered');
    assert.deepEqual(place.states(), {});
  });

  // Requirement 1b (desktop.sh): timeIsUp() works under fallback timeout and restarts all three desktop programs.
  test('desktop.sh restarts all three programs when xprintidle never answers under fallback timeout', async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t);
    const place = await makeDesktopPlace(t, { systemPath: noTimeoutDir });
    assertSystemPathHonored(place, noTimeoutDir);

    place.desktop();
    const before = await place.up();
    const askedBefore = place.marks('asked').length;

    place.does('xprintidle', `if [ "$server" = ${before[SERVER]} ]; then\n${place.timeIsUp()}\nfi`);
    const after = await place.up(Object.values(before));

    for (const name of THREE) assert.notEqual(after[name], before[name], `${name} restarted`);
    assert.ok(place.marks('asked').length - askedBefore >= 3, 'restarted after three timed-out checks');
    const limits = place.marks('limits');
    assert.ok(limits.length >= 3, `expected at least 3 recorded timeout limits, got: ${JSON.stringify(limits)}`);
    assert.ok(limits.some((line) => /\bxprintidle\b/.test(line)), `limits should record xprintidle: ${JSON.stringify(limits)}`);
  });

  // Requirement 1b (start.sh): stubborn and normal timeIsUp() work under fallback timeout, record limits, and leave no leaked processes.
  test('start.sh terminates stubborn hanging installer/tool checks under fallback timeout, records limits, and settles cleanly', async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t);
    const place = await makeCodespace(t, { systemPath: noTimeoutDir });
    assertSystemPathHonored(place, noTimeoutDir);

    place.choose('claude', 'codex', 'copilot', 'antigravity');
    const recordAndHang = (how) => `echo $$ >> ${place.mark('hung-pids')}\n${place.timeIsUp(how)}`;
    place.sites.claude.body = place.installer('claude', { first: recordAndHang({ stubborn: true }) });
    place.has('codex', { update: recordAndHang() });
    place.has('copilot', { works: recordAndHang({ stubborn: true }), update: 'exit 0' });

    await place.startAndSettle();

    const states = place.states();
    assert.deepEqual(
      [states.claude, states.codex, states.copilot, states.antigravity],
      ['failed', 'failed', 'failed', undefined],
      `unexpected tool states: ${JSON.stringify(states)}`,
    );
    assert.equal(await place.version('agy'), 'agy 1.0.0', 'non-hanging tool still installs under fallback timeout');
    for (const tool of ['claude', 'codex', 'copilot']) {
      assert.match(place.notes()[tool]?.text ?? '', /in time|124|137/i, `${tool} note mentions timeout`);
    }

    const limits = place.marks('limits');
    for (const [what, limit] of [
      [/ update$/, / (15m|900s?) /],
      [/ --version$/, / (1m|60s?) /],
      [/ (ba)?sh /, / (15m|900s?) /],
    ]) {
      assert.match(limits.find((each) => what.test(each.trim())) ?? '', limit, `recorded limit for ${what}: ${JSON.stringify(limits)}`);
    }

    const hungPids = place.marks('hung-pids').map((line) => Number(line.trim())).filter(Boolean);
    assert.ok(hungPids.length >= 3, `expected at least 3 hung tool pids, got: ${JSON.stringify(hungPids)}`);
    for (const pid of hungPids) assert.equal(isAlive(pid), false, `hung tool pid ${pid} must be terminated`);

    await place.settled();
    await place.stop();
    assert.deepEqual(await place.processes(), [], 'zero leaked processes after stop');
  });

  // Requirement 1c: keeper + core/check.sh work under makeTemplatePlace with systemPath lacking timeout.
  test('makeTemplatePlace with systemPath lacking timeout lets keeper query Orca and check.sh return template state', async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t);
    const place = await makeTemplatePlace(t, { systemPath: noTimeoutDir });
    assertSystemPathHonored(place, noTimeoutDir);

    place.orca(agents(['working']));
    place.keeper();

    assert.deepEqual(await place.next(1), ['call ok; agents: working=1']);
    assert.ok(place.calls.length >= 1, 'keeper called GitHub');

    const answer = await place.look();
    assert.notEqual(answer.template, null, `check.sh returned null template: ${JSON.stringify(answer.notSeen)}`);
    assert.ok(
      answer.template.keeperLog.some((line) => line.includes('call ok; agents: working=1')),
      `keeperLog missing call ok line: ${JSON.stringify(answer.template.keeperLog)}`,
    );
    assert.deepEqual(answer.notSeen.filter((each) => each.reason === 'no-timeout'), []);
  });
});

describe('issue #54 (2): check-place pathWithout without system timeout', { concurrency: 3 }, () => {
  // Requirement 2a (flock): pathWithout('flock') keeps a working fallback timeout when systemDirs lacks timeout.
  test("pathWithout('flock') under systemDirs without timeout provides fallback timeout and reports desktop no-flock", async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t, ['/usr/bin', '/bin'], { probe: true });
    const place = await makePlace(t, { systemDirs: [noTimeoutDir] });
    const state = path.join(place.work, STATE);
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'desktop.lock'), '');

    const withoutFlock = place.pathWithout('flock');
    assert.ok(findOnPath(withoutFlock, 'orca-system-dir-probe'), 'pathWithout must symlink from systemDirs');
    assert.equal(findOnPath(withoutFlock, 'flock'), null, 'flock must be absent');
    const timeoutBin = findOnPath(withoutFlock, 'timeout');
    assert.ok(timeoutBin, 'fallback timeout must be present when timeout is not in missing');
    const hostTimeout = hostUsrBinTimeoutRealPath();
    if (hostTimeout) {
      assert.notEqual(fs.realpathSync(timeoutBin), hostTimeout, 'timeout must not leak from host /usr/bin');
    }

    const { answer } = await place.look({ env: { PATH: withoutFlock } });
    assert.strictEqual(answer.desktop, null);
    assert.deepEqual(answer.notSeen.filter((each) => each.what === 'desktop'), [{ what: 'desktop', where: null, reason: 'no-flock' }]);
    assert.deepEqual(answer.notSeen.filter((each) => each.reason === 'no-timeout'), []);
  });

  // Requirement 2a (git): pathWithout('git') keeps a working fallback timeout when systemDirs lacks timeout.
  test("pathWithout('git') under systemDirs without timeout provides fallback timeout and reports repositories no-git", async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t, ['/usr/bin', '/bin'], { probe: true });
    const place = await makePlace(t, { systemDirs: [noTimeoutDir] });
    await place.cloned();

    const withoutGit = place.pathWithout('git');
    assert.ok(findOnPath(withoutGit, 'orca-system-dir-probe'), 'pathWithout must symlink from systemDirs');
    assert.equal(findOnPath(withoutGit, 'git'), null, 'git must be absent');
    const timeoutBin = findOnPath(withoutGit, 'timeout');
    assert.ok(timeoutBin, 'fallback timeout must be present when timeout is not in missing');
    const hostTimeout = hostUsrBinTimeoutRealPath();
    if (hostTimeout) {
      assert.notEqual(fs.realpathSync(timeoutBin), hostTimeout, 'timeout must not leak from host /usr/bin');
    }

    const { answer } = await place.look({ env: { PATH: withoutGit } });
    assert.strictEqual(answer.repositories, null);
    assert.deepEqual(reasons(answer, 'repositories'), ['no-git']);
    assert.deepEqual(answer.notSeen.filter((each) => each.reason === 'no-timeout'), []);
  });

  // Requirement 2b: pathWithout('timeout') under the same systemDirs omits timeout so check.sh reports no-timeout.
  test("pathWithout('timeout') under systemDirs without timeout omits timeout and reports no-timeout", async (t) => {
    const noTimeoutDir = makeNoTimeoutDir(t, ['/usr/bin', '/bin'], { probe: true });
    const place = await makePlace(t, { systemDirs: [noTimeoutDir] });

    const withoutTimeout = place.pathWithout('timeout');
    assert.ok(findOnPath(withoutTimeout, 'orca-system-dir-probe'), 'pathWithout must symlink from systemDirs');
    assert.equal(findOnPath(withoutTimeout, 'timeout'), null, 'timeout must remain absent when listed in missing');

    const { answer } = await place.look({ env: { PATH: withoutTimeout } });
    assert.strictEqual(answer.desktop, null);
    assert.strictEqual(answer.template, null);
    assert.strictEqual(answer.repositories, null);
    assert.deepEqual(answer.notSeen, [{ what: 'everything', where: null, reason: 'no-timeout' }]);
  });
});

describe('issue #54 (3): desktop-place up() fails fast with diagnostics on observable events', { concurrency: 3 }, () => {
  // Requirement 3a (exit 0 when lock is held): place.up() rejects promptly when desktop.sh exits without starting the desktop.
  test('place.up() rejects promptly with diagnostics when desktop.sh exits 0 because desktop.lock is already held', async (t) => {
    const place = await makeDesktopPlace(t);
    const releaseLock = await holdLock(t, place, path.join(place.state, 'desktop.lock'));
    assert.equal(await place.lockIsFree(), false, 'desktop.lock must be held before desktop.sh starts');

    const started = place.desktop();
    let exited = false;
    started.ended.then(() => {
      exited = true;
    });
    const upPromise = place.up();

    let emptyPolls = 0;
    const error = await expectUpToReject(
      upPromise,
      async () => {
        if (!exited) return false;
        if ((await place.desktops()).length === 0) emptyPolls += 1;
        return emptyPolls >= 5;
      },
      'desktop.sh exited 0 with lock held',
      async () => {
        await releaseLock();
        place.desktop();
      },
    );

    assert.ok(error instanceof Error);
    assert.match(error.message, /desktop\.sh/i, `error should name desktop.sh: ${error.message}`);
    assert.match(error.message, /exit|ended|stopped|not running/i, `error should say desktop.sh exited: ${error.message}`);
    assert.match(error.message, /0|running|Xtigervnc|log|note/i, `error should include diagnostics: ${error.message}`);
  });

  // Requirement 3a (non-zero exit): place.up() rejects promptly with diagnostics when desktop.sh exits non-zero.
  test('place.up() rejects promptly with diagnostics when desktop.sh exits non-zero', async (t) => {
    const place = await makeDesktopPlace(t);
    const script = place.script('desktop.sh');
    const original = fs.readFileSync(script, 'utf8');
    fs.writeFileSync(
      script,
      '#!/usr/bin/env bash\necho "fatal desktop init error" >&2\necho "fatal desktop init error" >> "$1/desktop.log"\nexit 42\n',
      { mode: 0o755 },
    );

    const started = place.desktop();
    let exited = false;
    started.ended.then(() => {
      exited = true;
    });
    const upPromise = place.up();

    let emptyPolls = 0;
    const error = await expectUpToReject(
      upPromise,
      async () => {
        if (!exited) return false;
        if ((await place.desktops()).length === 0) emptyPolls += 1;
        return emptyPolls >= 5;
      },
      'desktop.sh exited with code 42',
      async () => {
        fs.writeFileSync(script, original, { mode: 0o755 });
        place.desktop();
      },
    );

    assert.ok(error instanceof Error);
    assert.match(error.message, /desktop\.sh/i, `error should name desktop.sh: ${error.message}`);
    assert.match(error.message, /exit|ended|stopped|not running/i, `error should say desktop.sh exited: ${error.message}`);
    assert.match(error.message, /42|fatal desktop init error/i, `error should include exit code or log diagnostics: ${error.message}`);
  });

  // Requirement 3b: place.up() rejects promptly with diagnostics when Xtigervnc repeatedly fails to start.
  test('place.up() rejects promptly with diagnostics when Xtigervnc repeatedly fails to start', async (t) => {
    const place = await makeDesktopPlace(t);
    place.minuteIs(0.05);
    place.does('server', 'echo "display 1 busy" >&2; exit 1');
    place.desktop();

    const upPromise = place.up();
    const error = await expectUpToReject(
      upPromise,
      () => place.states().desktop === 'failed' && place.starts(SERVER).length >= 6,
      'Xtigervnc repeatedly failed to start',
      () => {
        place.does('server', null);
      },
    );

    assert.ok(error instanceof Error);
    assert.match(error.message, /display 1 busy/i, `error should include server diagnostic text: ${error.message}`);
    assert.match(error.message, /Xtigervnc|running|desktop\.log|notes\/desktop/i, `error should include state/log context: ${error.message}`);
  });

  // Requirement 3c: place.up() rejects promptly with diagnostics when websockify or jwm repeatedly fails while Xtigervnc runs.
  for (const [helper, diagnostic] of [
    ['websockify', 'port 6080 busy'],
    ['jwm', 'cannot open display'],
  ]) {
    test(`place.up() rejects promptly with diagnostics when ${helper} repeatedly fails while Xtigervnc runs`, async (t) => {
      const place = await makeDesktopPlace(t);
      place.minuteIs(0.05);
      place.does(helper, `echo "${diagnostic}" >&2; exit 1`);
      place.desktop();

      const upPromise = place.up();
      const error = await expectUpToReject(
        upPromise,
        () => place.states().desktop === 'failed' && place.starts(helper).length >= 6,
        `${helper} repeatedly failed`,
        () => {
          place.does(helper, null);
        },
      );

      assert.ok(error instanceof Error);
      assert.match(error.message, new RegExp(helper, 'i'), `error should name failing helper ${helper}: ${error.message}`);
      assert.match(error.message, new RegExp(diagnostic, 'i'), `error should include helper diagnostic text: ${error.message}`);
    });
  }

  // Requirement 3d: valid recovery after earlier server failures still resolves normally.
  test('place.up() still resolves normally when server recovers after earlier failures wrote a desktop note', async (t) => {
    const place = await makeDesktopPlace(t);
    place.minuteIs(0.05);
    place.does('server', 'echo "display 1 busy" >&2; exit 1');
    place.desktop();
    await waitFor(
      () => place.states().desktop === 'failed' && place.starts(SERVER).length >= 3,
      'server to fail three times and write a desktop note',
    );

    place.does('server', null);
    const up = await place.up();

    assert.deepEqual(Object.keys(up).sort(), [...THREE].sort());
    for (const name of THREE) assert.equal(typeof up[name], 'number', `${name} is running`);
    await waitFor(() => !place.notes().desktop, 'the desktop failure note to clear after recovery');
  });
});
