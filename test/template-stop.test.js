// A stopped run and the process groups that the template's helpers start. `launch` of template-place.js starts
// each command in a process group of its own, so a stop of the run does not reach it by itself: `launch` ends that
// group when the test process is stopped. The run here is `node test/run.js <fixture>` in a process group of its own,
// stopped with kill(-pid) as the limit around a run stops it, once the fixture has marked that its member is there,
// never after a time.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { endsWithTheRun, groupEnds, noted, onStop, stillWaitingFor } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const RUN = fileURLToPath(new URL('./run.js', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/template/own-stays.js', import.meta.url));
const HANG_LINE = 'The run was stopped (SIGTERM) while a test still waited. That is a hang, not a failed check.';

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

/** Lets the held stop work of the fixture go on. When nobody reads the pipe any more, there is nothing to let go. */
function letGo(pipe) {
  let fd;
  try {
    fd = fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENXIO') return; // no reader: the fixture is gone
    throw error;
  }
  try {
    fs.writeSync(fd, 'go');
  } finally {
    fs.closeSync(fd);
  }
}

// run.js can end before the test process in its group has done its stop work: here that work ends the group of
// start.sh own. So the test waits for every process of the run's group before it kills what is left. The second case
// holds that work until run.js has ended, and lets it go only then.
for (const holdsStop of [false, true]) {
  const how = holdsStop ? ', also when its stop work goes on only after node test/run.js has ended' : '';
  test(`a run stopped while place.ends waits for a start.sh own that never ends leaves no living member of its group${how}`, async (t) => {
    const tmp = await temporaryFolder(t);
    const marks = await temporaryFolder(t);
    const pipe = holdsStop ? path.join(marks, 'stop-hold') : null;
    if (pipe) await promisify(execFile)('mkfifo', [pipe]);
    const marked = (name) => path.join(marks, `${name}.json`);
    const environment = { ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, ...(pipe && { FIXTURE_HOLD_STOP: pipe }) };
    delete environment.NODE_TEST_CONTEXT; // else the inner runner takes itself for a test file of ours
    delete environment.CODESPACES_FOR_ORCA_NOTES; // the folder of the run around this one
    const run = spawn(process.execPath, [RUN, FIXTURE], { cwd: REPO, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    // The run's group is apart from that of this one. When this process is stopped, the run is stopped as the limit
    // would stop it (SIGTERM), so that its test ends what it started; at the end of this test it is killed.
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

    const mark = path.join(marks, 'own.json');
    await until(() => fs.existsSync(mark) || exit !== null, 'the own commands of the fixture to be there, or the end of the run');
    assert.ok(fs.existsSync(mark), `the own commands of the fixture began before the run ended\n${shown()}`);
    const member = JSON.parse(fs.readFileSync(mark, 'utf8'));
    const group = Number(await ps('pgid', member.pid));
    // When this test fails, or its run is stopped, nothing of that group outlives it.
    const endGroup = endsWithTheRun(t, group, atEnd);
    assert.match(await ps('command', group), /start\.sh own\b/, 'the own commands are in the group of start.sh own, which launch started');

    const fixture = JSON.parse(fs.readFileSync(marked('fixture'), 'utf8')).pid;

    signal('SIGTERM');
    await noted(closed, 'the end of node test/run.js with own-stays.js');
    const groupWait = 'each process of the group of node test/run.js with own-stays.js to end, after their stop work';
    let release = null;
    if (holdsStop) {
      await until(() => fs.existsSync(marked('held')) || !isThere(fixture), `the stop work of the fixture ${fixture} to wait at its start, or the fixture to be gone`);
      assert.ok(fs.existsSync(marked('held')), `the stop work of the fixture began before anything ended it\n${shown()}`);
      assert.ok(!fs.existsSync(marked('released')), 'its stop work still waits, though node test/run.js has ended');
      // The held work goes on only once this test really waits for the group, or never, when the fixture is gone
      // first. So a test that kills the group without that wait kills it before any release, every time.
      release = until(() => stillWaitingFor().includes(`still waiting for: ${groupWait}`) || !isThere(fixture), `the wait for the group of the run to be open, or the fixture ${fixture} to be gone`)
        .then(() => isThere(fixture) && (letGo(pipe), true));
    }
    await groupEnds(run.pid, groupWait);
    endRun(); // what is left of the group, and no stop cleanup any more
    if (holdsStop) {
      const letGoInTheWait = await release; // it has ended either way: let go, or the fixture is gone
      assert.ok(fs.existsSync(marked('released')), 'the stop work of the fixture went on to its end');
      assert.equal(letGoInTheWait, true, 'the held stop work was let go while the test waited for the group of the run');
    }
    assert.equal(exit.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${shown()}`);
    const lines = said.stderr.split('\n');
    const after = lines.slice(lines.lastIndexOf(HANG_LINE) + 1);
    assert.ok(lines.includes(HANG_LINE) && after.some((line) => /^still waiting for: the end of ".*start\.sh own"/.test(line)), `the stop names the wait for start.sh own\n${shown()}`);

    // A living member answers SIGUSR2. One that the stop killed cannot, and is soon gone.
    const answer = path.join(marks, 'own.alive');
    if (isThere(member.pid)) process.kill(member.pid, 'SIGUSR2');
    await until(() => fs.existsSync(answer) || !isThere(member.pid), `the member ${member.pid} of the group to answer, or to be gone`);
    const alive = fs.existsSync(answer);
    endGroup();
    assert.ok(!alive, `the group of start.sh own still has a living member after the stop: ${alive ? fs.readFileSync(answer, 'utf8').trim() : ''}`);
  });
}
