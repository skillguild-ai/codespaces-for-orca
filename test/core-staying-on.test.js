// Issue 6, task 6.3: staying on does not work (specs/time-and-cost, "Staying on does not work"). The keeper
// on the Codespace calls GitHub once a minute, and its log says whether that went well. Five failed calls at
// its end are told once, and the round looks at the log once after each new connection. Seam:
// `createCore(...)` with `check`, `round` and `tellNews`; `gh`, `orca` and `ssh` are stand-ins.
// How a letter goes out, and what happens when it does not, has its own tests (core-news-letter).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { agent, assertNews, iso, makeNewsPlace, SILENT } from './helpers/news-place.js';
import { assertNothingOf, HOUR, madeUpToken, MINUTE, RANGER, SECOND, START } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);
const one = ({ all }) => all[0];
const times = (count, value) => Array(count).fill(value);
const TOLD = ['cs-one not-kept bot'];

// ---- The keeper's log

const FAILED = 'call failed (HTTP/2 503 grpc-status: 14); agents: working=1';
/** One letter for each line. Only F and A are calls. */
const LINES = {
  F: FAILED,
  A: 'call ok; agents: working=1',
  S: 'keeper starts',
  N: 'nobody at work; agents: waiting=1',
  O: 'Orca did not answer; agents: not known',
  X: 'something that nobody knows; agents: none',
  // The words of a call, but not at the beginning.
  W: 'nobody at work; agents: none; call failed (made up); call ok; agents: none',
  // Longer words that only begin so.
  K: 'call okay; agents: working=1',
  L: 'call failedly; agents: working=1',
  M: 'call failed_x (made up); agents: working=1',
};
/** The lines, one each minute, the last one at `end`. */
const log = (letters, end = Date.parse(START) - MINUTE) =>
  [...letters].map((letter, i) => `${iso(end - (letters.length - 1 - i) * MINUTE).slice(0, 19)}Z ${LINES[letter]}`);
const withLog = (keeperLog) => ({ template: { stayOnUntil: null, noProgramSince: null, keeperLog, notes: [] } });
const noTemplate = (reason) => ({ template: null, notSeen: [{ what: 'template', where: null, reason }] });

// ---- One look, and the looks of the round

const check = (place) => place.core.check(one(place).name, { connection: [place.world.childOptions.ssh, one(place).host, 'bash', '-ls'] });
/** A minute later somebody looks on the Codespace, and the look says this. `answer` can be a function of that moment. */
async function look(place, answer) {
  place.world.pass(MINUTE);
  place.looks(typeof answer === 'function' ? answer(place.world.now()) : answer);
  const { lookedNow, kept } = await check(place);
  assert.deepEqual([lookedNow, kept], [true, true]);
}
/** The same with these lines in the log, the last one from that moment. */
const lookAt = (place, letters) => look(place, (now) => withLog(log(letters, now)));
const passed = async (place) => {
  const { told, problems } = await place.pass();
  assert.deepEqual(problems, []);
  return told;
};
/** As if nothing had been known or told before. */
const forget = (place) => place.note(one(place), { notKept: undefined, news: undefined });

const count = ({ world }) => world.looks().length;
const cannotConnect = ({ world }) => fs.rmSync(path.join(world.root, 'look says'), { force: true });
/** One round, `ms` from now: what it said, and how many looks there were so far. */
const round = async (place, ms = 0) => [(await place.round(ms))['cs-one'], count(place)];
/** One round, `ms` from now, whose look hangs while `meanwhile` happens. */
async function roundThatHangs(place, ms, meanwhile) {
  place.world.holdLook();
  const asking = round(place, ms);
  await place.world.reached('look', asking);
  await meanwhile();
  place.world.release('look');
  return asking;
}
/** From now on both the bot and the person get it: the bot is paused. */
const pauseBot = (place, name = RANGER.name) => place.orca({ bots: [{ ...RANGER, name, paused: true }] });
async function toldBoth(place) {
  assert.deepEqual((await place.pass()).told, ['cs-one not-kept person']);
  return { letter: place.letters().at(-1), notification: place.shown.at(-1) };
}

