// Issue 6, task 6.2: what a bot hears, and when (specs/bots, "News for the bot", "News is told once and is
// not lost", "Work goes there with Orca's own means", "The bot is gone"). Seam: `createCore(...).tellNews`,
// after the real round, stop, start and look for connections. `gh` and `orca` are stand-ins. How a letter
// goes out, and what happens when it does not, has its own tests (core-news-letter).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { sshHost, server } from './helpers/notice-place.js';
import { assertNews, iso, left, makeNewsPlace, notShown, onSince, SILENT, whyOf } from './helpers/news-place.js';
import { botOf, failsWith, HOUR, makeWorld, MINUTE, ORGANIZATION, RANGER, SECOND } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);
const NO_BOT = { kind: undefined, bot: undefined }; // a record from before 6.1
const ZOE = botOf('0b9f6c1e-2d3a-4c5b-8e7f-1a2b3c4d5e6f', 'Zoë');
const QUIET = { told: [], problems: [] };
const one = ({ all }) => all[0];

describe('ready', { concurrency: 6 }, () => {
  test('attached: its bot gets one letter with the server, the way to start a worker there, and what such a worker does not have', async (t) => {
    const place = await makeNewsPlace(t);
    assert.deepEqual(await place.pass(), QUIET, 'not connected yet');
    await place.connects();
    assert.deepEqual(await place.pass(15 * SECOND), { told: ['cs-one ready bot'], problems: [] });
    const [letter, ...more] = place.letters();
    assert.deepEqual([letter.to, more, place.shown], [`bot:${RANGER.id}`, [], []]);
    assertNews('attached', one(place), { letter });

    assert.deepEqual(await place.pass(15 * SECOND), QUIET);
    place.newCore();
    assert.deepEqual(await place.pass(HOUR), QUIET, 'nor by another core');
    assert.equal(place.letters().length, 1);
  });

  test('standalone: the steps with which the person makes a bot there, and that the managing bot starts and stops it', async (t) => {
    const place = await makeNewsPlace(t, { record: { kind: 'standalone' } });
    await place.connects();
    assert.deepEqual((await place.pass()).told, ['cs-one ready bot']);
    const [letter] = place.letters();
    assertNews('standalone', one(place), { letter });
  });

  test("the server has a name of its own: the text has that name, and the command the server's id", async (t) => {
    const place = await makeNewsPlace(t);
    const { host, environment } = one(place);
    place.orca({ environments: [server(host, { name: 'server that the person named' })] });
    await place.connects();
    assert.equal((await place.record(one(place))).connected.name, 'server that the person named');
    await place.pass();
    assertNews('attached', { ...one(place), environment }, { letter: place.letters()[0] }, { server: 'server that the person named' });
  });

  test("connected before 6.2, so the record has no name of the server: the text has the server's id", async (t) => {
    const place = await makeNewsPlace(t);
    const { path, environment } = one(place);
    await place.note(one(place), { connected: { at: iso(place.world.now()), path, server: environment } });
    assert.deepEqual((await place.pass()).told, ['cs-one ready bot']);
    assertNews('attached', one(place), { letter: place.letters()[0] }, { server: environment });
  });

  for (const name of ['', '   ']) {
    test(`the name of the server is ${name ? 'blank' : 'empty'}: the text has the server's id`, async (t) => {
      const place = await makeNewsPlace(t, { record: { kind: 'standalone' } }); // no command, which has the id in any case
      await place.connects();
      await place.note(one(place), { connected: { ...(await place.record(one(place))).connected, name } });
      assert.deepEqual((await place.pass()).told, ['cs-one ready bot']);
      assertNews('standalone', one(place), { letter: place.letters()[0] }, { server: one(place).environment });
    });
  }

  /** The words of the command for a worker, as a shell reads them. `printf` stands in the place of `orca`. */
  function wordsOf({ text }) {
    const command = /^.*?\borca (orchestration worker-start\b.*)$/m.exec(text)?.[1];
    assert.ok(command, `the command in:\n${text}`);
    // Outside of quotes a shell takes <agent> for a file.
    const line = command.replace(/(?<=\s)<(\w+)>(?=[\s.]|$)/g, '$1');
    return execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${line}`], { encoding: 'utf8', env: { PATH: '/nowhere' } }).split('\n').slice(0, -1);
  }
  /** The value after this flag is one word: after it comes the next flag, or nothing. */
  function valueOf(words, flag) {
    const at = words.indexOf(flag);
    assert.ok(at >= 0, `${flag} in: ${words.join(' | ')}`);
    assert.match(words[at + 2] ?? '--', /^--/, `one word after ${flag} in: ${words.join(' | ')}`);
    return words[at + 1];
  }

  test("the folder and the server's id and name have a space, a quote and a link at the end: a shell reads each value as one word", async (t) => {
    for (const link of ['https://private.example/x', "https://private.example/it's", "ahttp://private.example/'"]) {
      const place = await makeNewsPlace(t);
      place.orca({ bots: [{ ...RANGER, paused: true }] });
      await place.note(one(place), { connected: { server: `env it's $(id) ${link}`, name: `Zoë's "own" ${link}`, path: `/workspaces/it's my \`id\` ${link}`, at: iso(place.world.now()) } });
      assert.deepEqual((await place.pass()).told, ['cs-one ready person']);
      for (const message of [place.letters()[0], place.shown[0]]) {
        const words = wordsOf(message);
        const [on, repo] = [valueOf(words, '--on'), valueOf(words, '--repo')];
        assert.ok(on.startsWith("env it's $(id) "), on);
        assert.ok(repo.startsWith("path:/workspaces/it's my `id` "), repo);
        assert.doesNotMatch(message.text, /private\.|:\/\//);
      }
    }
  });

  test('the longest names: the whole command, and all that a worker there does not have', async (t) => {
    const name = `${'n'.repeat(29)}-${'x'.repeat(30)}`;
    const long = {
      name, repository: `${'o'.repeat(39)}/${'r'.repeat(100)}`, path: `/workspaces/${'r'.repeat(100)}`, environment: '0b9f6c1e-2d3a-4c5b-8e7f-1a2b3c4d5e6f',
    };
    const place = await makeNewsPlace(t);
    place.orca({ bots: [{ ...RANGER, paused: true }] });
    // The host that the plugin names after the Codespace can be as long as that.
    await place.note(one(place), { name, repository: long.repository, connected: { server: long.environment, name, path: long.path, at: iso(place.world.now()) } });
    assert.deepEqual((await place.pass()).told, ['cs-one ready person']);
    for (const [what, message] of Object.entries({ letter: place.letters()[0], notification: place.shown[0] })) {
      assertNews('attached', { ...one(place), ...long }, { [what]: message }, { server: name }); // and at most 1000 characters
      const words = wordsOf(message);
      assert.deepEqual([valueOf(words, '--on'), valueOf(words, '--repo')], [long.environment, `path:${long.path}`]);
      assert.match(message.text, /\brules\b[^.]*\bskills\b[^.]*\bpermission settings\b[^.]*\btask\./, 'the whole sentence');
    }
  });

  test('the project lies in another folder there: the command names that one', async (t) => {
    const place = await makeNewsPlace(t);
    const { environment } = one(place);
    await place.note(one(place), { connected: { at: iso(place.world.now()), path: '/workspaces/custom/app', server: environment, name: 'cs-one' } });
    await place.pass();
    assertNews('attached', { ...one(place), path: '/workspaces/custom/app' }, { letter: place.letters()[0] });
  });

  test('off and on again with the same server: not told again; with another server it is', async (t) => {
    const place = await makeNewsPlace(t);
    const { host } = one(place);
    await place.connects();
    await place.pass();
    await place.goesOff();
    await place.pass();
    await place.goesOn();
    assert.deepEqual(await place.pass(), QUIET, 'the same server');

    place.orca({ hosts: [sshHost(host, { id: 't-again' })], environments: [server(host, { id: 'env-again', orcadDeployment: { sshTargetId: 't-again' } })] });
    await place.connects();
    assert.deepEqual((await place.pass()).told, ['cs-one ready bot']);
    assert.deepEqual(await place.pass(15 * SECOND), QUIET);
    assertNews('attached', { ...one(place), environment: 'env-again' }, { letter: place.letters().at(-1) });
  });

  test('connected, but it went off before a pass, or an order is there: told only when it is on', async (t) => {
    const place = await makeNewsPlace(t);
    const at = iso(place.world.now());
    await place.connects();
    await place.note(one(place), { power: 'stopping', order: { id: 'a1b2c3d4e5f60718', want: 'stop', at, by: 'bot', code: 'asked-by-bot', text: 'made up' } });
    assert.deepEqual(await place.pass(), QUIET, 'a stop is asked for');
    await place.note(one(place), { power: 'off', order: undefined });
    assert.deepEqual(await place.pass(), QUIET, 'off');
    await place.note(one(place), { power: 'on' });
    assert.deepEqual((await place.pass()).told, ['cs-one ready bot']);
  });
});

