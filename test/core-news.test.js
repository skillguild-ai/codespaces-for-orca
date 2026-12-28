// Issue 6, task 6.1: the bot is gone (specs/bots, "The bot is gone", "No bot kit is assumed"). The person
// hears once which Codespace has no bot. Seam: `createCore(...).tellNews({ tell })` and the record.
// Since task 6.2 that waits until GitHub showed the Codespace: here it does so before each pass, if not said
// otherwise. All other news has its own tests (core-news-events, core-news-letter).
// `gh` and `orca` are stand-ins. The loop that calls it has its own tests (core-news-loop).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeNoticePlace } from './helpers/notice-place.js';
import { botOf, makeLockClock, MINUTE, RANGER, SECOND, startChild, until } from './helpers/world.js';

const test = it;

const ZOE = botOf('0b9f6c1e-2d3a-4c5b-8e7f-1a2b3c4d5e6f', 'Zoë "2nd" (a+b).* $(now) 机器人');
const NO_BOT = { kind: undefined, bot: undefined }; // a record from before 6.1

// What `orca bot list` says next.
const HERE = { bots: [ZOE, RANGER] };
const GONE = { bots: [ZOE] };
const NONE = { bots: [] };
const ELSEWHERE = { bots: [ZOE, { ...RANGER, server: { name: 'server of cs-one', on: 'server of cs-one' } }] };
const FAILS = { fails: 'bot list' };
const NOT_RUNNING = { running: false };
const NO_JSON = { says: { 'bot list': 'no JSON' } };
const NO_LIST = { says: { 'bot list': '{"id":"made-up","ok":true,"result":{}}' } };

/** Codespaces whose bot is Ranger, one core, and what the person was shown in `shown`. */
async function begin(t, count = 1) {
  const place = await makeNoticePlace(t, count);
  const { world } = place;
  const news = {
    ...place,
    shown: [],
    core: world.core(),
    /** What Orca does with a notification. */
    show: () => {},
    /** Whether GitHub shows the Codespaces before each pass, as at a round or a look. */
    isSeen: true,
    /** Notes that GitHub showed them now. A record that is busy, damaged or gone stays as it is. */
    async see() {
      const at = new Date(world.now()).toISOString();
      const noted = ({ power, ...record }) => ({ ...record, power, lastSeen: { state: power === 'on' ? 'Available' : 'Shutdown', at } });
      for (const one of place.all) await world.records.mustChange(one, noted, { waitMs: 0 }).catch(() => {});
    },
    async pass(ms = 0) {
      world.pass(ms);
      if (news.isSeen) await news.see();
      const answer = await news.core.tellNews({
        async tell(title, body) {
          await news.show(title, body);
          news.shown.push(`${title}\n${body}`);
        },
      });
      for (const text of answer.problems) assert.ok(typeof text === 'string' && text, `a text for the log: ${text}`);
      return answer;
    },
    /** One pass for each of these lists, so far apart that each is asked for. Gives how many the person was shown after each. */
    async lists(...all) {
      const counts = [];
      for (const list of all) {
        place.orca({ running: true, fails: null, says: {}, ...list });
        await news.pass(5 * MINUTE + SECOND);
        counts.push(news.shown.length);
      }
      return counts;
    },
    askedOrca: () => world.journal().filter(({ event }) => event === 'orca').map(({ command }) => command),
  };
  return news;
}
const notShown = () => { throw new Error('Orca did not show it.'); };

