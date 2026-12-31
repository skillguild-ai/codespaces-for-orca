// Issue 50: when process inspection fails (for example, macOS denies ps with EPERM or EACCES),
// connection-place.js must reject blocked observation and cleanup waits promptly with a clear
// prerequisite error, fail teardown loudly if the test never observed the failure, and still
// clean up every started script process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { makePlace } from './helpers/connection-place.js';
import { isAlive, temporaryFolder, until } from './helpers/world.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONNECTION_PLACE_URL = pathToFileURL(path.join(HERE, 'helpers', 'connection-place.js')).href;

function makeInspectionError(code) {
  return Object.assign(new Error(`spawn ${code}`), { code });
}

function writeScript(root, name, body) {
  const file = path.join(root, name);
  fs.writeFileSync(file, body);
  return file;
}

function killIfAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already exited meanwhile.
  }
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

function runNodeTestSubprocess(t, testFile, env = {}) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;

  const child = spawn(process.execPath, ['--test', testFile], {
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

function readStartedPid(pidFile) {
  assert.ok(fs.existsSync(pidFile), `subprocess recorded the started script PID at ${pidFile}`);
  const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
  assert.ok(Number.isInteger(pid) && pid > 0, `recorded PID is a positive integer, got ${pid}`);
  return pid;
}

for (const code of ['EPERM', 'EACCES']) {
  test(`denied inspection via ${code} rejects run.lookedAt(1), avoids unhandled rejections, and cleans up the script`, async (t) => {
    const assertNoUnhandled = trackUnhandled(t);
    let startedPid;
    t.after(() => killIfAlive(startedPid));

    await t.test(`run.lookedAt(1) rejects with ${code}`, async (sub) => {
      const cause = makeInspectionError(code);
      const place = await makePlace(sub, {
        listProcesses: async () => {
          throw cause;
        },
      });
      const script = writeScript(place.root, 'sleep.sh', 'exec sleep 30\n');
      const run = await place.start({ script });
      startedPid = run.pid;

      await assert.rejects(() => run.lookedAt(1), (error) => {
        assertInspectionError(error, code, cause);
        return true;
      });
    });

    await assertNoUnhandled();
    assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
    await until(() => !isAlive(startedPid), 'the started script process to be gone after teardown');
  });
}

test('process inspection failure after an initial successful observation rejects the blocked run.lookedAt(1)', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  let startedPid;
  t.after(() => killIfAlive(startedPid));

  await t.test('first observation succeeds and blocked second observation rejects', async (sub) => {
    const cause = makeInspectionError('EPERM');
    let calls = 0;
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
        calls += 1;
        if (calls === 1) return [];
        markSecondStarted();
        return secondGate;
      },
    });
    const script = writeScript(place.root, 'sleep.sh', 'exec sleep 30\n');
    const run = await place.start({ script });
    startedPid = run.pid;

    await run.lookedAt(1);
    assert.ok(run.looks >= 1, `expected run.looks >= 1 after first observation, got ${run.looks}`);

    const blocked = assert.rejects(() => run.lookedAt(1), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
    await secondStarted;
    rejectSecond(cause);
    await blocked;
  });

  await assertNoUnhandled();
  assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
  await until(() => !isAlive(startedPid), 'the started script process to be gone after teardown');
});

test('run.leavesNothing() rejects with the process inspection error when listProcesses fails', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  let startedPid;
  t.after(() => killIfAlive(startedPid));

  await t.test('run.leavesNothing() rejects with EPERM', async (sub) => {
    const cause = makeInspectionError('EPERM');
    const place = await makePlace(sub, {
      listProcesses: async () => {
        throw cause;
      },
    });
    const script = writeScript(place.root, 'sleep.sh', 'exec sleep 30\n');
    const run = await place.start({ script });
    startedPid = run.pid;

    await assert.rejects(() => run.leavesNothing(), (error) => {
      assertInspectionError(error, 'EPERM', cause);
      return true;
    });
  });

  await assertNoUnhandled();
  assert.ok(Number.isInteger(startedPid) && startedPid > 0, 'a script process was started');
  await until(() => !isAlive(startedPid), 'the started script process to be gone after teardown');
});

