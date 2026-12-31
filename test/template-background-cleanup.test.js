// Issue 64: detached background scripts launched by template/start.sh (`start.sh setup` + `own.sh`, `keeper.sh`
// normal and held in `holdSleeps('60')`, `desktop.sh` + `Xtigervnc`/`jwm`/`websockify`, and `sudo` Chrome updates)
// must leave zero surviving processes or child trees after:
//   1. a stopped test run (SIGTERM to the run's process group);
//   2. a hard kill (SIGKILL) of the test process itself, via a place guard (`guardsOf(place.root)`);
//   3. a normal test failure (`t.after` / `atEnd`) while background scripts are mid-wait.
// Seam: `node test/run.js test/fixtures/template/background-stays.js` in a process group of its own (stopped-run.js).
// Every check probes processes with explicit events (SIGUSR2 -> .alive, ping -> pong, or releasing waitsFor -> sentinel
// file vs process exit), never a fixed timer. Every outer test registers atEnd/onStop cleanup for all marked groups,
// PIDs, and guards so zero processes leak even when assertions fail.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { askMember, endsAlone, isGroupThere, isThere, killAlone, startRun } from './helpers/stopped-run.js';
import { guardsOf } from './helpers/template-place.js';
import { endsWithTheRun } from './helpers/waiting.js';
import { atEnd, until } from './helpers/world.js';

const FIXTURE = '../template/background-stays.js';

/** Registers atEnd and onStop cleanup for every marked group, PID, and guard so nothing can leak on failure. */
function cleanupAll(t, ready, guards = []) {
  const groups = new Set();
  const pids = new Set();
  for (const part of [ready.setup, ready.keeper, ready.desktop, ready.chrome]) {
    if (!part) continue;
    if (part.group) groups.add(part.group);
    for (const key of ['pid', 'ppid', 'memberPid', 'sleepPid', 'server', 'jwm', 'websockify']) {
      if (part[key]) pids.add(part[key]);
    }
  }
  if (ready.own) {
    if (ready.own.memberPid) pids.add(ready.own.memberPid);
    if (ready.own.shellPid) pids.add(ready.own.shellPid);
  }
  for (const guard of guards) pids.add(guard);
  for (const group of groups) endsWithTheRun(t, group, atEnd);
  for (const pid of pids) endsAlone(t, pid);
}

/** Starts the fixture in `mode`, waits for `ready`, and registers fail-safe cleanup for every marked process/group. */
async function startFixture(t, mode) {
  const run = await startRun(t, FIXTURE, { FIXTURE_MODE: mode });
  const ready = await run.marked('ready');
  const guards = await guardsOf(ready.root);
  cleanupAll(t, ready, guards);
  return { run, ready, guards };
}

/** Whether a SIGUSR2-responsive process (`member.js` or preloaded `Xtigervnc`) is still alive. */
async function memberLives(marks, name, pid) {
  const answer = path.join(marks, `${name}.alive`);
  askMember(pid);
  await until(() => fs.existsSync(answer) || !isThere(pid), `the process ${name} (${pid}) to answer SIGUSR2, or to be gone`);
  return fs.existsSync(answer);
}

/** Whether a shell waiting in `place.waitsFor('own-go')` is still alive: releasing the wait lets a living one mark. */
async function waitingOwnLives(marks, own) {
  const sentinel = path.join(marks, 'own-after-wait');
  if (isThere(own.shellPid)) {
    fs.mkdirSync(path.dirname(own.goFile), { recursive: true });
    fs.writeFileSync(own.goFile, '');
  }
  await until(
    () => fs.existsSync(sentinel) || !isThere(own.shellPid),
    `own.sh (${own.shellPid}) to continue past waitsFor, or to be gone`,
  );
  return fs.existsSync(sentinel);
}

/** Whether a looping script (`keeper.sh` or `desktop.sh`) is still alive: a living one answers `<name>.ping` with `<name>.pong`. */
async function loopScriptLives(marks, name, pid) {
  const ping = path.join(marks, `${name}.ping`);
  const pong = path.join(marks, `${name}.pong`);
  fs.writeFileSync(ping, '');
  await until(() => fs.existsSync(pong) || !isThere(pid), `${name}.sh (${pid}) to answer ping, or to be gone`);
  return fs.existsSync(pong);
}

