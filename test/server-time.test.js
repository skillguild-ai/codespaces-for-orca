// Issue 7, task 7.1: a call that takes long, and a server that dies (interface, "Time"; specs agent-tools, "Clear
// errors"; codespaces, "One yes makes one Codespace"; time-and-cost, "Stopped stays stopped"). Seam: the real
// program bin/server.js over its standard input and output, with stand-ins for `gh`, `orca` and `ssh`. The time
// of the server is moved by the test: helpers/server-clock.js.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { HOST, makeServerPlace, patiently, planIn, refuses, REPOSITORY, tells, test, WORDS } from './helpers/server-place.js';
import { MINUTE, SECOND } from './helpers/world.js';

const LIMIT = 45 * SECOND;
const UNDER_WAY = /\bunder way\b/i;

/** A plan for a creation, and the call that says yes to it. `event` is what happens to it at GitHub. */
async function planned(t, event) {
  const place = await makeServerPlace(t, { copy: ['main'] });
  const plan = planIn(tells(await place.ranger('codespace_new', { repository: REPOSITORY, kind: 'attached' })));
  place.world.nextCreation(event);
  return { place, plan, yes: ['codespace_yes', { plan, words: WORDS }] };
}
/** One Codespace was made, and its entry for SSH is there once. */
async function madeOnce(place) {
  assert.equal(place.world.creations().length, 1, 'asked for once');
  assert.equal(place.made().length, 1);
  assert.equal(place.hosts().filter((host) => host !== HOST).length, 1);
  assert.equal((await place.record(place.onGitHub(place.made()[0]).id)).yes.words, WORDS);
}
const courses = (place, change) => place.world.change((state) => { Object.assign(state.courses, change); });

describe('a call that takes long', { concurrency: 3 }, () => {
  test('a creation: after 45 seconds the answer says that it is under way and what to call; the same call joins it, and others go on meanwhile', async (t) => {
    const { place, yes } = await planned(t, { hold: 'request' });
    const first = place.call('ranger', ...yes, { fly: false });
    await place.world.reached('create', first);
    place.world.pass(LIMIT);
    tells(await first, UNDER_WAY, 'codespace_yes');
    tells(await place.ranger('codespaces_look'), place.ours.name);

    const second = place.call('ranger', ...yes, { fly: false });
    place.world.release('create');
    tells(await place.fly(() => second), place.made()[0], 'Settings, Remote hosts', 'Restore removed hosts');
    await madeOnce(place);
  });

  test('GitHub refuses a creation when nobody listens any more: the next same call says why', async (t) => {
    const { place, plan, yes } = await planned(t, {
      hold: 'request', made: false, error: 'error creating codespace: HTTP 403: Made-up reason of GitHub (https://api.github.com/user/codespaces)',
    });
    const first = place.call('ranger', ...yes, { fly: false });
    await place.world.reached('create', first);
    place.world.pass(LIMIT);
    tells(await first, UNDER_WAY);
    place.world.release('create');
    await place.flyUntil(() => place.kept('plans', `${plan}.json`).status === 'used', 'the end of the creation');
    tells(await place.ranger('codespaces_look')); // so that surely nothing is under way any more
    // For a plan the outcome is kept for longer than a minute. A timer of the server that is due works at
    // its next look at the clock, so another call has to come and go before the plan is asked for again.
    place.world.pass(5 * MINUTE);
    tells(await place.ranger('codespaces_look'));
    refuses(await place.ranger(...yes), 'Made-up reason of GitHub');
    assert.equal(place.world.creations().length, 1);
    assert.deepEqual(place.made(), []);
  });

  test('a stop: under way after 45 seconds, and the same call again gives its end; one order goes out', async (t) => {
    // The clock of the small GitHub stands: the server's limit of 45 seconds and the course at GitHub go by the jumps
    // of the test's clock, and the real time that the start of the server and each look take adds nothing to them.
    const place = await makeServerPlace(t, { clockRuns: false });
    courses(place, { stop: [[3, 'ShuttingDown'], [70, 'Shutdown']] });
    const call = ['codespace_stop', { codespace: place.ours.name }];
    const from = place.world.now();
    // The time flies only until the server writes its answer, so the clock shows when it went out.
    tells(await place.ranger(...call, { fly: 'until the answer' }), UNDER_WAY, /codespace_stop|codespaces_look/);
    const took = place.world.now() - from;
    assert.ok(took <= LIMIT, `answered after ${took / SECOND} seconds`);
    assert.notEqual(place.onGitHub().state, 'Shutdown');
    tells(await place.ranger(...call), /\bstopped\b/i);
    assert.equal(place.onGitHub().state, 'Shutdown');
    assert.deepEqual(place.orders(), ['stop']);
  });

  test('a start that failed when nobody listened: the next same call says so at once, and the one after it starts anew', async (t) => {
    // The clock of the small GitHub stands: the server's limit of 45 seconds, the 30 seconds before the same start is
    // sent again (core/power.js) and the course at GitHub all go by the jumps of the test's clock, and the real time
    // that each look takes adds nothing to them.
    const place = await makeServerPlace(t, { record: { power: 'off' }, clockRuns: false });
    place.world.turnOff(place.ours.name);
    courses(place, { start: [] }); // GitHub takes the order, and nothing comes of it
    const call = ['codespace_start', { codespace: place.ours.name }];
    tells(await place.ranger(...call), UNDER_WAY);
    await place.flyUntil(async () => (await place.record()).reason?.code === 'start-not-confirmed', 'the end of the start');
    tells(await place.ranger('codespaces_look')); // so that surely nothing is under way any more
    const orders = place.orders().length;
    refuses(await place.ranger(...call), place.ours.name);
    assert.equal(place.orders().length, orders, 'it only told what came of the first one');

    courses(place, { start: [[3, 'Starting'], [9, 'Available']] });
    const answer = tells(await place.ranger(...call), /\bis on\b/i);
    assert.doesNotMatch(answer, UNDER_WAY, 'the start came to its end within the limit');
    assert.equal(place.onGitHub().state, 'Available');
  });
});

