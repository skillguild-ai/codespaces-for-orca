// A stopped run and the process groups that the template's helpers start. `launch` of template-place.js starts
// each command in a process group of its own, so a stop of the run does not reach it by itself: `launch` ends that
// group when the test process is stopped, and its guard ends it when that process is gone with no stop work. The run
// here is `node test/run.js <fixture>` in a process group of its own, stopped with kill(-pid) as the limit around a run
// stops it, once the fixture has marked that its member is there, never after a time. Its fixture ends by itself once
// this test is gone: it reads a named pipe whose only writer is this test.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { askMember } from './helpers/stopped-run.js';
import { guardsOf } from './helpers/template-place.js';
import { endsWithTheRun, groupEnds, noted, onStop, stillWaitingFor } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const RUN = fileURLToPath(new URL('./run.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/template/own-stays.js', import.meta.url));
const HANG_LINE = 'The run was stopped (SIGTERM) while a test still waited. That is a hang, not a failed check.';
const { O_NONBLOCK, O_WRONLY } = fs.constants;

/** Whether a process is there: false when it is gone, or left only as a zombie that macOS will not signal. */
function isThere(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EPERM') return false;
    throw error;
  }
}

const ps = async (what, pid) => (await promisify(execFile)('ps', ['-o', `${what}=`, '-p', String(pid)])).stdout.trim();

/**
 * The end of the named pipe for writing only, and this test's only end of it: an open for writing waits for a reader,
 * and the open for both, closed at once, is that reader. Not handed on to what this spawns (close on exec).
 */
function writerOf(pipe) {
  const both = fs.openSync(pipe, 'r+');
  try {
    return fs.openSync(pipe, O_WRONLY);
  } finally {
    fs.closeSync(both);
  }
}

/** Whether another process reads the pipe: this one only writes into it, and an open that does not wait finds no reader. */
function isRead(pipe) {
  try {
    fs.closeSync(fs.openSync(pipe, O_WRONLY | O_NONBLOCK));
    return true;
  } catch (error) {
    if (error.code === 'ENXIO') return false;
    throw error;
  }
}

/**
 * Whether the process `pid` holds the named pipe open for writing, from its table of open files. Not by a read of the
 * pipe: on macOS a read that finds the end of a pipe takes that end from a reader that already waits in its read, which
 * then waits for ever.
 */
