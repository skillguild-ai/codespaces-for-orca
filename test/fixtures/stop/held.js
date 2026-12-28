// A test file (FIXTURE_HOLD) with a call that stands held, marked once it is there:
// - held: a call of gh at "create", seen through world.reached; it stays there.
// - direct: the same call, seen only through the stand-in's own `holding-create` mark; it stays there.
// - orca: a call of orca at "orca bot list", seen only through the stand-in's own `reached-orca bot list` mark;
//   it stays there.
// - ssh: a look over ssh that a round makes, held with holdLook, seen only through the `reached-look` mark; it
//   stays there.
// - server: a call of gh at "create" that the real test server makes for codespace_yes, seen through world.reached
//   and world.holding; it stays there.
// - killed: the gh call at "create", killed while it stands; once its pid is gone and the creation settled, it
//   stays in a second wait.
// - kept: the gh call at "create", let go as a stop lets it go (`stopped`, then `over`); once its pid is gone, it
//   stays in a second wait.
// - zombie: the gh call at "create", killed while this process blocks, so that it stays a zombie; with a second
//   wait open, this process then blocks while its owner lives.
// Each mode ends once its owner (FIXTURE_OWNER) is gone: owner.js.
// - released: the gh call, let go after world.reached; it waits for its end, and then stays in a second wait.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makeNewsPlace } from '../../helpers/news-place.js';
import { makeNoticePlace } from '../../helpers/notice-place.js';
import { makeServerPlace, planIn, REPOSITORY, tells, WORDS } from '../../helpers/server-place.js';
import { note, noted } from '../../helpers/waiting.js';
import { makeWorld, RANGER, until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';
import { endsWithItsOwner, ownerLives } from './owner.js';

endsWithItsOwner();
const how = process.env.FIXTURE_HOLD;
const stays = () => new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
const markIn = (world, name) => path.join(world.childOptions.github, name);
/** Whether the process is gone for good: ESRCH, so no longer even a zombie. */
const goneForGood = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
};
/** The pids of the calls that stand held now, from their notes in the folder of the run: each leads a group of its own. */
const heldPids = () => fs.readdirSync(process.env.CODESPACES_FOR_ORCA_NOTES)
  .flatMap((name) => /^held-(\d+)\.json$/.exec(name)?.[1] ?? []).map(Number);

