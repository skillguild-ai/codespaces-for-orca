// Issue 7, task 7.1, second part: a Codespace that somebody deleted elsewhere is cleared up with the tools
// (interface-7.1b, point 1; specs agent-tools, "Who may do what"; bots, "The bot is gone"). Seam: the real program
// bin/server.js, one process for each chat that calls. `gh`, `orca` and `ssh` are stand-ins. What the core does
// with such a plan has its own tests (core-delete-gone).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HOST, makeServerPlace, PERSONS_CONFIG, planIn, refuses, tells, test, THE_BOT_ITSELF, turnedAway, WORDS } from './helpers/server-place.js';
import { HOUR, SECOND } from './helpers/world.js';

const NO_BOT = [['never had a bot', { bot: undefined }], ['has a bot that is gone', { noBot: { at: '2026-12-22T16:00:00.000Z' } }]];
const OF_ITS_CREATION = 1; // so many plans are there before a test asks for one
const NOT_A_BOT = ['worker', 'scoutWorker', 'stranger', 'nobody'];

/** Ours was made with the account that is signed in, and GitHub has it no longer. */
async function makeGone(t, options) {
  const place = await makeServerPlace(t, options);
  const { world, ours } = place;
  const { id: planId } = await world.plan(); // the plan of its creation
  await world.records.change(ours.id, (record) => ({ ...record, planId }));
  const isThere = (yes) => world.change((state) => {
    state.codespaces = [...state.codespaces.filter(({ id }) => id !== ours.id), ...(yes ? [ours] : [])];
  });
  isThere(false);
  const plans = () => fs.readdirSync(path.join(world.recordsDir, 'plans')).filter((file) => file.endsWith('.json')).sort();
  const hosts = () => world.change(({ orca }) => orca.hosts.map(({ name }) => name));
  const state = async () => ({ ...(await place.all()), hosts: hosts() });
  const before = await state();
  return {
    ...place,
    isThere,
    ask: ['codespace_delete', { codespace: ours.name }],
    yes: (plan, more) => ['codespace_yes', { plan, words: WORDS, ...more }],
    /** Nothing is changed or ordered; `more`: and there are so many new plans. */
    async stays(more) {
      assert.deepEqual(await state(), before);
      if (more !== undefined) assert.equal(plans().length, OF_ITS_CREATION + more, 'the plans');
    },
    async cleared() {
      assert.equal(await place.record(), null, 'its record');
      assert.equal(place.config(), PERSONS_CONFIG, 'the SSH configuration is what the person wrote');
      assert.deepEqual([place.orders(), world.looks(), hosts()], [[], [], []], 'no order to GitHub, no connection, and no host in Orca');
      assert.ok(place.onGitHub(place.other.name), 'the other Codespace stays');
      assert.equal(place.yeses(WORDS).length, 1, 'the words are kept');
    },
  };
}