describe('the 12 hours end', { concurrency: 6 }, () => {
  test('told once when the set time before the end begins: the time, the minutes, the limit, and to have work pushed', async (t) => {
    const place = await makeNewsPlace(t);
    const end = place.world.now() + 31 * MINUTE;
    await place.onSince(left(31 * MINUTE));
    assert.deepEqual(await place.pass(), QUIET);
    assert.deepEqual(await place.pass(MINUTE - SECOND), QUIET, 'a second before');
    assert.deepEqual(await place.pass(SECOND), { told: ['cs-one ending bot'], problems: [] });
    assertNews('ending', one(place), { letter: place.letters()[0] }, { end, minutes: 30 });
    for (const minutes of [4, 4, 4]) {
      await place.round(minutes * MINUTE); // it is seen on, and the end stays the same
      assert.deepEqual(await place.pass(), QUIET);
    }
    place.newCore();
    assert.deepEqual(await place.pass(), QUIET, 'nor by another core');
    assert.equal(place.letters().length, 1);
  });

  for (const [name, change, isTold] of [
    ['another set time, and inside it', { settings: { tellBeforeEndMinutes: 45 }, ago: left(45 * MINUTE) }, true],
    ['another set time, and before it', { settings: { tellBeforeEndMinutes: 45 }, ago: left(46 * MINUTE) }, false],
    ['a shorter set time', { settings: { tellBeforeEndMinutes: 10 }, ago: left(11 * MINUTE) }, false],
    ['0 is never', { settings: { tellBeforeEndMinutes: 0 }, ago: left(SECOND) }, false],
    ['the last second', { ago: left(SECOND) }, true],
    ['the end is now', { ago: left(0) }, false],
    ['the end has passed', { ago: left(-MINUTE) }, false],
    ['since when it is on is not known', { on: { since: null, certainty: 'unknown' } }, false],
    ['nothing is known of when it was on', { on: undefined }, false],
    ['seen on 5 minutes ago', { seenAgo: 5 * MINUTE }, true],
    ['seen on longer ago', { seenAgo: 5 * MINUTE + SECOND }, false],
    ['off', { power: 'off' }, false],
    ['a stop is asked for', { power: 'stopping', order: { id: 'a1b2c3d4e5f60718', want: 'stop', by: 'person', code: 'asked', text: 'made up' } }, false],
  ]) {
    test(`${isTold ? 'told' : 'not told'}: ${name}`, async (t) => {
      const place = await makeNewsPlace(t);
      const { ago = left(20 * MINUTE), seenAgo = 0, order, ...record } = change;
      const at = iso(place.world.now());
      await place.note(one(place), { ...onSince(place.world.now(), ago), ...record, ...(order && { order: { ...order, at } }) });
      const seen = iso(place.world.now() - seenAgo);
      await place.note(one(place), { lastSeen: { state: 'Available', at: seen }, lastSeenOnAt: seen });
      assert.deepEqual((await place.pass()).told, isTold ? ['cs-one ending bot'] : []);
    });
  }

  test('from the start on GitHub to the letter, and again after the next start; an estimate is called one', async (t) => {
    const place = await makeNewsPlace(t);
    await place.goesOff();
    await place.pass();
    for (const count of [1, 2]) {
      await place.goesOn();
      const { on } = await place.record(one(place));
      assert.equal(on.certainty, 'seen');
      place.world.pass(left(21 * MINUTE)); // the computer slept, so it can have been off in between
      assert.deepEqual(await place.pass(), QUIET, 'GitHub was not asked since');
      await place.round();
      assert.equal((await place.record(one(place))).on.certainty, 'estimate');
      const end = Date.parse(on.since) + 12 * HOUR;
      const minutes = (end - place.world.now()) / MINUTE;
      assert.deepEqual((await place.pass()).told, ['cs-one ending bot'], `time ${count}`);
      const letter = place.letters().at(-1);
      assertNews('ending', one(place), { letter }, { end, minutes: `(?:${Math.floor(minutes)}|${Math.ceil(minutes)})` });
      assert.match(letter.text, /\bestimate|\bguess|\bnot (?:\w+ )?(?:sure|certain|known|exact)/i, 'since when it is on is only an estimate');
      await place.goesOff();
      assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
    }
  });

  test('what was seen is not called an estimate', async (t) => {
    const texts = await Promise.all(['seen', 'estimate'].map(async (certainty) => {
      const place = await makeNewsPlace(t);
      await place.onSince(left(20 * MINUTE), one(place), certainty);
      await place.pass();
      return place.letters()[0]?.text;
    }));
    assert.ok(texts[0] && texts[1]);
    assert.notEqual(texts[0], texts[1]);
  });

  test('the computer slept through the last minutes: only the stop is told', async (t) => {
    const place = await makeNewsPlace(t);
    await place.onSince(left(35 * MINUTE));
    await place.round();
    assert.deepEqual(await place.pass(), QUIET);
    place.world.pass(35 * MINUTE);
    place.world.turnOff(one(place).name);
    place.world.pass(HOUR);
    assert.deepEqual(await place.pass(), QUIET, 'awake, and no round yet');
    await place.round();
    assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
    assert.deepEqual(await place.minutes(2), []);
    assert.equal(place.letters().length, 1);
  });

  test('awake again before the end, but GitHub had stopped it: only the stop is told', async (t) => {
    const place = await makeNewsPlace(t);
    await place.onSince(left(HOUR));
    await place.round();
    place.world.pass(40 * MINUTE);
    place.world.turnOff(one(place).name);
    assert.deepEqual(await place.pass(), QUIET, 'what is known is from before the sleep');
    await place.round();
    assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
  });
});