describe('the server ends in the middle', { concurrency: 3 }, () => {
  test('killed when GitHub had made the Codespace and nobody had heard of it: another server goes on with the plan, and there is one', async (t) => {
    const { place, yes } = await planned(t, { hold: 'answer' });
    const server = place.server('ranger');
    const lost = server.call(...yes, { fly: false });
    lost.catch(() => {}); // it never gets its answer
    await place.world.reached('create', lost);
    await server.kill();
    place.world.release('create');
    place.server('ranger', { anew: true });
    tells(await place.ranger(...yes), place.made()[0], 'Settings, Remote hosts', 'Restore removed hosts');
    await madeOnce(place);
  });

  test('killed after the order to stop: the order stands in the record, and the worker brings it to its end', async (t) => {
    const place = await makeServerPlace(t);
    courses(place, { stop: [[3, 'ShuttingDown'], [30, 'Shutdown']] });
    const server = place.server('ranger');
    const lost = server.call('codespace_stop', { codespace: place.ours.name }, { fly: false });
    let ended;
    lost.then((answer) => (ended = answer), () => {});
    await patiently(() => ended || place.orders().length > 0, 'the order to stop');
    assert.equal(ended, undefined, `it stops, and gave ${ended?.text ?? ended?.error?.message}`);
    await server.kill();
    const { power, order } = await place.record();
    assert.deepEqual([power, order?.want], ['stopping', 'stop']);

    await place.core().goOn(place.ours.name);
    assert.deepEqual([(await place.record()).power, place.onGitHub().state, place.orders()], ['off', 'Shutdown', ['stop']]);
  });

  test('its input ends during a creation: it finishes the work, and then ends by itself', async (t) => {
    const { place, yes } = await planned(t, { hold: 'request' });
    const server = place.server('ranger');
    const call = server.call(...yes, { fly: false });
    call.catch(() => {}); // the answer may go to nobody
    await place.world.reached('create', call);
    server.closeInput();
    place.world.release('create');
    await place.flyUntil(() => server.exited(), 'the end of the server');
    assert.deepEqual(server.exited(), { code: 0, signal: null });
    await madeOnce(place);
  });
});
