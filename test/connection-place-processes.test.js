// Issue 50: when process inspection fails (for example, macOS denies ps with EPERM or EACCES),
// connection-place.js must reject blocked observation and cleanup waits promptly with a clear
// prerequisite error, fail teardown loudly if the test never observed the failure without skipping
// later teardown hooks, and still clean up every started script and hanging descendant process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { makeCheckedPlace, makePlace } from './helpers/connection-place.js';
import { isAlive, temporaryFolder, until } from './helpers/world.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONNECTION_PLACE_URL = pathToFileURL(path.join(HERE, 'helpers', 'connection-place.js')).href;
const WORLD_URL = pathToFileURL(path.join(HERE, 'helpers', 'world.js')).href;

const FIXTURE_SOURCE = `import fs from 'node:fs';

const [alivePath, keepPath, readyPath] = process.argv.slice(2);
const keepFd = fs.openSync(keepPath, 'r');
const aliveFd = fs.openSync(alivePath, 'w');
fs.writeSync(aliveFd, 'R');
const readyTmp = \`\${readyPath}.tmp\`;
fs.writeFileSync(readyTmp, 'R');
fs.renameSync(readyTmp, readyPath);
const keepStream = fs.createReadStream(null, { fd: keepFd, autoClose: true });
keepStream.on('end', () => process.exit(0));
keepStream.on('error', () => process.exit(0));
keepStream.resume();
`;

function makeInspectionError(code) {
  return Object.assign(new Error(`spawn ${code}`), { code });
}

function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function writeScript(root, name, body) {
  const file = path.join(root, name);
  fs.writeFileSync(file, body);
  return file;
}

function writeFixtureScript(root, name, fixture) {
  const body = `exec ${shellQuote(process.execPath)} ${shellQuote(fixture.fixtureJs)} ${shellQuote(fixture.alivePath)} ${shellQuote(fixture.keepPath)} ${shellQuote(fixture.readyPath)}\n`;
  return writeScript(root, name, body);
}

function killIfAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already exited meanwhile.
  }
}

function processState(pid) {
  if (!isAlive(pid)) return 'gone';
  const result = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  if (result.status === 0) {
    const stat = result.stdout.trim();
    if (!stat) return 'gone';
    if (stat.startsWith('Z')) return 'zombie';
    return `running (${stat})`;
  }
  if (result.status === 1 && !/not permitted|permission denied/i.test(result.stderr ?? '')) {
    return 'gone';
  }
  return isAlive(pid) ? 'alive (ps unavailable)' : 'gone';
}

function assertProcessDead(pid, label) {
  assert.ok(Number.isInteger(pid) && pid > 0, `${label} PID must be a positive integer, got ${pid}`);
  const state = processState(pid);
  assert.ok(state === 'gone' || state === 'zombie', `${label} (pid ${pid}) is still alive after teardown: ${state}`);
}

function makeFifo(filePath) {
  const result = spawnSync('mkfifo', [filePath], { encoding: 'utf8' });
  assert.equal(result.status, 0, `mkfifo ${filePath} failed: ${result.stderr || result.error?.message}`);
}