/** Probes `start.sh setup` + `own.sh` (child + waiting shell) and returns names of any survivors. */
async function survivingSetupOwn(marks, setup, own) {
  const alive = [];
  if (await memberLives(marks, 'own', own.memberPid)) alive.push(`own child (${own.memberPid})`);
  if (await waitingOwnLives(marks, own)) alive.push(`own.sh waiting (${own.shellPid})`);
  if (alive.length === 0) {
    await until(() => !isGroupThere(setup.group), `start.sh setup group (${setup.group}) to be gone`);
  }
  return alive;
}

/** Probes `desktop.sh` and its three child programs (`Xtigervnc`, `jwm`, `websockify`) and returns names of any survivors. */
async function survivingDesktop(marks, desktop) {
  const alive = [];
  if (await memberLives(marks, 'server', desktop.server)) alive.push(`Xtigervnc (${desktop.server})`);
  if (await memberLives(marks, 'jwm', desktop.jwm)) alive.push(`jwm (${desktop.jwm})`);
  if (await memberLives(marks, 'websockify', desktop.websockify)) alive.push(`websockify (${desktop.websockify})`);
  if (await loopScriptLives(marks, 'desktop', desktop.pid)) alive.push(`desktop.sh (${desktop.pid})`);
  if (alive.length === 0) {
    await until(() => !isGroupThere(desktop.group), `desktop.sh group (${desktop.group}) to be gone`);
  }
  return alive;
}

/** Probes a held `keeper.sh` (in `holdSleeps('60')`) and returns names of any survivors. */
async function survivingHeldKeeper(marks, keeper) {
  const alive = [];
  if (await loopScriptLives(marks, 'keeper', keeper.pid)) alive.push(`keeper.sh (${keeper.pid})`);
  if (alive.length === 0) {
    await until(() => !isGroupThere(keeper.group), `keeper.sh group (${keeper.group}) to be gone`);
  }
  return alive;
}

/** Probes a normal `keeper.sh` (running `curl` -> `member.js`) and returns names of any survivors. */
async function survivingNormalKeeper(marks, keeper) {
  const alive = [];
  if (await memberLives(marks, 'keeper', keeper.memberPid)) alive.push(`keeper.sh child (${keeper.memberPid})`);
  if (alive.length === 0) {
    await until(() => !isGroupThere(keeper.group), `keeper.sh group (${keeper.group}) to be gone`);
  }
  return alive;
}

/** Probes a `sudo` Chrome update inside `start.sh setup` and returns names of any survivors. */
async function survivingChromeUpdate(marks, setup, chrome) {
  const alive = [];
  if (await memberLives(marks, 'chrome', chrome.pid)) alive.push(`sudo Chrome update (${chrome.pid})`);
  if (alive.length === 0) {
    await until(() => !isGroupThere(chrome.group), `sudo Chrome update group (${chrome.group}) to be gone`);
    await until(() => !isGroupThere(setup.group), `start.sh setup group (${setup.group}) to be gone`);
  }
  return alive;
}

// ---- Requirement 1: Stopped run (SIGTERM) leaves zero detached background processes or child trees

test('stopped run (SIGTERM): start.sh setup and own.sh (waiting and child) leave no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'own-stop');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  const alive = await survivingSetupOwn(run.marks, ready.setup, ready.own);
  assert.deepEqual(alive, [], `start.sh setup / own.sh processes survived SIGTERM stop: ${alive.join(', ')}`);
});

test('stopped run (SIGTERM): keeper.sh during normal operation leaves no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'keeper-normal-stop');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  const alive = await survivingNormalKeeper(run.marks, ready.keeper);
  assert.deepEqual(alive, [], `keeper.sh (normal operation) survived SIGTERM stop: ${alive.join(', ')}`);
});

test('stopped run (SIGTERM): keeper.sh held in holdSleeps(60) leaves no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'keeper-held-stop');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  const alive = await survivingHeldKeeper(run.marks, ready.keeper);
  assert.deepEqual(alive, [], `keeper.sh (held in holdSleeps('60')) survived SIGTERM stop: ${alive.join(', ')}`);
});