describe('stopped', { concurrency: 6 }, () => {
  /** Told once, with the time and the reason of the record. */
  async function isTold(place, code, event = 'stopped') {
    const record = await place.record(one(place));
    assert.deepEqual([record.power, record.order, record.reason.code], ['off', undefined, code]);
    const before = place.letters().length;
    assert.deepEqual(await place.pass(), { told: ['cs-one stopped bot'], problems: [] });
    const [letter, ...more] = place.letters().slice(before);
    assert.deepEqual(more, []);
    assertNews(event, one(place), { letter }, { at: Date.parse(record.stoppedAt), why: whyOf(record) });
    assert.deepEqual(await place.minutes(3), []);
    place.newCore();
    assert.deepEqual(await place.pass(), QUIET, 'nor by another core');
    assert.equal(place.letters().length, before + 1);
  }

  test('for lack of work, by the plugin', async (t) => {
    const place = await makeNewsPlace(t);
    place.agents(one(place));
    assert.deepEqual([await place.round(), await place.round(5 * MINUTE)], [{ 'cs-one': 'not-yet' }, { 'cs-one': 'stopped' }]);
    await isTold(place, 'no-work', 'no work');
  });

  test('by GitHub or elsewhere', async (t) => {
    const place = await makeNewsPlace(t);
    await place.round();
    await place.goesOff();
    await isTold(place, 'stopped-elsewhere');
  });

  for (const [name, options] of [['the person', { by: 'person' }], ['nobody says who, so the person', undefined]]) {
    test(`asked for by ${name}`, async (t) => {
      const place = await makeNewsPlace(t);
      assert.equal((await place.world.core().stop(one(place).name, options)).status, 'stopped');
      await isTold(place, 'asked');
    });
  }

  test('asked for by its bot: not told, and the answer of the call is the same as for the person', async (t) => {
    const [byBot, byPerson] = await Promise.all(['bot', 'person'].map(async (by) => {
      const place = await makeNewsPlace(t);
      const answer = await place.world.core().stop(one(place).name, { by });
      return { place, answer };
    }));
    assert.deepEqual(byBot.answer, byPerson.answer);
    const { reason, power } = await byBot.place.record(one(byBot.place));
    assert.deepEqual([power, reason.code], ['off', 'asked-by-bot']);
    assert.deepEqual([await byBot.place.pass(), await byBot.place.minutes(3)], [QUIET, []]);
    assert.deepEqual([byBot.place.letters(), byBot.place.shown], [[], []]);
    assert.deepEqual((await byPerson.place.pass()).told, ['cs-one stopped bot'], 'and the other one is');
  });

  test('asked for by its bot, and ended by the worker only later: not told either', async (t) => {
    const place = await makeNewsPlace(t);
    const { world } = place;
    world.change((state) => { state.nextPowerOrders = Array(10).fill({ works: false }); });
    await failsWith(world.core().stop(one(place).name, { by: 'bot' }), 'stop-not-confirmed');
    assert.deepEqual(await place.pass(), QUIET, 'it is not stopped yet');
    world.turnOff(one(place).name);
    assert.deepEqual(await place.round(), { 'cs-one': 'stopped' });
    assert.equal((await place.record(one(place))).reason.code, 'asked-by-bot');
    assert.deepEqual(await place.pass(), QUIET);

    // The next stop is another one.
    await place.goesOn();
    await place.goesOff();
    assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
  });

  test('another word for who asks is refused before anything is asked', async (t) => {
    const place = await makeNewsPlace(t);
    const before = await place.record(one(place));
    for (const by of ['plugin', 'Bot', '', 7]) await failsWith(place.world.core().stop(one(place).name, { by }), 'bad-wish');
    assert.deepEqual([place.world.everyCall(), await place.record(one(place))], [[], before]);
  });

  test('each stop is a new one', async (t) => {
    const place = await makeNewsPlace(t);
    for (const count of [1, 2, 3]) {
      await place.goesOff();
      assert.deepEqual((await place.pass()).told, ['cs-one stopped bot'], `stop ${count}`);
      await place.goesOn();
      assert.deepEqual(await place.pass(), QUIET);
    }
    assert.equal(place.letters().length, 3);
  });

  test('on again before a pass could tell it: not told', async (t) => {
    const place = await makeNewsPlace(t);
    await place.goesOff();
    await place.goesOn();
    assert.deepEqual([await place.pass(), await place.minutes(2)], [QUIET, []]);
    await place.goesOff();
    assert.deepEqual((await place.pass()).told, ['cs-one stopped bot'], 'and the next one is');
  });

  for (const by of ['person', 'bot']) {
    test(`stopped once more right after its last stop, for which the ${by} had asked: that is not told`, async (t) => {
      const place = await makeNewsPlace(t);
      const { world } = place;
      await world.core().stop(one(place).name, { by });
      const first = by === 'person' ? ['cs-one stopped bot'] : [];
      assert.deepEqual((await place.pass()).told, first);
      world.pass(30 * SECOND);
      world.setCodespace(one(place).name, { state: 'Available', retention_expires_at: null, _course: [] });
      assert.deepEqual(await place.round(), { 'cs-one': 'stopped' });
      assert.equal((await place.record(one(place))).reason.code, 'held-off');
      assert.deepEqual([await place.pass(), await place.minutes(2)], [QUIET, []]);
      assert.deepEqual([world.stops().length, place.letters().length], [2, first.length]);
    });
  }

  test('a start that GitHub refuses: whoever asked has the answer, and the stop before it is not told again', async (t) => {
    const place = await makeNewsPlace(t);
    const { world } = place;
    await place.goesOff();
    await place.pass();
    world.trouble({ on: '/start$', kind: 'http', status: 402, message: 'Made up: pay first' });
    await failsWith(world.core().start(one(place).name), 'start-refused');
    assert.deepEqual([await place.pass(), await place.minutes(2)], [QUIET, []]);
    assert.equal(place.letters().length, 1);
  });

  test('off, and nobody saw it stop: a record that was off all the time is no news', async (t) => {
    const place = await makeNewsPlace(t);
    place.world.turnOff(one(place).name);
    await place.note(one(place), { power: 'off' });
    assert.deepEqual([await place.pass(), await place.minutes(2)], [QUIET, []]);
  });

  test('a deletion is at work: the word "off" in the record is no stop', async (t) => {
    const place = await makeNewsPlace(t, { allows: ['DELETE'] });
    const { world } = place;
    const { name, host } = one(place);
    const connection = [world.childOptions.ssh, host, 'bash', '-ls'];
    await place.round();
    const { id: planId } = await world.core().planDelete(name, { connection });
    // The sizes are not asked for, but the stand-in wants to know them.
    world.change((state) => { Object.assign(state, { holdAt: 'DELETE', codespaceMachines: [] }); });
    const deleting = world.core().delete({ planId, yes: 'yes, delete it', connection });
    await world.reached('DELETE', deleting);
    assert.equal((await place.record(one(place))).power, 'off');
    assert.deepEqual(await place.pass(), QUIET);
    world.release('DELETE');
    await deleting;
    assert.deepEqual([await place.pass(), place.letters(), place.shown], [QUIET, [], []]);
  });

  // --- A deletion takes an order away that was at work ---

  /** Stopped by its bot, so nobody is told; and that stop has its time in the record. */
  async function stoppedByItsBot(t, options) {
    const place = await makeNewsPlace(t, options);
    await place.round();
    assert.equal((await place.world.core().stop(one(place).name, { by: 'bot' })).status, 'stopped');
    assert.deepEqual(await place.pass(), QUIET);
    assert.equal(typeof (await place.record(one(place))).stoppedAt, 'string');
    return place;
  }
  const isStartedHere = async (place) => { await place.world.core().start(one(place).name); };
  const isStartedElsewhere = (place) => place.goesOn();
  /** Somebody started it on GitHub, and no round has seen that: the record goes on saying "off". */
  const isStartedUnseen = ({ world, all: [{ name }] }) => { world.turnOn(name); };
  /** Each begins a stop, and gives the promise of its end. */
  const byPerson = async (place) => [place.world.core().stop(one(place).name)];
  const forLackOfWork = async (place) => {
    place.agents(one(place));
    await place.round();
    place.world.pass(5 * MINUTE);
    return [place.world.core().round()];
  };

  for (const [name, starts, stops] of [
    ['started here, and a person asks for a stop', isStartedHere, byPerson],
    ['started elsewhere, and a person asks for a stop', isStartedElsewhere, byPerson],
    ['started here, and there is no work', isStartedHere, forLackOfWork],
    ['started elsewhere, which no round has seen, and a person asks for a stop', isStartedUnseen, byPerson],
  ]) {
    test(`stopped by its bot, ${name}; that stop is on its way when a deletion begins: no word of a stop`, async (t) => {
      const place = await stoppedByItsBot(t, { allows: ['POST', 'start', 'DELETE'] });
      const { world } = place;
      const { name: codespace, host } = one(place);
      const connection = [world.childOptions.ssh, host, 'bash', '-ls'];
      world.pass(MINUTE);
      await starts(place);
      world.change((state) => { state.holdAt = 'stop'; });
      const [stopping] = await stops(place);
      stopping.catch(() => {}); // the deletion takes it away
      await world.reached('stop', stopping);
      assert.equal((await place.record(one(place))).order?.want, 'stop', 'the stop is on its way');

      const { id: planId } = await world.core().planDelete(codespace, { connection });
      world.change((state) => { Object.assign(state, { holdAt: 'DELETE', codespaceMachines: [] }); });
      const deleting = world.core().delete({ planId, yes: 'yes, delete it', connection });
      await world.reached('DELETE', deleting);
      assert.deepEqual([await place.pass(), await place.minutes(2)], [QUIET, []]);
      place.newCore();
      assert.deepEqual(await place.pass(), QUIET);
      world.release('DELETE');
      await deleting;
      world.release('stop');
      await stopping.catch(() => {});
      assert.deepEqual([await place.pass(), place.letters(), place.shown], [QUIET, [], []]);
    });
  }

  for (const [name, starts] of [['here', isStartedHere], ['elsewhere', isStartedElsewhere]]) {
    test(`started again ${name}: the record has no time of a stop while it is on`, async (t) => {
      const place = await stoppedByItsBot(t);
      place.world.pass(MINUTE);
      await starts(place);
      const { power, stoppedAt, usedAtStop } = await place.record(one(place));
      assert.deepEqual([power, stoppedAt, usedAtStop], ['on', undefined, undefined]);
    });
  }

  test('the creation stopped it because somebody else would pay: whoever asked for it has the answer', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION } });
    const { codespace } = await world.made(plan);
    assert.equal((await world.records.read(codespace.id)).record.power, 'off');
    const tell = () => assert.fail('the person is told');
    assert.deepEqual(await world.core().tellNews({ tell }), QUIET);
    assert.ok(!world.journal().some(({ command }) => command === 'orchestration send'));
  });
});