describe('gone at GitHub: its bot clears it up', { concurrency: 3 }, () => {
  test('the first call only gives a plan; without words nothing happens, and the yes clears up without an order to GitHub', async (t) => {
    const place = await makeGone(t);
    const plan = planIn(tells(await place.ranger(...place.ask), place.ours.name, /\bno longer\b|\bany ?more\b/i, /\brecord\b/i, /\bSSH\b/, /\bOrca\b/, 'codespace_yes'));
    await place.stays(1);
    turnedAway(await place.ranger('codespace_yes', { plan }));
    refuses(await place.ranger(...place.yes(plan, { words: ' \n ' })));
    await place.stays(1);
    tells(await place.ranger(...place.yes(plan)), place.ours.name);
    await place.cleared();
  });

  test('after 24 hours the plan holds no more, and a new one does', async (t) => {
    const place = await makeGone(t);
    const old = planIn(tells(await place.ranger(...place.ask)));
    place.world.pass(24 * HOUR + SECOND);
    refuses(await place.ranger(...place.yes(old)), /\bolder than 24 hours\b/);
    await place.stays(1);
    tells(await place.ranger(...place.yes(planIn(tells(await place.ranger(...place.ask))))));
    await place.cleared();
  });

  test('the host in Orca cannot be removed: the answer says what is left, and the same yes later goes on', async (t) => {
    const place = await makeGone(t);
    const plan = planIn(tells(await place.ranger(...place.ask)));
    // With an Orca that does not run at all nobody would know who calls.
    place.orca({ fails: 'host rm' });
    const { text } = await place.ranger(...place.yes(plan));
    for (const fact of [HOST, 'codespace_yes']) assert.ok(text?.includes(fact), `${fact} in:\n${text}`);
    assert.ok(await place.record(), 'the record goes last');
    place.orca({ fails: null });
    place.world.pass(25 * HOUR); // after the 24 hours of the plan
    tells(await place.ranger(...place.yes(plan)));
    await place.cleared();
  });

  test('it is there again at the yes: nothing goes, and the answer has a new plan', async (t) => {
    const place = await makeGone(t);
    const plan = planIn(tells(await place.ranger(...place.ask)));
    place.isThere(true);
    const answer = await place.ranger(...place.yes(plan));
    planIn((answer.isError ? refuses : tells)(answer, place.ours.name), plan);
    await place.stays(2);
  });
});

describe('gone at GitHub: who may clear it up', { concurrency: 3 }, () => {
  test('its bot has to do it: another bot, a worker and one that is not known get no plan, and cannot say yes to one', async (t) => {
    const place = await makeGone(t);
    const mayNot = async (call) => {
      refuses(await place.scout(...call), 'Ranger');
      for (const who of NOT_A_BOT) refuses(await place.call(who, ...call), ...(who === 'worker' ? [THE_BOT_ITSELF] : []));
    };
    await mayNot(place.ask);
    await place.stays(0);
    const plan = planIn(tells(await place.second(...place.ask)));
    await mayNot(place.yes(plan));
    await place.stays(1);
    tells(await place.ranger(...place.yes(plan)));
    await place.cleared();
  });

  for (const [what, record] of NO_BOT) {
    test(`it ${what}: any bot gets a plan, and any bot says yes to it; a worker and one that is not known do not`, async (t) => {
      const place = await makeGone(t, { record });
      const mayNot = async (call) => {
        for (const who of NOT_A_BOT) refuses(await place.call(who, ...call), ...(/worker/i.test(who) ? [THE_BOT_ITSELF] : []));
      };
      await mayNot(place.ask);
      await place.stays(0);
      const plan = planIn(tells(await place.scout(...place.ask), place.ours.name));
      await mayNot(place.yes(plan));
      await place.stays(1);
      tells(await place.ranger(...place.yes(plan)));
      await place.cleared();
    });

    test(`it ${what}, and is there again at the yes: nothing goes, and a bot has to be named first, as for each that is there`, async (t) => {
      const place = await makeGone(t, { record });
      const plan = planIn(tells(await place.scout(...place.ask)));
      place.isThere(true);
      const { text } = await place.scout(...place.yes(plan)); // refused, or told of the new facts
      await place.stays();
      // A new plan in the answer is for one that is there, so it is not for this bot.
      const others = new Set(text.match(/\b[0-9a-f]{16}\b/g)?.filter((each) => each !== plan));
      for (const other of others) refuses(await place.scout(...place.yes(other)), 'codespace_change');
      await place.stays();
      refuses(await place.scout(...place.ask), 'codespace_change');
      await place.stays();
    });

    test(`it ${what}, and nobody can tell whether it is gone: refused, with another account and when GitHub does not answer`, async (t) => {
      const place = await makeGone(t, { record });
      place.isThere(true);
      const account = (login) => place.world.change((state) => { state.account = { ...state.account, login }; });
      account('octo-other');
      refuses(await place.scout(...place.ask), 'octo-other', 'octo-person');
      account('octo-person');
      place.world.trouble({ kind: 'network', on: '^GET user/codespaces/' });
      refuses(await place.scout(...place.ask));
      place.world.trouble();
      await place.stays(0);
    });
  }
});
