// trackChildren (helpers/children.js) records the child processes that this process starts, and reaps
// those that are left. onStop (helpers/waiting.js) runs its work when the process is stopped, so that a
// detached process group that a helper started does not outlive a stop.
import assert from 'node:assert/strict';
import childProcess, { exec, execFile, execFileSync, fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { trackChildren } from './helpers/children.js';
import { endsWithTheRun, noted } from './helpers/waiting.js';
import { atEnd, until } from './helpers/world.js';
import { startWithExecFile, startWithSpawn } from './fixtures/children/start-by-name.js';

const STAYS = fileURLToPath(new URL('./fixtures/children/stays.js', import.meta.url));
const ARMS = fileURLToPath(new URL('./fixtures/children/arms-on-stop.js', import.meta.url));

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

function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // EPERM: only a zombie is left (macOS)
  }
}

/**
 * Starts arms-on-stop.js, as a run of its own, and waits until it has armed its work and its group member
 * answers. Gives what it says, and a way to ask the member whether it lives.
 */
async function startArming(t, mode) {
  const runner = spawn(process.execPath, [ARMS, mode], { detached: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  let member = '';
  let memberGone = false;
  runner.stdout.setEncoding('utf8').on('data', (text) => (out += text));
  runner.stderr.setEncoding('utf8').on('data', (text) => (err += text));
  const memberPipe = runner.stdio[3];
  memberPipe.setEncoding('utf8').on('data', (text) => (member += text));
  // The pipe ends when all that held it, the fixture and the group, are gone.
  const pipeEnded = once(memberPipe, 'end').then(() => (memberGone = true));
  let exit = null;
  const exited = new Promise((resolve) => runner.once('exit', (code, signal) => resolve((exit = { code, signal }))));
  let group = null;
  let endMember = () => {};
  // Last at the end of the test: once both groups were killed and the pipe ended, the arms are taken back.
  atEnd(t, async () => {
    await noted(pipeEnded, 'the pipe of the group member to end');
    endRunner();
    endMember();
  });
  // Armed at once: a stop of this process kills each group synchronously, also while the test still waits.
  const endRunner = endsWithTheRun(t, runner.pid, atEnd);
  const shown = () => `exit ${JSON.stringify(exit)}\nstdout:\n${out}\nstderr:\n${err}\nmember:\n${member}`;

  await until(() => exit !== null || (out.includes('\n') && member.includes('ready\n')), 'arms-on-stop.js to arm its work and its member to be ready, or its end');
  assert.equal(exit, null, `arms-on-stop.js stays until it is stopped\n${shown()}`);
  ({ group } = JSON.parse(out.split('\n')[0]));
  endMember = endsWithTheRun(t, group, atEnd);

  return {
    group,
    stop: (signal) => process.kill(-runner.pid, signal),
    ended: () => noted(exited, 'the end of arms-on-stop.js after the stop'),
    lines: () => out.split('\n').filter((line) => line !== '' && !line.startsWith('{')),
    shown,
    /** Asks the group member to answer: true when it answers, false when its pipe ends first. */
    async lives() {
      try {
        process.kill(-group, 'SIGUSR2');
      } catch (error) {
        // ESRCH: the group is gone. EPERM: macOS says so for a group that is left only as a zombie, which
        // cannot answer; a living process of our own would take the signal.
        if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
      }
      await until(() => memberGone || member.includes('alive\n'), 'the group member to answer, or its pipe to end');
      return member.includes('alive\n');
    },
  };
}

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
