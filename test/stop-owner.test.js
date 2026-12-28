// Tests, by another author, of three helpers that end what a test started once that test is gone (issue 12):
// - fixtures/stop/owner.js: endsWithItsOwner() and ownerLives(), driven by FIXTURE_OWNER and FIXTURE_MARKS;
// - fixtures/stop/member.js: node member.js <marks> <name> [<owner pid>];
// - fixtures/template/own-stays.js: a run whose own commands stay, with the pipes FIXTURE_LIFETIME and
//   FIXTURE_HOLD_STOP, whose write ends only the test holds.
// Each process here runs in a process group of its own through fixtures/run/runs.js `start()`: its group is killed
// at a stop of this process, at the end of the test, and by its guard once this process is gone without any stop
// work. An owner here is a child of this test that stays until its input ends, so it ends with this test too. A
// wait ends on an event: a mark, an answer, an end, never after a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { noted, runToEnd } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';
import { readFifo, start } from './fixtures/run/runs.js';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const MEMBER = here('./fixtures/stop/member.js');
const OWNED = here('./fixtures/stop-owner/owned.js');
const OWN_STAYS = here('./fixtures/template/own-stays.js');
const STAYS = here('./fixtures/children/stays.js');
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const node = (...args) => `exec ${[process.execPath, ...args].map(quoted).join(' ')}`;

/** Whether the process is gone: not there, or left only as a zombie that macOS does not let us signal. */
function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EPERM') return true;
    throw error;
  }
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // gone, or only a zombie
  }
}

/** An owner: a child of this test that stays until its input ends, which also comes when this test is killed. */
function startOwner(t) {
  const child = spawn(process.execPath, [STAYS], { stdio: ['pipe', 'ignore', 'ignore'] });
  const ended = once(child, 'exit');
  atEnd(t, () => child.stdin.destroy());
  return {
    pid: child.pid,
    /** Ends it, and waits until it is gone and reaped. */
    async end() {
      child.stdin.end();
      await noted(ended, `the owner ${child.pid} to end`);
    },
  };
}

async function namedPipe(t, name) {
  const pipe = path.join(await temporaryFolder(t), name);
  const made = await runToEnd('mkfifo', [pipe]);
  assert.equal(made.status, 0, made.stderr);
  return pipe;
}

/** This test's end of a named pipe for writing, closed at the end of the test at the latest; read and write, so the open waits for nobody. */
function writerOf(t, pipe) {
  const fd = fs.openSync(pipe, 'r+');
  let open = true;
  const close = () => {
    if (open) fs.closeSync(fd);
    open = false;
  };
  atEnd(t, close);
  return { write: () => fs.writeSync(fd, 'g'), close };
}

const readJson = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
const aliveLines = (marks, name) => {
  const file = path.join(marks, `${name}.alive`);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line !== '') : [];
};

/** Starts member.js as a process group of its own: its pid is that of the group. */
async function startMember(t, marks, name, owner = null) {
  const run = await start(t, { shell: node(MEMBER, marks, name, ...(owner === null ? [] : [owner])), marks });
  return run;
}

/** Sends SIGUSR2 to the member, and waits for its answer, or its end. Gives whether it answered. */
async function answers(member, marks, name) {
  const before = aliveLines(marks, name).length;
  signal(member.run.pid, 'SIGUSR2');
  await until(() => aliveLines(marks, name).length > before || member.exited() !== null, `member.js ${name} to answer, or to end`);
  return aliveLines(marks, name).length > before;
}

// member.js

test('member.js marks <name>.json with its pid, its parent and its owner, and a second one of that name leaves it as it is', async (t) => {
  const marks = await temporaryFolder(t);
  const file = path.join(marks, 'm.json');
  const owner = startOwner(t);
  const first = await startMember(t, marks, 'm', owner.pid);
  await until(() => fs.existsSync(file) || first.exited() !== null, 'the first member.js to mark m.json, or to end');
  assert.deepEqual(readJson(file), { pid: first.run.pid, ppid: process.pid, owner: owner.pid }, 'the mark of the first one');

  // The second one has an owner of its own: once it ended because that owner is gone, it has run all it runs first.
  const secondOwner = startOwner(t);
  const second = await startMember(t, marks, 'm', secondOwner.pid);
  await secondOwner.end();
  await until(() => second.exited() !== null, 'the second member.js to end, once its owner is gone');
  assert.deepEqual(second.exited(), { code: 0, signal: null }, 'the second one ended by itself');
  assert.deepEqual(readJson(file), { pid: first.run.pid, ppid: process.pid, owner: owner.pid }, 'the mark is still that of the first one');
  assert.deepEqual(fs.readdirSync(marks).filter((name) => name.startsWith('m.json.')), [], 'no part of a mark is left');
});