test('multiple runs sharing a failing place all reject run.lookedAt(1) and clean up', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  const startedPids = [];
  t.after(() => {
    for (const pid of startedPids) killIfAlive(pid);
  });

  await t.test('both runs reject with EPERM', async (sub) => {
    const cause = makeInspectionError('EPERM');
    const place = await makePlace(sub, {
      listProcesses: async () => {
        throw cause;
      },
    });
    const script = writeScript(place.root, 'sleep.sh', 'exec sleep 30\n');
    const first = await place.start({ script });
    const second = await place.start({ script });
    startedPids.push(first.pid, second.pid);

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

  await assertNoUnhandled();
  assert.equal(startedPids.length, 2, 'two script processes were started');
  await until(() => startedPids.every((pid) => !isAlive(pid)), 'both started script processes to be gone after teardown');
});

test('a failing makePlace does not poison a concurrent sibling makePlace using real ps', async (t) => {
  const assertNoUnhandled = trackUnhandled(t);
  let failingPid;
  let workingPid;
  t.after(() => {
    killIfAlive(failingPid);
    killIfAlive(workingPid);
  });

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
      script: writeScript(failingPlace.root, 'sleep.sh', 'exec sleep 30\n'),
    });
    failingPid = failingRun.pid;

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

  await assertNoUnhandled();
  assert.ok(Number.isInteger(failingPid) && failingPid > 0, 'failing script process was started');
  assert.ok(Number.isInteger(workingPid) && workingPid > 0, 'working script process was started');
  await until(
    () => !isAlive(failingPid) && !isAlive(workingPid),
    'both failing and working script processes to be gone after teardown',
  );
});

test('unobserved process inspection failure fails teardown loudly and cleans up the started script', async (t) => {
  const dir = await temporaryFolder(t);
  const pidFile = path.join(dir, 'started.pid');
  const testFile = path.join(dir, 'unobserved-failure.test.mjs');
  let startedPid;
  t.after(() => killIfAlive(startedPid));

  fs.writeFileSync(
    testFile,
    `import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from ${JSON.stringify(CONNECTION_PLACE_URL)};

test('exits without observing process inspection failure', async (t) => {
  const cause = Object.assign(new Error('spawn EPERM'), { code: 'EPERM' });
  const place = await makePlace(t, {
    listProcesses: async () => {
      throw cause;
    },
  });
  const script = path.join(place.root, 'sleep.sh');
  fs.writeFileSync(script, 'exec sleep 30\\n');
  const run = await place.start({ script });
  fs.writeFileSync(process.env.PID_FILE, String(run.pid));
});
`,
  );

  const result = await runNodeTestSubprocess(t, testFile, { PID_FILE: pidFile });
  startedPid = readStartedPid(pidFile);

  assert.equal(result.signal, null, `subprocess exited normally, not via signal ${result.signal}:\n${result.combined}`);
  assert.notEqual(result.code, 0, `subprocess exited non-zero when teardown hit EPERM:\n${result.combined}`);
  assert.match(result.combined, /process inspection/i, `output mentions process inspection:\n${result.combined}`);
  assert.match(result.combined, /\bps\b/i, `output mentions ps:\n${result.combined}`);
  assert.match(result.combined, /EPERM/, `output mentions EPERM:\n${result.combined}`);
  assert.equal(isAlive(startedPid), false, `started script PID ${startedPid} is dead after subprocess exit`);
});

test('default ps failure on PATH rejects run.lookedAt(1) with a clear prerequisite error and cleans up the script', async (t) => {
  const dir = await temporaryFolder(t);
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir);
  fs.writeFileSync(
    path.join(binDir, 'ps'),
    '#!/bin/sh\necho "ps: Operation not permitted" >&2\nexit 1\n',
    { mode: 0o755 },
  );
  const pidFile = path.join(dir, 'started.pid');
  const testFile = path.join(dir, 'real-ps-failure.test.mjs');
  let startedPid;
  t.after(() => killIfAlive(startedPid));

  fs.writeFileSync(
    testFile,
    `import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from ${JSON.stringify(CONNECTION_PLACE_URL)};

test('default ps failure rejects run.lookedAt(1)', async (t) => {
  const place = await makePlace(t);
  const script = path.join(place.root, 'sleep.sh');
  fs.writeFileSync(script, 'exec sleep 30\\n');
  const run = await place.start({ script });
  fs.writeFileSync(process.env.PID_FILE, String(run.pid));
  await run.lookedAt(1);
});
`,
  );

  const result = await runNodeTestSubprocess(t, testFile, {
    PID_FILE: pidFile,
    PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
  });
  startedPid = readStartedPid(pidFile);

  assert.equal(result.signal, null, `subprocess exited normally, not via signal ${result.signal}:\n${result.combined}`);
  assert.notEqual(result.code, 0, `subprocess exited non-zero when ps failed:\n${result.combined}`);
  assert.match(result.combined, /process inspection/i, `output mentions process inspection:\n${result.combined}`);
  assert.match(result.combined, /\bps\b/i, `output mentions ps:\n${result.combined}`);
  assert.equal(isAlive(startedPid), false, `started script PID ${startedPid} is dead after subprocess exit`);
});