describe('GitHub has it no longer', { concurrency: 6 }, () => {
  for (const how of ['404', 'Deleted']) {
    test(`it was on (${how}): one "stopped" that says so, and nothing of a start`, async (t) => {
      const place = await makeNewsPlace(t);
      await place.round();
      if (how === '404') place.isGone();
      else place.world.setCodespace(one(place).name, { state: how });
      assert.deepEqual(await place.round(MINUTE), { 'cs-one': 'error gone' });
      assert.deepEqual(await place.pass(), { told: ['cs-one stopped bot'], problems: [] });
      assertNews('gone', one(place), { letter: place.letters()[0] });
      assert.deepEqual(await place.minutes(3), []);
      place.newCore();
      assert.deepEqual([await place.pass(6 * MINUTE), place.letters().length], [QUIET, 1]);
    });
  }

  test('it was off: nothing at all, with its bot, without one, and also when a start finds it gone', async (t) => {
    const place = await makeNewsPlace(t, { count: 3 });
    const { world } = place;
    const [withBot, without, started] = place.all;
    await place.note(without, NO_BOT);
    for (const each of place.all) {
      world.turnOff(each.name);
      const lastSeen = { state: 'Shutdown', at: iso(world.now() - HOUR) };
      await place.note(each, { power: 'off', on: null, lastSeen });
      place.isGone(each);
    }
    const order = { id: 'a1b2c3d4e5f60718', want: 'start', at: iso(world.now()), by: 'person', code: 'started', text: 'made up', lastUsedAt: null };
    await place.note(started, { order });
    assert.equal((await place.round())['cs-three'], 'error gone');
    assert.deepEqual([await place.pass(), await place.minutes(3)], [QUIET, []]);
    place.orca({ bots: [ZOE] }); // and now the bot goes too
    for (let i = 0; i < 4; i += 1) assert.deepEqual(await place.pass(5 * MINUTE + SECOND), QUIET);
    assert.notEqual((await place.record(withBot)).noBot, undefined);
    assert.deepEqual([place.letters(), place.shown], [[], []]);
  });

  // Issue 57, point 4: the one above sees it stopped an hour ago, so its bot is missed when that is old.
  for (const how of ['404', 'gone from the list']) {
    test(`it was off and seen stopped a minute ago, is deleted on GitHub (${how}), and its bot goes in the same five minutes: no question which bot shall have it`, async (t) => {
      const place = await makeNewsPlace(t);
      const { world } = place;
      place.orca({ bots: [ZOE] }); // Ranger is missed by the first two lists, the third comes after the deletion
      assert.deepEqual(await place.pass(), QUIET);
      assert.deepEqual(await place.pass(5 * MINUTE + SECOND), QUIET);
      world.pass(4 * MINUTE);
      world.turnOff(one(place).name);
      await place.note(one(place), { power: 'off', on: null, lastSeen: { state: 'Shutdown', at: iso(world.now()) } });
      if (how === '404') place.isGone();
      else world.change((state) => { state.codespaces = state.codespaces.filter(({ name }) => name !== one(place).name); });
      assert.equal((await place.round(SECOND))['cs-one'], 'off');

      const told = [...(await place.pass(MINUTE)).told, ...(await place.pass(15 * SECOND)).told, ...await place.minutes(2)];
      assert.notEqual((await place.record(one(place))).noBot, undefined, 'the third list without its bot came within the five minutes');
      assert.deepEqual([told, place.letters(), place.shown], [[], [], []]);
    });
  }

  test('it was off, the list of another account lacked it while its bot went, and a minute later the right account is back: the question which bot shall have it comes at that round', async (t) => {
    const place = await makeNewsPlace(t);
    const { world } = place;
    const signInAs = (login) => world.change((state) => { state.account = { ...state.account, login }; });
    place.orca({ bots: [ZOE] }); // Ranger is missed by the first two lists, the third comes while the other account is signed in
    assert.deepEqual(await place.pass(), QUIET);
    assert.deepEqual(await place.pass(5 * MINUTE + SECOND), QUIET);
    world.pass(4 * MINUTE);
    world.turnOff(one(place).name);
    await place.note(one(place), { power: 'off', on: null, lastSeen: { state: 'Shutdown', at: iso(world.now()) } });
    signInAs('octo-other');
    assert.equal((await place.round(SECOND))['cs-one'], 'off');
    assert.deepEqual(await place.pass(MINUTE), QUIET, 'not while GitHub may have it no longer');
    assert.notEqual((await place.record(one(place))).noBot, undefined, 'the third list without its bot came');

    signInAs('octo-person');
    assert.equal((await place.round(SECOND))['cs-one'], 'off');
    assert.deepEqual((await place.pass()).told, ['cs-one no-bot person'], 'at the first round that sees it again');
    assert.deepEqual(await place.minutes(5), [], 'and once');
  });

  test('it was on and never had a bot: the person hears one "stopped", and nothing of a missing bot', async (t) => {
    const place = await makeNewsPlace(t, { record: NO_BOT });
    place.isGone();
    assert.deepEqual(await place.pass(), QUIET, 'GitHub did not show it, so nothing is asked for it');
    assert.deepEqual(await place.round(MINUTE), { 'cs-one': 'error gone' });
    assert.deepEqual((await place.pass()).told, ['cs-one stopped person']);
    assertNews('gone', one(place), { notification: place.shown[0] });
    assert.deepEqual([await place.minutes(3), place.letters()], [[], []]);
  });

  test('its bot goes in the same minutes: still only the one "stopped"', async (t) => {
    const place = await makeNewsPlace(t);
    place.orca({ bots: [ZOE] });
    await place.pass();
    await place.pass(5 * MINUTE + SECOND);
    await place.round(4 * MINUTE);
    place.isGone();
    await place.round(MINUTE);
    const told = [...(await place.pass(2 * SECOND)).told, ...(await place.pass(15 * SECOND)).told, ...await place.minutes(2)];
    assert.notEqual((await place.record(one(place))).noBot, undefined, 'the third list without it was in time');
    assert.deepEqual(told, ['cs-one stopped person']);
  });
});

