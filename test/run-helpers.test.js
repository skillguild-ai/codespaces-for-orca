// Tests of two helpers of the run tests, through their interfaces, apart from the tests that use them (issue 12: a
// test waits for an event, never for a time, and what it starts ends also when the test is gone):
// - start() of test/fixtures/run/runs.js: a run has a guard outside its group. Once the owner of the run is gone,
//   also by a kill that left it no stop work, the guard kills the run's group. The command does not run before the
//   guard says that it is armed.
// - hold.js with holdsRelease of hold-stop.js: the hold holds while the releaser holds the pipe and lets nothing
//   go; it ends on release(), and once the releaser is gone, also by a kill.
// The owner and the releaser are fixtures of test/fixtures/run-helpers, each in the process group of this test, so
// that a stop of the run reaches them, and each ends once this test is gone: they read a pipe whose only writer it is.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { holdsRelease } from './fixtures/run/hold-stop.js';
import { askMember } from './helpers/stopped-run.js';
import { groupEnds, noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const fixture = (name) => fileURLToPath(new URL(`./fixtures/run-helpers/${name}`, import.meta.url));
const HOLD = fileURLToPath(new URL('./fixtures/run/hold.js', import.meta.url));
const MEMBER = fileURLToPath(new URL('./fixtures/stop/member.js', import.meta.url));
const HOLDS_GUARD = pathToFileURL(fixture('holds-guard.js')).href;
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const ps = async (pid) => (await promisify(execFile)('ps', ['-ww', '-o', 'command=', '-p', String(pid)])).stdout.trim();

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

/** Whether the process `pid` holds the named pipe open for writing, from its table of open files. */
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
 * A new named pipe, and this test's end of it for writing only, which closes at the end of the test. An open for
 * writing waits for a reader: the open for both, closed at once, is that reader. Gives { pipe, fd, close }.
 */
async function ownPipe(t, folder, name) {
  const pipe = path.join(folder, name);
  await promisify(execFile)('mkfifo', [pipe]);
  const both = fs.openSync(pipe, 'r+');
  const fd = fs.openSync(pipe, fs.constants.O_WRONLY);
  fs.closeSync(both);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    fs.closeSync(fd);
  };
  atEnd(t, close);
  return { pipe, fd, close };
}

/** A fixture of run-helpers in the group of this test, killed at a stop and at the end; it also ends with this test. */
async function startFixture(t, name, args, env = {}) {
  const marks = await temporaryFolder(t);
  const lifetime = await ownPipe(t, marks, 'lifetime');
  // Its temporary folders go into the marks, which this test removes: a fixture that is killed removes none itself.
  const environment = { ...process.env, ...env, TMPDIR: marks, FIXTURE_MARKS: marks, FIXTURE_LIFETIME: lifetime.pipe };
  delete environment.NODE_TEST_CONTEXT; // a test file of its own, not one of this run
  delete environment.CODESPACES_FOR_ORCA_NOTES;
  const child = spawn(process.execPath, [fixture(name), ...args], { env: environment, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => (said += text));
  let exit = null;
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve((exit = { code, signal }))));
  const kill = () => {
    try {
      child.kill('SIGKILL');
    } catch {} // it is gone
  };
  const disarm = onStop(kill);
  atEnd(t, () => {
    disarm();
    kill();
  });
  const marked = (mark) => path.join(marks, `${mark}.json`);
  const read = (mark) => JSON.parse(fs.readFileSync(marked(mark), 'utf8'));
  /** Waits for a mark of the fixture; fails when the fixture ends first. */
  const waitFor = async (mark) => {
    await until(() => fs.existsSync(marked(mark)) || exit !== null, `the mark ${mark} of ${name}, or its end`);
    assert.ok(fs.existsSync(marked(mark)), `${name} marked ${mark} before it ended (${JSON.stringify(exit)}):\n${said}`);
    return read(mark);
  };
  return { child, marks, marked, read, waitFor, closed, kill };
}

/** Kills the group `group` at a stop of the run and at the end of the test, whatever the helper under test does. */
function endsAnyway(t, group) {
  const end = () => {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {} // it is gone
  };
  const disarm = onStop(end);
  atEnd(t, () => {
    disarm();
    end();
  });
}

/** Whether the member of a run still lives: a living one answers SIGUSR2 into <name>.alive, a dead one is soon gone. */
async function memberLives(marks, name) {
  const member = JSON.parse(fs.readFileSync(path.join(marks, `${name}.json`), 'utf8')).pid;
  const answer = path.join(marks, `${name}.alive`);
  askMember(member); // one that is gone, also just now, cannot answer
  await until(() => fs.existsSync(answer) || !isThere(member), `the member ${member} to answer, or to be gone`);
  return fs.existsSync(answer);
}

test('start() of runs.js: once the owner of a run is killed, which leaves it no stop work, its guard kills the group of the run', async (t) => {
  const it = await startFixture(t, 'owner.js', [`exec ${quoted(process.execPath)} ${quoted(MEMBER)} "$FIXTURE_MARKS" member`]);
  const { run } = await it.waitFor('owner');
  endsAnyway(t, run);
  await it.waitFor('member');
  const guard = it.read(`guard-${run}`).pid;
  assert.ok(isThere(guard), `the guard ${guard} of the run is there while its owner lives`);
  it.kill();
  await noted(it.closed, 'the end of the owner');
  await until(() => !isThere(guard), `the guard ${guard} to end, once the owner of the run is gone`);
  assert.equal(await memberLives(it.marks, 'member'), false, 'the member of the run is dead once the guard has ended');
  await groupEnds(run, `the group ${run} of the run to be gone`);
});