test('member.js answers SIGUSR2 with alive <pid> while its owner lives; once the owner is gone it answers nothing and ends', async (t) => {
  const marks = await temporaryFolder(t);
  const owner = startOwner(t);
  const member = await startMember(t, marks, 'm', owner.pid);
  // The answer is armed before the mark is written.
  await until(() => fs.existsSync(path.join(marks, 'm.json')) || member.exited() !== null, 'member.js to mark m.json, or to end');
  assert.equal(await answers(member, marks, 'm'), true, 'it answered while its owner lived');
  assert.deepEqual(aliveLines(marks, 'm'), [`alive ${member.run.pid}`]);

  await owner.end();
  assert.equal(await answers(member, marks, 'm'), false, 'it did not answer once its owner was gone');
  await until(() => member.exited() !== null, 'member.js to end');
  assert.deepEqual(member.exited(), { code: 0, signal: null }, 'it ended by itself, not by a signal');
  assert.deepEqual(aliveLines(marks, 'm'), [`alive ${member.run.pid}`], 'one answer, from while its owner lived');
});

// pid 1 is never a process of this test: as another user's it is there all the same (EPERM).
for (const [what, owner] of [['no owner', null], ["another user's process as its owner", 1]]) {
  test(`member.js with ${what} stays, and answers SIGUSR2`, async (t) => {
    const marks = await temporaryFolder(t);
    const member = await startMember(t, marks, 'm', owner);
    await until(() => fs.existsSync(path.join(marks, 'm.json')) || member.exited() !== null, 'member.js to mark m.json, or to end');
    assert.deepEqual(readJson(path.join(marks, 'm.json')), { pid: member.run.pid, ppid: process.pid, owner });
    assert.equal(await answers(member, marks, 'm'), true, 'it answered');
    assert.equal(await answers(member, marks, 'm'), true, 'it answered a second time');
    assert.equal(member.exited(), null, 'it is still there');
  });
}

// owner.js, through owned.js

/** Starts owned.js with `env`; its member answers into a named pipe. Gives the run, the pipe as read, and the marks. */
async function startOwned(t, env, { shellBefore = '', stays = true } = {}) {
  const marks = await temporaryFolder(t);
  const fifo = await namedPipe(t, 'member.fifo');
  const member = readFifo(t, fifo);
  const run = await start(t, { shell: `${shellBefore}${node(OWNED, marks)}`, marks, env: { FIXTURE_FIFO: fifo, ...env } });
  await until(() => fs.existsSync(path.join(marks, 'owned.json')) || run.exited() !== null, 'owned.js to mark owned.json, or to end');
  const owned = readJson(path.join(marks, 'owned.json'));
  assert.ok(owned, `owned.js marked owned.json\n${JSON.stringify(run.exited())}`);
  // A run that is stopped at once (stays: false) may stop its member before that one said anything.
  if (stays) {
    await until(() => member.text.includes('ready\n') || member.ended || run.exited() !== null, 'the member of owned.js to be ready, or the end of owned.js');
    assert.ok(member.text.includes('ready\n'), `the member of owned.js was ready, and owned.js still stood (${JSON.stringify(run.exited())})`);
  }
  const ping = path.join(marks, 'owner.ping');
  const pong = path.join(marks, 'owner.pong');
  /** Writes owner.ping, and waits for owner.pong or for the end of the run. Gives whether it was answered. */
  const asks = async () => {
    fs.writeFileSync(ping, '');
    await until(() => fs.existsSync(pong) || run.exited() !== null, 'owner.pong, or the end of owned.js');
    return fs.existsSync(pong);
  };
  /** Asks the member to answer, and waits for the answer or the end of its pipe. Gives whether it answered. */
  const memberAnswers = async () => {
    signal(-run.run.pid, 'SIGUSR2');
    await until(() => member.text.includes('alive\n') || member.ended, 'the member of owned.js to answer, or its pipe to end');
    return member.text.includes('alive\n');
  };
  return { run, marks, owned, ping, pong, asks, memberAnswers };
}