describe('not known whether there is work', { concurrency: 6 }, () => {
  /** The minutes from now on in which it was told; the record says since when it is due. */
  async function whileSilent(place, count) {
    const told = [];
    let due = null;
    place.orcaIsSilent(true);
    for (let i = 1; i <= count; i += 1) {
      await place.round(MINUTE);
      if ((await place.record(one(place))).reason.tell) due ??= i;
      told.push(...(await place.pass()).told.map((what) => `${i}: ${what}`));
    }
    assert.ok(due > 5 && due < count, `due in minute ${due}, which is not at once`);
    return { told, expected: [`${due}: cs-one not-known bot`] };
  }

  test('told once when it lasts for the set time, and again only when it could tell in between', async (t) => {
    const place = await makeNewsPlace(t);
    await place.round();
    const first = await whileSilent(place, 14);
    assert.deepEqual(first.told, first.expected);
    assertNews('not-known', one(place), { letter: place.letters()[0] }, { why: whyOf(await place.record(one(place))) });
    place.newCore();
    assert.deepEqual(await place.minutes(2), [], 'nor by another core');

    place.orcaIsSilent(false);
    assert.deepEqual(await place.minutes(2), []);
    const second = await whileSilent(place, 14);
    assert.deepEqual(second.told, second.expected);
    assert.equal(place.letters().length, 2);
  });

  test('the computer sleeps, and afterwards it is still not known: that is the same time', async (t) => {
    const place = await makeNewsPlace(t);
    await place.round();
    const first = await whileSilent(place, 12);
    assert.deepEqual(first.told, first.expected);
    place.world.pass(HOUR);
    const second = await whileSilent(place, 14);
    assert.deepEqual([second.told, place.letters().length], [[], 1]);
  });

  test('it was off in between: that is a new time', async (t) => {
    const place = await makeNewsPlace(t);
    await place.round();
    const first = await whileSilent(place, 12);
    assert.deepEqual(first.told, first.expected);
    await place.goesOff();
    assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
    await place.goesOn();
    assert.deepEqual(await place.pass(), QUIET);
    const second = await whileSilent(place, 14);
    assert.deepEqual(second.told, second.expected);
  });

  test('the look there fails, before and after a gap in the rounds: that is the same time; after a look that tells it is a new one', async (t) => {
    const place = await makeNewsPlace(t);
    const code = async () => (await place.record(one(place))).reason.code;
    /** One round and one pass. Four minutes are no gap yet: with one round for each, the test needs few programs. */
    async function step() {
      await place.round(4 * MINUTE);
      return (await place.pass()).told;
    }
    /** Steps until the record says that it is due, and one more. Gives what was told and the reasons on the way. */
    async function untilDue() {
      const [told, codes] = [[], new Set()];
      for (let left = 10, after = 2; after > 0; left -= 1) {
        assert.ok(left > 0, `it gets due, after ${[...codes]}`);
        told.push(...(await step()));
        codes.add(await code());
        if ((await place.record(one(place))).reason.tell) after -= 1;
      }
      return { told, codes: [...codes] };
    }
    place.agents(one(place));
    place.looksFail();
    await place.round();
    assert.deepEqual(await untilDue(), { told: ['cs-one not-known bot'], codes: ['not-yet', 'check-failed'] });
    assertNews('not-known', one(place), { letter: place.letters()[0] }, { why: whyOf(await place.record(one(place))) });

    place.world.pass(HOUR);
    assert.deepEqual(await untilDue(), { told: [], codes: ['not-yet', 'check-failed'] });

    const works = { tool: 'codex', name: 'the-one', state: 'working', since: '2026-12-22T17:00:00Z', confirmed: true, workspace: null, address: null };
    place.looks({ agents: [works] });
    for (let i = 0; i < 5 && (await code()) !== 'agents-work'; i += 1) assert.deepEqual(await step(), []);
    assert.equal(await code(), 'agents-work', 'this look tells');
    place.looksFail();
    assert.deepEqual(await untilDue(), { told: ['cs-one not-known bot'], codes: ['not-yet', 'check-failed'] });
    assert.deepEqual([place.letters().length, place.shown], [2, []]);
  });

  test('GitHub is silent, and its error names an address: the letter has the reason without the link', async (t) => {
    const place = await makeNewsPlace(t);
    await place.round();
    place.world.trouble({ ...SILENT, times: 1_000, message: 'Made up trouble, see https://docs.example/help or ask me@private.example' });
    const told = await place.minutes(13);
    assert.deepEqual(told.map((each) => each.replace(/^\d+: /, '')), ['cs-one not-known bot']);
    assertNews('not-known', one(place), { letter: place.letters()[0] }, { why: /GitHub did not say/ });
  });
});

