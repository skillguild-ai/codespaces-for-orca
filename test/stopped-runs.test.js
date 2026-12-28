// What a stopped run leaves, for two parts of the harness. Each run is `node test/run.js <fixture>` in a process
// group of its own, stopped with kill(-pid) as the limit around a run stops it. A stop is sent once the
// fixture has marked that it is there, never after a time.
// - check-place.js `look()`, access-place.js `raw()` and sign-ins-place.js `raw()` start their script as a
//   detached process group, and end that group also when the test process is stopped (waiting.js
//   `endsWithTheRun`), though the script never closes. Each has its own call, so each is tested.
// - a call of gh, orca or ssh that stands held is noted until it is let go: a stop while it stands names it, and the
//   stop lets it go.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { endsWithTheRun, noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const RUN = fileURLToPath(new URL('./run.js', import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`./fixtures/stop/${name}`, import.meta.url));
const HANG_LINE = 'The run was stopped (SIGTERM) while a test still waited. That is a hang, not a failed check.';
const HELD = 'a call of gh held at "create" until the test lets it go';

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

/** Whether a process group still has a process, a zombie of another parent included. */
function isGroupThere(pgid) {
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
async function startRun(t, name, env) {
  const tmp = await temporaryFolder(t);
  const marks = await temporaryFolder(t);
  // FIXTURE_OWNER: the fixture stops its own run once this test process is gone (fixtures/stop/owner.js).
  const environment = { ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, FIXTURE_OWNER: String(process.pid), ...env };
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
function askMember(pid) {
  try {
    process.kill(pid, 'SIGUSR2');
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // it has ended
  }
}

/** The process group of a process, as ps tells it. */
async function groupOf(pid) {
  const { stdout } = await promisify(execFile)('ps', ['-o', 'pgid=', '-p', String(pid)]);
  return Number(stdout.trim());
}

/** The command of a process, as ps tells it. */
async function commandOf(pid) {
  const { stdout } = await promisify(execFile)('ps', ['-o', 'command=', '-p', String(pid)]);
  return stdout.trim();
}

/** The lines on stderr after the last hang line, or null when there is none. */
function afterHangLine(stderr) {
  const lines = stderr.split('\n').filter((line) => line !== '');
  const at = lines.lastIndexOf(HANG_LINE);
  return at === -1 ? null : lines.slice(at + 1);
}

for (const [which, script] of [['check', 'core/check.sh'], ['access', 'core/access.sh'], ['sign-ins', 'core/sign-ins.sh']]) {
  test(`${which}: a run stopped while ${script} never ends leaves no living member of the script's process group`, async (t) => {
    const run = await startRun(t, 'script-stays.js', { FIXTURE_HELPER: which });
    const member = await run.marked(which);
    const group = await groupOf(member.pid);
    // When this test fails, or this run is stopped, nothing of that group outlives it.
    const endGroup = endsWithTheRun(t, group, atEnd);
    // The helper starts the script as `bash -s`, detached, so the script leads the group; the member may be a child of a subshell of it.
    const leader = await commandOf(group);
    assert.match(leader, /^(\/bin\/)?bash -s\b/, `the program that stays is in the group that ${script} leads, not in that of ${leader}`);

    run.stop();
    const ended = await run.end();
    assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
    assert.ok(afterHangLine(ended.stderr)?.includes(`still waiting for: the end of ${script}`), `the stop names the wait for the script\n${run.shown()}`);

    // A living member answers SIGUSR2. One that the stop killed cannot, and is soon gone.
    const answer = path.join(run.marks, `${which}.alive`);
    askMember(member.pid);
    await until(() => fs.existsSync(answer) || !isThere(member.pid), `the member ${member.pid} of the group to answer, or to be gone`);
    const alive = fs.existsSync(answer);
    endGroup();
    assert.ok(!alive, `the group of ${script} still has a living member after the stop: ${alive ? fs.readFileSync(answer, 'utf8').trim() : ''}`);
  });
}

test('a run stopped while a call of gh stands held names that call after the hang line', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'held' });
  const { github } = await run.marked('held');
  const at = (name) => path.join(github, name);
  const pid = Number(fs.readFileSync(at('pid-create'), 'utf8'));
  // The core starts gh detached, so the stand-in leads a group of its own: when this test fails, or this run is
  // stopped, it does not outlive it.
  const endStandIn = endsWithTheRun(t, pid, atEnd);
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.deepEqual(afterHangLine(ended.stderr), [`still waiting for: ${HELD}`], `after the hang line, the held call and nothing else\n${run.shown()}`);

  // The stand-in runs apart from the run's process group. One that still stands held answers the ping;
  // one that the stop let go never does, and ends.
  fs.writeFileSync(at('ping-create'), '');
  await until(() => fs.existsSync(at('pong-create')) || !isThere(pid), `the held gh stand-in ${pid} to answer, or to end`);
  const answered = fs.existsSync(at('pong-create'));
  endStandIn();
  assert.ok(!answered, `the gh stand-in ${pid} still stands held at "create" after the stop`);
});

