// How test/run.test.js, and the fixture nests.js, start a run of `node test/run.js` (or of plain `node --test`):
// in a process group of its own, with a temporary folder of its own as TMPDIR, and its output in pipes or
// in files. The group is ended at a stop of this process as soon as it starts (onStop of waiting.js runs
// synchronously, before this process ends), and at the end of the test; the arm is taken back once the
// run has ended and the group was killed.
// A kill of this process leaves it no stop work. So each run also has a guard (guard.js), a process outside
// both groups whose input only this process holds: once this process is gone, the guard kills the run's group.
// The run waits, in gate.pl, until the guard is armed, and ends by itself when this process goes before that.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { endsWithTheRun, groupEnds, noted } from '../../helpers/waiting.js';
import { atEnd, temporaryFolder, until } from '../../helpers/world.js';

export const REPO = fileURLToPath(new URL('../../..', import.meta.url));
export const RUN = fileURLToPath(new URL('../../run.js', import.meta.url));
export const fixture = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const GUARD = fixture('guard.js');
const GATE = fileURLToPath(new URL('../../helpers/gate.pl', import.meta.url));
const PERL = '/usr/bin/perl';

export function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // EPERM: only a zombie is left (macOS)
  }
}

/**
 * Starts `node test/run.js <args>`, or with `direct` `node --test <args>`, or with `shell` `/bin/sh -c <shell>`.
 * `marks` is the folder for the marks of the fixtures (a new one when not given). With `holdStderr` its
 * error output, a pipe, is not read until `readStderr()` is called.
 */
