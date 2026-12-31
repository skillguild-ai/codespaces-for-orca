// Issue 7, task 7.1: looking with the tools (specs codespaces, "Look up all Codespaces", "How the other side
// is doing", "Looking does not wake", "Codespaces made elsewhere"; agent-tools, "Who may do what"). Seam: the
// real program bin/server.js over its standard input and output, with stand-ins for `gh`, `orca` and `ssh`.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { branch, BUSY, lineWith, lookAnswer, makeServerPlace, OLD_WORDS, refuses, SCOUT, tells, test } from './helpers/server-place.js';
import { assertInWords, reasonsOfTheLook } from './helpers/texts.js';
import { FOUR_CORES, gitHubTime } from './helpers/world.js';

/** Nothing was asked of GitHub but questions, and nothing connected to a Codespace. */
function onlyAsked({ world }) {
  assert.ok(world.calls().length > 0, 'GitHub was asked');
  for (const call of world.calls()) assert.deepEqual([call.kind, call.method], ['api', 'GET']);
  assert.deepEqual(world.looks(), [], 'no look on a Codespace');
}
const LAST_LOOK = {
  at: '2026-12-22T16:20:00.000Z', lastUsedAt: null,
  answer: lookAnswer({ agents: [BUSY] }, { branches: [branch('topic/half')] }),
};