// Controlled, timer-free fixture kept alive solely by keepFd held open in the test process
// (never child.stdin, which cleanup destroys). Exiting or SIGTERMing the test process closes
// keepFd in the kernel so the fixture exits on EOF with no orphans. Closing/killing the fixture
// closes the sole write end of alivePath so EOF is observable immediately with no timer or zombie.
async function makeFixtureControl(t) {
  const dir = await temporaryFolder(t);
  const keepPath = path.join(dir, 'keep.fifo');
  const alivePath = path.join(dir, 'alive.fifo');
  const readyPath = path.join(dir, 'ready');
  const fixtureJs = path.join(dir, 'fixture.mjs');

  makeFifo(keepPath);
  makeFifo(alivePath);
  fs.writeFileSync(fixtureJs, FIXTURE_SOURCE);

  const keepFd = fs.openSync(keepPath, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
  const aliveReadFd = fs.openSync(alivePath, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);

  let readySeen = false;
  let keepClosed = false;
  let closed = false;
  let trackedPid;

  const releaseKeep = () => {
    if (keepClosed) return;
    keepClosed = true;
    try {
      fs.closeSync(keepFd);
    } catch {
      // Already closed.
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    releaseKeep();
    killIfAlive(trackedPid);
    try {
      fs.closeSync(aliveReadFd);
    } catch {
      // Already closed.
    }
  };
  t.after(close);

  const drainReadyByte = () => {
    if (readySeen) return true;
    const buf = Buffer.alloc(1);
    try {
      const count = fs.readSync(aliveReadFd, buf, 0, 1, null);
      if (count === 1 && buf[0] === 0x52 /* 'R' */) {
        readySeen = true;
        return true;
      }
      return false;
    } catch (error) {
      if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK') return false;
      throw error;
    }
  };

  const readAliveState = () => {
    const buf = Buffer.alloc(1);
    try {
      const count = fs.readSync(aliveReadFd, buf, 0, 1, null);
      return count === 0 ? 'eof' : 'alive';
    } catch (error) {
      if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK') return 'alive';
      throw error;
    }
  };

  return {
    fixtureJs,
    alivePath,
    keepPath,
    readyPath,
    trackPid(pid) {
      trackedPid = pid;
    },
    writeScript(root, name = 'fixture.sh') {
      return writeFixtureScript(root, name, this);
    },
    async waitReady() {
      await until(() => fs.existsSync(readyPath) && drainReadyByte(), 'the controlled fixture to become ready');
    },
    assertExited(label) {
      assert.ok(fs.existsSync(readyPath), `${label}: controlled fixture never reported ready`);
      assert.ok(drainReadyByte(), `${label}: controlled fixture never wrote its ready byte to alive FIFO`);
      const state = readAliveState();
      assert.equal(state, 'eof', `${label}: fixture is still alive (holding alive FIFO open) after teardown`);
    },
    releaseKeep,
    close,
  };
}

// Observes process.kill calls on launcher process groups (-pgid, pgid > 1) so that if teardown
// omits process.kill(-pgid, 'SIGKILL') before groupEnds polls process.kill(-pgid, 0), the test
// releases its controlled fixture / descendant immediately instead of hanging, and fails cleanly
// by assertion. On unmutated code, SIGKILL runs before polling so onOmission never fires.
function observeGroupKills(t, onOmission) {
  const originalKill = process.kill;
  const killedGroups = new Set();
  const omittedGroups = new Set();
  const releasedGroups = new Set();
  let restored = false;

  const restore = () => {
    if (restored) return;
    restored = true;
    process.kill = originalKill;
  };
  t.after(restore);

  process.kill = function observedKill(pid, signal) {
    if (typeof pid === 'number' && Number.isInteger(pid) && pid < -1) {
      const pgid = -pid;
      if (signal === 'SIGKILL') {
        killedGroups.add(pgid);
      } else if (signal === 0 && !killedGroups.has(pgid)) {
        omittedGroups.add(pgid);
        if (!releasedGroups.has(pgid)) {
          releasedGroups.add(pgid);
          onOmission(pgid);
        }
      }
    }
    return originalKill.call(process, pid, signal);
  };

  return {
    assertAllGroupsKilled(label, { minGroups = 1 } = {}) {
      assert.deepEqual(
        [...omittedGroups],
        [],
        `${label}: teardown must send SIGKILL to launcher process group (-pgid) before waiting in groupEnds (omitted for pgid: ${[...omittedGroups].join(', ')})`,
      );
      assert.ok(
        killedGroups.size >= minGroups,
        `${label}: expected at least ${minGroups} launcher process group(s) to receive SIGKILL before groupEnds, saw ${killedGroups.size}`,
      );
    },
    restore,
  };
}

const SUBPROCESS_OBSERVER_SOURCE = `const __observedKilledGroups = new Set();
const __observedOmittedGroups = new Set();
const __observedReleasedGroups = new Set();
const __observedTrackedPids = new Set();
const __originalKill = process.kill;
const __writeGroupObservation = () => {
  if (!process.env.OBSERVER_FILE) return;
  fs.writeFileSync(
    process.env.OBSERVER_FILE,
    JSON.stringify({
      killedGroups: [...__observedKilledGroups],
      omittedGroups: [...__observedOmittedGroups],
    }),
  );
};
__writeGroupObservation();
process.kill = function observedSubprocessKill(pid, signal) {
  if (typeof pid === 'number' && Number.isInteger(pid) && pid < -1) {
    const pgid = -pid;
    if (signal === 'SIGKILL') {
      __observedKilledGroups.add(pgid);
      __writeGroupObservation();
    } else if (signal === 0 && !__observedKilledGroups.has(pgid)) {
      __observedOmittedGroups.add(pgid);
      __writeGroupObservation();
      if (!__observedReleasedGroups.has(pgid)) {
        __observedReleasedGroups.add(pgid);
        for (const trackedPid of __observedTrackedPids) {
          try {
            __originalKill.call(process, trackedPid, 'SIGKILL');
          } catch {}
        }
      }
    }
  }
  return __originalKill.call(process, pid, signal);
};
process.on('exit', () => {
  __writeGroupObservation();
  process.kill = __originalKill;
});
`;

function assertSubprocessGroupsKilled(observerFile, label, { minGroups = 1 } = {}) {
  assert.ok(fs.existsSync(observerFile), `${label}: subprocess recorded group kill observations at ${observerFile}`);
  const observed = JSON.parse(fs.readFileSync(observerFile, 'utf8'));
  assert.deepEqual(
    observed.omittedGroups,
    [],
    `${label}: teardown must send SIGKILL to launcher process group (-pgid) before waiting in groupEnds (omitted for pgid: ${observed.omittedGroups.join(', ')})`,
  );
  assert.ok(
    observed.killedGroups.length >= minGroups,
    `${label}: expected at least ${minGroups} launcher process group(s) to receive SIGKILL before groupEnds, saw ${observed.killedGroups.length}`,
  );
}

function assertInspectionError(error, code, expectedCause) {
  assert.ok(error instanceof Error, `expected an Error, got ${inspect(error)}`);
  assert.match(error.message, /process inspection/i, `message mentions process inspection: ${error.message}`);
  assert.match(error.message, /\bps\b/i, `message mentions ps: ${error.message}`);
  assert.match(error.message, new RegExp(code), `message includes ${code}: ${error.message}`);
  assert.equal(error.code, code, `error.code is ${code}`);
  assert.equal(error.cause, expectedCause, 'error.cause preserves the original failure');
}

function trackUnhandled(t) {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  return async () => {
    await nextTurn();
    assert.deepEqual(unhandled, [], 'no unhandled promise rejection occurred');
  };
}

function runNodeTestSubprocess(t, testFile, env = {}, { useTestFlag = true } = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;

  const args = useTestFlag ? ['--test', testFile] : [testFile];
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv,
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr, combined: `${stdout}\n${stderr}` }));
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await done.catch(() => {});
    }
  });

  return done;
}