export async function start(t, { args = [], direct = false, shell = null, output = 'pipe', cwd = REPO, env = {}, marks = null, holdStderr = false } = {}) {
  const tmp = await temporaryFolder(t);
  marks ??= await temporaryFolder(t);
  let guard = null;
  // Registered first, so that it comes last at the end of the test, after the kill: then the guard kills nothing.
  const dismissGuard = () => {
    if (guard && !guard.stdin.destroyed) guard.stdin.end('done\n');
  };
  atEnd(t, dismissGuard);
  const outputs = output === 'file' ? await temporaryFolder(t) : null;
  const files = outputs ? { out: path.join(outputs, 'stdout.txt'), err: path.join(outputs, 'stderr.txt') } : null;
  const fds = files ? [fs.openSync(files.out, 'w'), fs.openSync(files.err, 'w')] : null;
  const environment = { ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, ...env };
  delete environment.NODE_TEST_CONTEXT; // else the inner runner takes itself for a test file of ours
  delete environment.CODESPACES_FOR_ORCA_NOTES; // the folder of the run around this one
  const [program, command] = shell !== null ? ['/bin/sh', ['-c', shell]] : [process.execPath, direct ? ['--test', ...args] : [RUN, ...args]];
  const what = shell !== null ? `sh -c ${shell}` : `${direct ? 'node --test' : 'node test/run.js'} ${args.map((arg) => path.basename(arg)).join(' ')}`;
  // fd 3 of the gate: "go" once the guard is armed. Its end without "go" (this process is gone) ends the gate.
  const run = spawn(PERL, [GATE, program, ...command], {
    cwd,
    env: environment,
    detached: true,
    stdio: ['ignore', ...(fds ?? ['pipe', 'pipe']), 'pipe'],
  });
  // Armed at once: a stop of this process kills the group synchronously, also while the test still waits.
  const endGroup = endsWithTheRun(t, run.pid, atEnd);
  if (fds) for (const fd of fds) fs.closeSync(fd);
  guard = spawn(process.execPath, [GUARD, String(run.pid)], { env: { ...process.env, FIXTURE_MARKS: marks }, detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
  guard.stdin.on('error', () => {}); // a guard that is gone reads nothing
  let guardSaid = '';
  const armed = await noted(
    new Promise((resolve) => {
      guard.stdout.setEncoding('utf8').on('data', (text) => {
        guardSaid += text;
        if (guardSaid.includes('armed\n')) resolve(true);
      });
      guard.once('exit', () => resolve(guardSaid.includes('armed\n')));
      guard.once('error', () => resolve(false));
    }),
    `the guard of ${what} to be armed`,
  );
  assert.ok(armed, `the guard of the run was armed (it said ${JSON.stringify(guardSaid)})`);
  guard.stdout.destroy();
  run.stdio[3].on('error', () => {}); // the shell is gone: the kill at the end finds nothing
  run.stdio[3].end('go\n');
  const chunks = { out: [], err: [] };
  if (!fds) run.stdout.on('data', (chunk) => chunks.out.push(chunk));
  const readStderr = () => {
    if (!fds) run.stderr.on('data', (chunk) => chunks.err.push(chunk));
  };
  if (!holdStderr) readStderr();
  let exit = null;
  const exited = new Promise((resolve) => run.once('exit', (code, signal) => resolve((exit = { code, signal }))));
  const closed = fds ? exited : once(run, 'close');

  /**
   * Waits for the end, then kills what is left of the group, and gives the exit and the whole output.
   * `afterExit` runs once the wrapper has exited, before anything is killed. With `responsive`, the processes
   * of the group may still do their stop work after the wrapper has exited: so this waits until the group is
   * gone, and the kill then finds nothing. Without it, what is left is killed at once: a fixture that blocks
   * on purpose never ends by itself.
   */
  async function end({ afterExit = null, responsive = false } = {}) {
    await noted(exited, `the end of ${what}`);
    if (afterExit) await afterExit();
    if (responsive) await groupEnds(run.pid, `the group of ${what} to be gone, after its stop work`);
    endGroup(); // kills what is left, and takes the arm back
    dismissGuard();
    await noted(closed, `the output of ${what} to close`);
    const stdout = files ? fs.readFileSync(files.out, 'utf8') : Buffer.concat(chunks.out).toString('utf8');
    const stderr = files ? fs.readFileSync(files.err, 'utf8') : Buffer.concat(chunks.err).toString('utf8');
    return { ...exit, stdout, stderr };
  }

  /** Waits until the fixtures have marked that they wait; fails when the run ends first. Gives the marks. */
  async function marked(...names) {
    const markFiles = names.map((name) => path.join(marks, `${name}.json`));
    const all = () => markFiles.every((file) => fs.existsSync(file));
    await until(() => all() || exit !== null, `the marks of ${names.join(', ')} in ${what}, or its end`);
    if (!all()) {
      readStderr();
      const ended = await end();
      assert.fail(`${what} ended (${JSON.stringify({ code: ended.code, signal: ended.signal })}) before ${names.join(', ')} marked that it waits\nstdout:\n${ended.stdout}\nstderr:\n${ended.stderr}`);
    }
    return Object.fromEntries(names.map((name, i) => [name, JSON.parse(fs.readFileSync(markFiles[i], 'utf8'))]));
  }

  const markOf = (name) => {
    const file = path.join(marks, `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };

  return { run, tmp, marks, end, marked, markOf, readStderr, exited: () => exit, stop: (signal) => process.kill(-run.pid, signal) };
}

/** Reads the named pipe as it comes. Once the test is over, a pipe that nobody opened for writing is let go. */
export function readFifo(t, fifo) {
  const seen = { text: '', ended: false };
  const stream = fs.createReadStream(fifo, { encoding: 'utf8' });
  stream.on('data', (text) => (seen.text += text));
  stream.on('end', () => (seen.ended = true));
  stream.on('error', () => (seen.ended = true));
  atEnd(t, async () => {
    if (!seen.ended) {
      try {
        fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); // ends a read that still waits to open
      } catch {} // ENXIO: the read has not begun to open, or has ended
    }
    stream.destroy();
  });
  return seen;
}