test('endsWithItsOwner: while the owner lives, owner.ping is taken and answered with owner.pong, and the run stays', async (t) => {
  const owner = startOwner(t);
  const it = await startOwned(t, { FIXTURE_OWNER: String(owner.pid) });
  assert.deepEqual({ lives: it.owned.lives, threw: it.owned.threw }, { lives: true, threw: null }, 'ownerLives() is true while the owner lives');
  assert.equal(await it.asks(), true, 'the ping was answered');
  assert.equal(fs.existsSync(it.ping), false, 'the ping was taken');
  assert.equal(it.run.exited(), null, 'the run still stands');
  fs.rmSync(it.pong);
  assert.equal(await it.asks(), true, 'a second ping was answered too');
  assert.equal(await it.memberAnswers(), true, 'its member is there');
});

test('endsWithItsOwner: once the owner is gone, a ping is not answered, and SIGTERM stops the whole process group of the run', async (t) => {
  const owner = startOwner(t);
  const it = await startOwned(t, { FIXTURE_OWNER: String(owner.pid) });
  await owner.end();
  assert.equal(await it.asks(), false, 'no pong once the owner was gone');
  assert.deepEqual(it.run.exited(), { code: null, signal: 'SIGTERM' }, 'owned.js was ended by SIGTERM');
  // The SIGTERM to the group was sent before owned.js ended: a member that got it dies before it can answer.
  assert.equal(await it.memberAnswers(), false, 'its member, in the same group, got the SIGTERM too and did not answer');
});

test('ownerLives: false once the owner is gone; endsWithItsOwner then stops the run with SIGTERM', async (t) => {
  const owner = startOwner(t);
  await owner.end();
  const it = await startOwned(t, { FIXTURE_OWNER: String(owner.pid) }, { stays: false });
  assert.deepEqual({ lives: it.owned.lives, threw: it.owned.threw }, { lives: false, threw: null }, 'ownerLives() is false for an owner that is gone');
  await until(() => it.run.exited() !== null, 'owned.js to be stopped');
  assert.deepEqual(it.run.exited(), { code: null, signal: 'SIGTERM' }, 'owned.js was ended by SIGTERM');
});

test("ownerLives: true for an owner that is another user's process, and endsWithItsOwner answers its pings", async (t) => {
  const it = await startOwned(t, { FIXTURE_OWNER: '1' });
  assert.deepEqual({ lives: it.owned.lives, threw: it.owned.threw }, { lives: true, threw: null }, "ownerLives() is true for another user's process");
  assert.equal(await it.asks(), true, 'the ping was answered');
  assert.equal(it.run.exited(), null, 'the run still stands');
});

test('without FIXTURE_OWNER, ownerLives() is true and endsWithItsOwner does nothing: it does not even read FIXTURE_MARKS', async (t) => {
  const it = await startOwned(t, {}, { shellBefore: 'unset FIXTURE_OWNER FIXTURE_MARKS; ' });
  assert.deepEqual({ lives: it.owned.lives, threw: it.owned.threw }, { lives: true, threw: null }, 'ownerLives() is true, and the call threw nothing');
  assert.equal(it.run.exited(), null, 'the run still stands');
  assert.equal(await it.memberAnswers(), true, 'its member is there');
});

// own-stays.js

/** Starts `node test/run.js own-stays.js` with its pipes, and waits until it and its own commands are there. */
async function startOwnStays(t) {
  const lifetimePipe = await namedPipe(t, 'lifetime');
  const holdPipe = await namedPipe(t, 'stop-hold');
  const lifetime = writerOf(t, lifetimePipe);
  const hold = writerOf(t, holdPipe);
  const run = await start(t, { args: [OWN_STAYS], env: { FIXTURE_LIFETIME: lifetimePipe, FIXTURE_HOLD_STOP: holdPipe } });
  const marks = await run.marked('fixture', 'own');
  const own = marks.own.pid;
  /** Whether the member of start.sh own still lives: a living one answers SIGUSR2, a dead one is gone. */
  const ownLives = async () => {
    const before = aliveLines(run.marks, 'own').length;
    signal(own, 'SIGUSR2');
    await until(() => aliveLines(run.marks, 'own').length > before || isGone(own), `the member ${own} of start.sh own to answer, or to be gone`);
    return aliveLines(run.marks, 'own').length > before;
  };
  const how = () => run.markOf('released')?.how ?? null;
  return { run, lifetime, hold, fixture: marks.fixture.pid, own, ownLives, how };
}

