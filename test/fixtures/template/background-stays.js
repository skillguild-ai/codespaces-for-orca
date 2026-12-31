// Fixture test file for test/template-background-cleanup.test.js (Issue 64).
// Starts template/start.sh inside makeTemplatePlace, makeCodespace, or makeDesktopPlace so its detached background
// sessions (start.sh setup + own.sh, keeper.sh normal or held in holdSleeps('60'), desktop.sh + Xtigervnc/jwm/
// websockify, and sudo Chrome update) are active, marks ready.json with their PIDs and process groups, and then:
// - *-stop / *-kill: stays until the run is stopped (SIGTERM) or this process is killed alone (SIGKILL);
// - fail-mid-wait: fails with an assertion error without releasing any waits, then marks ended.json in after().
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { makeDesktopPlace } from '../../helpers/desktop-place.js';
import { inSeconds, makeCodespace, makeTemplatePlace, waitFor } from '../../helpers/template-place.js';
import { until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';
import { endsWithItsOwner } from '../stop/owner.js';

endsWithItsOwner();

const mode = process.env.FIXTURE_MODE;
const marks = process.env.FIXTURE_MARKS;
const owner = process.env.FIXTURE_OWNER;
const MEMBER = fileURLToPath(new URL('../stop/member.js', import.meta.url));
const RESPONDER = fileURLToPath(new URL('./server-responder.cjs', import.meta.url));
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const stays = () => new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
const pgidOf = async (pid) => Number((await promisify(execFile)('/bin/ps', ['-o', 'pgid=', '-p', String(pid)])).stdout.trim());

/** Waits until a JSON mark file written by member.js exists and returns its parsed content. */
async function readMark(name) {
  const file = path.join(marks, `${name}.json`);
  await until(() => fs.existsSync(file), `the mark ${name}.json to be written`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Finds the session leader of `start.sh setup` among the place's processes. */
async function oneSetup(place) {
  return waitFor(async () => {
    const all = (await place.processes()).filter((each) => /start\.sh setup\b/.test(each.command));
    const leaders = all.filter((each) => !all.some((other) => other.pid === each.parent));
    return leaders.length === 1 && leaders[0];
  }, 'exactly one start.sh setup leader to run');
}

/** Configures own.sh to spawn a member.js child and wait in place.waitsFor('own-go'). */
function setupWaitingOwn(place) {
  const shellPidFile = path.join(marks, 'own-shell.pid');
  const afterWaitFile = path.join(marks, 'own-after-wait');
  place.own(
    `${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} own ${quoted(owner)} &`,
    `echo "$$" > ${quoted(`${shellPidFile}.part`)} && mv ${quoted(`${shellPidFile}.part`)} ${quoted(shellPidFile)}`,
    place.waitsFor('own-go'),
    `echo still-alive > ${quoted(afterWaitFile)}`,
  );
  return {
    shellPidFile,
    goFile: place.at('said', 'own-go'),
    afterWaitFile,
  };
}

/** Configures keeper.sh's orca stand-in to answer keeper.ping with keeper.pong and holds sleep 60. */
function setupHeldKeeper(place) {
  const ping = path.join(marks, 'keeper.ping');
  const pong = path.join(marks, 'keeper.pong');
  place.orca(
    {
      sh: `if [ -e ${quoted(ping)} ]; then : > ${quoted(pong)}; fi
printf '%s\\n' '{"ok":true,"result":{"worktrees":[],"totalCount":0,"truncated":false}}'`,
    },
    {
      sh: `if [ -e ${quoted(ping)} ]; then : > ${quoted(pong)}; fi
printf '%s\\n' '{"ok":true,"result":{"agents":[],"truncated":false}}'`,
    },
  );
  return place.holdSleeps('60');
}

/** Configures keeper.sh in normal operation (no holdSleeps): stayOn triggers call_github -> curl -> member.js. */
function setupNormalKeeper(place) {
  place.stayOn(inSeconds(3));
  place.does('curl', `exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} keeper ${quoted(owner)}`);
}

/** Configures desktop.sh with probeable Xtigervnc/jwm/websockify, pingable xprintidle, and held sleep 10. */
function setupDesktop(place) {
  const serverAlive = path.join(marks, 'server.alive');
  const desktopPing = path.join(marks, 'desktop.ping');
  const desktopPong = path.join(marks, 'desktop.pong');
  place.does(
    'server',
    `export NODE_OPTIONS="--require \\"${RESPONDER}\\"" FIXTURE_SERVER_ALIVE=${quoted(serverAlive)} FIXTURE_OWNER=${quoted(owner)}`,
  );
  place.does('jwm', `exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} jwm ${quoted(owner)}`);
  place.does('websockify', `exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} websockify ${quoted(owner)}`);
  place.does('xprintidle', `if [ -e ${quoted(desktopPing)} ]; then : > ${quoted(desktopPong)}; fi`);
  return place.holdSleeps('10');
}

/** Waits until desktop.sh, its three programs, and its held sleep 10 are all active. */
async function desktopReady(place, holdDesktop) {
  const three = await place.up();
  await readMark('jwm');
  await readMark('websockify');
  await waitFor(() => holdDesktop.held().length > 0, 'desktop.sh to enter held sleep 10');
  const desktop = await waitFor(async () => {
    const list = await place.desktops();
    return list.length === 1 && list[0];
  }, 'exactly one desktop.sh to run');
  return {
    pid: desktop.pid,
    group: desktop.group,
    sleepPid: holdDesktop.held()[0],
    server: three.Xtigervnc,
    jwm: three.jwm,
    websockify: three.websockify,
  };
}

if (mode === 'fail-mid-wait') after(() => mark('ended'));

test(`background-stays.js: ${mode}`, async (t) => {
  if (mode === 'own-stop') {
    const place = await makeCodespace(t);
    place.choose();
    const ownInfo = setupWaitingOwn(place);
    await place.start();
    const ownMember = await readMark('own');
    await until(() => fs.existsSync(ownInfo.shellPidFile), 'own.sh to mark its shell pid');
    const shellPid = Number(fs.readFileSync(ownInfo.shellPidFile, 'utf8').trim());
    const setup = await oneSetup(place);
    const keeper = await place.oneKeeper();
    mark('ready', {
      root: place.root,
      setup: { pid: setup.pid, group: setup.group },
      own: { memberPid: ownMember.pid, shellPid, goFile: ownInfo.goFile },
      keeper: { pid: keeper.pid, group: keeper.group },
    });
    return stays();
  }

  if (mode === 'keeper-normal-stop') {
    const place = await makeTemplatePlace(t);
    place.choose();
    setupNormalKeeper(place);
    await place.start();
    const keeperMember = await readMark('keeper');
    const keeper = await place.oneKeeper();
    await place.settled();
    mark('ready', {
      root: place.root,
      keeper: { pid: keeper.pid, group: keeper.group, memberPid: keeperMember.pid },
    });
    return stays();
  }

  if (mode === 'keeper-held-stop') {
    const place = await makeTemplatePlace(t);
    await place.makeHome();
    place.choose();
    const holdKeeper = setupHeldKeeper(place);
    await place.start();
    await waitFor(() => holdKeeper.held().length > 0, 'keeper.sh to enter held sleep 60');
    const keeper = await place.oneKeeper();
    await place.settled();
    mark('ready', {
      root: place.root,
      keeper: { pid: keeper.pid, group: keeper.group, sleepPid: holdKeeper.held()[0] },
    });
    return stays();
  }

  if (mode === 'desktop-stop') {
    const place = await makeDesktopPlace(t);
    place.choose();
    const holdDesktop = setupDesktop(place);
    await place.start();
    const desktop = await desktopReady(place, holdDesktop);
    const keeper = await place.oneKeeper();
    await place.settled();
    mark('ready', {
      root: place.root,
      desktop,
      keeper: { pid: keeper.pid, group: keeper.group },
    });
    return stays();
  }

  if (mode === 'chrome-stop') {
    const place = await makeCodespace(t);
    place.choose();
    place.imageHas('chrome');
    place.does('newer-chrome', `exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} chrome ${quoted(owner)}`);
    await place.start();
    const chromeMember = await readMark('chrome');
    const chromeGroup = await pgidOf(chromeMember.pid);
    const setup = await oneSetup(place);
    const keeper = await place.oneKeeper();
    mark('ready', {
      root: place.root,
      setup: { pid: setup.pid, group: setup.group },
      chrome: { pid: chromeMember.pid, ppid: chromeMember.ppid, group: chromeGroup },
      keeper: { pid: keeper.pid, group: keeper.group },
    });
    return stays();
  }

  if (mode === 'all-desktop-kill' || mode === 'fail-mid-wait') {
    const place = await makeDesktopPlace(t);
    await place.makeHome();
    place.choose();
    const ownInfo = setupWaitingOwn(place);
    const holdKeeper = setupHeldKeeper(place);
    const holdDesktop = setupDesktop(place);
    await place.start();
    const ownMember = await readMark('own');
    await until(() => fs.existsSync(ownInfo.shellPidFile), 'own.sh to mark its shell pid');
    const shellPid = Number(fs.readFileSync(ownInfo.shellPidFile, 'utf8').trim());
    const setup = await oneSetup(place);
    await waitFor(() => holdKeeper.held().length > 0, 'keeper.sh to enter held sleep 60');
    const keeper = await place.oneKeeper();
    const desktop = await desktopReady(place, holdDesktop);
    mark('ready', {
      root: place.root,
      setup: { pid: setup.pid, group: setup.group },
      own: { memberPid: ownMember.pid, shellPid, goFile: ownInfo.goFile },
      keeper: { pid: keeper.pid, group: keeper.group, sleepPid: holdKeeper.held()[0] },
      desktop,
    });
    if (mode === 'fail-mid-wait') assert.fail('simulated failure while background scripts are mid-wait');
    return stays();
  }

  if (mode === 'chrome-and-keeper-kill') {
    const place = await makeCodespace(t);
    place.choose();
    place.imageHas('chrome');
    setupNormalKeeper(place);
    place.does('newer-chrome', `exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} chrome ${quoted(owner)}`);
    await place.start();
    const keeperMember = await readMark('keeper');
    const keeper = await place.oneKeeper();
    const chromeMember = await readMark('chrome');
    const chromeGroup = await pgidOf(chromeMember.pid);
    const setup = await oneSetup(place);
    mark('ready', {
      root: place.root,
      setup: { pid: setup.pid, group: setup.group },
      chrome: { pid: chromeMember.pid, ppid: chromeMember.ppid, group: chromeGroup },
      keeper: { pid: keeper.pid, group: keeper.group, memberPid: keeperMember.pid },
    });
    return stays();
  }

  throw new Error(`unknown FIXTURE_MODE: ${mode}`);
});
