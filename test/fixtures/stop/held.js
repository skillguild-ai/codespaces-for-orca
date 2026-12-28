// A test file (FIXTURE_HOLD) with a call that stands held, marked once it is there:
// - held: a call of gh at "create", seen through world.reached; it stays there.
// - direct: the same call, seen only through the stand-in's own `holding-create` mark; it stays there.
// - orca: a call of orca at "orca bot list", seen only through the stand-in's own `reached-orca bot list` mark;
//   it stays there.
// - ssh: a look over ssh that a round makes, held with holdLook, seen only through the `reached-look` mark; it
//   stays there.
// - released: the gh call, let go after world.reached; it waits for its end, and then stays in a second wait.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makeNewsPlace } from '../../helpers/news-place.js';
import { makeNoticePlace } from '../../helpers/notice-place.js';
import { makeWorld, RANGER, until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';

const how = process.env.FIXTURE_HOLD;
const stays = () => new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
const markIn = (world, name) => path.join(world.childOptions.github, name);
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

  const world = await makeWorld(t);
  const plan = await world.plan();
  world.nextCreation({ hold: 'request' });
  const creating = world.create(plan);
  if (how === 'direct') {
    creating.catch(() => {}); // it stays held
    await until(() => fs.existsSync(markIn(world, 'holding-create')), 'the call of gh to stand at "create"');
    mark('direct', { held: heldPids() });
    return stays();
  }
  await world.reached('create', creating);
  if (how === 'held') {
    mark('held', { github: world.childOptions.github }); // the folder of the small GitHub, with the pid of the held call
    return stays();
  }
  assert.equal(how, 'released', `FIXTURE_HOLD is held, direct, orca, ssh or released, not ${how}`);
  world.release('create');
  assert.equal((await creating)?.status, 'made');
  await until(() => {
    mark('released'); // the wait is open: `until` noted it before it asked the first time
    return false;
  }, 'the second wait of held.js');
});