async function writesInto(pid, pipe) {
  if (process.platform === 'linux') {
    let fds;
    try {
      fds = fs.readdirSync(`/proc/${pid}/fd`);
    } catch (error) {
      if (error.code === 'ENOENT') return false; // it is gone
      throw error;
    }
    return fds.some((fd) => {
      try {
        if (fs.readlinkSync(`/proc/${pid}/fd/${fd}`) !== pipe) return false;
        const flags = /^flags:\s+(\d+)$/m.exec(fs.readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8'))[1];
        return (Number.parseInt(flags, 8) & 3) !== 0; // O_WRONLY or O_RDWR
      } catch (error) {
        if (error.code === 'ENOENT') return false; // closed just now
        throw error;
      }
    });
  }
  // lsof answers 1 when it finds no open file, as for a process that is gone.
  const { stdout } = await promisify(execFile)('lsof', ['-n', '-a', '-p', String(pid), '-F', 'an']).catch((error) => (error.code === 1 ? { stdout: error.stdout } : Promise.reject(error)));
  let mode = '';
  return stdout.split('\n').some((line) => {
    if (line.startsWith('f')) mode = '';
    if (line.startsWith('a')) mode = line.slice(1);
    return line === `n${pipe}` && (mode === 'w' || mode === 'u');
  });
}

/**
 * Starts `node test/run.js own-stays.js` in a process group of its own and waits until its own commands are there.
 * When this process is stopped, the run is stopped as the limit would stop it (SIGTERM), so that its test ends what it
 * started; at the end of this test it is killed. The fixture also ends once `gone()` closes this test's end of its pipe.
 */
async function startRun(t, { holdsStop = false } = {}) {
  const tmp = await temporaryFolder(t);
  const marks = await temporaryFolder(t);
  // The pipe of the fixture's lifetime, which nobody writes into, and that of its hold.
  const pipes = { lifetime: path.join(marks, 'lifetime'), hold: path.join(marks, 'stop-hold') };
  await promisify(execFile)('mkfifo', [pipes.lifetime, pipes.hold]);
  const writers = { lifetime: writerOf(pipes.lifetime), hold: writerOf(pipes.hold) };
  let open = true;
  /** As when this test is gone: its ends of both pipes close. */
  const gone = () => {
    if (!open) return;
    open = false;
    for (const writer of Object.values(writers)) fs.closeSync(writer);
  };
  atEnd(t, gone);
  const marked = (name) => path.join(marks, `${name}.json`);
  const environment = { ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, FIXTURE_LIFETIME: pipes.lifetime, ...(holdsStop && { FIXTURE_HOLD_STOP: pipes.hold }) };
  delete environment.NODE_TEST_CONTEXT; // else the inner runner takes itself for a test file of ours
  delete environment.CODESPACES_FOR_ORCA_NOTES; // the folder of the run around this one
  const run = spawn(process.execPath, [RUN, FIXTURE], { cwd: REPO, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const signal = (name) => {
    try {
      process.kill(-run.pid, name);
    } catch {} // it is gone
  };
  const disarm = onStop(() => signal('SIGTERM'));
  const endRun = () => {
    disarm();
    signal('SIGKILL');
  };
  atEnd(t, endRun);
  const said = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) run[stream].setEncoding('utf8').on('data', (text) => (said[stream] += text));
  let exit = null;
  const closed = new Promise((resolve) => run.once('close', (code, name) => resolve((exit = { code, signal: name }))));
  const shown = () => `exit ${JSON.stringify(exit)}\nstdout:\n${said.stdout}\nstderr:\n${said.stderr}`;

  const mark = marked('own');
  await until(() => fs.existsSync(mark) || exit !== null, 'the own commands of the fixture to be there, or the end of the run');
  assert.ok(fs.existsSync(mark), `the own commands of the fixture began before the run ended\n${shown()}`);
  const member = JSON.parse(fs.readFileSync(mark, 'utf8'));
  const group = Number(await ps('pgid', member.pid));
  // When this test fails, or its run is stopped, nothing of that group outlives it.
  const endGroup = endsWithTheRun(t, group, atEnd);
  assert.match(await ps('command', group), /start\.sh own\b/, 'the own commands are in the group of start.sh own, which launch started');
  const fixture = JSON.parse(fs.readFileSync(marked('fixture'), 'utf8')).pid;

  /** Lets the held stop work of the fixture go on. When nobody reads the pipe any more, there is nothing to let go. */
  const letGo = () => {
    try {
      fs.writeSync(writers.hold, 'g');
    } catch (error) {
      if (error.code !== 'EPIPE') throw error; // no reader: the fixture is gone
    }
  };
  /** Whether the member of the group of start.sh own is still alive: a living one answers SIGUSR2, a dead one is soon gone. */
  const memberLives = async () => {
    const answer = path.join(marks, 'own.alive');
    askMember(member.pid); // one that is gone, also just now, cannot answer
    await until(() => fs.existsSync(answer) || !isThere(member.pid), `the member ${member.pid} of the group to answer, or to be gone`);
    const alive = fs.existsSync(answer);
    endGroup();
    return alive && fs.readFileSync(answer, 'utf8').trim();
  };
  const released = () => fs.existsSync(marked('released')) && JSON.parse(fs.readFileSync(marked('released'), 'utf8')).how;
  return { run, signal, endRun, closed, shown, exit: () => exit, said, marked, member, group, fixture, pipes, gone, letGo, memberLives, released };
}

const groupWait = 'each process of the group of node test/run.js with own-stays.js to end, after their stop work';

/** The stderr of a run that was stopped names the wait for start.sh own. */
function namesTheWait(said) {
  const lines = said.stderr.split('\n');
  const after = lines.slice(lines.lastIndexOf(HANG_LINE) + 1);
  return lines.includes(HANG_LINE) && after.some((line) => /^still waiting for: the end of ".*start\.sh own"/.test(line));
}

// run.js can end before the test process in its group has done its stop work: here that work ends the group of
// start.sh own. So the test waits for every process of the run's group before it kills what is left. The second case
// holds that work until run.js has ended, and lets it go only then.
for (const holdsStop of [false, true]) {
  const how = holdsStop ? ', also when its stop work goes on only after node test/run.js has ended' : '';
  test(`a run stopped while place.ends waits for a start.sh own that never ends leaves no living member of its group${how}`, async (t) => {
    const it = await startRun(t, { holdsStop });
    it.signal('SIGTERM');
    await noted(it.closed, 'the end of node test/run.js with own-stays.js');
    let release = null;
    if (holdsStop) {
      await until(() => fs.existsSync(it.marked('held')) || !isThere(it.fixture), `the stop work of the fixture ${it.fixture} to wait at its start, or the fixture to be gone`);
      assert.ok(fs.existsSync(it.marked('held')), `the stop work of the fixture began before anything ended it\n${it.shown()}`);
      assert.equal(it.released(), false, 'its stop work still waits, though node test/run.js has ended');
      // The held work goes on only once this test really waits for the group, or never, when the fixture is gone
      // first. So a test that kills the group without that wait kills it before any release, every time.
      release = until(() => stillWaitingFor().includes(`still waiting for: ${groupWait}`) || !isThere(it.fixture), `the wait for the group of the run to be open, or the fixture ${it.fixture} to be gone`)
        .then(() => isThere(it.fixture) && (it.letGo(), true));
    }
    await groupEnds(it.run.pid, groupWait);
    it.endRun(); // what is left of the group, and no stop cleanup any more
    if (holdsStop) {
      const letGoInTheWait = await release; // it has ended either way: let go, or the fixture is gone
      assert.equal(it.released(), 'let go', 'the stop work of the fixture went on to its end, once the test let it go');
      assert.equal(letGoInTheWait, true, 'the held stop work was let go while the test waited for the group of the run');
    }
    assert.equal(it.exit().code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${it.shown()}`);
    assert.ok(namesTheWait(it.said), `the stop names the wait for start.sh own\n${it.shown()}`);
    const alive = await it.memberLives();
    assert.ok(!alive, `the group of start.sh own still has a living member after the stop: ${alive}`);
  });
}

// As when the run around this test is stopped while the fixture holds its stop work: this test forwards the stop,
// and then it is gone, and with it the only writer of the fixture's pipe. Nobody is left to let the work go.
test('a run whose held stop work loses its test ends by itself: no other writer holds the pipe, and the fixture and the group of start.sh own end', async (t) => {
  const it = await startRun(t, { holdsStop: true });
  it.signal('SIGTERM');
  await noted(it.closed, 'the end of node test/run.js with own-stays.js');
  await until(() => fs.existsSync(it.marked('held')) || !isThere(it.fixture), `the stop work of the fixture ${it.fixture} to wait at its start, or the fixture to be gone`);
  assert.ok(fs.existsSync(it.marked('held')), `the stop work of the fixture began before anything ended it\n${it.shown()}`);
  assert.equal(await writesInto(it.fixture, it.pipes.hold), false, 'the fixture holds no end of the pipe of its held stop work for writing, so that the end of its test ends the read');
  it.gone();
  await groupEnds(it.run.pid, groupWait);
  assert.equal(it.released(), 'its test is gone', 'the held stop work went on to its end once its test was gone');
  assert.equal(it.exit().code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${it.shown()}`);
  const alive = await it.memberLives();
  assert.ok(!alive, `the group of start.sh own still has a living member after its test was gone: ${alive}`);
});

// As when this test is killed, which runs no stop work: the run is never stopped, only the pipe ends.
test('a run whose test is gone without any stop work ends by itself, and with it the group of start.sh own', async (t) => {
  const it = await startRun(t);
  assert.ok(isRead(it.pipes.lifetime),'the fixture reads the pipe whose only writer is its test, from before its own commands began');
  it.gone();
  await groupEnds(it.run.pid, 'each process of the group of node test/run.js with own-stays.js to end, once its test is gone');
  // The group can be gone before node has told the close of the run's pipes, which gives the exit code.
  await noted(it.closed, 'the end of node test/run.js with own-stays.js');
  assert.equal(it.exit().code, 1, `the run ends as one whose test failed, not as a stopped one\n${it.shown()}`);
  const alive = await it.memberLives();
  assert.ok(!alive, `the group of start.sh own still has a living member after its test was gone: ${alive}`);
});

// As when the test process that launched start.sh own is killed, which runs no stop work: its guard ends the group.
test('the group of start.sh own ends when the test that launched it is killed without any stop work', async (t) => {
  const it = await startRun(t);
  const guards = await guardsOf(it.group);
  assert.equal(guards.length, 1, `one guard, apart from the test that launched it, watches the group ${it.group} of start.sh own`);
  process.kill(it.fixture, 'SIGKILL');
  await until(() => !isThere(guards[0]), `the guard ${guards[0]} of the group of start.sh own to end, once the fixture is gone`);
  const alive = await it.memberLives();
  assert.ok(!alive, `the group of start.sh own still has a living member after the test that launched it was killed: ${alive}`);
  await groupEnds(it.run.pid, 'each process of the group of node test/run.js with own-stays.js to end, once its test process is killed');
});