test('stopped run (SIGTERM): desktop.sh and its three programs (Xtigervnc, jwm, websockify) leave no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'desktop-stop');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  const alive = await survivingDesktop(run.marks, ready.desktop);
  assert.deepEqual(alive, [], `desktop.sh / desktop programs survived SIGTERM stop: ${alive.join(', ')}`);
});

test('stopped run (SIGTERM): sudo Chrome update inside start.sh setup leaves no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'chrome-stop');
  assert.notEqual(ready.chrome.group, ready.setup.group, 'sudo Chrome update runs in a process group separate from start.sh setup');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  const alive = await survivingChromeUpdate(run.marks, ready.setup, ready.chrome);
  assert.deepEqual(alive, [], `sudo Chrome update survived SIGTERM stop: ${alive.join(', ')}`);
});

// ---- Requirement 2: Hard kill (SIGKILL) of the test process itself leaves zero detached background processes or child trees

test('hard kill (SIGKILL): place guard ends start.sh setup + own.sh, held keeper.sh, and desktop.sh with its three programs', async (t) => {
  const { run, ready, guards } = await startFixture(t, 'all-desktop-kill');
  assert.ok(guards.length >= 1, `at least one guard watches the place ${ready.root}, got ${JSON.stringify(guards)}`);
  await killAlone(ready.pid, 'the test process of background-stays.js');
  await until(() => !guards.some(isThere), `the place guards ${guards} to finish after SIGKILL of ${ready.pid}`);
  const alive = [
    ...(await survivingSetupOwn(run.marks, ready.setup, ready.own)),
    ...(await survivingHeldKeeper(run.marks, ready.keeper)),
    ...(await survivingDesktop(run.marks, ready.desktop)),
  ];
  assert.deepEqual(alive, [], `detached background processes survived SIGKILL of the test process: ${alive.join(', ')}`);
  await run.end({ blocked: true });
});

test('hard kill (SIGKILL): place guard ends normal keeper.sh and sudo Chrome update inside start.sh setup', async (t) => {
  const { run, ready, guards } = await startFixture(t, 'chrome-and-keeper-kill');
  assert.notEqual(ready.chrome.group, ready.setup.group, 'sudo Chrome update runs in a process group separate from start.sh setup');
  assert.ok(guards.length >= 1, `at least one guard watches the place ${ready.root}, got ${JSON.stringify(guards)}`);
  await killAlone(ready.pid, 'the test process of background-stays.js');
  await until(() => !guards.some(isThere), `the place guards ${guards} to finish after SIGKILL of ${ready.pid}`);
  const alive = [
    ...(await survivingNormalKeeper(run.marks, ready.keeper)),
    ...(await survivingChromeUpdate(run.marks, ready.setup, ready.chrome)),
  ];
  assert.deepEqual(alive, [], `detached background processes survived SIGKILL of the test process: ${alive.join(', ')}`);
  await run.end({ blocked: true });
});

// ---- Requirement 3: Normal test failure (t.after / atEnd) while background scripts are mid-wait leaves zero processes
// Note: passes on the unchanged baseline (where atEnd stops the place's processes via /bin/ps) and stands as a
// description of current behavior and a regression guard that cleanup stays clean without releasing any waits.

test('normal test failure (t.after / atEnd): active setup + own.sh, held keeper.sh, and desktop.sh with its three programs leave no surviving processes', async (t) => {
  const { run, ready } = await startFixture(t, 'fail-mid-wait');
  await run.marked('ended');
  const ended = await run.end();
  assert.equal(ended.code, 1, `the run ends as a normal test failure\n${run.shown()}`);
  const alive = [
    ...(await survivingSetupOwn(run.marks, ready.setup, ready.own)),
    ...(await survivingHeldKeeper(run.marks, ready.keeper)),
    ...(await survivingDesktop(run.marks, ready.desktop)),
  ];
  assert.deepEqual(alive, [], `background processes survived normal test failure while mid-wait: ${alive.join(', ')}`);
});