// The stand-in itself tells that it stands held: also when the test looks at its marks only, and not through
// world.reached, and for orca with the command that it stands at. The stop comes as soon as the call stands,
// long before the notice after a minute, so the line can only come from the stop.
for (const [how, line] of [
  ['direct', HELD],
  ['orca', 'a call of orca held at "bot list" until the test lets it go'],
  ['ssh', 'a call of ssh held at "look" until the test lets it go'],
]) {
  test(`a run stopped while a call stands held, seen only through the stand-in's mark (${how}), names that call after the hang line`, async (t) => {
    const run = await startRun(t, 'held.js', { FIXTURE_HOLD: how });
    const { held } = await run.marked(how);
    // Each held call leads a group of its own, apart from the run's: when this test fails, or this run is stopped,
    // it does not outlive it.
    const ends = held.map((pid) => endsWithTheRun(t, pid, atEnd));
    run.stop();
    const ended = await run.end();
    for (const end of ends) end();
    assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
    assert.deepEqual(afterHangLine(ended.stderr), [`still waiting for: ${line}`], `after the hang line, the held call and nothing else\n${run.shown()}`);
  });
}

// A stop lets the held stand-in go, and it ends, perhaps before run.js reads the notes. Here the fixture lets it
// go as a stop does, and waits until its pid is gone, before the stop of the run.
test('a call that a stop let go keeps its note: it is named at the stop, though its process is gone by then', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'kept' });
  const { pid, left } = await run.marked('kept');
  assert.deepEqual(left, [`kept-${pid}.json`], `the note that the gh stand-in ${pid} left, let go as by a stop`);
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.deepEqual(afterHangLine(ended.stderr)?.sort(), [`still waiting for: ${HELD}`, 'still waiting for: the second wait of held.js'].sort(),
    `after the hang line, the call that the stop let go and the second wait\n${run.shown()}`);
});

test('a call of gh that the real test server makes, held at the stop, is named after the hang line', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'server' });
  const { held } = await run.marked('server');
  const ends = held.map((pid) => endsWithTheRun(t, pid, atEnd));
  run.stop();
  const ended = await run.end();
  for (const end of ends) end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  // The server's call for codespace_yes is waited for too; the held call of gh behind it has to be named.
  assert.ok(afterHangLine(ended.stderr)?.includes(`still waiting for: ${HELD}`), `after the hang line, the held call of gh\n${run.shown()}`);
});

test('a held call that was killed, its pid gone and its caller settled, is not named at a later stop; the wait then is', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'killed' });
  await run.marked('killed');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.deepEqual(afterHangLine(ended.stderr), ['still waiting for: the second wait of held.js'], `after the hang line, the second wait alone\n${run.shown()}`);
});

test('a held call that was killed and is left a zombie, as its parent does not reap it, is not named at the stop; the wait then is', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'zombie' });
  const { pid } = await run.marked('zombie');
  run.stop();
  const ended = await run.end({ blocked: true }); // the fixture never ends: it keeps the zombie
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.deepEqual(afterHangLine(ended.stderr), ['still waiting for: the second wait of held.js'], `after the hang line, the second wait alone, not the zombie ${pid}\n${run.shown()}`);
});

test('once the held call is let go, a stop no longer names it', async (t) => {
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'released' });
  await run.marked('released');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.deepEqual(afterHangLine(ended.stderr), ['still waiting for: the second wait of held.js'], `after the hang line, the second wait alone\n${run.shown()}`);
});

// ---- What stays once the process that owns it is gone, though nothing stops it
// A hard kill of a test process alone, by its pid and not its group, runs none of its stop work. What it holds,
// and what it started apart, has to end by itself then.