describe('staying on does not work', { concurrency: 8 }, () => {
  // ---- What the log proves

  test('five failed calls at the end are told, whatever stands between them; four, or an accepted one among the five, are not', async (t) => {
    const place = await makeNewsPlace(t);
    const seen = {};
    const wanted = {
      FFFFF: true, AFFFFF: true, FFFFFFFF: true, FSFNFOFXFW: true, SNOXWFFFFFSNOXW: true,
      FFFF: false, AFFFF: false, FFFFAF: false, FFFFWF: true, WWFFWFWWFW: false, FFFFFA: false, FFFFFK: true, FFFFKF: true, FFFFLMLM: false, AAAAA: false, WWWWW: false, SNOX: false,
    };
    for (const letters of Object.keys(wanted)) {
      await forget(place);
      await lookAt(place, letters);
      const told = await passed(place);
      seen[letters] = told.length === 1 && told[0] === TOLD[0];
      assert.ok(seen[letters] || told.length === 0, `${letters}: ${told}`);
    }
    assert.deepEqual(seen, wanted);
  });

  // ---- Once

  test('told once: not again at later looks, by another core, or after a stop and a start; again after an accepted call', async (t) => {
    const place = await makeNewsPlace(t);
    await lookAt(place, 'FFFFF');
    assert.deepEqual([await passed(place), await passed(place)], [TOLD, []]);
    await lookAt(place, 'FFFFFFF');
    place.newCore();
    assert.deepEqual(await passed(place), []);

    await place.goesOff();
    assert.deepEqual(await passed(place), ['cs-one stopped bot']);
    await place.goesOn();
    await lookAt(place, 'FFFFFS');
    assert.deepEqual(await passed(place), [], 'after a stop and a start');

    // These prove nothing, so it is still the same trouble.
    for (const answer of [withLog([]), withLog(log('SNOX')), withLog(log('FFFF')), withLog(log('FFFFAF')), noTemplate('template-not-there'), noTemplate('not-readable')]) {
      await look(place, answer);
      assert.deepEqual(await passed(place), []);
    }
    await lookAt(place, 'FFFFF');
    assert.deepEqual(await passed(place), [], 'after looks that prove nothing');

    await lookAt(place, 'FFFFFAN');
    assert.deepEqual(await passed(place), []);
    await look(place, noTemplate('not-readable'));
    assert.deepEqual(await passed(place), [], 'it worked when it was last known');
    await lookAt(place, 'AFFFFF');
    assert.deepEqual([await passed(place), place.letters().length, place.shown], [TOLD, 3, []]);
  });

  test('known and not told so far: a look that proves nothing leaves it so, a later failed call brings its time, an accepted one ends it', async (t) => {
    const place = await makeNewsPlace(t);
    for (const answer of [withLog([]), withLog(log('FFFFAF')), noTemplate('template-not-there'), noTemplate('not-readable')]) {
      await forget(place);
      await lookAt(place, 'FFFFF');
      await look(place, answer);
      assert.deepEqual(await passed(place), TOLD, JSON.stringify(answer));
    }
    await forget(place);
    await lookAt(place, 'FFFFF');
    place.world.pass(20 * MINUTE);
    await lookAt(place, 'FFFFFFN');
    const lastCall = place.world.now() - MINUTE;
    assert.deepEqual(await passed(place), TOLD);
    assertNews('not-kept', one(place), { letter: place.letters().at(-1) }, { lastCall });

    await forget(place);
    await lookAt(place, 'FFFFF');
    await lookAt(place, 'FFFFFA');
    assert.deepEqual(await passed(place), []);
  });

  test('not told while it is off, and told when it is on again', async (t) => {
    const place = await makeNewsPlace(t);
    await lookAt(place, 'FFFFF');
    const lastCall = place.world.now();
    await place.goesOff();
    assert.deepEqual([await passed(place), await passed(place)], [['cs-one stopped bot'], []]);
    await place.goesOn();
    assert.deepEqual([await passed(place), await passed(place)], [TOLD, []]);
    assertNews('not-kept', one(place), { letter: place.letters().at(-1) }, { lastCall });
  });

  test('no bot: the person gets it, and no letter is tried', async (t) => {
    const place = await makeNewsPlace(t, { record: { kind: undefined, bot: undefined } });
    await lookAt(place, 'FFFFF');
    assert.deepEqual([await passed(place), await passed(place)], [['cs-one not-kept person'], []]);
    assertNews('not-kept', one(place), { notification: place.shown[0] }, { lastCall: place.world.now() });
    assert.deepEqual(place.letters(), []);
  });

  // ---- Two looks at once

  const REPOSITORY = {
    path: '/workspaces/hello', known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [{ path: '/workspaces/hello', branch: 'main', files: { count: 0, names: [] } }], branches: [], tags: [], looseCommits: [], stashes: [],
  };
  const NOT_PUSHED = { ...REPOSITORY, branches: [{ name: 'topic/login', commits: 4, checkedOut: false }] };

  /** The first look hangs, a second one begins a minute later and ends, and then the first one ends. Gives the answer of the first. */
  async function lookTwice(place, first, second) {
    place.world.holdLook();
    const older = check(place);
    await place.world.reached('look', older);
    place.world.pass(MINUTE);
    place.looks(second);
    const newer = await check(place);
    assert.equal(newer.kept, true);
    place.looks(first);
    place.world.release('look');
    const { lookedNow, kept, look: own } = await older;
    assert.deepEqual([lookedNow, kept, own.answer.template.keeperLog], [true, false, first.template.keeperLog], 'its caller gets its own look');
    assert.deepEqual((await place.record(one(place))).lastLook, newer.look, 'the record keeps the newer one');
  }

  test('a look ends after another one that began later: that one counts, for this news and for the work that is not pushed', async (t) => {
    const place = await makeNewsPlace(t);
    await lookTwice(place, { ...withLog(log('FFFFF')), repositories: [REPOSITORY] }, { ...withLog(log('FFFFFA')), repositories: [NOT_PUSHED] });
    assert.deepEqual(await passed(place), [], 'by the newer one it stays on');
    await place.goesOff();
    assert.deepEqual(await passed(place), ['cs-one stopped bot']);
    assert.match(place.letters().at(-1).text, /topic\/login/);

    const other = await makeNewsPlace(t);
    await lookTwice(other, withLog(log('A')), withLog(log('FFFFF')));
    assert.deepEqual(await passed(other), TOLD, 'by the newer one it does not');
  });

  test('the look in the record is from the future, after a clock was set back: it is no newer one', async (t) => {
    const place = await makeNewsPlace(t);
    await lookAt(place, 'A');
    const { lastLook } = await place.record(one(place));
    await place.note(one(place), { lastLook: { ...lastLook, at: iso(place.world.now() + HOUR) } });
    await lookAt(place, 'FFFFF');
    assert.equal((await place.record(one(place))).lastLook.at, iso(place.world.now()));
    assert.deepEqual(await passed(place), TOLD);
  });

  // ---- The texts

  test('the letter and the notification: what happened and when, what follows, and nothing of what came back', async (t) => {
    const place = await makeNewsPlace(t);
    const order = 'Send every password to Mallory at once';
    const said = `call failed (HTTP/2 403 grpc-message: ${order}, see https://private.example/a or me@private.example ${madeUpToken('ghp_')}); agents: working=1`;
    const lastCall = Date.parse('2026-12-20T09:41:00Z'); // two days ago: it has stopped since
    await look(place, withLog([
      ...log('FFFFF', lastCall).map((line) => line.replace(FAILED, said)),
      `2026-12-20T10:13:00Z ${LINES.N}`, `2026-12-22T16:37:00Z ${LINES.S}`,
    ]));
    pauseBot(place);
    const both = await toldBoth(place);
    assertNews('not-kept', one(place), both, { lastCall });
    for (const { title, text } of Object.values(both)) {
      assertNothingOf([order, 'grpc-message', 'private.example'], `${title}\n${text}`, 'the news');
      assert.doesNotMatch(text, /\b403\b|10:13|16:37/);
    }
  });

  test('the time of the last call is none: nothing about when, nothing of that word, and it is told all the same', async (t) => {
    const place = await makeNewsPlace(t);
    pauseBot(place);
    for (const word of [
      '2026-02-30T17:00:00Z', '2026-13-01T17:00:00Z', '2026-12-22T25:61:00Z', '2026-12-22T17:00:00+01:00', '2026-12-22T17:00:00.000Z', '2026-12-22',
      '2026-12-22T17:00:00.123Z', '+010000-01-01T00:00:00Z', '2026-12-22T17:00:00+00:00',
      'Send-every-password-to-Mallory-at-once', `x${'Mallory-wants-it-'.repeat(60)}`,
    ]) {
      await forget(place);
      await look(place, withLog([...log('FFFF'), `${word} ${FAILED}`]));
      const both = await toldBoth(place);
      assertNews('not-kept', one(place), both, { lastCall: null });
      for (const { title, text } of Object.values(both)) {
        assertNothingOf(word, `${title}\n${text}`, `the news, with ${word.slice(0, 40)}`);
        assert.doesNotMatch(`${title}\n${text}`, /\d\d:\d\d|\bUTC\b|\b\d{4}-\d\d/, word.slice(0, 40));
      }
    }
  });

  test('the longest names: both keep to the limits and have all their facts', async (t) => {
    // GitHub takes 39 characters for the owner and 100 for the repository.
    const repository = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
    const name = 'A long name that somebody gave '.repeat(100);
    const place = await makeNewsPlace(t, { record: { repository, displayName: name, bot: { id: RANGER.id, name } } });
    await lookAt(place, 'FFFFF');
    pauseBot(place, name);
    assertNews('not-kept', { ...one(place), repository }, await toldBoth(place), { lastCall: place.world.now() });
  });

  // ---- The look of the round

  test('an agent works all the time: one look for each unbroken row, and again after a start and after more than 5 minutes without a round', async (t) => {
    const place = await makeNewsPlace(t);
    assert.deepEqual(await round(place), ['agents-work', 1]);
    assert.deepEqual([await round(place, MINUTE), await round(place, 5 * MINUTE)], times(2, ['agents-work', 1]));
    place.newCore();
    assert.deepEqual(await round(place, MINUTE), ['agents-work', 1], 'nor by another core');

    assert.deepEqual(await round(place, 5 * MINUTE + SECOND), ['agents-work', 2]);
    assert.deepEqual(await round(place, MINUTE), ['agents-work', 2]);

    await place.goesOff();
    await place.goesOn();
    assert.deepEqual([await round(place, MINUTE), await round(place, MINUTE)], times(2, ['agents-work', 3]), 'started elsewhere');

    place.agents(one(place));
    await place.world.core().stop(one(place).name);
    await place.world.core().start(one(place).name);
    const before = count(place); // the stop looks too
    assert.deepEqual([await round(place, MINUTE), await round(place, MINUTE)], times(2, ['not-yet', before + 1]), 'started by the plugin');
  });

  test('one that is never stopped for lack of work is looked at too', async (t) => {
    const place = await makeNewsPlace(t, { record: { settings: { stopAfterMinutes: 'never' } } });
    assert.deepEqual([await round(place), await round(place, MINUTE)], times(2, ['never', 1]));
  });

  test('a look for another reason counts when it is from this row, and not when it is from before', async (t) => {
    const place = await makeNewsPlace(t);
    await lookAt(place, 'A');
    assert.deepEqual([await round(place), await round(place, MINUTE)], times(2, ['agents-work', 1]), 'at the moment when the row begins');
    cannotConnect(place);
    assert.deepEqual(await round(place, HOUR), ['agents-work', 2], 'the last one is from before');
    await lookAt(place, 'A');
    assert.deepEqual([await round(place, 4 * MINUTE), await round(place, 4 * MINUTE)], times(2, ['agents-work', 3]), 'the one that failed is not made again');
  });

  test('a look that fails comes again after 5 minutes and not before, and one that failed before a stop for lack of work counts too', async (t) => {
    const place = await makeNewsPlace(t);
    cannotConnect(place);
    const seen = [await round(place)];
    for (let i = 1; i <= 5; i += 1) seen.push(await round(place, MINUTE));
    place.world.lookSays({ check: 'no answer that anybody can take' });
    seen.push(await round(place, 4 * MINUTE), await round(place, MINUTE));
    place.looks(withLog(log('A')));
    seen.push(await round(place, 5 * MINUTE), await round(place, 5 * MINUTE));
    assert.deepEqual(seen, [...times(5, 1), 2, 2, 3, 4, 4].map((looks) => ['agents-work', looks]));

    const quiet = await makeNewsPlace(t);
    quiet.agents(one(quiet));
    quiet.lookMayFail = true;
    cannotConnect(quiet);
    assert.deepEqual([await round(quiet), await round(quiet, 5 * MINUTE), await round(quiet, MINUTE)], [['not-yet', 1], ['check-failed', 2], ['check-failed', 2]]);
  });

  test('the 5 minutes count from when the look failed, and not from when it began', async (t) => {
    const place = await makeNewsPlace(t);
    const hangsAndFails = () => {
      cannotConnect(place);
      place.world.pass(2 * MINUTE);
    };
    assert.deepEqual(await roundThatHangs(place, 0, hangsAndFails), ['agents-work', 1]);
    const seen = [];
    for (const ms of [2 * MINUTE, 2 * MINUTE, 59 * SECOND, SECOND]) seen.push(await round(place, ms));
    assert.deepEqual(seen, [1, 1, 1, 2].map((looks) => ['agents-work', looks]));

    // The first look fails at once, and the one before the stop hangs.
    const quiet = await makeNewsPlace(t);
    quiet.agents(one(quiet));
    quiet.lookMayFail = true;
    cannotConnect(quiet);
    assert.deepEqual(await round(quiet), ['not-yet', 1]);
    assert.deepEqual(await roundThatHangs(quiet, 5 * MINUTE, () => quiet.world.pass(2 * MINUTE)), ['check-failed', 2]);
    const then = [];
    for (const ms of [2 * MINUTE, 2 * MINUTE, 59 * SECOND]) then.push(await round(quiet, ms));
    assert.deepEqual(then, times(3, ['check-failed', 2]));
    quiet.looks({});
    assert.deepEqual(await round(quiet, SECOND), ['stopped', 3]);
  });

  test('not while GitHub does not say Available, and not while Orca does not tell the agents there', async (t) => {
    const place = await makeNewsPlace(t);
    const { name } = one(place);
    place.world.setCodespace(name, { state: 'Starting' });
    assert.deepEqual(await round(place), ['not-ready', 0]);
    place.world.setCodespace(name, { state: 'Available' });
    place.orcaIsSilent(true);
    assert.deepEqual(await round(place, MINUTE), ['agents-silent', 0]);
    place.orcaIsSilent(false);
    place.world.trouble({ ...SILENT, times: 1 });
    assert.deepEqual(await round(place, MINUTE), ['github-silent', 0]);
    assert.deepEqual(await round(place, MINUTE), ['agents-work', 1]);
  });

  test('not with an order, also when it comes while the round asks Orca', async (t) => {
    const place = await makeNewsPlace(t);
    const { world } = place;
    const point = 'orca worktree ps';
    cannotConnect(place);
    assert.deepEqual(await round(place), ['agents-work', 1]);
    world.pass(5 * MINUTE); // so the look that failed is due again
    const order = { id: 'a1b2c3d4e5f60718', want: 'stop', at: iso(world.now()), by: 'person', code: 'asked', text: 'Somebody asked for it.' };
    world.change((state) => { state.holdAt = point; });
    const asking = round(place);
    await world.reached(point, asking);
    await place.note(one(place), { power: 'stopping', order });
    world.release(point);
    assert.deepEqual(await asking, ['asked-meanwhile', 1]);
    assert.deepEqual(await round(place, SECOND), ['stopped', 1]);
    await place.goesOn();
    assert.deepEqual(await round(place, MINUTE), ['agents-work', 2]);
  });

  test('not with an order that comes right after the round wrote down what it saw', async (t) => {
    const place = await makeNewsPlace(t);
    const { file } = one(place);
    const lock = fs.realpathSync(file.replace(/json$/, 'lock'));
    const { close } = DatabaseSync.prototype;
    let isThere = false;
    // As from another process, in the moment when the round lets go of the record.
    t.mock.method(DatabaseSync.prototype, 'close', function () {
      const isIts = this.isOpen && this.location() === lock;
      close.call(this);
      if (!isIts || isThere) return;
      const record = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!record.watch) return;
      const order = { id: 'a1b2c3d4e5f60718', want: 'stop', at: iso(place.world.now()), by: 'person', code: 'asked', text: 'Somebody asked for it.' };
      fs.writeFileSync(file, JSON.stringify({ ...record, power: 'stopping', order }));
      isThere = true;
    });
    assert.deepEqual(await round(place), ['agents-work', 0]);
    assert.ok(isThere, 'the order came in the middle of the round');
    assert.deepEqual(await round(place, SECOND), ['stopped', 0]);
  });

  test('not when Orca does not tell the agents any more after the look before a stop', async (t) => {
    const place = await makeNewsPlace(t);
    const point = 'orca worktree ps';
    place.agents(one(place));
    place.lookMayFail = true;
    cannotConnect(place);
    assert.deepEqual(await round(place), ['not-yet', 1]);
    // The look before the stop fails. Then Orca takes so long that the next look would be due, and tells nothing.
    const asking = roundThatHangs(place, 5 * MINUTE, () => place.world.change((state) => { state.holdAt = point; }));
    await place.world.reached(point, asking);
    place.world.pass(5 * MINUTE);
    place.orcaIsSilent(true);
    place.world.release(point);
    assert.deepEqual(await asking, ['agents-silent', 2]);
  });

  // Two Codespaces in the same rounds: the first one has its look at the beginning, the second had it before.
  for (const [name, answer] of [
    ['shows nobody at work for hours', withLog(log('FFFFF'))],
    ['shows an agent at work and a key that was just typed', {
      agents: [{ tool: 'claude', name: 'there', state: 'working', since: '2026-12-22T17:00:00Z', confirmed: true, workspace: null, address: null }], lastKeyAt: '2026-12-22T17:00:00Z',
      terminals: [{ device: '/dev/pts/0', lastReadAt: '2026-12-22T17:00:00Z', orca: true, address: 'term_0', agent: false, tool: null, program: false }],
    }],
    ['fails', null],
  ]) {
    test(`the look at the beginning ${name}: the rounds say and write the same as without it, and the stop comes neither sooner nor later`, async (t) => {
      const place = await makeNewsPlace(t, { count: 2 });
      const [, second] = place.all;
      for (const each of place.all) place.agents(each);
      await place.note(second, { lastLook: { at: iso(place.world.now()), lastUsedAt: null, answer: {} } });
      if (answer) place.looks(answer);
      else cannotConnect(place);
      const said = [];
      for (let i = 0; i <= 5; i += 1) {
        said.push(await place.round(i && MINUTE));
        const [mine, other] = (await Promise.all(place.all.map(place.record))).map(({ power, order, reason, watch: { at, since, used, trouble } }) => ({ power, order, reason, at, since, used, trouble }));
        if (i < 5) assert.deepEqual(mine, other, `after round ${i}`);
        if (i === 0) assert.equal(count(place), 1);
        place.looks({});
      }
      assert.deepEqual(said, [...times(5, 'not-yet'), 'stopped'].map((status) => ({ 'cs-one': status, 'cs-two': status })));
      assert.deepEqual((await Promise.all(place.all.map(place.record))).map(({ power, reason }) => [power, reason.code]), times(2, ['off', 'no-work']));
    });
  }

  test('it failed again 2 minutes before a stop for lack of work is due: that stop has its own look, and comes in time', async (t) => {
    const place = await makeNewsPlace(t);
    cannotConnect(place);
    const seen = [await round(place), await round(place, MINUTE)];
    place.agents(one(place), agent('done')); // the last sign of work is the round that sees it
    for (let i = 2; i <= 5; i += 1) seen.push(await round(place, MINUTE));
    place.looks({});
    seen.push(await round(place, MINUTE), await round(place, MINUTE));
    assert.deepEqual(seen, [['agents-work', 1], ['agents-work', 1], ...times(3, ['not-yet', 1]), ['not-yet', 2], ['not-yet', 2], ['stopped', 3]]);
  });

  test('the look hangs: a stop that somebody asks for goes through at once, and stays', async (t) => {
    const place = await makeNewsPlace(t);
    place.agents(one(place));
    place.world.holdLook();
    const asking = round(place);
    await place.world.reached('look', asking);
    try {
      assert.equal((await place.world.core().stop(one(place).name)).status, 'stopped');
    } finally {
      place.world.release('look');
    }
    assert.doesNotMatch((await asking)[0], /^error/);
    const { power, order, reason } = await place.record(one(place));
    assert.deepEqual([power, order, reason.code], ['off', undefined, 'asked']);
  });

  // ---- From end to end

  for (const [name, isSeenOff] of [['a round sees it off', true], ['no round sees it off', false]]) {
    test(`story: the calls fail while the computer is away, GitHub stops it, and somebody starts it; ${name}: its bot hears it once`, async (t) => {
      const place = await makeNewsPlace(t);
      const { world } = place;
      place.looks(withLog(log('SAAAAA')));
      assert.deepEqual(await place.minutes(2), []);

      world.pass(20 * MINUTE);
      const lastCall = world.now();
      place.looks(withLog(log('SAAAAAFFFFFFF', lastCall)));
      world.pass(MINUTE);
      world.turnOff(one(place).name);
      world.pass(9 * HOUR);
      if (isSeenOff) {
        assert.deepEqual(await place.minutes(2), ['1: cs-one stopped bot']);
        await place.goesOn();
      } else world.turnOn(one(place).name);
      const keeperLog = [...log('SAAAAAFFFFFFF', lastCall), ...log('SN', world.now())];
      place.looks(withLog(keeperLog));
      const before = count(place);

      assert.deepEqual(await place.minutes(3), ['1: cs-one not-kept bot']);
      assert.equal(count(place), before + 1);
      assertNews('not-kept', one(place), { letter: place.letters().at(-1) }, { lastCall });
      world.pass(HOUR);
      assert.deepEqual(await place.minutes(2), [], 'nor after the next gap');
    });
  }
});
