// A test file (FIXTURE_HOLD: held or released) with a call of gh that stands held at "create". "held" stays
// there. "released" lets it go, waits for its end, and then stays in a second wait. Each marks once it is there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeWorld, until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';

const how = process.env.FIXTURE_HOLD;

test(`held.js: a call of gh held at "create", ${how}`, async (t) => {
  const world = await makeWorld(t);
  const plan = await world.plan();
  world.nextCreation({ hold: 'request' });
  const creating = world.create(plan);
  await world.reached('create', creating);
  if (how === 'held') {
    mark('held', { github: world.childOptions.github }); // the folder of the small GitHub, with the pid of the held call
    await new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
  }
  assert.equal(how, 'released', `FIXTURE_HOLD is held or released, not ${how}`);
  world.release('create');
  assert.equal((await creating)?.status, 'made');
  await until(() => {
    mark('released'); // the wait is open: `until` noted it before it asked the first time
    return false;
  }, 'the second wait of held.js');
});