describe('a record that cannot be read', { concurrency: 6 }, () => {
  const damage = (place, which = one(place)) => {
    const good = place.text(which);
    fs.writeFileSync(which.file, good.slice(0, 40));
    return () => fs.writeFileSync(which.file, good);
  };

  test('GitHub says that it is on: the person hears it once, with no letter, and again after it could be read', async (t) => {
    const place = await makeNewsPlace(t);
    let repair = damage(place);
    assert.deepEqual(await place.pass(), QUIET, 'the round finds it, and there was none');
    assert.deepEqual(await place.round(), { 'cs-one': 'unreadable' });
    assert.deepEqual(await place.pass(), { told: ['cs-one unreadable person'], problems: [] });
    assertNews('unreadable', one(place), { notification: place.shown[0] });
    assert.deepEqual(await place.minutes(2), []);
    place.newCore();
    assert.deepEqual(await place.minutes(2), [], 'nor by another core');

    repair();
    assert.deepEqual(await place.minutes(1), []);
    repair = damage(place);
    assert.deepEqual(await place.minutes(2), ['1: cs-one unreadable person']);
    repair();
    assert.deepEqual([place.shown.length, place.letters()], [2, []]);
  });

  test('off, or GitHub does not say: not told; off in between: told again', async (t) => {
    const place = await makeNewsPlace(t);
    const { world } = place;
    damage(place);
    world.trouble({ ...SILENT, times: 1 });
    assert.deepEqual(await place.minutes(1), [], 'GitHub gave no list');
    assert.deepEqual(await place.minutes(1), ['1: cs-one unreadable person']);
    world.trouble({ ...SILENT, times: 1 });
    assert.deepEqual(await place.minutes(2), [], 'a round without a list changes nothing');
    world.turnOff(one(place).name);
    assert.deepEqual(await place.minutes(2), []);
    world.turnOn(one(place).name);
    assert.deepEqual(await place.minutes(2), ['1: cs-one unreadable person']);
  });

  test('not shown: each pass tries again until it is; when it is well before that, nothing is told', async (t) => {
    const place = await makeNewsPlace(t);
    const repair = damage(place);
    place.show = notShown;
    await place.round();
    for (let i = 1; i <= 3; i += 1) {
      const { told, problems } = await place.pass(15 * SECOND);
      assert.deepEqual([told, problems.length, place.tried], [[], 1, i]);
    }
    place.show = () => {};
    place.newCore();
    assert.deepEqual((await place.pass()).told, ['cs-one unreadable person']);

    repair();
    await place.minutes(1);
    const again = damage(place);
    await place.round();
    again();
    assert.deepEqual(await place.minutes(1), []);
  });

  test('its record is deleted, or GitHub has it no longer: nothing is told any more', async (t) => {
    const place = await makeNewsPlace(t, { count: 2 });
    const [deleted, gone] = place.all;
    for (const each of place.all) damage(place, each);
    place.show = notShown;
    await place.round();
    assert.deepEqual((await place.pass()).told, []);
    assert.equal(place.tried, 2);
    place.show = () => {};
    fs.rmSync(deleted.file);
    place.isGone(gone);
    assert.deepEqual([await place.minutes(2), place.shown], [[], []]);
  });

  test('one of two: the other one still gets its letters', async (t) => {
    const place = await makeNewsPlace(t, { count: 2 });
    const [damaged, good] = place.all;
    damage(place, damaged);
    place.world.turnOff(good.name);
    await place.round();
    assert.deepEqual((await place.pass()).told, ['cs-one unreadable person', 'cs-two stopped bot']);
  });
});