describe('codespaces_look', { concurrency: 4 }, () => {
  test('the list: each with state, repository, price and bot; one that the plugin did not make is said to be so; no word of a yes', async (t) => {
    const place = await makeServerPlace(t);
    place.world.turnOff(place.other.name);
    const text = tells(await place.ranger('codespaces_look'), /\b2 Codespaces/);
    const [ours, other] = [lineWith(text, place.ours.name), lineWith(text, place.other.name)];
    for (const fact of [/\bon\b/i, /octo-person\/hello/, /\bmain\b/, /\b2 cores/, /0\.18/, /Ranger/, /2026-12-23[T ]05:00/]) assert.match(ours, fact);
    for (const fact of [/\bstopped\b/i, /octo-person\/other/, /not made by th/i, /2027-01-21/]) assert.match(other, fact);
    assert.doesNotMatch(ours, /not made by/i);
    assert.doesNotMatch(other, /Ranger/);
    assert.ok(!text.includes(OLD_WORDS), 'the words of a yes are for the panel');
    onlyAsked(place);
    assert.deepEqual(place.asked('bot chats'), [], 'who looks is asked of nobody');
  });

  test('another size: until the next start the one that runs, with its price, and that the other one comes then', async (t) => {
    const place = await makeServerPlace(t);
    const { world, ours } = place;
    const lines = async (named) => {
      const [list, one] = [tells(await place.ranger('codespaces_look')), tells(await place.ranger('codespaces_look', { codespace: ours.name }))];
      assert.match(one, new RegExp(`^- cores: ${named}$`, 'm'), 'its settings have what GitHub names');
      return [lineWith(list, ours.name), lineWith(one, ours.name)];
    };
    for (const line of await lines(2)) assert.match(line, /, 2 cores, 0\.18 US dollars per hour/);
    world.setCodespace(ours.name, { machine: FOUR_CORES });
    for (const line of await lines(4)) {
      assert.match(line, /, 2 cores, 4 cores from the next start on, 0\.18 US dollars per hour/);
      assert.doesNotMatch(line, /0\.36/);
    }
    world.setCodespace(ours.name, { last_used_at: gitHubTime(world.now()) });
    for (const line of await lines(4)) {
      assert.match(line, /, 4 cores, 0\.36 US dollars per hour/);
      assert.doesNotMatch(line, /next start|2 cores/);
    }
  });

  test('one of ours: its bot, and never the words of the yes; without `inside` nothing connects to it', async (t) => {
    const place = await makeServerPlace(t, { record: { lastLook: LAST_LOOK } });
    const text = tells(await place.ranger('codespaces_look', { codespace: place.ours.name }), place.ours.name, 'Ranger', /0\.18/, 'topic/half', 'busy-one', /2026-12-22[T ]16:20/);
    assert.ok(!text.includes(OLD_WORDS));
    assert.ok(!text.includes(place.other.name), 'only this one');
    onlyAsked(place);
  });

  test('a stopped one stays stopped, also with `inside`: the answer is what was seen last, and when', async (t) => {
    const place = await makeServerPlace(t, { record: { power: 'off', lastLook: LAST_LOOK } });
    place.world.turnOff(place.ours.name);
    for (const args of [{}, { inside: true }]) {
      tells(await place.ranger('codespaces_look', { codespace: place.ours.name, ...args }), /\bstopped\b/i, 'topic/half', /2026-12-22[T ]16:20/);
      onlyAsked(place);
      assert.equal(place.onGitHub().state, 'Shutdown');
    }
  });

  test('a stopped one: when GitHub deletes it, with the time, in the list and in the look at one', async (t) => {
    const place = await makeServerPlace(t, { record: { power: 'off' } });
    place.world.turnOff(place.ours.name);
    place.world.setCodespace(place.ours.name, { retention_expires_at: '2026-12-23T23:12:41-05:00' });
    for (const args of [{}, { codespace: place.ours.name }]) {
      const text = tells(await place.ranger('codespaces_look', args));
      assert.ok(lineWith(text, place.ours.name).includes('GitHub deletes it at about 2026-12-24 04:12 UTC.'), text);
    }
  });

  test('what could not be looked at: in words for each reason of core/check.sh, and one that is not known as it came', async (t) => {
    const reasons = reasonsOfTheLook();
    const unknown = 'from-a-newer-template';
    const at = (i) => `/workspaces/number-${i}-of-them`;
    const notSeen = [{ what: 'agents', where: null, reason: 'orca-not-there' }, ...[...reasons, unknown].map((reason, i) => ({ what: 'files', where: at(i), reason }))];
    const place = await makeServerPlace(t, { record: { lastLook: { ...LAST_LOOK, answer: lookAnswer({ agents: null, notSeen }) } } });
    const text = tells(await place.ranger('codespaces_look', { codespace: place.ours.name }));
    const saidOf = (i) => lineWith(text, `${at(i)}: `).split(`${at(i)}: `)[1];
    assert.equal(saidOf(reasons.length), unknown);
    assertInWords(Object.fromEntries(reasons.map((reason, i) => [reason, saidOf(i)])));
    assert.ok(text.split('\n').includes('Could not be looked at: agents: Orca is not on this Codespace yet'), text);
  });

  test('with `inside` one that is on is looked at now', async (t) => {
    // Keep the simulated clock standing so real execution time cannot exhaust the 20-second ssh -G deadline.
    const place = await makeServerPlace(t, { clockRuns: false, record: { lastLook: { ...LAST_LOOK, answer: lookAnswer({}, { branches: [branch('topic/old')] }) } } });
    place.world.lookSays(LAST_LOOK.answer);
    const text = tells(await place.ranger('codespaces_look', { codespace: place.ours.name, inside: true }), 'topic/half', 'busy-one', /\bclaude\b/i);
    assert.ok(!text.includes('topic/old'), 'not what was seen before');
    assert.equal(place.world.looks().length, 1);
    assert.deepEqual(place.orders(), []);
    refuses(await place.ranger('codespaces_look', { inside: true })); // on which one?
  });

  test('one made elsewhere: said to be so, and nothing connects to it, also with `inside`', async (t) => {
    const place = await makeServerPlace(t);
    const answer = await place.ranger('codespaces_look', { codespace: place.other.name, inside: true });
    (answer.isError ? refuses : tells)(answer, /(?:not made by|did not make)/i);
    onlyAsked(place);
  });

  test('a bot that is gone: the Codespace is shown as one without a bot', async (t) => {
    const gone = await makeServerPlace(t, { record: { noBot: { at: '2026-12-22T16:00:00.000Z' } } });
    const text = tells(await gone.scout('codespaces_look', { codespace: gone.ours.name }), /\bno (?:paired |managing )?bot\b/i);
    assert.ok(!text.includes(SCOUT.name), 'who asks is not its bot');
  });
});