test('own-stays.js: once the only writer of its lifetime pipe is gone, it stops itself with its stop work; let go, that work ends start.sh own, and the run ends', async (t) => {
  const it = await startOwnStays(t);
  assert.equal(await it.ownLives(), true, 'the member of start.sh own is there at first');
  it.lifetime.close(); // as when this test is gone
  await until(() => it.run.markOf('held') !== null || isGone(it.fixture), 'the stop work of own-stays.js to begin, or own-stays.js to be gone');
  assert.ok(it.run.markOf('held'), 'own-stays.js stopped itself, and its stop work began');
  assert.equal(it.run.markOf('released'), null, 'its stop work waits to be let go');
  it.hold.write();
  await until(() => it.how() !== null || isGone(it.fixture), 'the stop work to go on, or own-stays.js to be gone');
  assert.equal(it.how(), 'let go', 'the stop work went on once it was let go');
  const ended = await it.run.end({ responsive: true });
  assert.equal(ended.signal, null, `the run ended by itself\n${ended.stdout}\n${ended.stderr}`);
  assert.equal(await it.ownLives(), false, 'the member of start.sh own did not answer: the stop work ended it');
});

test('own-stays.js: a stop of its run holds its stop work, and once the test that would let it go is gone, that work goes on and says so', async (t) => {
  const it = await startOwnStays(t);
  it.run.stop('SIGTERM'); // as the limit stops a run
  await until(() => it.run.markOf('held') !== null || isGone(it.fixture), 'the stop work of own-stays.js to begin, or own-stays.js to be gone');
  assert.ok(it.run.markOf('held'), 'the stop work began');
  assert.equal(it.run.markOf('released'), null, 'its stop work waits to be let go');
  it.hold.close(); // as when this test is gone
  await until(() => it.how() !== null || isGone(it.fixture), 'the stop work to go on, or own-stays.js to be gone');
  assert.equal(it.how(), 'its test is gone', 'the stop work went on, and said that its test was gone');
  await it.run.end({ responsive: true });
  assert.equal(await it.ownLives(), false, 'the member of start.sh own did not answer: the stop work ended it');
});

// ends-at-eof.js (fixtures/stop): node ends-at-eof.js <pid>, detached, its input a pipe that only the test holds. When
// that input ends with no "done", it kills <pid> (SIGKILL) and ends; with the line "done" it ends and kills nothing,
// also when the input ends after it. The target here is a child of this test that stays until its own input ends: once
// the keeper has ended, any kill of it was sent, so the target's end tells which came. A target that lives ends with
// code 0 once its input ends; one that was killed ends by SIGKILL.
const ENDS_AT_EOF = here('./fixtures/stop/ends-at-eof.js');
for (const [what, input, expected] of [
  ['the line "done" and then the end of its input leave', 'done\n', { code: 0, signal: null }],
  ['the end of its input with no "done" kills', '', { code: null, signal: 'SIGKILL' }],
]) {
  test(`ends-at-eof.js: ${what} its process`, async (t) => {
    const target = spawn(process.execPath, [STAYS], { stdio: ['pipe', 'ignore', 'ignore'] });
    const targetEnded = new Promise((resolve) => target.once('exit', (code, signal) => resolve({ code, signal })));
    const keeper = spawn(process.execPath, [ENDS_AT_EOF, String(target.pid)], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    const keeperEnded = new Promise((resolve) => keeper.once('exit', (code, signal) => resolve({ code, signal })));
    keeper.stdin.on('error', () => {});
    // Last first: the keeper's input ends while the target is still ours, then the target's.
    atEnd(t, () => target.stdin.destroy());
    atEnd(t, () => keeper.stdin.destroy());
    keeper.stdin.end(input);
    assert.deepEqual(await noted(keeperEnded, 'ends-at-eof.js to end'), { code: 0, signal: null }, 'the keeper ended by itself');
    target.stdin.end();
    assert.deepEqual(await noted(targetEnded, 'the target of ends-at-eof.js to end'), expected, 'how the target ended');
  });
}