/** It names this Codespace and the bot that is gone, asks for another bot, and says where its news goes. */
function assertNoBotText(text, one, bot) {
  assert.ok([one.name, one.host].some((name) => text.includes(name)), `the Codespace in: ${text}`);
  for (const part of [one.repository, ...(bot ? [bot] : [])]) assert.ok(text.includes(part), `"${part}" in: ${text}`);
  assert.match(text, /\b(?:name|choose|pick|set|give|tell)\b[^.]*\bbot\b/i, 'what to do');
  assert.match(text, /\bnews\b/i);
  assert.match(text, /\b(?:you|person)\b/i);
  assert.doesNotMatch(text, /\b(?:kit|fleet)\b|undefined|\bnull\b|\[object/i);
}

describe('the bot is gone', { concurrency: 6 }, () => {
  // --- When a bot counts as gone ---

  for (const [name, lists, shown] of [
    ['three good lists in a row without it', [GONE, GONE, GONE, GONE], [0, 0, 1, 1]],
    ['also when it is missing for the first time later', [HERE, GONE, GONE, GONE], [0, 0, 0, 1]],
    ['a list that has it begins the count anew', [GONE, GONE, HERE, GONE, GONE, GONE], [0, 0, 0, 0, 0, 1]],
    ['lists with no bot at all are good ones', [NONE, NONE, NONE], [0, 0, 1]],
    ['on a paired server under the same id is not there', [ELSEWHERE, ELSEWHERE, ELSEWHERE], [0, 0, 1]],
    ['failed lists prove nothing', [FAILS, FAILS, NOT_RUNNING, NOT_RUNNING, NO_JSON, NO_JSON, NO_LIST, NO_LIST], [0, 0, 0, 0, 0, 0, 0, 0]],
    ['a failed list in between counts neither for nor against', [GONE, FAILS, GONE, NO_LIST, NO_JSON, GONE], [0, 0, 0, 0, 0, 1]],
  ]) {
    test(`gone: ${name}`, async (t) => {
      const news = await begin(t);
      const [one] = news.all;
      const before = await news.record(one);
      assert.deepEqual(await news.lists(...lists), shown);
      const { noBot, news: told, lastSeen, ...rest } = await news.record(one);
      assert.deepEqual(rest, before, 'the kind and the bot stay in the record');
      if (shown.at(-1) === 0) return assert.equal(noBot, undefined);
      assert.ok(Date.parse(noBot.at) <= news.world.now(), noBot.at);
      const { kind, bot } = await news.world.core().look(one.name);
      assert.deepEqual([kind, bot], ['attached', null], 'shown as having no bot');
      assertNoBotText(news.shown[0], one, 'Ranger');
    });
  }

  test('the list: asked for at the first pass and then at most once in five minutes, one for all, and only lists count', async (t) => {
    const news = await begin(t, 2);
    news.orca(GONE);
    await news.pass();
    assert.deepEqual(news.askedOrca(), ['bot list']);
    for (let i = 0; i < 19; i += 1) await news.pass(15 * SECOND);
    assert.deepEqual([news.askedOrca().length, news.shown], [1, []], 'after 4:45 minutes');

    news.orca(FAILS);
    assert.equal((await news.pass(16 * SECOND)).problems.length, 1, 'a list that fails is a text for the log');
    assert.equal(news.askedOrca().length, 2);
    news.orca({ fails: null });
    await news.pass(15 * SECOND);
    assert.equal(news.askedOrca().length, 2, 'also after one that failed');
    assert.deepEqual(await news.lists(GONE, GONE), [0, 2]);
    assert.deepEqual(news.askedOrca(), Array(4).fill('bot list'));
  });

  test('gone: the count of a bot that no Codespace has any more is forgotten', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    const nowIts = async (bot) => {
      news.orca(HERE);
      await news.world.core().nameBot(one.name, { bot: bot.id });
    };
    await news.lists(GONE, GONE);
    await nowIts(ZOE);
    await news.lists(GONE);
    await nowIts(RANGER);
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [0, 0, 1], 'one short list is no proof, three are');
  });

  test('the list failed: each answer says so until the next good list, and the list is not asked for more often', async (t) => {
    const news = await begin(t);
    news.orca(FAILS);
    const { problems } = await news.pass();
    assert.equal(problems.length, 1);
    news.orca({ fails: null, ...HERE });
    for (let i = 0; i < 3; i += 1) assert.deepEqual((await news.pass(15 * SECOND)).problems, problems);
    assert.equal(news.askedOrca().length, 1);
    for (const ms of [5 * MINUTE, 15 * SECOND]) assert.deepEqual((await news.pass(ms)).problems, [], 'after a good one');
  });

  test('the list failed: with no record that names a bot any more, that is over', async (t) => {
    const news = await begin(t);
    news.orca(FAILS);
    assert.equal((await news.pass()).problems.length, 1);
    fs.rmSync(news.all[0].file);
    assert.deepEqual(await news.pass(15 * SECOND), { told: [], problems: [] });
  });

  // --- What the person hears ---

  test('told: once for each Codespace of the same bot, on or off, and the answer says which', async (t) => {
    const news = await begin(t, 3);
    const [on, off, other] = news.all;
    await news.note(off, { power: 'off', kind: 'standalone' });
    news.world.turnOff(off.name);
    await news.note(other, { bot: { id: ZOE.id, name: ZOE.name } });
    assert.deepEqual(await news.lists(GONE, GONE), [0, 0]);
    const { told, problems } = await news.pass(5 * MINUTE + SECOND);
    assert.deepEqual(told.map(({ id, event }) => [Number(id), event]).sort(), [[on.id, 'no-bot'], [off.id, 'no-bot']].sort());
    assert.deepEqual(problems, []);
    assert.equal(news.shown.length, 2);
    for (const one of [on, off]) assertNoBotText(news.shown.find((text) => text.includes(one.repository)) ?? '', one, 'Ranger');
    assert.equal((await news.record(other)).noBot, undefined);
    assert.deepEqual(await news.pass(15 * SECOND), { told: [], problems: [] });
  });

  test('told once: another core tells it to nobody again', async (t) => {
    const news = await begin(t, 2);
    const [, old] = news.all;
    await news.note(old, NO_BOT);
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [1, 1, 2]);
    news.core = news.world.core();
    assert.deepEqual(await news.lists(GONE, GONE, GONE, GONE), [2, 2, 2, 2]);
  });

  test('no bot was ever named, as before 6.1: told once GitHub showed the Codespace, once, without a question to Orca', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    await news.note(one, NO_BOT);
    news.isSeen = false;
    assert.deepEqual(await news.pass(), { told: [], problems: [] }, 'GitHub may have it no longer');
    await news.see();
    assert.deepEqual(await news.pass(5 * MINUTE + SECOND), { told: [], problems: [] }, 'that was too long ago');
    news.isSeen = true;
    const { told } = await news.pass();
    assert.deepEqual(told.map(({ id, event, to }) => [Number(id), event, to]), [[one.id, 'no-bot', 'person']]);
    assertNoBotText(news.shown[0], one);
    assert.match(news.shown[0], /\bno(?:t|body)?\b/i);
    await news.pass(15 * SECOND);
    await news.pass(6 * MINUTE);
    assert.deepEqual([news.shown.length, news.askedOrca()], [1, []]);
  });

  test('its bot is gone, and GitHub did not show the Codespace for 5 minutes: the person hears it when it does', async (t) => {
    const news = await begin(t);
    news.isSeen = false;
    assert.deepEqual(await news.lists(GONE, GONE, GONE, GONE), [0, 0, 0, 0]);
    await news.see();
    assert.equal((await news.pass(5 * MINUTE)).told.length, 1, '5 minutes are not too long');
    assertNoBotText(news.shown[0], news.all[0], 'Ranger');
  });

  test('not shown: the next pass tries again until it is, without a new list, and then no more', async (t) => {
    const news = await begin(t);
    news.show = notShown;
    await news.lists(GONE, GONE, GONE);
    assert.notEqual((await news.record(news.all[0])).noBot, undefined);
    const { told, problems } = await news.pass(15 * SECOND);
    assert.deepEqual([told, problems.length], [[], 1]);
    const asked = news.askedOrca().length;

    news.show = () => {};
    assert.equal((await news.pass(15 * SECOND)).told.length, 1);
    assert.deepEqual(await news.pass(15 * SECOND), { told: [], problems: [] });
    assert.deepEqual([news.shown.length, news.askedOrca().length], [1, asked]);
  });

  test('not shown before the worker ended: the next core tells it, once', async (t) => {
    const news = await begin(t);
    news.show = notShown;
    await news.lists(GONE, GONE, GONE);
    news.show = () => {};
    news.core = news.world.core();
    assert.equal((await news.lists(GONE, GONE, GONE, GONE)).at(-1), 1);
  });

  test('shown, and the record cannot be written after it: the next pass does not show it again, and notes it', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    await news.lists(GONE, GONE);
    let good;
    news.show = () => {
      good = news.text(one);
      fs.writeFileSync(one.file, good.slice(0, 40));
    };
    const { problems } = await news.pass(5 * MINUTE + SECOND);
    assert.deepEqual([news.shown.length, problems.length], [1, 1]);
    fs.writeFileSync(one.file, good);

    news.show = () => {};
    assert.deepEqual((await news.pass(15 * SECOND)).problems, []);
    news.core = news.world.core();
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [1, 1, 1], 'also by another core');
  });

  // --- The bot comes back, or has another name ---

  test('the bot is there again: it is its bot as before, and when it is gone once more that is told again', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    assert.deepEqual(await news.lists(GONE, GONE, GONE, HERE), [0, 0, 1, 1]);
    assert.equal((await news.record(one)).noBot, undefined);
    assert.deepEqual((await news.world.core().look(one.name)).bot, { id: RANGER.id, name: 'Ranger' });
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [1, 1, 2]);
  });

  test('the bot has another name: the record gets it and nothing is told; when it goes, the text has the last name', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    const name = 'Zoë & Co. "x" $& $1';
    assert.deepEqual(await news.lists({ bots: [ZOE, { ...RANGER, name }] }), [0]);
    assert.deepEqual((await news.record(one)).bot, { id: RANGER.id, name });
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [0, 0, 1]);
    assertNoBotText(news.shown[0], one, name);
  });

  test('another bot is named: nothing more is told of the old one, and when the new one goes, that is told', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    await news.lists(GONE, GONE, GONE);
    await news.world.core().nameBot(one.name, { bot: ZOE.id }); // from a tool, in another process
    const { noBot, bot } = await news.record(one);
    assert.deepEqual([noBot, bot], [undefined, { id: ZOE.id, name: ZOE.name }]);
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [1, 1, 1]);
    const onlyRanger = { bots: [RANGER] };
    assert.deepEqual(await news.lists(onlyRanger, onlyRanger, onlyRanger), [1, 1, 2]);
    assertNoBotText(news.shown[1], one, ZOE.name);
  });

  test('the bot is there again while the notification is on its way: nothing is noted, so the next time it is gone is told', async (t) => {
    const news = await begin(t);
    const [one] = news.all;
    const before = await news.record(one);
    await news.lists(GONE, GONE);
    news.show = async () => {
      news.show = () => {};
      news.orca(HERE);
      await news.world.core().tellNews({ tell: notShown }); // another process sees it first
    };
    await news.pass(5 * MINUTE + SECOND);
    assert.equal(news.shown.length, 1);
    const { lastSeen, ...rest } = await news.record(one);
    assert.deepEqual(rest, before);
    assert.equal((await news.lists(HERE, GONE, GONE, GONE)).at(-1), 2);
  });

  for (const [name, bots] of [
    ['which has the old one no more, for the third time', GONE.bots],
    ['which has the old one under another name', [ZOE, { ...RANGER, name: 'Ranger the 2nd' }]],
  ]) {
    test(`another bot is named while Orca is asked for the list, ${name}: the new one stays`, async (t) => {
      const news = await begin(t);
      const [one] = news.all;
      await news.lists(GONE, GONE);
      news.orca({ bots });
      news.world.change((state) => { state.holdAt = 'orca bot list'; });
      const pass = news.pass(5 * MINUTE + SECOND);
      await news.world.reached('orca bot list', pass);
      await news.world.core().nameBot(one.name, { bot: ZOE.id });
      const named = await news.record(one);
      assert.equal(named.bot.id, ZOE.id);
      news.world.release('orca bot list');
      assert.deepEqual(await pass, { told: [], problems: [] });
      assert.deepEqual(await news.record(one), named);
    });
  }

  for (const [name, happen] of [
    ['the bot is there again', (news) => news.lists(HERE)],
    ['another bot is named', (news, one) => news.world.core().nameBot(one.name, { bot: ZOE.id })],
  ]) {
    test(`${name}: what was told of other events stays in the record`, async (t) => {
      const news = await begin(t);
      const [one] = news.all;
      await news.core.newConnections();
      await news.pass(); // its bot gets the letter that it is ready
      const { news: other } = await news.record(one);
      assert.ok(other && Object.keys(other).length > 0, 'what was told of its connection is in the record');
      assert.deepEqual(await news.lists(GONE, GONE, GONE), [0, 0, 1]);
      await happen(news, one);
      assert.deepEqual((await news.record(one)).news, other);
    });
  }

  // --- Records that are in the way ---

  test('a damaged record is left alone, and the others are told', async (t) => {
    const news = await begin(t, 2);
    const [damaged, one] = news.all;
    fs.writeFileSync(damaged.file, news.text(damaged).slice(0, 40));
    const before = news.text(damaged);
    assert.deepEqual(await news.lists(GONE, GONE, GONE), [0, 0, 1]);
    assertNoBotText(news.shown[0], one, 'Ranger');
    assert.equal(news.text(damaged), before);
  });

  test('a record that is deleted during the pass does not come back, whether before or while the person is told', async (t) => {
    const news = await begin(t, 3);
    const [first, second, third] = news.all;
    await news.lists(GONE, GONE);
    news.world.change((state) => { state.holdAt = 'orca bot list'; });
    news.show = (title, body) => { if (`${title}\n${body}`.includes(second.repository)) fs.rmSync(second.file); };
    const pass = news.pass(5 * MINUTE + SECOND);
    await news.world.reached('orca bot list', pass);
    fs.rmSync(first.file);
    news.world.release('orca bot list');
    await pass;
    await news.pass(15 * SECOND);
    assert.deepEqual([first, second, third].map(({ file }) => fs.existsSync(file)), [false, false, true]);
    assert.deepEqual([first, third].map(({ repository }) => news.shown.filter((text) => text.includes(repository)).length), [0, 1]);
  });

  test('a record that cannot be written now holds up no other one, and is told later, once', async (t) => {
    const news = await begin(t, 2);
    const [busy, one] = news.all;
    for (const each of news.all) await news.note(each, NO_BOT);
    await news.see(); // while the record can still be written
    const holder = await startChild(t, 'hold', { ...news.world.childOptions, id: busy.id });
    holder.go();
    await holder.said('holding');
    // The locks of the pass wait on a clock that only this test moves.
    const clock = makeLockClock(t);
    news.core = news.world.core({ lockClock: clock });

    let settled = false;
    const pass = news.pass().finally(() => {
      settled = true;
    });
    pass.catch(() => {}); // looked at below
    await until(() => clock.waits() > 0 || settled, 'the pass to wait for the busy record');
    assert.ok(!settled, 'the pass waits for the busy record');
    // Its wait is over, and the lock is still held: the pass goes on to its end, and waits for it no more.
    clock.tick(1_000);
    await clock.triedAgain(() => settled);
    assert.ok(settled, 'the pass ended, though the busy record is still locked');
    assert.deepEqual(news.shown.map((text) => text.includes(one.repository)), [true], 'the other one is told while the first is locked');
    assert.equal((await pass).problems.length, 1);

    holder.letGo();
    await holder.done();
    await news.pass(15 * SECOND);
    await news.pass(15 * SECOND);
    assert.deepEqual(news.all.map(({ repository }) => news.shown.filter((text) => text.includes(repository)).length), [1, 1]);
  });

  test('a record that is busy just when its news is told holds the pass up for a moment only', async (t) => {
    const news = await begin(t);
    const [busy] = news.all;
    news.orca(GONE);
    await news.note(busy, { noBot: { at: new Date(news.world.now()).toISOString() } }); // known, and not told yet
    await news.see(); // while the record can still be written
    const holder = await startChild(t, 'hold', { ...news.world.childOptions, id: busy.id });
    holder.go();
    await holder.said('holding');
    // The locks of the pass wait on a clock that only this test moves.
    const clock = makeLockClock(t);
    news.core = news.world.core({ lockClock: clock });
    let settled = false;
    const pass = news.pass().finally(() => {
      settled = true;
    });
    pass.catch(() => {}); // looked at below
    await until(() => clock.waits() > 0 || settled, 'the pass to wait for the busy record');
    // A second, and not a moment less.
    clock.tick(999);
    await clock.triedAgain(() => settled);
    assert.ok(!settled, 'the pass still waits for the busy record');
    clock.tick(1);
    await clock.triedAgain(() => settled);
    assert.ok(settled, 'the pass gave up on the busy record after a second');
    assert.equal((await pass).problems.length, 1);

    holder.letGo();
    await holder.done();
    await news.pass(15 * SECOND);
    assert.equal(news.shown.length, 1);
  });
});
