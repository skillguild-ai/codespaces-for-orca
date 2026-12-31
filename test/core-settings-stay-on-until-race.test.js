// Issue 60: `test/core-settings.test.js` ("stay on until: refused as a default and in a plan...")
// must pass cleanly with zero unhandled rejections and zero PromiseRejectionHandledWarning
// regardless of which concurrent `settings/host.json` read completes first.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TARGET_FILE = path.join('test', 'core-settings.test.js');
const TARGET_PREFIX = 'stay on until: refused as a default and in a plan';

// ESM preload hook that deterministically forces the requested completion order of concurrent
// `settings/host.json` reads using pure event-loop turns (`setImmediate`) and explicit promise
// settlement — zero timers, sleeps, or clock waits. Sequential reads complete normally without
// waiting for a sibling.
const HOST_READ_ORDER_HOOK = `
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const logFile = process.env.SETTINGS_RACE_LOG;
const order = process.env.SETTINGS_RACE_ORDER;
const realReadFile = fsPromises.readFile;
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function isHostSettings(target) {
  const raw = target instanceof URL
    ? fileURLToPath(target)
    : Buffer.isBuffer(target)
      ? target.toString('utf8')
      : typeof target === 'string'
        ? target
        : '';
  return raw !== '' && path.basename(raw) === 'host.json' && path.basename(path.dirname(raw)) === 'settings';
}

let waitingFirst = null;

async function reorderedReadFile(target, ...rest) {
  if (!isHostSettings(target)) return realReadFile.call(this, target, ...rest);
  if (logFile) fs.appendFileSync(logFile, 'read\\n');

  if (order === 'first-before-second') {
    if (waitingFirst === null) {
      const done = Promise.withResolvers();
      const slot = { firstDone: done.promise };
      waitingFirst = slot;
      try {
        return await realReadFile.call(this, target, ...rest);
      } finally {
        if (waitingFirst === slot) waitingFirst = null;
        done.resolve();
      }
    }
    const first = waitingFirst;
    waitingFirst = null;
    await first.firstDone;
    await nextTurn();
    await nextTurn();
    return realReadFile.call(this, target, ...rest);
  }

  // order === 'second-before-first'
  if (waitingFirst === null) {
    const slot = { peerDone: null };
    waitingFirst = slot;
    await nextTurn();
    await nextTurn();
    if (waitingFirst === slot) waitingFirst = null;
    if (slot.peerDone !== null) {
      await slot.peerDone;
      await nextTurn();
      await nextTurn();
    }
    return realReadFile.call(this, target, ...rest);
  }
  const first = waitingFirst;
  waitingFirst = null;
  const done = Promise.withResolvers();
  first.peerDone = done.promise;
  try {
    return await realReadFile.call(this, target, ...rest);
  } finally {
    done.resolve();
  }
}

fsPromises.readFile = reorderedReadFile;
if (fs.promises.readFile !== reorderedReadFile) fs.promises.readFile = reorderedReadFile;
syncBuiltinESMExports();
`;

async function assertCleanUnderReadOrder(t, order) {
  const folders = [];
  let childPid = null;
  let groupEnded = false;
  const endChildGroup = () => {
    if (groupEnded || childPid === null) return;
    groupEnded = true;
    try {
      process.kill(-childPid, 'SIGKILL');
    } catch {} // already gone
  };
  // On SIGTERM/SIGINT, `waiting.js` re-raises the signal before async `t.after` runs:
  // synchronously kill the detached child process group first, then remove temporary folders.
  const disarmStop = onStop(() => {
    endChildGroup();
    for (const folder of [...folders].reverse()) {
      try {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20 });
      } catch {}
    }
  });
  atEnd(t, disarmStop);

  const scratch = await temporaryFolder(t);
  folders.push(scratch);
  const childTmp = await temporaryFolder(t);
  folders.push(childTmp);
  const hookFile = path.join(scratch, 'host-read-order.mjs');
  const logFile = path.join(scratch, 'host-reads.log');
  fs.writeFileSync(hookFile, HOST_READ_ORDER_HOOK, 'utf8');

  const env = {
    ...process.env,
    TMPDIR: childTmp,
    SETTINGS_RACE_LOG: logFile,
    SETTINGS_RACE_ORDER: order,
    NO_COLOR: '1',
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.CODESPACES_FOR_ORCA_NOTES;
  delete env.NODE_OPTIONS;
  delete env.FORCE_COLOR;

  const args = [
    '--import',
    pathToFileURL(hookFile).href,
    '--test',
    '--test-reporter=spec',
    `--test-name-pattern=^${TARGET_PREFIX}`,
    TARGET_FILE,
  ];
  const child = spawn(process.execPath, args, {
    cwd: REPO,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  childPid = child.pid;
  atEnd(t, endChildGroup);

  const chunks = { stdout: [], stderr: [] };
  child.stdout.on('data', (chunk) => chunks.stdout.push(chunk));
  child.stderr.on('data', (chunk) => chunks.stderr.push(chunk));

  const [code, signal] = await noted(
    new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
    }),
    `child node --test run of core-settings stay-on-until test (${order})`,
  );
  endChildGroup();

  const stdout = Buffer.concat(chunks.stdout).toString('utf8');
  const stderr = Buffer.concat(chunks.stderr).toString('utf8');
  const combined = `${stdout}\n${stderr}`;
  const hostReads = fs.existsSync(logFile)
    ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).length
    : 0;
  const details = `order=${order}, exit=${JSON.stringify({ code, signal })}, hostReads=${hostReads}\nstdout:\n${stdout}\nstderr:\n${stderr}`;

  assert.ok(hostReads > 0, `expected settings/host.json reads to be intercepted\n${details}`);
  assert.equal(signal, null, `child test runner exited with signal\n${details}`);
  assert.doesNotMatch(combined, /PromiseRejectionHandledWarning/, `unexpected PromiseRejectionHandledWarning\n${details}`);
  assert.doesNotMatch(combined, /unhandledRejection|unhandled rejection|ERR_UNHANDLED_REJECTION/i, `unexpected unhandled rejection\n${details}`);
  assert.equal(code, 0, `expected targeted core-settings test to pass cleanly\n${details}`);
  assert.ok(stdout.includes(TARGET_PREFIX), `expected targeted test prefix in output\n${details}`);
  assert.match(stdout, /^ℹ tests 1$/m, `expected exactly 1 test to run\n${details}`);
  assert.match(stdout, /^ℹ pass 1$/m, `expected 1 test to pass\n${details}`);
  assert.match(stdout, /^ℹ fail 0$/m, `expected 0 tests to fail\n${details}`);
  assert.match(stdout, /^ℹ cancelled 0$/m, `expected 0 tests cancelled\n${details}`);
  assert.match(stdout, /^ℹ skipped 0$/m, `expected 0 tests skipped\n${details}`);
}

test('stay-on-until refusal test in core-settings.test.js has no unhandled rejection race when the second concurrent settings/host.json read finishes before the first', async (t) => {
  await assertCleanUnderReadOrder(t, 'second-before-first');
});

test('stay-on-until refusal test in core-settings.test.js has no unhandled rejection race when the first concurrent settings/host.json read finishes before the second', async (t) => {
  await assertCleanUnderReadOrder(t, 'first-before-second');
});
