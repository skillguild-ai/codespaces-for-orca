// Issue 3, task 3.5: the times and choices are settings that the person can change, for one
// Codespace and for all new ones. Seam: `createCore(...).settings`, `.plan` and `.create`, the
// record they leave, and `settingsOf` and `keeperContent`. Only `gh` is a stand-in.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { keeperContent, settingsOf } from '../core/settings.js';
import { assertTimes } from './helpers/texts.js';
import {
  elsewhere, failsWith, FOUR_CORES, gitHubTime, HOUR, lockRefused, machine, madeUpToken, makeWorld, MINUTE, SECOND, settledOf, START, startChild, TWO_CORES, until,
  WISH,
} from './helpers/world.js';

const test = it;

const AT_GITHUB = { cores: 2, idleMinutes: 30, retentionDays: 30 };
const IN_PLAN = { stopAfterMinutes: 30, programsCount: false, tellBeforeEndMinutes: 30 };
const IN_RECORD = { ...IN_PLAN, stayOnUntil: null }; // only a Codespace that exists can stay on until a time
const FOR_NEW = { ...AT_GITHUB, ...IN_PLAN };
const DEFAULTS = { ...AT_GITHUB, ...IN_RECORD };
const NAMES = Object.keys(DEFAULTS);

/** A time as the settings give it back, so long after the start of the test. */
const after = (ms) => `${new Date(Date.parse(START) + ms).toISOString().slice(0, 19)}Z`;
/** This amount and no other, as what it can cost: 4.32 is not in 14.32 or 4.325. */
const amount = (dollars) => new RegExp(`can cost about ${dollars.replace('.', '\\.')} US dollars`);
/** The sentences that say whose prices these are, from which day, and that free hours are not taken off. */
const listPrices = (text) =>
  text.split(/(?<=\.)\s+/).filter((sentence) =>
    [/GitHub's list prices?\b/, /2026-12-22/, /before any free hours/i].every((fact) => fact.test(sentence)));
const codesOf = (notices) => notices.map((notice) => notice.code).sort();
const defaultsFile = (world) => path.join(world.recordsDir, 'settings', 'defaults.json');
const recordFile = (world, id) => path.join(world.recordsDir, `${id}.json`);
/** Read as a file: whether a time in it is damage hangs on the clock of the test. */
const recordOf = (world, id) => JSON.parse(fs.readFileSync(recordFile(world, id), 'utf8'));

const defaults = async (world) => (await world.core().settings.defaults()).settings;
const changeDefaults = (world, change) => world.core().settings.changeDefaults(change);
/** A plan without a machine, so that the settings choose it. */
const planWith = (world, settings) =>
  world.core().plan({ ...WISH, ...(settings !== undefined && { settings }) });

/** A Codespace that the plugin made, and that is on. */
async function madeOn(world, settings) {
  const { codespace } = await world.made(await planWith(world, settings));
  world.turnOn(codespace.name);
  return codespace;
}

/** Stopped and started again so long after START, with this size. A size that GitHub only names does not run yet. */
const restarted = (size, ms = MINUTE) => ({ machine: size, last_used_at: gitHubTime(Date.parse(START) + ms) });

function assertTellsCost({ code, text }, ...facts) {
  assert.equal(code, 'costs-more');
  for (const fact of [amount('\\d+.\\d\\d'), ...facts]) assert.match(text, fact);
  assert.equal(listPrices(text).length, 1, `one sentence on the list prices: ${text}`);
  assert.doesNotMatch(text, /NaN|undefined|null/);
  assertTimes(text, 'the notice');
}

/**
 * Asks for a change of one Codespace while somebody else has the lock of its record, and does `work`
 * after GitHub has answered and before the lock is free: once the change waits for the lock, or has ended.
 * A change that looks too early has looked by then; one that looks under the lock passes.
 */
async function changedBehindTheLock(t, world, { id, name }, change, work) {
  let letGo;
  const free = new Promise((resolve) => (letGo = resolve));
  let holds = false;
  const holder = world.records
    .change(id, async () => {
      holds = true;
      await free;
      throw new Error('nothing to write');
    })
    .catch(() => {});
  await until(() => holds, 'the lock');
  const waits = lockRefused(t, path.join(world.recordsDir, `${id}.lock`));
  const before = world.calls().length;
  const answer = world.core().settings.change(name, change);
  answer.catch(() => {}); // looked at by the test
  const ended = settledOf(answer);
  await until(() => waits() || ended(), 'the change to wait for the lock of the record, or to end');
  assert.ok(world.calls().length > before, 'GitHub was asked before the lock');
  work();
  letGo();
  await holder;
  return answer;
}

describe('settings', { concurrency: 6 }, () => {
  // --- The defaults, the limits and the refusals ---

  test('defaults: all six, without a question to GitHub, and the file holds only what the person changed', async (t) => {
    const world = await makeWorld(t);
    assert.deepEqual(await defaults(world), FOR_NEW);

    const answer = await changeDefaults(world, { tellBeforeEndMinutes: 45 });
    assert.deepEqual(answer, { settings: { ...FOR_NEW, tellBeforeEndMinutes: 45 }, notices: [] });
    await changeDefaults(world, { retentionDays: 7, stopAfterMinutes: 20 });

    assert.deepEqual(await defaults(world), { ...FOR_NEW, tellBeforeEndMinutes: 45, retentionDays: 7, stopAfterMinutes: 20 });
    const text = fs.readFileSync(defaultsFile(world), 'utf8');
    assert.deepEqual(NAMES.filter((name) => text.includes(name)).sort(), ['retentionDays', 'stopAfterMinutes', 'tellBeforeEndMinutes']);
    assert.equal(world.calls().length, 0);
  });

  const MIXED = [NaN, 30.5, '30', null, true, [30], {}];
  for (const { name, good, bad, possible, wrong } of [
    { name: 'cores', good: [4, 8, 16, 32, 2], bad: [[0, 'github'], [1, 'github'], [3, 'github'], [64, 'github']],
      possible: [/\b2\b/, /\b4\b/, /\b8\b/, /\b16\b/, /\b32\b/], wrong: ['4', 2.5, NaN, null, true, [4], {}] },
    { name: 'idleMinutes', good: [5, 240], bad: [[4, 'github'], [241, 'github'], [0, 'github']],
      possible: [/\b5\b/, /\b240\b/], wrong: [...MIXED, 'never', madeUpToken('ghp_')] },
    { name: 'retentionDays', good: [1, 30], bad: [[31, 'github'], [0, 'plugin'], [-1, 'plugin']],
      possible: [/\b1\b/, /\b30\b/], wrong: MIXED },
    { name: 'stopAfterMinutes', good: [5, 100_000, 'never'], bad: [[4, 'plugin'], [0, 'plugin'], [-30, 'plugin']],
      possible: [/\b5\b/, /\bnever\b/i], wrong: [...MIXED, 'Never', 'no', '', false] },
    { name: 'programsCount', good: [true, false], bad: [], possible: [], wrong: ['true', 'yes', 1, 0, null, [true], {}] },
    { name: 'stayOnUntil', good: [after(SECOND), after(12 * HOUR), null],
      bad: [[after(12 * HOUR + SECOND), 'github'], [after(20 * HOUR), 'github'], [after(0), 'plugin'], [after(-SECOND), 'plugin']],
      possible: [/12 hours/],
      wrong: ['', 'tomorrow', '2026-12-22', '2026-12-22T21:00:00', '2026-12-22T25:00:00Z', '2026-02-30T18:00:00Z', '2026-02-29T18:00:00+01:00', '2026-11-31T18:00:00Z', 4, Date.parse(START) + HOUR, true, [after(HOUR)], {}] },
    { name: 'tellBeforeEndMinutes', good: [0, 720], bad: [[721, 'github'], [-1, 'plugin']],
      possible: [/\b0\b/, /\b720\b|12 hours/], wrong: [...MIXED, 'never', false] },
  ]) {
    test(`limits: ${name}, both edges, whose limit it is, and the wrong kinds`, async (t) => {
      const world = await makeWorld(t);
      const one = name === 'stayOnUntil' ? await madeOn(world) : null; // the others: in the defaults
      const change = (value) => (one ? world.core().settings.change(one.name, { [name]: value }) : changeDefaults(world, { [name]: value }));
      const present = async () => (one ? (await world.core().settings.of(one.name)).settings : defaults(world));
      const all = one ? DEFAULTS : FOR_NEW;
      for (const value of good) {
        assert.deepEqual((await change(value)).settings, { ...all, [name]: value });
        assert.deepEqual(await present(), { ...all, [name]: value }, 'another process reads the same');
      }
      const before = await present();
      for (const [value, limitOf] of bad) {
        const error = await failsWith(change(value), 'setting-out-of-limits');
        assert.deepEqual([error.setting, error.limitOf], [name, limitOf], `${value}`);
        for (const fact of [limitOf === 'github' ? /GitHub/ : /the plugin/i, ...possible]) assert.match(error.message, fact);
      }
      for (const value of wrong) {
        assert.equal((await failsWith(change(value), 'bad-setting')).setting, name, `${value}`);
      }
      assert.deepEqual(await present(), before, 'nothing changed');
    });
  }

  test('refused: a change that is none, and what is not a setting, with the names of those that are', async (t) => {
    const world = await makeWorld(t);
    for (const change of [undefined, null, 7, 'never', true, [], {}, { idleMinutes: undefined }]) {
      await failsWith(changeDefaults(world, change), 'bad-setting');
    }
    for (const change of [
      ...['privatePorts', 'yesBeforeDelete', 'yesBeforeCreate', 'IdleMinutes', 'machine', 'constructor', 'toString', madeUpToken('gho_')]
        .map((name) => ({ [name]: false })),
      JSON.parse('{"__proto__":{"idleMinutes":60}}'),
    ]) {
      const { message } = await failsWith(changeDefaults(world, change), 'setting-unknown');
      for (const name of NAMES) assert.ok(message.includes(name), `it names ${name}`);
    }
    assert.deepEqual(await defaults(world), FOR_NEW);
  });

  test('refused: the same for the defaults, a Codespace and a plan, and nothing changes when one of several names is wrong', async (t) => {
    const world = await makeWorld(t);
    const { id, name } = await madeOn(world);
    const { record } = await world.records.read(id);

    for (const [change, code, setting] of [
      [7, 'bad-setting'],
      [{ programsCount: 'yes' }, 'bad-setting', 'programsCount'],
      [{ tellBeforeEndMinutes: 721 }, 'setting-out-of-limits', 'tellBeforeEndMinutes'],
      [{ privatePorts: false }, 'setting-unknown'],
      [{ yesBeforeDelete: false }, 'setting-unknown'],
      [{ programsCount: true, stopAfterMinutes: 4 }, 'setting-out-of-limits', 'stopAfterMinutes'],
      [{ stopAfterMinutes: 4, programsCount: true }, 'setting-out-of-limits', 'stopAfterMinutes'],
      [{ programsCount: true, privatePorts: true }, 'setting-unknown'],
    ]) {
      const callsBefore = world.calls().length;
      const planned = await failsWith(planWith(world, change), code);
      assert.equal(world.calls().length, callsBefore, 'GitHub was asked nothing for a plan with a bad value');
      const forNew = await failsWith(changeDefaults(world, change), code);
      const forOne = await failsWith(world.core().settings.change(name, change), code);
      if (setting) for (const error of [planned, forNew, forOne]) assert.equal(error.setting, setting);
      assert.deepEqual(await defaults(world), FOR_NEW);
      assert.deepEqual((await world.records.read(id)).record.settings, record.settings);
    }
  });

  test('stay on until: refused as a default and in a plan, whatever the value, with all else in the same change', async (t) => {
    const world = await makeWorld(t);
    for (const stayOnUntil of [after(HOUR), null, after(20 * HOUR), 'tomorrow']) {
      for (const change of [{ stayOnUntil }, { programsCount: true, stayOnUntil }]) {
        for (const refused of [changeDefaults(world, change), planWith(world, change)]) {
          const error = await failsWith(refused, 'setting-only-for-one');
          assert.equal(error.setting, 'stayOnUntil');
          assert.match(error.message, /exist/i);
        }
      }
    }
    assert.equal(world.calls().length, 0, 'GitHub was asked nothing');
    assert.deepEqual(await defaults(world), FOR_NEW);
  });

  // --- One Codespace ---

  test('one Codespace: the first three from GitHub as it is now, the rest from its record, and a change keeps the other parts', async (t) => {
    const world = await makeWorld(t);
    const { id, name } = await madeOn(world);
    assert.deepEqual(await world.core().settings.of(name), { id, name, settings: DEFAULTS });

    const before = (await world.records.read(id)).record;
    const answer = await world.core().settings.change(name, { stopAfterMinutes: 10, tellBeforeEndMinutes: 0 });
    const mine = { ...IN_RECORD, stopAfterMinutes: 10, tellBeforeEndMinutes: 0 };
    assert.deepEqual(answer, { id, name, settings: { ...AT_GITHUB, ...mine }, notices: [], endsAt: new Date(Date.parse(START) + 12 * HOUR).toISOString(), runningCores: 2 });
    const { record } = await world.records.read(id);
    assert.deepEqual({ stayOnUntil: null, ...record.settings }, mine);
    for (const key of ['name', 'power', 'payer', 'planId', 'yes', 'on']) assert.deepEqual(record[key], before[key], key);

    for (const [onGitHub, given] of [
      [{ machine: FOUR_CORES, idle_timeout_minutes: 45, retention_period_minutes: 10_080 }, { cores: 4, idleMinutes: 45, retentionDays: 7 }],
      [{ retention_period_minutes: 0 }, { cores: 4, idleMinutes: 45, retentionDays: 0 }],
      [{ machine: null, idle_timeout_minutes: null, retention_period_minutes: null }, { cores: null, idleMinutes: null, retentionDays: null }],
    ]) {
      world.setCodespace(name, onGitHub);
      assert.deepEqual((await world.core().settings.of(name)).settings, { ...given, ...mine });
    }
    assert.deepEqual(await defaults(world), FOR_NEW, 'and the defaults are as they were');
    assert.equal(world.stops().length, 0);
  });

  test('one Codespace: what GitHub fixes, and the size, are refused, and nothing else of the same change is done', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    for (const [change, code, setting, ...facts] of [
      [{ idleMinutes: 60 }, 'setting-fixed', 'idleMinutes', /GitHub/, /creat/i],
      [{ programsCount: true, retentionDays: 7 }, 'setting-fixed', 'retentionDays', /GitHub/, /creat/i],
      [{ programsCount: true, cores: 4 }, 'setting-needs-yes', 'cores', /\byes\b/i, /\bplan\b/i],
    ]) {
      const error = await failsWith(world.core().settings.change(name, change), code);
      assert.equal(error.setting, setting);
      for (const fact of facts) assert.match(error.message, fact);
    }
    assert.deepEqual((await world.core().settings.of(name)).settings, DEFAULTS);
  });

  test('one Codespace: one with no record or a damaged one is neither read nor changed', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1), elsewhere(2)] });
    const [{ id: unknown, name: notOurs }, { id, name }] = world.onGitHub();
    const file = path.join(world.recordsDir, `${id}.json`);
    fs.mkdirSync(world.recordsDir, { recursive: true });
    fs.writeFileSync(file, '{"id":5');
    for (const [which, code] of [[notOurs, 'not-made-here'], [name, 'record-unreadable']]) {
      await failsWith(world.core().settings.of(which), code);
      await failsWith(world.core().settings.change(which, { programsCount: true }), code);
    }
    assert.deepEqual(await world.records.read(unknown), { status: 'missing' });
    assert.equal(fs.readFileSync(file, 'utf8'), '{"id":5');
  });

  test('one Codespace: what is refused first, and whether GitHub is asked before', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1), elsewhere(2)] });
    const { id, name: own } = await madeOn(world);
    const [{ name: notOurs }, { id: damagedId, name: damaged }] = world.onGitHub();
    fs.writeFileSync(recordFile(world, damagedId), '{"id":5');
    const before = fs.readFileSync(recordFile(world, id), 'utf8');
    for (const [name, change, code, setting, asked] of [
      ['nowhere', { idleMinutes: 60, privatePorts: false }, 'setting-unknown', undefined, 0],
      ['nowhere', {}, 'bad-setting', undefined, 0],
      [own, { idleMinutes: 500 }, 'setting-fixed', 'idleMinutes', 0],
      [own, { retentionDays: 'a week' }, 'setting-fixed', 'retentionDays', 0],
      [own, { programsCount: 'yes', idleMinutes: 60 }, 'setting-fixed', 'idleMinutes', 0],
      [own, { cores: 64 }, 'setting-needs-yes', 'cores', 0],
      [own, { stayOnUntil: 'tomorrow', cores: null }, 'setting-needs-yes', 'cores', 0],
      ['nowhere', { programsCount: 'yes' }, 'not-found', undefined, 1],
      [notOurs, { programsCount: 'yes' }, 'not-made-here', undefined, 1],
      [damaged, { stopAfterMinutes: 4 }, 'record-unreadable', undefined, 1],
      [own, { programsCount: 'yes' }, 'bad-setting', 'programsCount', 1],
      [own, { stopAfterMinutes: 4 }, 'setting-out-of-limits', 'stopAfterMinutes', 1],
    ]) {
      const callsBefore = world.calls().length;
      const said = `${name}, ${JSON.stringify(change)}`;
      const error = await failsWith(world.core().settings.change(name, change), code);
      assert.equal(error.setting, setting, said);
      assert.equal(world.calls().length - callsBefore, asked, said);
    }
    assert.equal(fs.readFileSync(recordFile(world, id), 'utf8'), before);
  });

  test('one Codespace: a record that goes away while the change is under way is not made here, and does not come back', async (t) => {
    const world = await makeWorld(t);
    const codespace = await madeOn(world);
    const file = recordFile(world, codespace.id);
    await failsWith(changedBehindTheLock(t, world, codespace, { programsCount: true }, () => fs.rmSync(file)), 'not-made-here');
    assert.equal(fs.existsSync(file), false);
  });

  test('a record with damaged settings is a damaged record: neither read, changed nor repaired', async (t) => {
    const own = (change) => ({ ...IN_PLAN, ...change });
    const broken = [
      null, [], 'on', 7,
      ...[0, 4, 30.5, '30', 'Never', null].map((stopAfterMinutes) => own({ stopAfterMinutes })),
      ...['no', 1, null].map((programsCount) => own({ programsCount })),
      ...[-5, 721, '30'].map((tellBeforeEndMinutes) => own({ tellBeforeEndMinutes })),
      ...[
        'garbage', '', false, Date.parse(START) + HOUR, '2026-12-22T20:00:00.250Z', '2026-12-22T23:00:00+02:00', '2026-12-22T21:00Z',
        after(12 * HOUR + SECOND), '2099-01-01T00:00:00Z',
      ].map((stayOnUntil) => own({ stayOnUntil })),
    ];
    const world = await makeWorld(t, { codespaces: broken.map((_, i) => elsewhere(i + 1)) });
    fs.mkdirSync(world.recordsDir, { recursive: true });
    const all = world.onGitHub().map(({ id, name }, i) => {
      const text = JSON.stringify({ id, name, power: 'on', settings: broken[i] });
      fs.writeFileSync(recordFile(world, id), text);
      return { id, name, text, said: JSON.stringify(broken[i]) };
    });

    const list = await world.core().list();
    for (const { id, name, text, said } of all) {
      assert.equal(list.find((entry) => entry.id === id).record, 'unreadable', `list: ${said}`);
      const [look] = await Promise.all([
        world.core().look(name),
        failsWith(world.core().settings.of(name), 'record-unreadable'),
        failsWith(world.core().settings.change(name, IN_RECORD), 'record-unreadable'), // good values for all four
      ]);
      assert.equal(look.record, 'unreadable', `look: ${said}`);
      assert.equal(fs.readFileSync(recordFile(world, id), 'utf8'), text, 'the file is as it was');
    }
  });

  test('a record is no damaged one for a time that has passed, a part that is missing or a name that is not known', async (t) => {
    const later = { fromLater: { deep: [1] }, alsoLater: 'x' };
    const cases = [
      [undefined, {}],
      [{}, {}],
      [{ programsCount: true }, { programsCount: true }],
      [{ ...IN_PLAN, stayOnUntil: after(12 * HOUR) }, { stayOnUntil: after(12 * HOUR) }],
      [{ ...IN_PLAN, stayOnUntil: after(0) }, {}],
      [{ ...IN_PLAN, stayOnUntil: '2020-01-01T00:00:00Z' }, {}],
      [{ ...IN_PLAN, stopAfterMinutes: 'never', ...later }, { stopAfterMinutes: 'never' }],
    ];
    const world = await makeWorld(t, { codespaces: cases.map((_, i) => elsewhere(i + 1)) });
    fs.mkdirSync(world.recordsDir, { recursive: true });
    const all = world.onGitHub();
    for (const [i, { id, name }] of all.entries()) {
      fs.writeFileSync(recordFile(world, id), JSON.stringify({ id, name, power: 'on', settings: cases[i][0] }));
    }

    const list = await world.core().list();
    for (const [i, { id, name }] of all.entries()) {
      const said = JSON.stringify(cases[i][0]);
      const expected = { ...DEFAULTS, ...cases[i][1] };
      assert.equal(list.find((entry) => entry.id === id).record, 'ok', said);
      assert.deepEqual((await world.core().settings.of(name)).settings, expected, said);
      const { settings } = await world.core().settings.change(name, { tellBeforeEndMinutes: 10 });
      assert.deepEqual(settings, { ...expected, tellBeforeEndMinutes: 10 }, said);
    }
    const { fromLater, alsoLater } = recordOf(world, all.at(-1).id).settings;
    assert.deepEqual({ fromLater, alsoLater }, later, 'the change left them there');
  });

  test('a new default changes no Codespace that exists, also not one with a record from before the settings', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    const [old] = world.onGitHub();
    await world.records.change(old.id, () => ({ id: old.id, name: old.name, power: 'on' }));
    const made = await madeOn(world, { tellBeforeEndMinutes: 60 });
    const onGitHub = world.onGitHub();

    const others = {
      cores: 4, idleMinutes: 90, retentionDays: 3, stopAfterMinutes: 'never', programsCount: true, tellBeforeEndMinutes: 5,
    };
    assert.deepEqual((await changeDefaults(world, others)).settings, others);

    const of = async ({ name }) => (await world.core().settings.of(name)).settings;
    assert.deepEqual(await of(made), { ...DEFAULTS, tellBeforeEndMinutes: 60 });
    assert.deepEqual(await of(old), DEFAULTS, "the plugin's defaults, not the person's");
    assert.deepEqual(world.onGitHub(), onGitHub);

    const { settings } = await world.core().settings.change(old.name, { tellBeforeEndMinutes: 10 });
    assert.deepEqual(settings, { ...DEFAULTS, tellBeforeEndMinutes: 10 }, 'also after a change');
    assert.deepEqual(await of(old), settings);
  });

  test('stay on until: given back in UTC without milliseconds, and null once it has passed', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    for (const [given, kept] of [
      ['2026-12-22T23:00:00+02:00', '2026-12-22T21:00:00Z'],
      ['2026-12-22T15:30:00-05:00', '2026-12-22T20:30:00Z'],
      ['2026-12-22T20:00:00.250Z', '2026-12-22T20:00:00Z'],
      ['2026-12-23T01:00:00+05:00', '2026-12-22T20:00:00Z'], // another day there
    ]) {
      assert.equal((await world.core().settings.change(name, { stayOnUntil: given })).settings.stayOnUntil, kept);
      assert.equal((await world.core().settings.of(name)).settings.stayOnUntil, kept);
    }
    world.pass(3 * HOUR + SECOND);
    assert.equal((await world.core().settings.of(name)).settings.stayOnUntil, null);
    const { settings, notices } = await world.core().settings.change(name, { tellBeforeEndMinutes: 60 });
    assert.equal(settings.stayOnUntil, null);
    assert.deepEqual(notices, []);
  });

  test('stay on until: first cut to whole seconds, and then compared with the limits', async (t) => {
    const world = await makeWorld(t);
    const { id, name } = await madeOn(world);
    world.pass(500);
    for (const [given, kept] of [
      ['2026-12-22T17:00:00.900Z', null],
      ['2026-12-22T19:00:00.501+02:00', null],
      ['2026-12-22T17:00:01.999Z', '2026-12-22T17:00:01Z'], // cut, not rounded
      ['2026-12-23T05:00:00.900Z', '2026-12-23T05:00:00Z'], // so not more than 12 hours
    ]) {
      const change = world.core().settings.change(name, { stayOnUntil: given });
      if (kept) {
        assert.equal((await change).settings.stayOnUntil, kept);
        assert.equal(recordOf(world, id).settings.stayOnUntil, kept);
      } else {
        const error = await failsWith(change, 'setting-out-of-limits');
        assert.deepEqual([error.setting, error.limitOf], ['stayOnUntil', 'plugin'], given);
        assert.equal(recordOf(world, id).settings.stayOnUntil ?? null, null, 'nothing was written');
      }
    }
  });

  test('stay on until: the example in a refusal is a time that is taken at that moment', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    const change = (stayOnUntil) => world.core().settings.change(name, { stayOnUntil });
    for (const [passed, code, wrong] of [
      [0, 'bad-setting', () => 'tomorrow'], [500, 'setting-out-of-limits', () => after(0)],
      [5 * HOUR + 59 * MINUTE, 'setting-out-of-limits', () => after(48 * HOUR)], [40 * 24 * HOUR, 'setting-out-of-limits', () => after(0)],
    ]) {
      world.pass(passed);
      const { next } = await failsWith(change(wrong()), code);
      const examples = next.match(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)?/g) ?? [];
      assert.equal(examples.length, 1, `one example in: ${next}`);
      const [example] = examples;
      const said = `the example ${example} at ${new Date(world.now()).toISOString()}`;
      assert.match(example, /T\d\d:\d\d:\d\dZ$/, `${said}: whole seconds, in UTC`);
      const left = Date.parse(example) - world.now();
      assert.ok(left > 0 && left <= 12 * HOUR, said);
      assert.equal((await change(example)).settings.stayOnUntil, example, `${said}: taken`);
    }
  });

  test('the clock: one time decides about the limits, the answer and the amount, however fast it goes', async (t) => {
    const world = await makeWorld(t);
    const { id, name } = await madeOn(world);
    const before = fs.readFileSync(recordFile(world, id), 'utf8');
    const answers = [];
    for (const hours of [1, 2, 3, 4, 5, 6]) {
      fs.writeFileSync(recordFile(world, id), before);
      let looks = 0;
      const now = () => new Date(Date.parse(START) + HOUR * looks++); // an hour goes by with each look
      const time = after(hours * HOUR);
      const answer = await world.core({ now }).settings.change(name, { stayOnUntil: time }).catch((error) => error);
      answers.push(answer);
      if (answer instanceof Error) { // it had passed at that time
        await failsWith(Promise.reject(answer), 'setting-out-of-limits');
        assert.equal(fs.readFileSync(recordFile(world, id), 'utf8'), before, 'nothing was written');
      } else { // it had not, so there is at least an hour to pay
        assert.equal(answer.settings.stayOnUntil, time);
        assert.deepEqual(codesOf(answer.notices), ['costs-more']);
        assertTellsCost(answer.notices[0], /can cost about (?!0\.00)\d/);
      }
    }
    assert.ok(answers.at(-1).settings, 'the last one is taken');
  });

  test('the clock: the look comes after GitHub has answered, and under the lock', async (t) => {
    const world = await makeWorld(t);
    const codespace = await madeOn(world);
    const before = fs.readFileSync(recordFile(world, codespace.id), 'utf8');
    const twoHoursLater = () => world.pass(2 * HOUR);

    const passed = await failsWith(
      changedBehindTheLock(t, world, codespace, { stayOnUntil: after(HOUR), programsCount: true }, twoHoursLater), 'setting-out-of-limits');
    assert.deepEqual([passed.setting, passed.limitOf], ['stayOnUntil', 'plugin']);
    assert.equal(fs.readFileSync(recordFile(world, codespace.id), 'utf8'), before, 'nothing was written');

    // It is 2 hours after the start. 15 hours after it is too far now, and is not when the lock is free.
    const { settings, notices } = await changedBehindTheLock(t, world, codespace, { stayOnUntil: after(15 * HOUR) }, twoHoursLater);
    assert.equal(settings.stayOnUntil, after(15 * HOUR));
    assertTellsCost(notices.find(({ code }) => code === 'costs-more'), amount('1.98')); // 11 hours
  });

  // --- What the answer says ---

  test('notices: only what can cost more than before, with the amount for the size that runs', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    const day = (dollars) => [amount(dollars), /idle/i, /closed/i];
    const forgotten = (dollars) => [amount(dollars), /12 hours/, /program/i];
    let cores = 2;
    let restarts = 0;
    for (const [size, change, facts] of [
      [2, { stopAfterMinutes: 120 }, day('4.32')],
      [2, { stopAfterMinutes: 120 }, null],
      [2, { stopAfterMinutes: 'never' }, day('4.32')],
      [2, { stopAfterMinutes: 'never' }, null],
      [2, { stopAfterMinutes: 600 }, null],
      [2, { programsCount: true }, forgotten('2.16')],
      [2, { programsCount: true }, null],
      [2, { programsCount: false }, null],
      [2, { stayOnUntil: after(3 * HOUR) }, [amount('0.54'), /2026-12-22 20:00 UTC/]],
      [2, { stayOnUntil: after(2 * HOUR) }, null],
      [2, { stayOnUntil: null }, null],
      [2, { tellBeforeEndMinutes: 720 }, null],
      [8, { stopAfterMinutes: 601 }, day('17.28')],
      [8, { stopAfterMinutes: 5, programsCount: true }, forgotten('8.64')],
      [8, { stayOnUntil: after(90 * MINUTE) }, [amount('1.08')]],
      [64, { stopAfterMinutes: 'never' }, []],
      [null, { stayOnUntil: after(4 * HOUR) }, []],
    ]) {
      if (size !== cores) world.setCodespace(name, restarted(size && machine(`size${size}`, size), (restarts += 1) * MINUTE));
      cores = size;
      const { notices } = await world.core().settings.change(name, change);
      const said = `${size} cores, ${JSON.stringify(change)}`;
      assert.deepEqual(codesOf(notices), facts ? ['costs-more'] : [], said);
      if (facts?.length > 0) assertTellsCost(notices[0], ...facts);
      if (facts?.length === 0) {
        assert.match(notices[0].text, /price/i, said);
        assert.match(notices[0].text, /not known|unknown|not know/i, said);
        assert.doesNotMatch(notices[0].text, /NaN|undefined|null/, said);
      }
    }

    world.setCodespace(name, restarted(FOUR_CORES, HOUR));
    await world.core().settings.change(name, { stopAfterMinutes: 30, programsCount: false, stayOnUntil: null });
    const all = { stopAfterMinutes: 60, programsCount: true, stayOnUntil: after(2 * HOUR) };
    const { notices } = await world.core().settings.change(name, all);
    assert.deepEqual(codesOf(notices), ['costs-more', 'costs-more', 'costs-more'], 'one for each');
    for (const dollars of ['8.64', '4.32', '0.72']) assert.ok(notices.some(({ text }) => amount(dollars).test(text)), dollars);
  });

  test('another size, before the next start: the settings have the one that GitHub names, and a warning the dearer of the two', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    const HUGE = machine('hugeLinux', 64);
    for (const [what, onGitHub, cores, runningCores, dearer, dollars] of [
      ['the next one is dearer', { machine: FOUR_CORES }, 4, 2, 4, '8.64'],
      ['GitHub leaves it out', { machine: null }, null, 2, 2, '4.32'],
      ['the next one has no price', { machine: HUGE }, 64, 2, 64, null],
      ['off', { machine: FOUR_CORES, state: 'Shutdown' }, 4, 4, 4, '8.64'],
      ['on again', { state: 'Available', ...restarted(FOUR_CORES) }, 4, 4, 4, '8.64'],
      ['the next one is cheaper', { machine: TWO_CORES }, 2, 4, 4, '8.64'],
      ['none is known', restarted(null, HOUR), null, null, null, null],
    ]) {
      world.setCodespace(name, onGitHub);
      await world.core().settings.change(name, { stopAfterMinutes: 30 });
      const { settings, notices, ...rest } = await world.core().settings.change(name, { stopAfterMinutes: 'never' });
      assert.deepEqual([settings.cores, (await world.core().settings.of(name)).settings.cores, rest.runningCores], [cores, cores, runningCores], what);
      // One warning, for the setting that changed. The size is none that this can change.
      assert.deepEqual(codesOf(notices), what === 'off' ? ['costs-more', 'from-next-start'] : ['costs-more'], what);
      const notice = notices.find(({ code }) => code === 'costs-more');
      if (dearer) assert.match(notice.text, new RegExp(`\\b${dearer} cores\\b`), what);
      if (dollars) {
        assertTellsCost(notice, amount(dollars));
        assert.match(notice.text, new RegExp(`with ${dearer} cores\\b`), what);
      } else {
        assert.match(notice.text, /not know the price/, what);
        assert.doesNotMatch(notice.text, /\d+\.\d\d|null|undefined|NaN/, what);
      }
      await world.core().look(name); // so that the plugin knows which size runs
    }
  });

  test('notices: in the defaults also more idle minutes, days and cores, with the amounts for the default size', async (t) => {
    const world = await makeWorld(t);
    for (const [change, ...expected] of [ // the facts of each notice, in any order
      [{ idleMinutes: 60 }, [amount('0.18')]],
      [{ idleMinutes: 45 }],
      [{ retentionDays: 7 }],
      [{ retentionDays: 8 }, [amount('0.07')]],
      [{ stopAfterMinutes: 31 }, [amount('4.32'), /idle/i, /closed/i]],
      [{ cores: 4 }, [amount('0.36')]],
      [{ stopAfterMinutes: 'never' }, [amount('8.64')]],
      [{ programsCount: true }, [amount('4.32'), /12 hours/]],
      [{ cores: 2, idleMinutes: 90 }, [amount('0.27')]], // for the new size, also when it is the smaller one
      [{ stopAfterMinutes: 30, programsCount: false, tellBeforeEndMinutes: 0 }],
      [{ cores: 4, stopAfterMinutes: 'never' }, [amount('8.64')], [amount('0.36')]],
      [{ programsCount: true, cores: 8 }, [amount('8.64'), /12 hours/], [amount('0.72')]],
    ]) {
      const { notices } = await changeDefaults(world, change);
      const said = JSON.stringify(change);
      assert.deepEqual(codesOf(notices), expected.map(() => 'costs-more'), said);
      for (const facts of expected) {
        const notice = notices.find(({ text }) => facts[0].test(text));
        assert.ok(notice, `${said}: ${facts[0]} in ${JSON.stringify(notices)}`);
        assertTellsCost(notice, ...facts);
      }
    }
  });

  test("notices: later than the end of GitHub's 12 hours, and changed while it is off", async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    const { name } = await madeOn(world); // so its 12 hours end 12 hours after START
    const [old] = world.onGitHub();
    await world.records.change(old.id, () => ({ id: old.id, name: old.name, power: 'on' }));
    world.pass(2 * HOUR);
    const codes = async (which, change) => codesOf((await world.core().settings.change(which, change)).notices);

    assert.deepEqual(await codes(name, { stayOnUntil: after(12 * HOUR) }), ['costs-more']);
    assert.deepEqual(await codes(name, { stayOnUntil: after(12 * HOUR + SECOND) }), ['costs-more', 'github-stops-first']);
    assert.deepEqual(await codes(name, { stayOnUntil: after(11 * HOUR) }), []);
    assert.deepEqual(await codes(old.name, { stayOnUntil: after(13 * HOUR) }), ['costs-more'], 'nobody knows when its 12 hours end');

    world.turnOff(name);
    assert.deepEqual(await codes(name, { stopAfterMinutes: 10 }), ['from-next-start']);
    assert.equal((await world.core().settings.change(name, { stopAfterMinutes: 10 })).endsAt, null, 'it is off');
    assert.deepEqual(await codes(name, { programsCount: true }), ['costs-more', 'from-next-start']);
    assert.equal((await world.core().settings.of(name)).settings.programsCount, true, 'it is kept');
    assert.equal(world.onGitHub().find((one) => one.name === name).state, 'Shutdown', 'and nothing was started');
    world.turnOn(name);
    assert.deepEqual(await codes(name, { stopAfterMinutes: 5 }), []);
  });

  test("notices: the end of GitHub's 12 hours is the one that a look gives, and none is named when the start is not known", async (t) => {
    const stopsFirst = async (world, name, stayOnUntil) => {
      const { notices, endsAt } = await world.core().settings.change(name, { stayOnUntil });
      assert.equal(endsAt, (await world.core().look(name)).on.endsAt, 'the end that the change gives');
      return notices.find(({ code }) => code === 'github-stops-first');
    };

    // Nobody looked for 13 hours, so it was stopped and started in between.
    const stale = await makeWorld(t);
    const { name } = await madeOn(stale);
    stale.pass(13 * HOUR);
    assert.equal(await stopsFirst(stale, name, after(15 * HOUR)), undefined, 'the end that it knew has passed');
    assert.equal((await stale.core().look(name)).on.endsAt, null);

    // Seen off, and on again at the change, which is the first look since then.
    for (const [gap, known] of [[2 * MINUTE, true], [2 * HOUR, false]]) {
      const world = await makeWorld(t);
      const own = await madeOn(world);
      world.pass(HOUR);
      world.turnOff(own.name);
      await world.core().look(own.name);
      world.pass(gap);
      world.turnOn(own.name);
      const notice = await stopsFirst(world, own.name, after(13 * HOUR + MINUTE));
      const { endsAt } = (await world.core().look(own.name)).on;
      if (known) {
        assert.equal(endsAt, new Date(Date.parse(START) + 13 * HOUR).toISOString());
        assert.ok(notice, 'it is told');
        assert.ok(notice.text.includes('2026-12-23 06:00 UTC'), `${endsAt} in: ${notice.text}`);
        assertTimes(notice.text, 'the notice');
      } else {
        assert.deepEqual([notice, endsAt], [undefined, null]);
      }
    }
  });

  // --- The plan and the creation ---

  test('plan: its text names every setting, what GitHub fixes, and that agents start with all permissions open', async (t) => {
    const world = await makeWorld(t);
    const given = { stopAfterMinutes: 95, programsCount: true, tellBeforeEndMinutes: 50 };
    const plan = await planWith(world, { cores: 4, idleMinutes: 45, retentionDays: 13, ...given });
    assert.deepEqual([plan.machine.cores, plan.idleMinutes, plan.retentionDays], [4, 45, 13]);
    assert.deepEqual(plan.settings, given);
    for (const fact of [
      /\b4 cores/, /\b45\b/, /\b13 days\b/, /\b95\b/, /\bprograms?\b/i, /\b50\b/,
      /\bcreat/i, /\bchange/i, /\bagents?\b/i, /\ball permissions\b/i,
    ]) assert.match(plan.text, fact);

    const other = await planWith(world, { cores: 4, idleMinutes: 45, retentionDays: 13, ...given, programsCount: false });
    assert.notEqual(other.text, plan.text, 'the text tells whether programs count');
    const never = await planWith(world, { stopAfterMinutes: 'never', tellBeforeEndMinutes: 0 });
    assert.match(never.text, /\bnever\b|\b(not|no) stop/i);
    assert.match(never.text, amount('4.32'), 'a whole day on');
    for (const { text } of [plan, never]) {
      assert.doesNotMatch(text, /NaN|undefined|null|\bon until\b/i);
      assert.equal(listPrices(text).length, 1, text);
      assert.equal(text.match(/list price/gi).length, 1, 'said once');
    }
  });

  test('plan: without a machine it takes the one with the set cores and the smallest disk; a named machine counts more', async (t) => {
    const world = await makeWorld(t, {
      repository: { machines: [machine('four128', 4, 128), machine('two64', 2, 64), FOUR_CORES, TWO_CORES, machine('four64', 4, 64), machine('two128', 2, 128)] },
    });
    const taken = async (wish) => (await world.core().plan({ ...WISH, ...wish })).machine.name;
    assert.equal(await taken({}), 'basicLinux32gb');
    assert.equal(await taken({ settings: { cores: 4 } }), 'standardLinux32gb');
    assert.equal(await taken({ machine: 'two64', settings: { cores: 4 } }), 'two64');
    const { message } = await failsWith(planWith(world, { cores: 16 }), 'machine-not-offered');
    assert.match(message, /standardLinux32gb/);

    await changeDefaults(world, { cores: 4 });
    assert.equal(await taken({}), 'standardLinux32gb');
    assert.equal(await taken({ settings: { cores: 2 } }), 'basicLinux32gb');
    assert.equal(await taken({ machine: 'two128' }), 'two128');
  });

  test('create: gh and the record get what the plan says, from the defaults and from what was given for this plan alone', async (t) => {
    const world = await makeWorld(t);
    const mine = { idleMinutes: 45, retentionDays: 7, programsCount: true, stopAfterMinutes: 90 };
    await changeDefaults(world, mine);
    const plan = await planWith(world, { idleMinutes: 240, stopAfterMinutes: 'never' });
    assert.deepEqual([plan.idleMinutes, plan.retentionDays], [240, 7]);
    const settings = { ...IN_PLAN, programsCount: true, stopAfterMinutes: 'never' };
    assert.deepEqual(plan.settings, settings);

    const { codespace, notices } = await world.made(plan);

    const [{ wish }] = world.creations();
    assert.deepEqual([wish.machine, wish.idleMinutes, wish.retentionMinutes], ['basicLinux32gb', 240, 7 * 1440]);
    assert.deepEqual(notices, [], 'GitHub set what the plan said');
    assert.deepEqual((await world.records.read(codespace.id)).record.settings, settings);
    assert.deepEqual(await defaults(world), { ...FOR_NEW, ...mine }, 'the defaults are as they were');
  });

  test('plan changed: a default that it took over is another one at the yes, so nothing is made and there is a new plan', async (t) => {
    const world = await makeWorld(t);
    let plan = await planWith(world);
    for (const [name, value, shown] of [
      ['idleMinutes', 60, () => plan.idleMinutes],
      ['retentionDays', 7, () => plan.retentionDays],
      ['cores', 4, () => plan.machine.cores],
      ['stopAfterMinutes', 'never', () => plan.settings.stopAfterMinutes],
      ['programsCount', true, () => plan.settings.programsCount],
      ['tellBeforeEndMinutes', 0, () => plan.settings.tellBeforeEndMinutes],
    ]) {
      await changeDefaults(world, { [name]: value });
      const { newPlan } = await failsWith(world.create(plan), 'plan-changed');
      await failsWith(world.create(plan), 'plan-used');
      plan = newPlan;
      assert.equal(shown(), value, name);
    }
    assert.equal(world.creations().length, 0, 'nothing was made');

    await world.made(plan);
    const [{ wish }] = world.creations();
    assert.deepEqual([wish.machine, wish.idleMinutes, wish.retentionMinutes], ['standardLinux32gb', 60, 7 * 1440]);
  });

  test('a value given for one plan stays with it, also when it was the default, and also in the new plan', async (t) => {
    const world = await makeWorld(t);
    const plan = await planWith(world, { cores: 2, idleMinutes: 30, stopAfterMinutes: 60 }); // the first two are the defaults
    await changeDefaults(world, { cores: 4, idleMinutes: 90, stopAfterMinutes: 120, retentionDays: 7 });

    const { newPlan } = await failsWith(world.create(plan), 'plan-changed'); // for the days
    assert.deepEqual(
      [newPlan.machine.cores, newPlan.idleMinutes, newPlan.retentionDays, newPlan.settings.stopAfterMinutes], [2, 30, 7, 60]);

    await changeDefaults(world, { cores: 8, idleMinutes: 100, stopAfterMinutes: 'never' });
    const { codespace } = await world.made(newPlan);
    const [{ wish }] = world.creations();
    assert.deepEqual([wish.machine, wish.idleMinutes, wish.retentionMinutes], ['basicLinux32gb', 30, 7 * 1440]);
    assert.equal((await world.records.read(codespace.id)).record.settings.stopAfterMinutes, 60);
  });

  test('a machine named for the plan stays with it when the default number of cores changes', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    await changeDefaults(world, { cores: 4 });
    await world.made(plan);
    assert.equal(world.creations()[0].wish.machine, 'basicLinux32gb');
  });

  // --- The file of the defaults ---

  test('a damaged file of the defaults: said, left as it is, and nothing is made from it', async (t) => {
    const world = await makeWorld(t);
    const { name } = await madeOn(world);
    await changeDefaults(world, { retentionDays: 7 });
    const plan = await planWith(world);
    const good = fs.readFileSync(defaultsFile(world), 'utf8');

    const withTime = [after(HOUR), null].map((stayOnUntil) => JSON.stringify({ retentionDays: 7, stayOnUntil }));
    for (const text of ['', good.slice(0, good.length / 2), 'null', '[]', '"on"', '7', ...withTime]) {
      fs.writeFileSync(defaultsFile(world), text);
      await failsWith(world.core().settings.defaults(), 'settings-unreadable');
      await failsWith(changeDefaults(world, { retentionDays: 8 }), 'settings-unreadable');
      await failsWith(planWith(world), 'settings-unreadable');
      assert.equal(fs.readFileSync(defaultsFile(world), 'utf8'), text);
    }
    await assert.rejects(world.create(plan), 'the settings cannot be compared again');
    assert.equal(world.creations().length, 1, 'only the one from before');
    assert.deepEqual((await world.core().settings.of(name)).settings, DEFAULTS, 'a Codespace has its own');

    // Somebody wrote GitHub's 0 into it by hand, which would delete at the stop.
    const byHand = good.replace(/("retentionDays":\s*)7/, '$10');
    assert.notEqual(byHand, good);
    fs.writeFileSync(defaultsFile(world), byHand);
    const answer = await planWith(world).catch((error) => error);
    assert.ok(answer.code === 'settings-unreadable' || answer.retentionDays >= 1, 'never a plan with 0 days');

    fs.writeFileSync(defaultsFile(world), good);
    assert.equal((await defaults(world)).retentionDays, 7);
  });

  for (const [what, rounds] of [['the defaults', 40], ['one Codespace', 8]]) {
    test(`at once: two processes change different settings of ${what}, and every change is kept`, async (t) => {
      const world = await makeWorld(t);
      const name = what === 'the defaults' ? undefined : (await madeOn(world)).name;
      const changes = (setting) => Array.from({ length: rounds }, (_, i) => ({ [setting]: 100 + i }));
      const children = await Promise.all(['stopAfterMinutes', 'tellBeforeEndMinutes'].map((setting) =>
        startChild(t, 'changeSettings', { ...world.childOptions, name, changes: changes(setting) })));
      const moment = Date.now() + 50;
      for (const child of children) child.go(moment);
      assert.deepEqual(await Promise.all(children.map((child) => child.done())), [[], []], 'no change was lost');

      const settings = name ? (await world.core().settings.of(name)).settings : await defaults(world);
      const last = 99 + rounds;
      assert.deepEqual(settings, { ...(name ? DEFAULTS : FOR_NEW), stopAfterMinutes: last, tellBeforeEndMinutes: last });
    });
  }

  // --- For the other parts of the plugin ---

  test('settingsOf and keeperContent: from the record alone, and a time that has passed is none', () => {
    const now = new Date(START);
    const later = after(HOUR);
    const own = { stopAfterMinutes: 'never', programsCount: true, stayOnUntil: later, tellBeforeEndMinutes: 0 };
    for (const [settings, expected, forKeeper] of [
      [undefined, IN_RECORD, { programsCount: false }],
      [own, own, { programsCount: true, stayOnUntil: later }],
      [{ ...own, stayOnUntil: null }, { ...own, stayOnUntil: null }, { programsCount: true }],
      [{ ...own, stayOnUntil: after(-SECOND) }, { ...own, stayOnUntil: null }, { programsCount: true }],
    ]) {
      const record = { id: 7, power: 'on', ...(settings && { settings }) };
      assert.deepEqual(settingsOf(record, now), expected);
      const content = keeperContent(record, now);
      assert.match(content, /\}\n$/);
      assert.deepEqual(JSON.parse(content), forKeeper);
    }
  });

  test('settingsOf and keeperContent: without a time they take the present one', () => {
    const fromNow = (ms) => `${new Date(Date.now() + ms).toISOString().slice(0, 19)}Z`;
    for (const [stayOnUntil, has] of [[fromNow(HOUR), true], [fromNow(-HOUR), false]]) {
      const record = { id: 7, power: 'on', settings: { ...IN_PLAN, stayOnUntil } };
      assert.equal(settingsOf(record).stayOnUntil, has ? stayOnUntil : null);
      assert.deepEqual(JSON.parse(keeperContent(record)), { programsCount: false, ...(has && { stayOnUntil }) });
    }
  });
});
