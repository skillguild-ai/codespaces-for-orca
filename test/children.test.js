// trackChildren (helpers/children.js) records the child processes that this process starts, and reaps
// those that are left. onStop (helpers/waiting.js) runs its work when the process is stopped, so that a
// detached process group that a helper started does not outlive a stop.
import assert from 'node:assert/strict';
import childProcess, { exec, execFile, execFileSync, fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { trackChildren } from './helpers/children.js';
import { endsWithTheRun, noted, runToEnd } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';
import { startArming } from './fixtures/children/arming.js';
import { killGroup, readFifo, start } from './fixtures/run/runs.js';
import { startWithExecFile, startWithSpawn } from './fixtures/children/start-by-name.js';

const STAYS = fileURLToPath(new URL('./fixtures/children/stays.js', import.meta.url));
const NESTED = fileURLToPath(new URL('./fixtures/children/arms-nested.js', import.meta.url));

const closings = new WeakMap();
/** The child is ended with the test, at the latest. */
function own(t, child) {
  closings.set(child, once(child, 'close'));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed(child);
  });
  return child;
}
const closed = (child) => noted(closings.get(child), `the end of the child ${child.pid}`);
/** stays.js ends when its input ends. */
async function endChild(child) {
  child.stdin.end();
  await closed(child);
}
const picked = (list) => list.map(({ pid, file, args }) => ({ pid, file, args }));
const pids = (list) => list.map(({ pid }) => pid);

test('started and alive see each child started after the call, also through a name that a module imported before it', async (t) => {
  const before = own(t, spawn(process.execPath, [STAYS]));
  const tracker = trackChildren(t);
  const children = [
    own(t, startWithSpawn([STAYS])),
    own(t, startWithExecFile([STAYS])),
    own(t, childProcess.spawn(process.execPath, [STAYS])),
  ];
  const expected = children.map((child) => ({ pid: child.pid, file: process.execPath, args: [STAYS] }));

  assert.deepEqual(picked(tracker.started()), expected, 'the three children, in the order they started, and not the one from before the call');
  assert.deepEqual(picked(tracker.alive()), expected);
  for (const child of [before, ...children]) await endChild(child);
});

test('started records a child of each of spawn, execFile, exec and fork, in the order they started', async (t) => {
  const tracker = trackChildren(t);
  const children = [
    own(t, spawn(process.execPath, [STAYS])),
    own(t, execFile(process.execPath, [STAYS])),
    own(t, exec(`exec "${process.execPath}" "${STAYS}"`)), // the shell becomes node: one process
    own(t, fork(STAYS, [], { stdio: ['pipe', 'ignore', 'inherit', 'ipc'] })),
  ];

  assert.deepEqual(pids(tracker.started()), children.map((child) => child.pid));
  for (const child of children) await endChild(child);
});

test('alive drops a child whose exit was seen, and started keeps it', async (t) => {
  const tracker = trackChildren(t);
  const ending = own(t, spawn(process.execPath, [STAYS]));
  const staying = own(t, spawn(process.execPath, [STAYS]));
  await endChild(ending);

  assert.deepEqual(pids(tracker.alive()), [staying.pid]);
  assert.deepEqual(pids(tracker.started()), [ending.pid, staying.pid]);
  await endChild(staying);
  assert.deepEqual(tracker.alive(), []);
});

test('reap kills the children that would never end, and resolves only after each of them has exited', async (t) => {
  const tracker = trackChildren(t);
  const ended = own(t, spawn(process.execPath, [STAYS]));
  await endChild(ended);
  // Their input stays open, so they would never end by themselves.
  const children = [own(t, spawn(process.execPath, [STAYS])), own(t, spawn(process.execPath, [STAYS]))];
  const exits = new Map();
  for (const child of children) child.on('exit', (code, signal) => exits.set(child.pid, { code, signal }));
  assert.deepEqual(pids(tracker.alive()), children.map((child) => child.pid));

  let seenWhenResolved = null;
  await noted(
    tracker.reap().then(() => {
      seenWhenResolved = Object.fromEntries(exits);
    }),
    'reap() to resolve, after it killed both children',
  );

  assert.deepEqual(
    seenWhenResolved,
    Object.fromEntries(children.map((child) => [child.pid, { code: null, signal: 'SIGKILL' }])),
    'when reap resolved, both children had exited by SIGKILL',
  );
  assert.deepEqual(tracker.alive(), []);
  assert.deepEqual(pids(tracker.started()), [ended.pid, ...children.map((child) => child.pid)]);
  await noted(tracker.reap(), 'a second reap(), with nothing alive');
});

