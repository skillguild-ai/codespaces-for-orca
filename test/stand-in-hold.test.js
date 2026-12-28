// The hold of the gh stand-in (helpers/gh-stand-in.js, helpers/world.js), which many tests use to stop a call
// at a point and look at what happens meanwhile. Here the hold itself is tested: the test alone decides when
// the held call may go on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorld } from './helpers/world.js';

test('a call that the gh stand-in holds does not end while it is held, and ends once the test lets it go', async (t) => {
  const world = await makeWorld(t);
  const plan = await world.plan();
  world.nextCreation({ hold: 'request' });

  const creating = world.create(plan);
  let ended = false;
  creating.then(() => (ended = true), () => (ended = true));
  await world.reached('create', creating);
  // A call that ends here, though it should stand still, fails in this wait.
  await world.holding('create', creating);
  assert.equal(ended, false, 'the call has not ended while gh is held');
  assert.deepEqual(world.onGitHub(), [], 'no Codespace is made while the request is held');

  world.release('create');
  const answer = await creating;
  assert.equal(answer?.status, 'made', 'once it is let go, the call ends and makes the Codespace');
  assert.equal(world.onGitHub().length, 1, 'one Codespace is made');
});