/** Ends `pid`, and the group that it may lead, at the end of this test and at a stop: a holder that outlives its owner. */
function endsAlone(t, pid) {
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
async function killAlone(pid, what) {
  process.kill(pid, 'SIGKILL');
  await until(() => !isThere(pid), `${what} ${pid} to be gone`);
}

/** Whether the holder still stands: it answers `ping` with `pong` while it stands, and only then. */
async function stillStands(holder, ping, pong, what) {
  fs.writeFileSync(ping, '');
  await until(() => fs.existsSync(pong) || !isThere(holder), `${what} ${holder} to answer, or to end`);
  return fs.existsSync(pong);
}

for (const [how, what] of [
  ['gh', 'the held call of gh'],
  ['orca', 'the held call of orca'],
  ['ssh', 'the held look over ssh'],
  ['watch', 'the watching child of child.js'],
  ['connection-watch', 'the watching child of connection-child.js'],
]) {
  test(`${how}: once the test process that owns it is killed alone, ${what} ends by itself, and answers no ping`, async (t) => {
    const run = await startRun(t, 'owned.js', { FIXTURE_OWNED: how });
    const { pid, holder, ping, pong } = await run.marked(how);
    const endHolder = endsAlone(t, holder);
    await killAlone(pid, 'the test process of owned.js');
    const stands = await stillStands(holder, ping, pong, what);
    endHolder();
    await run.end({ blocked: true });
    assert.ok(!stands, `${what} ${holder} still stands, though the test process ${pid} that owns it is gone`);
  });
}

const ENDS_AT_EOF = fixture('ends-at-eof.js');

for (const [kind, what] of [['watch', 'the watching child of child.js'], ['connection-watch', 'the watching child of connection-child.js']]) {
  // Its parent dies while it is stopped, before it began to watch: once it goes on, its parent is another one.
  test(`${kind}: stopped after "ready", with its go line waiting, and let go on once its parent is gone, ${what} answers no ping`, async (t) => {
    const run = await startRun(t, 'owned.js', { FIXTURE_OWNED: `${kind}+stopped` });
    const { pid, holder, ping, pong } = await run.marked(`${kind}+stopped`);
    const endHolder = endsAlone(t, holder);
    // A stopped process ends nothing by itself: this one kills it once this test process is gone, also killed hard.
    const keeper = spawn(process.execPath, [ENDS_AT_EOF, String(holder)], { stdio: ['pipe', 'ignore', 'ignore'] });
    atEnd(t, () => keeper.stdin.end());
    await killAlone(pid, 'the test process of owned.js');
    fs.writeFileSync(ping, '');
    process.kill(holder, 'SIGCONT');
    await until(() => fs.existsSync(pong) || !isThere(holder), `${what} ${holder} to answer, or to end`);
    const stands = fs.existsSync(pong);
    endHolder();
    await run.end({ blocked: true });
    assert.ok(!stands, `${what} ${holder} answered, though the test process ${pid}, its parent, was gone before it went on`);
  });

  // Its parent dies while it stands at the pause, just after it looked at its parent; then comes the ping, and then
  // it goes on.
  test(`${kind}: paused just after it looked at its parent, which then dies, ${what} answers no ping that came after`, async (t) => {
    const folder = await temporaryFolder(t);
    const pause = path.join(folder, 'pause');
    await promisify(execFile)('mkfifo', [pause]);
    // The only writer, before the watch opens its end: the read there ends at a byte, or at EOF once this process is gone.
    const writer = fs.openSync(pause, 'r+');
    atEnd(t, () => fs.closeSync(writer));
    const run = await startRun(t, 'owned.js', { FIXTURE_OWNED: `${kind}+paused`, FIXTURE_WATCH_PAUSE: pause });
    const { pid, holder, ping, pong } = await run.marked(`${kind}+paused`);
    const endHolder = endsAlone(t, holder);
    await killAlone(pid, 'the test process of owned.js');
    fs.writeFileSync(ping, '');
    fs.writeSync(writer, 'x');
    await until(() => fs.existsSync(pong) || !isThere(holder), `${what} ${holder} to answer, or to end`);
    const stands = fs.existsSync(pong);
    endHolder();
    await run.end({ blocked: true });
    assert.ok(!stands, `${what} ${holder} answered a ping that came after its parent ${pid} was gone`);
  });
}

test('check: once the test process that runs core/check.sh is killed alone, the member of the script\'s group ends by itself, and answers no SIGUSR2', async (t) => {
  const run = await startRun(t, 'script-stays.js', { FIXTURE_HELPER: 'check' });
  const member = await run.marked('check');
  const group = await groupOf(member.pid);
  const endGroup = endsWithTheRun(t, group, atEnd);
  // The script leads its group, and the test process of script-stays.js started it.
  const owner = Number((await promisify(execFile)('ps', ['-o', 'ppid=', '-p', String(group)])).stdout.trim());
  await killAlone(owner, 'the test process of script-stays.js');
  const answer = path.join(run.marks, 'check.alive');
  askMember(member.pid);
  await until(() => fs.existsSync(answer) || !isThere(member.pid), `the member ${member.pid} to answer, or to be gone`);
  const alive = fs.existsSync(answer);
  endGroup();
  await run.end({ blocked: true });
  assert.ok(!alive, `the member ${member.pid} of the group of core/check.sh still lives, though its owner ${owner} is gone: ${alive ? fs.readFileSync(answer, 'utf8').trim() : ''}`);
});

const STAYS = fileURLToPath(new URL('./fixtures/children/stays.js', import.meta.url));

/**
 * A stand-in for the test process that owns a run (FIXTURE_OWNER), which the test can kill. It stays until its
 * input ends, and only this test process holds that input: so it ends also when this process is gone, killed hard.
 */
function startOwner(t) {
  const owner = spawn(process.execPath, [STAYS], { stdio: ['pipe', 'ignore', 'ignore'] });
  owner.stdin.on('error', () => {}); // it may be gone already
  atEnd(t, () => owner.stdin.end());
  endsAlone(t, owner.pid);
  return owner.pid;
}

test('a run whose owner is gone, though nobody stopped it, stops itself: its held call of gh is let go, and it ends as a stopped one', async (t) => {
  const owner = startOwner(t);
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'direct', FIXTURE_OWNER: String(owner) });
  const { held: [holder], github } = await run.marked('direct');
  const endHolder = endsAlone(t, holder);
  assert.ok(await run.stands(), `held.js answers while its owner ${owner} lives\n${run.shown()}`);
  await killAlone(owner, 'the owner of the run');
  assert.ok(!(await run.stands()), `held.js still stands, though the owner ${owner} of its run is gone`);
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  // The stop work of the run let the held call go.
  const stands = await stillStands(holder, path.join(github, 'ping-create'), path.join(github, 'pong-create'), 'the held call of gh');
  endHolder();
  assert.ok(!stands, `the held call of gh ${holder} still stands, though the owner ${owner} of the run is gone`);
});