describe('no bot: the news goes to the person', { concurrency: 6 }, () => {
  test('never named one: each thing is a notification at once, and no letter is tried', async (t) => {
    const place = await makeNewsPlace(t, { record: NO_BOT });
    await place.round();
    assert.deepEqual((await place.pass()).told, ['cs-one no-bot person']);
    await place.connects();
    assert.deepEqual((await place.pass()).told, ['cs-one ready person']);
    assertNews('no kind', one(place), { notification: place.shown.at(-1) });
    await place.onSince(left(20 * MINUTE));
    assert.deepEqual((await place.pass()).told, ['cs-one ending person']);
    assertNews('ending', one(place), { notification: place.shown.at(-1) }, { end: place.world.now() + 20 * MINUTE, minutes: 20 });
    await place.goesOff();
    assert.deepEqual(await place.pass(), { told: ['cs-one stopped person'], problems: [] });
    const record = await place.record(one(place));
    assertNews('stopped', one(place), { notification: place.shown.at(-1) }, { at: Date.parse(record.stoppedAt), why: whyOf(record) });
    assert.deepEqual([await place.pass(), place.letters()], [QUIET, []]);
  });

  for (const kind of ['attached', 'standalone']) {
    test(`${kind}, and its bot is gone: the same facts for the person; and a bot that is named later gets what comes then`, async (t) => {
      const place = await makeNewsPlace(t, { record: { kind, noBot: { at: '2026-12-22T16:00:00.000Z' } } });
      place.orca({ bots: [ZOE] });
      await place.connects();
      assert.deepEqual((await place.pass()).told, ['cs-one ready person'], 'GitHub did not show it yet, so the word that it has no bot waits');
      assertNews(kind, one(place), { notification: place.shown[0] });

      await place.world.core().nameBot(one(place).name, { bot: ZOE.id });
      assert.deepEqual(await place.pass(), QUIET, 'what the person knows is not told again');
      await place.goesOff();
      assert.deepEqual((await place.pass()).told, ['cs-one stopped bot']);
      assert.deepEqual(place.letters().map(({ to }) => to), [`bot:${ZOE.id}`]);
    });
  }

  test('not shown: each pass tries again, also of another core, and then it is told once', async (t) => {
    const place = await makeNewsPlace(t, { record: { noBot: { at: '2026-12-22T16:00:00.000Z' } } });
    place.orca({ bots: [ZOE] });
    await place.connects();
    place.show = notShown;
    for (let i = 1; i <= 3; i += 1) {
      const { told, problems } = await place.pass(15 * SECOND);
      assert.deepEqual([told, problems.length, place.tried], [[], 1, i]);
      place.newCore();
    }
    place.show = () => {};
    assert.deepEqual((await place.pass()).told, ['cs-one ready person']);
    assert.deepEqual([await place.pass(15 * SECOND), place.letters()], [QUIET, []]);
  });
});
