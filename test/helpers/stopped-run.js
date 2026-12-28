// For tests of what a stopped or abandoned run leaves (stopped-runs.test.js, owned-groups.test.js): each run is
// `node test/run.js <fixture of test/fixtures/stop>` in a process group of its own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noted, onStop } from './waiting.js';
import { atEnd, temporaryFolder, until } from './world.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const RUN = fileURLToPath(new URL('../run.js', import.meta.url));
export const fixture = (name) => fileURLToPath(new URL(`../fixtures/stop/${name}`, import.meta.url));

/** Whether a process is there: false when it is gone, or left only as a zombie that macOS will not signal. */
export function isThere(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EPERM') return false;
    throw error;
  }
}

/** Whether a process group still has a process, a zombie of another parent included. */
export function isGroupThere(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

/** `node test/run.js <fixture>` in a process group of its own, with `env`. */
export async function startRun(t, name, env) {
  const tmp = await temporaryFolder(t);
  const marks = await temporaryFolder(t);
  // FIXTURE_OWNER: the fixture stops its own run once this test process is gone (fixtures/stop/owner.js); a test
  // may give a stand-in. FIXTURE_OBSERVER is always this test process, which stays while it asks what the run left.
  const environment = {
    ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, FIXTURE_OWNER: String(process.pid), ...env, FIXTURE_OBSERVER: String(process.pid),
  };
  delete environment.NODE_TEST_CONTEXT; // else the inner runner takes itself for a test file of ours
  delete environment.CODESPACES_FOR_ORCA_NOTES; // the folder of the run around this one
  const run = spawn(process.execPath, [RUN, fixture(name)], { cwd: REPO, env: environment, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  // The group is no member of that of the run around this one, so a stop of that run does not reach it, nor the
  // end of this test. At once when this process is stopped, the group is stopped as the limit would stop it
  // (SIGTERM), so that the tests in it end what they started apart. At the end of this test it is killed.
  const kill = (signal) => {
    try {
      process.kill(-run.pid, signal);
    } catch {} // it is gone
  };
  const disarm = onStop(() => kill('SIGTERM'));
  const endRun = () => {
    disarm();
    kill('SIGKILL');
  };
  atEnd(t, endRun);
  const said = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr']) run[stream].setEncoding('utf8').on('data', (text) => (said[stream] += text));
  let exit = null;
  const closed = new Promise((resolve) => run.once('close', (code, signal) => resolve((exit = { code, signal }))));
  const shown = () => `exit ${JSON.stringify(exit)}\nstdout:\n${said.stdout}\nstderr:\n${said.stderr}`;
  const markFile = (mark) => path.join(marks, `${mark}.json`);
  return {
    marks,
    shown,
    /** Waits until the fixture marked `mark`; fails when the run ends first. Gives the mark. */
    async marked(mark) {
      await until(() => fs.existsSync(markFile(mark)) || exit !== null, `the mark ${mark} of ${name}, or the end of the run`);
      assert.ok(fs.existsSync(markFile(mark)), `${name} marked ${mark} before the run ended\n${shown()}`);
      return JSON.parse(fs.readFileSync(markFile(mark), 'utf8'));
    },
    stop: () => process.kill(-run.pid, 'SIGTERM'),
    /**
     * Whether the fixture still stands: it answers owner.ping (fixtures/stop/owner.js) only after it found its
     * owner there; once its owner is gone, it stops its run instead. Waits for the answer or the end of the run.
     */
    async stands() {
      const [ping, pong] = ['owner.ping', 'owner.pong'].map((each) => path.join(marks, each));
      fs.rmSync(pong, { force: true });
      fs.writeFileSync(ping, '');
      await until(() => fs.existsSync(pong) || exit !== null, `${name} to answer, or its run to end`);
      return fs.existsSync(pong);
    },
    /**
     * Waits for the end of the run and of its output, and then for the end of each process of its group: run.js
     * can end before the test process in it has done its own stop work, which a kill would cut short. With
     * `blocked`, for a fixture that never ends, what is left of the group is killed at once instead.
     */
    async end({ blocked = false } = {}) {
      await noted(closed, `the end of node test/run.js ${name}`);
      if (!blocked) await until(() => !isGroupThere(run.pid), `each process of the group of node test/run.js ${name} to end`);
      endRun(); // what is left of its group, and no stop cleanup any more
      return { ...exit, ...said };
    },
  };
}

/** Asks a member whether it lives (SIGUSR2): a living one answers in its .alive file. One that is gone, also just now, cannot. */
export function askMember(pid) {
  try {
    process.kill(pid, 'SIGUSR2');
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // it has ended
  }
}

/** Ends `pid`, and the group that it may lead, at the end of this test and at a stop: a holder that outlives its owner. */
export function endsAlone(t, pid) {
  const end = () => {
    for (const each of [-pid, pid]) {
      try {
        process.kill(each, 'SIGKILL');
      } catch {} // gone, or no group of its own
    }
  };
  const disarm = onStop(end);
  atEnd(t, end);
  return () => {
    disarm();
    end();
  };
}

/** Kills the process `pid` alone, with no stop work, and waits until it is gone. */
export async function killAlone(pid, what) {
  process.kill(pid, 'SIGKILL');
  await until(() => !isThere(pid), `${what} ${pid} to be gone`);
}