function readRecordedState(stateFile) {
  assert.ok(fs.existsSync(stateFile), `subprocess recorded its state at ${stateFile}`);
  return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
}

function removeRootIfExists(root) {
  if (root && fs.existsSync(root)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

for (const code of ['EPERM', 'EACCES']) {
  test(`denied inspection via ${code} rejects run.lookedAt(1), avoids unhandled rejections, and cleans up the script`, async (t) => {
    const assertNoUnhandled = trackUnhandled(t);
    const fixture = await makeFixtureControl(t);
    const groupKills = observeGroupKills(t, () => fixture.releaseKeep());
    let startedPid;

    await t.test(`run.lookedAt(1) rejects with ${code}`, async (sub) => {
      const cause = makeInspectionError(code);
      const place = await makePlace(sub, {
        listProcesses: async () => {
          throw cause;
        },
      });
      const script = fixture.writeScript(place.root);
      const run = await place.start({ script });
      startedPid = run.pid;
      fixture.trackPid(startedPid);
      await fixture.waitReady();

      await assert.rejects(() => run.lookedAt(1), (error) => {
        assertInspectionError(error, code, cause);
        return true;
      });
    });

    groupKills.restore();
    await assertNoUnhandled();
    groupKills.assertAllGroupsKilled(`denied inspection via ${code}`, { minGroups: 1 });
    assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
    fixture.assertExited('the started script process');
  });
}

test('process inspection failure after an initial successful observation rejects the blocked run.lookedAt(1)', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  const fixture = await makeFixtureControl(t);
  const groupKills = observeGroupKills(t, () => fixture.releaseKeep());
  let startedPid;

  await t.test('first observation succeeds and blocked second observation rejects', async (sub) => {
    const cause = makeInspectionError('EPERM');
    let blockSecond = false;
    let markSecondStarted;
    const secondStarted = new Promise((resolve) => {
      markSecondStarted = resolve;
    });
    let rejectSecond;
    const secondGate = new Promise((_, reject) => {
      rejectSecond = reject;
    });
    secondGate.catch(() => {});

    const place = await makePlace(sub, {
      listProcesses: async () => {
        if (!blockSecond) return [];
        markSecondStarted();
        return secondGate;
      },
    });
    const script = fixture.writeScript(place.root);
    const run = await place.start({ script });
    startedPid = run.pid;
    fixture.trackPid(startedPid);
    await fixture.waitReady();

    await run.lookedAt(1);
    assert.ok(run.looks >= 1, `expected run.looks >= 1 after first observation, got ${run.looks}`);

    blockSecond = true;
    const blocked = assert.rejects(() => run.lookedAt(1), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
    await secondStarted;
    rejectSecond(cause);
    await blocked;
  });

  groupKills.restore();
  await assertNoUnhandled();
  groupKills.assertAllGroupsKilled('second observation failure', { minGroups: 1 });
  assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
  fixture.assertExited('the started script process');
});

test('run.leavesNothing() rejects with the process inspection error when listProcesses fails', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  const fixture = await makeFixtureControl(t);
  const groupKills = observeGroupKills(t, () => fixture.releaseKeep());
  let startedPid;

  await t.test('run.leavesNothing() rejects with EPERM', async (sub) => {
    const cause = makeInspectionError('EPERM');
    const place = await makePlace(sub, {
      listProcesses: async () => {
        throw cause;
      },
    });
    const script = fixture.writeScript(place.root);
    const run = await place.start({ script });
    startedPid = run.pid;
    fixture.trackPid(startedPid);
    await fixture.waitReady();

    await assert.rejects(() => run.leavesNothing(), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
  });

  groupKills.restore();
  await assertNoUnhandled();
  groupKills.assertAllGroupsKilled('run.leavesNothing() under EPERM', { minGroups: 1 });
  assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
  fixture.assertExited('the started script process');
});

test('multiple runs sharing a failing place all reject run.lookedAt(1) and clean up', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  const firstFixture = await makeFixtureControl(t);
  const secondFixture = await makeFixtureControl(t);
  const groupKills = observeGroupKills(t, () => {
    firstFixture.releaseKeep();
    secondFixture.releaseKeep();
  });
  const startedPids = [];

  await t.test('both runs reject with EPERM', async (sub) => {
    const cause = makeInspectionError('EPERM');
    const place = await makePlace(sub, {
      listProcesses: async () => {
        throw cause;
      },
    });
    const first = await place.start({ script: firstFixture.writeScript(place.root, 'fixture-1.sh') });
    const second = await place.start({ script: secondFixture.writeScript(place.root, 'fixture-2.sh') });
    firstFixture.trackPid(first.pid);
    secondFixture.trackPid(second.pid);
    startedPids.push(first.pid, second.pid);
    await Promise.all([firstFixture.waitReady(), secondFixture.waitReady()]);

    await Promise.all([
      assert.rejects(() => first.lookedAt(1), (error) => {
        assertInspectionError(error, 'EPERM', cause);
        return true;
      }),
      assert.rejects(() => second.lookedAt(1), (error) => {
        assertInspectionError(error, 'EPERM', cause);
        return true;
      }),
    ]);
  });

  groupKills.restore();
  await assertNoUnhandled();
  groupKills.assertAllGroupsKilled('multiple runs sharing a failing place', { minGroups: 2 });
  assert.equal(startedPids.length, 2, 'two script processes were started');
  firstFixture.assertExited('first started script process');
  secondFixture.assertExited('second started script process');
});

test('a failing makePlace does not poison a concurrent sibling makePlace using real ps', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  const failingFixture = await makeFixtureControl(t);
  let workingPid;
  const groupKills = observeGroupKills(t, () => {
    failingFixture.releaseKeep();
    killIfAlive(workingPid);
  });
  t.after(() => killIfAlive(workingPid));

  await t.test('failing and working places overlap inside active watchers in isolation', async (sub) => {
    const cause = makeInspectionError('EPERM');
    let failingCalls = 0;
    let markFailingStarted;
    const failingStarted = new Promise((resolve) => {
      markFailingStarted = resolve;
    });
    let allowFailingReject;
    const readyToReject = new Promise((resolve) => {
      allowFailingReject = resolve;
    });
    let rejectFailing;
    const failingGate = new Promise((_, reject) => {
      rejectFailing = reject;
    });
    failingGate.catch(() => {});

    // Release the gate only after both watchers have been entered and both lookedAt() calls exist,
    // without awaiting failingStarted directly (so a shared watcher that skips failingPlace's
    // listProcesses fails failingWait immediately instead of hanging).
    Promise.all([failingStarted, readyToReject]).then(() => rejectFailing(cause));

    const workingPlace = await makePlace(sub);
    const failingPlace = await makePlace(sub, {
      listProcesses: async () => {
        failingCalls += 1;
        markFailingStarted();
        return failingGate;
      },
    });

    const workingRun = await workingPlace.start({
      script: writeScript(workingPlace.root, 'wait-stdin.sh', 'exec cat\n'),
    });
    workingPid = workingRun.pid;
    await workingRun.lookedAt(1);
    assert.ok(workingRun.looks >= 1, `working sibling observed processes with real ps, got ${workingRun.looks}`);

    const failingRun = await failingPlace.start({
      script: failingFixture.writeScript(failingPlace.root),
    });
    failingFixture.trackPid(failingRun.pid);
    await failingFixture.waitReady();

    const failingWait = assert.rejects(() => failingRun.lookedAt(1), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
    const workingWait = workingRun.lookedAt(1);
    allowFailingReject();

    await Promise.all([failingWait, workingWait]);
    assert.ok(failingCalls >= 1, 'failing place invoked its own listProcesses');

    await workingRun.lookedAt(1);
    workingRun.closeInput();
    await workingRun.ends('stdin close');
    await workingRun.leavesNothing();
  });

  groupKills.restore();
  await assertNoUnhandled();
  groupKills.assertAllGroupsKilled('concurrent sibling makePlace isolation', { minGroups: 2 });
  failingFixture.assertExited('failing script process');
  assertProcessDead(workingPid, 'working script process');
});

// Finding 1: denied inspection must still terminate hanging, signal-ignoring descendants of bin/connect.sh.
test('denied inspection cleans up a hanging signal-ignoring gh api descendant and removes place.root', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  let scriptPid;
  let apiPids = [];
  let placeRoot;
  let placeSmall;
  const groupKills = observeGroupKills(t, () => {
    killIfAlive(scriptPid);
    for (const pid of apiPids) killIfAlive(pid);
    if (placeSmall) {
      for (const ask of placeSmall.asks()) killIfAlive(ask.pid);
    }
  });
  t.after(() => {
    for (const pid of apiPids) killIfAlive(pid);
    killIfAlive(scriptPid);
    removeRootIfExists(placeRoot);
  });

  await t.test('real bin/connect.sh with hanging gh api under EPERM', async (sub) => {
    const cause = makeInspectionError('EPERM');
    const place = await makeCheckedPlace(sub, {
      listProcesses: async () => {
        throw cause;
      },
    });
    placeRoot = place.root;
    placeSmall = place.small;
    await place.setPower('on');
    place.small.behave({ api: 'hang', ignoresSignals: true });

    const run = await place.start();
    scriptPid = run.pid;
    await until(() => place.small.asks().length > 0, 'bin/connect.sh to invoke gh api');
    apiPids = place.small.asks().map((ask) => ask.pid);

    await assert.rejects(() => run.lookedAt(1), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
  });

  groupKills.restore();
  await assertNoUnhandled();
  groupKills.assertAllGroupsKilled('hanging gh api descendant cleanup', { minGroups: 1 });
  assert.ok(apiPids.length > 0, 'gh api stand-in was invoked');
  assertProcessDead(scriptPid, 'bin/connect.sh script process');
  for (const pid of apiPids) {
    assertProcessDead(pid, 'hanging gh api descendant');
  }
  assert.equal(fs.existsSync(placeRoot), false, `place.root (${placeRoot}) is removed after teardown`);
});

// Finding 2 (Case A): an unreported inspection failure must fail teardown loudly without skipping place.root cleanup.
test('unobserved process inspection failure fails teardown loudly, cleans up the script, and removes place.root', async (t) => {
  const dir = await temporaryFolder(t);
  const fixture = await makeFixtureControl(t);
  const stateFile = path.join(dir, 'state.json');
  const observerFile = path.join(dir, 'group-kills.json');
  const testFile = path.join(dir, 'unobserved-failure.test.mjs');
  let placeRoot;
  t.after(() => removeRootIfExists(placeRoot));

  fs.writeFileSync(
    testFile,
    `import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from ${JSON.stringify(CONNECTION_PLACE_URL)};
import { until } from ${JSON.stringify(WORLD_URL)};

${SUBPROCESS_OBSERVER_SOURCE}
const q = (v) => \`'\${v.replace(/'/g, "'\\\\''")}'\`;

test('exits without observing process inspection failure', async (t) => {
  const cause = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  const place = await makePlace(t, {
    listProcesses: async () => {
      throw cause;
    },
  });
  const script = path.join(place.root, 'fixture.sh');
  fs.writeFileSync(
    script,
    \`exec \${q(process.execPath)} \${q(process.env.FIXTURE_JS)} \${q(process.env.ALIVE_FIFO)} \${q(process.env.KEEP_FIFO)} \${q(process.env.READY_FILE)}\\n\`,
  );
  const run = await place.start({ script });
  __observedTrackedPids.add(run.pid);
  fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({ pid: run.pid, root: place.root }));
  await until(() => fs.existsSync(process.env.READY_FILE), 'fixture to become ready');
});
`,
  );

  const result = await runNodeTestSubprocess(t, testFile, {
    STATE_FILE: stateFile,
    OBSERVER_FILE: observerFile,
    FIXTURE_JS: fixture.fixtureJs,
    ALIVE_FIFO: fixture.alivePath,
    KEEP_FIFO: fixture.keepPath,
    READY_FILE: fixture.readyPath,
  });
  const state = readRecordedState(stateFile);
  fixture.trackPid(state.pid);
  placeRoot = state.root;

  assertSubprocessGroupsKilled(observerFile, 'unobserved inspection failure', { minGroups: 1 });
  assert.equal(result.signal, null, `subprocess exited normally, not via signal ${result.signal}:\n${result.combined}`);
  assert.notEqual(result.code, 0, `subprocess exited non-zero when teardown hit EPERM:\n${result.combined}`);
  assert.match(result.combined, /process inspection/i, `output mentions process inspection:\n${result.combined}`);
  assert.match(result.combined, /\bps\b/i, `output mentions ps:\n${result.combined}`);
  assert.match(result.combined, /EPERM/, `output mentions EPERM:\n${result.combined}`);
  fixture.assertExited('started script process');
  assert.equal(fs.existsSync(placeRoot), false, `place.root (${placeRoot}) is removed after teardown`);
});

// Finding 2 (Case B): an unreported inspection failure on one place must not abort cleanup of a second place on the same t.
test('unobserved inspection failure on one place does not skip cleanup of a sibling place sharing t', async (t) => {
  const dir = await temporaryFolder(t);
  const failingFixture = await makeFixtureControl(t);
  const workingFixture = await makeFixtureControl(t);
  const stateFile = path.join(dir, 'state.json');
  const observerFile = path.join(dir, 'group-kills.json');
  const testFile = path.join(dir, 'two-places-unobserved-failure.test.mjs');
  const runnerFile = path.join(dir, 'run-two-places.mjs');
  let failingRoot;
  let workingRoot;
  t.after(() => {
    removeRootIfExists(failingRoot);
    removeRootIfExists(workingRoot);
  });

  fs.writeFileSync(
    testFile,
    `import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from ${JSON.stringify(CONNECTION_PLACE_URL)};
import { until } from ${JSON.stringify(WORLD_URL)};

${SUBPROCESS_OBSERVER_SOURCE}
const q = (v) => \`'\${v.replace(/'/g, "'\\\\''")}'\`;

test('failing place created before working place so FIFO runs failing teardown first', async (t) => {
  const cause = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  const failingPlace = await makePlace(t, {
    listProcesses: async () => {
      throw cause;
    },
  });
  const workingPlace = await makePlace(t);

  const failingScript = path.join(failingPlace.root, 'fixture.sh');
  fs.writeFileSync(
    failingScript,
    \`exec \${q(process.execPath)} \${q(process.env.FIXTURE_JS)} \${q(process.env.FAILING_ALIVE)} \${q(process.env.FAILING_KEEP)} \${q(process.env.FAILING_READY)}\\n\`,
  );
  const workingScript = path.join(workingPlace.root, 'fixture.sh');
  fs.writeFileSync(
    workingScript,
    \`exec \${q(process.execPath)} \${q(process.env.FIXTURE_JS)} \${q(process.env.WORKING_ALIVE)} \${q(process.env.WORKING_KEEP)} \${q(process.env.WORKING_READY)}\\n\`,
  );

  const failingRun = await failingPlace.start({ script: failingScript });
  const workingRun = await workingPlace.start({ script: workingScript });
  __observedTrackedPids.add(failingRun.pid);
  __observedTrackedPids.add(workingRun.pid);
  fs.writeFileSync(
    process.env.STATE_FILE,
    JSON.stringify({
      workingPid: workingRun.pid,
      workingRoot: workingPlace.root,
      failingPid: failingRun.pid,
      failingRoot: failingPlace.root,
    }),
  );

  await Promise.all([
    until(() => fs.existsSync(process.env.WORKING_READY), 'working fixture to become ready'),
    until(() => fs.existsSync(process.env.FAILING_READY), 'failing fixture to become ready'),
  ]);
});
`,
  );

  // Run with isolation: 'none' and exit right after the test event completes, because when
  // failingPlace's teardown throws and aborts workingPlace's teardown, workingPlace leaves
  // an active watcher handle open that would otherwise keep the subprocess alive until limit.
  fs.writeFileSync(
    runnerFile,
    `import { run } from 'node:test';
import { inspect } from 'node:util';

let sawFailure = false;
const stream = run({ files: [${JSON.stringify(testFile)}], isolation: 'none' });
for await (const event of stream) {
  if (event.type === 'test:fail') {
    sawFailure = true;
    process.stderr.write(\`\${inspect(event.data.details?.error ?? event.data)}\\n\`);
  }
  if (event.type === 'test:fail' || event.type === 'test:pass') {
    process.exit(sawFailure ? 1 : 0);
  }
}
process.exit(sawFailure ? 1 : 0);
`,
  );

  const result = await runNodeTestSubprocess(t, runnerFile, {
    STATE_FILE: stateFile,
    OBSERVER_FILE: observerFile,
    FIXTURE_JS: failingFixture.fixtureJs,
    WORKING_ALIVE: workingFixture.alivePath,
    WORKING_KEEP: workingFixture.keepPath,
    WORKING_READY: workingFixture.readyPath,
    FAILING_ALIVE: failingFixture.alivePath,
    FAILING_KEEP: failingFixture.keepPath,
    FAILING_READY: failingFixture.readyPath,
  }, { useTestFlag: false });
  const state = readRecordedState(stateFile);
  workingFixture.trackPid(state.workingPid);
  failingFixture.trackPid(state.failingPid);
  workingRoot = state.workingRoot;
  failingRoot = state.failingRoot;

  assertSubprocessGroupsKilled(observerFile, 'sibling places unobserved failure', { minGroups: 2 });
  assert.equal(result.signal, null, `subprocess exited normally, not via signal ${result.signal}:\n${result.combined}`);
  assert.notEqual(result.code, 0, `subprocess exited non-zero when teardown hit EPERM:\n${result.combined}`);
  assert.match(result.combined, /process inspection/i, `output mentions process inspection:\n${result.combined}`);
  assert.match(result.combined, /\bps\b/i, `output mentions ps:\n${result.combined}`);
  assert.match(result.combined, /EPERM/, `output mentions EPERM:\n${result.combined}`);
  failingFixture.assertExited('failing place script process');
  workingFixture.assertExited('working sibling place script process');
  assert.equal(fs.existsSync(failingRoot), false, `failingPlace.root (${failingRoot}) is removed after teardown`);
  assert.equal(fs.existsSync(workingRoot), false, `workingPlace.root (${workingRoot}) is removed after teardown`);
});

test('default ps failure on PATH rejects run.lookedAt(1) with a clear prerequisite error, cleans up the script, and removes place.root', async (t) => {
  const dir = await temporaryFolder(t);
  const fixture = await makeFixtureControl(t);
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  fs.writeFileSync(
    path.join(binDir, 'ps'),
    '#!/bin/sh\necho "ps: Operation not permitted" >&2\nexit 1\n',
    { mode: 0o755 },
  );
  const stateFile = path.join(dir, 'state.json');
  const observerFile = path.join(dir, 'group-kills.json');
  const testFile = path.join(dir, 'real-ps-failure.test.mjs');
  let placeRoot;
  t.after(() => removeRootIfExists(placeRoot));

  fs.writeFileSync(
    testFile,
    `import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from ${JSON.stringify(CONNECTION_PLACE_URL)};
import { until } from ${JSON.stringify(WORLD_URL)};

${SUBPROCESS_OBSERVER_SOURCE}
const q = (v) => \`'\${v.replace(/'/g, "'\\\\''")}'\`;

test('default ps failure rejects run.lookedAt(1)', async (t) => {
  const place = await makePlace(t);
  const script = path.join(place.root, 'fixture.sh');
  fs.writeFileSync(
    script,
    \`exec \${q(process.execPath)} \${q(process.env.FIXTURE_JS)} \${q(process.env.ALIVE_FIFO)} \${q(process.env.KEEP_FIFO)} \${q(process.env.READY_FILE)}\\n\`,
  );
  const run = await place.start({ script });
  __observedTrackedPids.add(run.pid);
  fs.writeFileSync(process.env.STATE_FILE, JSON.stringify({ pid: run.pid, root: place.root }));
  await until(() => fs.existsSync(process.env.READY_FILE), 'fixture to become ready');
  await run.lookedAt(1);
});
`,
  );

  const result = await runNodeTestSubprocess(t, testFile, {
    STATE_FILE: stateFile,
    OBSERVER_FILE: observerFile,
    FIXTURE_JS: fixture.fixtureJs,
    ALIVE_FIFO: fixture.alivePath,
    KEEP_FIFO: fixture.keepPath,
    READY_FILE: fixture.readyPath,
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
  });
  const state = readRecordedState(stateFile);
  fixture.trackPid(state.pid);
  placeRoot = state.root;

  assertSubprocessGroupsKilled(observerFile, 'default ps failure on PATH', { minGroups: 1 });
  assert.equal(result.signal, null, `subprocess exited normally, not via signal ${result.signal}:\n${result.combined}`);
  assert.notEqual(result.code, 0, `subprocess exited non-zero when ps failed:\n${result.combined}`);
  assert.match(result.combined, /process inspection/i, `output mentions process inspection:\n${result.combined}`);
  assert.match(result.combined, /\bps\b/i, `output mentions ps:\n${result.combined}`);
  fixture.assertExited('started script process');
  assert.equal(fs.existsSync(placeRoot), false, `place.root (${placeRoot}) is removed after teardown`);
});