test('start() of runs.js: the command of a run does not begin before its guard is armed', async (t) => {
  const hold = await ownPipe(t, await temporaryFolder(t), 'guard-hold');
  const shell = 'test -f "$FIXTURE_MARKS/guard-$$.json" && armed=true || armed=false; '
    + 'printf \'{"pid":%s,"guardArmed":%s}\' $$ $armed > "$FIXTURE_MARKS/ran.json.part" && mv "$FIXTURE_MARKS/ran.json.part" "$FIXTURE_MARKS/ran.json"; '
    + `exec ${quoted(process.execPath)} ${quoted(MEMBER)} "$FIXTURE_MARKS" member`;
  const it = await startFixture(t, 'owner.js', [shell], { NODE_OPTIONS: `--import=${HOLDS_GUARD}`, FIXTURE_GUARD_HOLD: hold.pipe });
  // The guard waits at its very start, before it is armed, until this test lets it go.
  const { group } = await it.waitFor('guard-held');
  endsAnyway(t, group);
  const command = await ps(group);
  const ran = fs.existsSync(it.marked('ran'));
  assert.ok(!ran && command !== `/bin/sh -c ${shell}`, `the command has not begun while the guard is not armed: ${ran ? 'it marked ran' : command}`);
  fs.writeSync(hold.fd, 'g');
  const seen = await it.waitFor('ran');
  assert.deepEqual(seen, { pid: group, guardArmed: true }, 'the command began once the guard was armed, in the group of the run');
  await it.waitFor('owner');
});

test('hold.js with holdsRelease of hold-stop.js: the hold holds while the releaser holds the pipe, and release() ends it', async (t) => {
  const marks = await temporaryFolder(t);
  const pipe = path.join(marks, 'stop-hold');
  await promisify(execFile)('mkfifo', [pipe]);
  const { release } = holdsRelease(t, pipe, atEnd);
  const hold = spawn(process.execPath, [HOLD, pipe], { env: { ...process.env, FIXTURE_MARKS: marks }, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  hold.stderr.setEncoding('utf8').on('data', (text) => (said += text));
  let exit = null;
  const closed = new Promise((resolve) => hold.once('close', (code, signal) => resolve((exit = { code, signal }))));
  atEnd(t, () => hold.kill('SIGKILL'));
  const marked = (name) => path.join(marks, `${name}.json`);
  await until(() => fs.existsSync(marked('stop-holding')) || exit !== null, 'the hold to hold, or to end');
  assert.ok(fs.existsSync(marked('stop-holding')), `the hold holds (${JSON.stringify(exit)}): ${said}`);
  hold.kill('SIGUSR2'); // it looks: no byte, and a writer is there
  await until(() => fs.existsSync(marked('stop-still-held')) || exit !== null, 'the hold to say that it still holds, or to end');
  assert.ok(fs.existsSync(marked('stop-still-held')), `the hold still holds while the releaser holds the pipe and lets nothing go (${JSON.stringify(exit)}): ${said}`);
  release();
  await noted(closed, 'the end of the hold, once it was let go');
  assert.deepEqual(exit, { code: 0, signal: null }, `the hold ends by itself once it is let go: ${said}`);
});

test('hold.js with holdsRelease of hold-stop.js: the hold ends once its releaser is killed, which leaves it no stop work', async (t) => {
  const folder = await temporaryFolder(t);
  const pipe = path.join(folder, 'stop-hold');
  await promisify(execFile)('mkfifo', [pipe]);
  const releaser = await startFixture(t, 'releaser.js', [pipe]);
  await releaser.waitFor('releaser');
  const marks = releaser.marks;
  const hold = spawn(process.execPath, [HOLD, pipe], { env: { ...process.env, FIXTURE_MARKS: marks }, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  hold.stderr.setEncoding('utf8').on('data', (text) => (said += text));
  let exit = null;
  const closed = new Promise((resolve) => hold.once('close', (code, signal) => resolve((exit = { code, signal }))));
  atEnd(t, () => hold.kill('SIGKILL'));
  const marked = (name) => path.join(marks, `${name}.json`);
  await until(() => fs.existsSync(marked('stop-holding')) || exit !== null, 'the hold to hold, or to end');
  assert.ok(fs.existsSync(marked('stop-holding')), `the hold holds (${JSON.stringify(exit)}): ${said}`);
  // The releaser's is then the only end for writing, so that its end ends the hold, which looks at the pipe again and
  // again without waiting. Whether the hold holds an end for writing itself is read from its open files, so that this
  // check is no look of the hold.
  assert.equal(await writesInto(hold.pid, pipe), false, 'the hold holds no end of the pipe for writing itself');
  releaser.kill();
  await noted(releaser.closed, 'the end of the releaser');
  await noted(closed, 'the end of the hold, once its releaser is gone');
  assert.deepEqual(exit, { code: 0, signal: null }, `the hold ends by itself once its releaser is gone: ${said}`);
});
