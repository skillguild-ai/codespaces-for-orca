// Issue 7, task 7.1: the letter to a bot names the tool of the plugin that helps now, and is right for a bot
// without these tools too. The person cannot call a tool, so a notification names none (interface-6.2, "The
// texts"; specs/bots, "News for the bot"). Seam: `createCore(...).tellNews`. When something is news, and all
// else that the texts must have, has its own tests (core-news-events, core-news-letter).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { server } from './helpers/notice-place.js';
import { agent, assertNews, iso, makeNewsPlace, whyOf } from './helpers/news-place.js';
import { MINUTE, RANGER } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);
const NO_BOT = { kind: undefined, bot: undefined };
const one = ({ all }) => all[0];
const ANY_TOOL = /codespaces?_/i;

// "If you have the plugin's tools, ..." or "with the plugin's tools, when you have them". That something else
// is a condition ("if there is work, call ..., one of the tools") is not enough.
const ONLY_WITH_TOOLS = /\b(?:if|when)\b[^.,;:]*\btools\b|\btools\b[^.;:]*\b(?:if|when)\b[^.,;:]*\b(?:have|has) (?:them|these|those)\b/i;

/** The letter names this tool, and each sentence that does is whole and says that it holds only with the plugin's tools. */
function assertNamesTool({ text }, tool) {
  const sentences = text.split(/(?<=[.!?…])\s+|\n+/).filter((sentence) => new RegExp(`\\b${tool}\\b`).test(sentence));
  assert.ok(sentences.length > 0, `the letter names ${tool}, in:\n${text}`);
  for (const sentence of sentences) {
    assert.match(sentence, ONLY_WITH_TOOLS, `the sentence with ${tool} holds only when the bot has the tools`);
    assert.match(sentence, /[^.][.!]$/, `the sentence with ${tool} is whole`);
  }
}
const assertNamesNone = ({ title, text }) => assert.doesNotMatch(`${title}\n${text}`, ANY_TOOL, 'a person cannot call a tool');

/** One pass, with a bot that takes no letter: so there is the letter that was tried, and what the person got instead. */
async function both(place, event) {
  place.orca({ bots: [{ ...RANGER, paused: true }] });
  assert.deepEqual((await place.pass()).told, [`cs-one ${event} person`]);
  return { letter: place.letters().at(-1), notification: place.shown.at(-1) };
}
const factsOf = async (place) => {
  const record = await place.record(one(place));
  return { at: Date.parse(record.stoppedAt), why: whyOf(record) };
};

// ---- How each thing comes about

/** What a look says, with so many branches that GitHub does not have. */
const lookWith = (names = []) => ({
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z',
  repositories: [{
    path: '/workspaces/hello', known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [{ path: '/workspaces/hello', branch: 'main', files: { count: 0, names: [] } }],
    branches: names.map((name) => ({ name, commits: 4, checkedOut: false })), tags: [], looseCommits: [], stashes: [],
  }],
  agents: [], bots: [], terminals: [], lastKeyAt: null, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] },
  desktop: { on: false, lastInputAt: null }, notSeen: [],
});

async function stopsForLackOfWork(place, names) {
  place.world.lookSays(lookWith(names));
  place.agents(one(place));
  await place.round();
  assert.deepEqual(await place.round(5 * MINUTE), { 'cs-one': 'stopped' });
  assert.equal((await place.record(one(place))).reason.code, 'no-work');
}
async function stopsElsewhere(place) {
  await place.round();
  await place.goesOff();
  assert.equal((await place.record(one(place))).reason.code, 'stopped-elsewhere');
}
async function stopsForThePerson(place) {
  await place.world.core().stop(one(place).name, { by: 'person' });
  assert.equal((await place.record(one(place))).reason.code, 'asked');
}
async function isNotKnown(place) {
  for (let i = 0; i < 13; i += 1) await place.round(MINUTE);
  assert.equal((await place.record(one(place))).reason.tell, true);
}
async function isGone(place) {
  await place.round();
  place.isGone();
  assert.deepEqual(await place.round(MINUTE), { 'cs-one': 'error gone' });
}

describe('the tool that helps now: in the letter, and not in the notification', { concurrency: 4 }, () => {
  for (const kind of ['attached', 'standalone']) {
    test(`ready, ${kind}: codespace_sign_in`, async (t) => {
      const place = await makeNewsPlace(t, { record: { kind } });
      await place.connects();
      const { letter, notification } = await both(place, 'ready');
      assertNamesTool(letter, 'codespace_sign_in');
      assertNamesNone(notification);
      assertNews(kind, one(place), { letter, notification });
    });
  }

  for (const [name, stops] of [['for lack of work', stopsForLackOfWork], ['by GitHub or elsewhere', stopsElsewhere], ['asked for by the person', stopsForThePerson]]) {
    test(`stopped ${name}: codespace_start`, async (t) => {
      const place = await makeNewsPlace(t);
      await stops(place);
      const { letter, notification } = await both(place, 'stopped');
      assertNamesTool(letter, 'codespace_start');
      assertNamesNone(notification);
      // What else a stop for lack of work says and asks has its own tests.
      if (stops !== stopsForLackOfWork) assertNews('stopped', one(place), { letter, notification }, await factsOf(place));
    });
  }

  test('not known whether there is work: codespace_stop', async (t) => {
    const place = await makeNewsPlace(t);
    place.agents(one(place), agent('unknown'));
    await isNotKnown(place);
    const { letter, notification } = await both(place, 'not-known');
    assertNamesTool(letter, 'codespace_stop');
    assertNamesNone(notification);
    assertNews('not-known', one(place), { letter, notification }, await factsOf(place));
  });

  test('stopped, and GitHub has it no longer: no codespace_start, because nothing can start it', async (t) => {
    const place = await makeNewsPlace(t);
    await isGone(place);
    const { letter, notification } = await both(place, 'stopped');
    assert.doesNotMatch(`${letter.title}\n${letter.text}`, /codespace_start/i);
    assertNamesNone(notification);
    assertNews('gone', one(place), { letter, notification });
  });
});