test('after stop, no more children are recorded', async (t) => {
  const tracker = trackChildren(t);
  const recorded = own(t, spawn(process.execPath, [STAYS]));
  tracker.stop();
  const after = own(t, spawn(process.execPath, [STAYS]));
  const afterByName = own(t, startWithExecFile([STAYS]));

  assert.deepEqual(pids(tracker.started()), [recorded.pid]);
  assert.deepEqual(pids(tracker.alive()), [recorded.pid]);
  for (const child of [recorded, after, afterByName]) await endChild(child);
});

test('given a test, the recording stops by itself when that test ends', async (t) => {
  let tracker;
  await t.test('a test that tracks its children', (inner) => {
    tracker = trackChildren(inner);
  });
  const after = own(t, spawn(process.execPath, [STAYS]));

  assert.deepEqual(tracker.started(), []);
  await endChild(after);
});

test('spawnSync and execFileSync are not recorded, nor a start that got no pid', async (t) => {
  const tracker = trackChildren(t);
  spawnSync(process.execPath, ['-e', '']);
  execFileSync(process.execPath, ['-e', '']);
  const failed = spawn('/no/such/program/of/codespaces-for-orca');
  const [error] = await noted(once(failed, 'error'), 'the start of a program that does not exist to fail');

  assert.equal(error.code, 'ENOENT');
  assert.deepEqual(tracker.started(), []);
});

// onStop

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`onStop: a process stopped by ${signal} runs each armed work once, and so leaves the detached group it started dead`, async (t) => {
    const arming = await startArming(t, 'armed');
    arming.stop(signal);
    await arming.ended();

    assert.deepEqual(arming.lines().sort(), ['second work ran', `work ran for ${arming.group}`], `each armed work ran once, the disarmed one not\n${arming.shown()}`);
    assert.equal(await arming.lives(), false, `the detached group is dead\n${arming.shown()}`);
  });
}

test('onStop: a disarmed work does not run at the stop, and its group is left alone', async (t) => {
  const arming = await startArming(t, 'disarmed');
  arming.stop('SIGTERM');
  await arming.ended();

  assert.deepEqual(arming.lines(), ['second work ran'], `only the work that stayed armed ran\n${arming.shown()}`);
  assert.equal(await arming.lives(), true, `the detached group still lives\n${arming.shown()}`);
  killGroup(arming.group);
});

// A stop of the run around a test that started such a group, as the limit sends it: before the member said
// "ready", the member is not armed yet, and only its lifetime pipe ends it; after, its group is armed too.
for (const when of ['before', 'after']) {
  test(`an interrupt of the outer run ${when} the member of a detached group said ready leaves that member dead`, async (t) => {
    const pipes = await temporaryFolder(t);
    const fifo = path.join(pipes, 'member.fifo');
    const made = await runToEnd('mkfifo', [fifo]);
    assert.equal(made.status, 0, made.stderr);
    const member = readFifo(t, fifo);
    const outer = await start(t, { args: [NESTED], env: { FIXTURE_FIFO: fifo, FIXTURE_HOLD_MEMBER: when === 'before' ? '1' : '0' } });
    // Before: the member is held before its ready line, and the test in the outer run still waits for it.
    const marks = await outer.marked(...(when === 'before' ? ['member-holding'] : ['member-holding', 'arms-nested']));
    const { pid } = marks['member-holding'];
    const endMember = endsWithTheRun(t, pid, atEnd); // in case this test is stopped itself
    outer.stop('SIGTERM');
    const ended = await outer.end();

    assert.deepEqual({ code: ended.code, signal: ended.signal }, { code: 143, signal: null }, `${ended.stdout}\n${ended.stderr}`);
    assert.ok(
      ended.stderr.includes(when === 'before' ? 'still waiting for: arms-on-stop.js to arm its work and its member to be ready, or its end' : 'still waiting for: the stop of arms-nested.js'),
      `the stop came while the outer test waited where it should\n${ended.stderr}`,
    );
    // The outer test process is gone, and with it its end of the lifetime pipe; a member that sees that end,
    // or that was killed, does not answer, and its named pipe ends.
    try {
      process.kill(-pid, 'SIGUSR2');
    } catch (error) {
      if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // EPERM: only a zombie is left (macOS)
    }
    await until(() => member.ended || member.text.includes('alive\n'), 'the member to answer, or its named pipe to end');
    endMember();
    assert.ok(!member.text.includes('alive\n'), 'the member did not answer: it ended with the outer test');
    assert.ok(member.ended, 'the named pipe of the member ended');
  });
}