test(`held.js: a call that stands held, ${how}`, async (t) => {
  if (how === 'orca') {
    const { world, all: [one] } = await makeNoticePlace(t);
    world.change((state) => {
      Object.assign(state.orca, { running: true, fails: null, says: {}, bots: [RANGER] });
      state.holdAt = 'orca bot list';
    });
    world.core().nameBot(one.name, { bot: RANGER.id }).catch(() => {}); // it stays held
    await until(() => fs.existsSync(markIn(world, 'reached-orca bot list')), 'the call of orca to stand at "orca bot list"');
    mark('orca', { held: heldPids() });
    return stays();
  }

  if (how === 'ssh') {
    const place = await makeNewsPlace(t);
    place.world.holdLook();
    place.round(0).catch(() => {}); // its look stays held
    await until(() => fs.existsSync(markIn(place.world, 'reached-look')), 'the look over ssh to stand held');
    mark('ssh', { held: heldPids() });
    return stays();
  }

  if (how === 'server') {
    const place = await makeServerPlace(t, { copy: ['main'] });
    const plan = planIn(tells(await place.ranger('codespace_new', { repository: REPOSITORY, kind: 'attached' })));
    place.world.nextCreation({ hold: 'request' });
    const yes = place.call('ranger', 'codespace_yes', { plan, words: WORDS }, { fly: false });
    yes.catch(() => {}); // it stays held
    await place.world.reached('create', yes);
    await place.world.holding('create', yes); // the call itself stands there, and waits
    mark('server', { held: heldPids() });
    return stays();
  }

  const world = await makeWorld(t);
  const plan = await world.plan();
  world.nextCreation({ hold: 'request' });
  const creating = world.create(plan);
  if (how === 'direct') {
    creating.catch(() => {}); // it stays held
    await until(() => fs.existsSync(markIn(world, 'holding-create')), 'the call of gh to stand at "create"');
    mark('direct', { held: heldPids(), github: world.childOptions.github });
    return stays();
  }
  if (how === 'kept') {
    // A stop lets the held call go as here: `stopped`, then `over` (world.js). Here that comes before the stop of
    // the run, so that the stand-in has surely ended, its pid gone, when run.js reads the notes.
    await until(() => fs.existsSync(markIn(world, 'holding-create')), 'the call of gh to stand at "create"');
    const pid = Number(fs.readFileSync(markIn(world, 'pid-create'), 'utf8'));
    world.mark('stopped');
    world.mark('over');
    await noted(creating.then(() => {}, () => {}), 'the creation, once its held call of gh was let go');
    await until(() => goneForGood(pid), `the call of gh ${pid} to be gone`);
    const left = fs.readdirSync(process.env.CODESPACES_FOR_ORCA_NOTES).filter((name) => name.endsWith(`-${pid}.json`)).sort();
    await until(() => {
      mark('kept', { pid, left }); // the second wait is open: `until` noted it before it asked the first time
      return false;
    }, 'the second wait of held.js');
  }
  if (how === 'zombie') {
    await world.reached('create', creating);
    await world.holding('create', creating);
    const pid = Number(fs.readFileSync(markIn(world, 'pid-create'), 'utf8'));
    // From here on this process does not come back to its event loop, so it never reaps its child, the stand-in:
    // killed, it stays a zombie. Its state is read until it is one: an event, with no deadline.
    process.kill(pid, 'SIGKILL');
    while (!spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim().startsWith('Z'));
    note('the second wait of held.js'); // written into the notes file at once
    mark('zombie', { pid });
    // Blocked while its owner lives: the stop's SIGTERM is never handled here, so the zombie stays until the test
    // kills the group. It answers zombie.ping with zombie.pong while it stands, after it found its owner there.
    const [ping, pong] = ['zombie.ping', 'zombie.pong'].map((name) => path.join(process.env.FIXTURE_MARKS, name));
    const cell = new Int32Array(new SharedArrayBuffer(4));
    for (;;) {
      if (fs.existsSync(ping)) {
        if (!ownerLives()) break;
        fs.rmSync(ping);
        fs.writeFileSync(pong, '');
      }
      if (!ownerLives()) break;
      Atomics.wait(cell, 0, 0, 20); // the next look; it decides nothing
    }
    process.kill(0, 'SIGKILL'); // its owner is gone, and its stop work cannot run here: the group ends at once
  }
  if (how === 'killed') {
    await world.reached('create', creating);
    await world.holding('create', creating);
    const pid = Number(fs.readFileSync(markIn(world, 'pid-create'), 'utf8'));
    process.kill(pid, 'SIGKILL'); // killed while it stands, as the core's own time limit or a test may do
    await noted(creating.then(() => {}, () => {}), 'the creation, once its held call of gh was killed');
    await until(() => goneForGood(pid), `the killed call of gh ${pid} to be gone`);
    await until(() => {
      mark('killed', { pid }); // the second wait is open: `until` noted it before it asked the first time
      return false;
    }, 'the second wait of held.js');
  }
  await world.reached('create', creating);
  if (how === 'held') {
    mark('held', { github: world.childOptions.github }); // the folder of the small GitHub, with the pid of the held call
    return stays();
  }
  assert.equal(how, 'released', `FIXTURE_HOLD is held, direct, kept, killed, orca, server, ssh, zombie or released, not ${how}`);
  world.release('create');
  assert.equal((await creating)?.status, 'made');
  await until(() => {
    mark('released'); // the wait is open: `until` noted it before it asked the first time
    return false;
  }, 'the second wait of held.js');
});