describe('no bot, so the news is for the person alone: it names no tool', { concurrency: 4 }, () => {
  for (const [event, happen] of [
    ['ready', (place) => place.connects()],
    ['stopped', (place) => stopsForLackOfWork(place)],
    ['not-known', (place) => {
      place.agents(one(place), agent('unknown'));
      return isNotKnown(place);
    }],
  ]) {
    test(event, async (t) => {
      const place = await makeNewsPlace(t, { record: NO_BOT });
      await happen(place);
      const { told } = await place.pass();
      assert.ok(told.includes(`cs-one ${event} person`), `told: ${told}`);
      assert.deepEqual(place.letters(), []);
      place.shown.forEach(assertNamesNone);
    });
  }
});

// That a title has at most 120 and a text at most 1000 characters is looked at for every message: `alwaysTrue` in the helper.
describe('everything is as long as it can be: it fits, and the sentence with the tool is whole', { concurrency: 4 }, () => {
  // GitHub takes 39 characters for the owner and 100 for the repository.
  const repository = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
  const LONG = 'A long name that somebody gave '.repeat(100);
  /** So many that a reason with all of them is too long, whatever is left of each name. */
  const agents = (state) => Array.from({ length: 40 }, (_, i) => ({ ...agent(state, `${i} ${LONG}`), paneKey: `pane-${i}`, address: `orca_session_id:${state}-${i}` }));
  const BRANCHES = Array.from({ length: 317 }, (_, i) => `${'long-'.repeat(48)}${i}`);
  const makeLong = (t, more) => makeNewsPlace(t, { record: { repository, displayName: LONG, bot: { id: RANGER.id, name: LONG }, ...more } });
  const long = (place) => ({ ...one(place), repository, path: `/workspaces/${'r'.repeat(100)}` });

  async function assertFits(place, event, tool, which, more) {
    const { letter, notification } = await both(place, event);
    assertNamesTool(letter, tool);
    assertNamesNone(notification);
    // Each by itself: their common part can end earlier here, because the ends are not equally long.
    if (which) {
      assertNews(which, long(place), { letter }, more);
      assertNews(which, long(place), { notification }, more);
    }
    return [letter, notification];
  }
  /** The text still tells of the branches: else nothing here would be long. */
  const assertCounts = (messages) => messages.forEach(({ text }) => assert.match(text, /\b317\b/, 'how many are not pushed'));

  for (const kind of ['attached', 'standalone']) {
    test(`ready, ${kind}: codespace_sign_in`, async (t) => {
      const place = await makeLong(t, { kind });
      place.orca({ environments: [server(one(place).host, { name: LONG })] });
      await place.connects();
      await assertFits(place, 'ready', 'codespace_sign_in', kind, { server: LONG.slice(0, 20) });
    });
  }

  test('stopped for lack of work, with 317 branches that are not pushed: codespace_start', async (t) => {
    const place = await makeLong(t);
    await stopsForLackOfWork(place, BRANCHES);
    assertCounts(await assertFits(place, 'stopped', 'codespace_start')); // for the rest see above
  });

  test('stopped elsewhere, with a long reason and 317 branches that are not pushed: codespace_start', async (t) => {
    const place = await makeLong(t);
    place.agents(one(place), ...agents('working'));
    await stopsElsewhere(place);
    const { reason, stoppedAt, usedAtStop } = await place.record(one(place));
    assert.ok(reason.text.length > 1_000);
    assert.equal(typeof usedAtStop, 'string', 'else the look counts for nothing');
    await place.note(one(place), { lastLook: { at: iso(Date.parse(stoppedAt) - MINUTE), lastUsedAt: usedAtStop, answer: lookWith(BRANCHES) } });
    assertCounts(await assertFits(place, 'stopped', 'codespace_start', 'stopped', await factsOf(place)));
  });

  test('not known, with a long reason: codespace_stop', async (t) => {
    const place = await makeLong(t);
    place.agents(one(place), ...agents('unknown'));
    await isNotKnown(place);
    assert.ok((await place.record(one(place))).reason.text.length > 1_000);
    await assertFits(place, 'not-known', 'codespace_stop', 'not-known', await factsOf(place));
  });
});