test('a run whose owner is gone, though nobody stopped it, stops itself: no member of the group of core/check.sh lives on', async (t) => {
  const owner = startOwner(t);
  const run = await startRun(t, 'script-stays.js', { FIXTURE_HELPER: 'check', FIXTURE_OWNER: String(owner) });
  const member = await run.marked('check');
  const endGroup = endsWithTheRun(t, await groupOf(member.pid), atEnd);
  assert.ok(await run.stands(), `script-stays.js answers while its owner ${owner} lives\n${run.shown()}`);
  await killAlone(owner, 'the owner of the run');
  assert.ok(!(await run.stands()), `script-stays.js still stands, though the owner ${owner} of its run is gone`);
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  // The stop work of the run ended the script's group.
  const answer = path.join(run.marks, 'check.alive');
  askMember(member.pid);
  await until(() => fs.existsSync(answer) || !isThere(member.pid), `the member ${member.pid} to answer, or to be gone`);
  const alive = fs.existsSync(answer);
  endGroup();
  assert.ok(!alive, `the member ${member.pid} of the group of core/check.sh still lives, though the owner ${owner} of the run is gone`);
});

test('a run whose test process is blocked for good ends once its owner is gone', async (t) => {
  const owner = startOwner(t);
  const run = await startRun(t, 'held.js', { FIXTURE_HOLD: 'zombie', FIXTURE_OWNER: String(owner) });
  const { pid } = await run.marked('zombie');
  // The blocked test process answers this while it stands, and only then.
  const [ping, pong] = ['zombie.ping', 'zombie.pong'].map((name) => path.join(run.marks, name));
  assert.ok(await stillStands(pid, ping, pong, 'the blocked test process'), `the blocked test process ${pid} answers while its owner lives`);
  fs.rmSync(pong);
  await killAlone(owner, 'the owner of the run');
  const stands = await stillStands(pid, ping, pong, 'the blocked test process');
  assert.ok(!stands, `the blocked test process ${pid} still stands, though the owner ${owner} of the run is gone`);
  await run.end();
});
