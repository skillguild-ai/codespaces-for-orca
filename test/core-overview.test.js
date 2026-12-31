// Issue 7, task 7.2: what the panel shows of all Codespaces (spec agent-tools, "A small panel"; time-and-cost,
// "Cost is told"; interface 7.2, B). Seam: `createCore(...).overview()`, with records as the plugin writes
// them and `gh` as a stand-in. `orca` may not be asked at all. The address of a desktop that is open belongs to
// the tests of `openDesktop`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { createCore } from '../core/index.js';
import * as overviewModule from '../core/overview.js';
import { openRecords, recordsDirectory } from '../core/records.js';
import { assertNothingOf, elsewhere, failsWith, gitHubTime, HOUR, madeUpToken, makeWorld, MINUTE, RANGER, SECOND, START, temporaryFolder } from './helpers/world.js';

// Here a month begins 13 hours earlier than in UTC, so that a month by the time of the computer shows.
process.env.TZ = 'Pacific/Auckland';

const test = it;
const NOW = Date.parse(START);
const iso = (ms) => new Date(ms).toISOString();
const ago = (ms) => iso(NOW - ms);
const KEEP_CONNECTED = 'Leave this computer on and connected while agents work there.';

/** The record of one that is on, connected, and well. */
const recordOf = ({ id, name, display_name: displayName }, more = {}) => ({
  id, name, displayName, repository: 'octo-person/hello', branch: 'main', kind: 'attached', bot: { id: RANGER.id, name: RANGER.name },
  yes: { words: 'the words of a yes', at: ago(3 * HOUR) }, power: 'on', lastSeen: { state: 'Available', at: START }, on: { since: ago(3 * HOUR), certainty: 'seen' },
  connected: { at: ago(2 * HOUR), path: '/workspaces/hello' }, ...more,
});

/**
 * A world with one Codespace for each of `cases`, by its name: its `state` and what else GitHub says of it
 * (`gitHub`), and what its record has other than one that is well (`record`; null: none).
 */
async function make(t, cases, { at = START } = {}) {
  const all = Object.entries(cases).map(([name, { state = 'Available', gitHub, record = {} }], i) => {
    const codespace = elsewhere(i + 1, { name, displayName: name, state, ...gitHub });
    return { codespace, record: record && recordOf(codespace, record) };
  });
  const world = await makeWorld(t, { codespaces: all.map(({ codespace }) => codespace), allows: [] });
  world.pass(Date.parse(at) - NOW);
  fs.mkdirSync(world.recordsDir, { recursive: true });
  // As files, because the plugin would take a token out before it writes one.
  for (const { codespace: { id }, record } of all) if (record) fs.writeFileSync(path.join(world.recordsDir, `${id}.json`), JSON.stringify(record));
  return {
    world,
    async overview(...outcomes) {
      const answer = await world.core().overview(...outcomes);
      return { ...answer, of: (name) => answer.codespaces.find((one) => one.name === name) ?? assert.fail(`${name} is in ${inspect(answer)}`) };
    },
  };
}

/** How to connect: the clicks in Orca 1.4.319, in their order, and none of an older one. */
const toConnect = (host) =>
  new RegExp(`^(?![^]*Add Target)[^]*Settings, Remote hosts\\b(?=[^]*SSH Hosts)[^]*\\b${host}(?![\\w-])[^]*\\bConnect\\b[^]*Sync ~/\\.ssh/config[^]*Restore removed hosts`);

/** The codes, in their order, after a look at the words of each. */
function codesOf({ problems }) {
  for (const problem of problems) {
    assert.deepEqual(Object.keys(problem).sort(), ['code', 'next', 'text']);
    for (const words of [problem.text, problem.next]) {
      assert.match(words, /\w+ \w+/, `some words for ${problem.code}`);
      assert.doesNotMatch(words, /[\p{C}\u2028\u2029]/u, `one line for ${problem.code}`);
      assert.doesNotMatch(words, /undefined|NaN|\bnull\b|\[object/);
      assert.doesNotMatch(words, /\d:\d\d|\d{4}-\d\d|\bUTC\b/, `no time for ${problem.code}`);
      assert.ok(words.length < 1_000, `a sentence or two for ${problem.code}, and not ${words.length} characters`);
    }
  }
  return problems.map(({ code }) => code);
}

describe('overview', { concurrency: 6 }, () => {
  test('one that is on, one that is off, and two that the plugin did not make: all that is told, by one question to GitHub', async (t) => {
    const { world } = await make(t, {
      'works-1': { gitHub: { displayName: 'Works well' }, record: { use: { month: '2026-12', onMs: 14 * HOUR, unseenMs: 2 * HOUR, dollars: 2.52 } } },
      'sleeps-2': {
        state: 'Shutdown', gitHub: { displayName: 'Sleeps', retention_expires_at: '2027-01-20T20:15:00-05:00', repository: 'octo-org/tools' },
        record: { power: 'off', on: null, lastSeen: { state: 'Shutdown', at: START } },
      },
      'not-ours-3': { record: null },
      'not-ours-4': { state: 'Shutdown', record: null },
    });
    const { at, githubHost, pricesReadOn, storagePerGbMonth, others, codespaces, ...rest } = await world.core().overview();
    assert.deepEqual([at, githubHost, pricesReadOn, storagePerGbMonth, rest], [START, 'github.com', '2026-12-22', 0.07, {}]);
    assert.deepEqual(others.toSorted((one, other) => one.name.localeCompare(other.name)), [{ name: 'not-ours-3', state: 'on' }, { name: 'not-ours-4', state: 'off' }]);
    const none = { hasDesktop: null, desktop: null, problems: [], outcome: null };
    const [works, { isEstimate, ...sleeps }, ...more] = codespaces;
    assert.deepEqual(more, []);
    assert.deepEqual(works, {
      name: 'works-1', title: 'Works well', repository: 'octo-person/hello', state: 'on', bot: 'Ranger',
      since: '2026-12-22T14:00:00.000Z', isEstimate: false, endsAt: '2026-12-23T02:00:00.000Z', deletesAt: null,
      cost: { onMs: 50_400_000, unseenMs: 7_200_000, dollars: 2.52, storagePerGbMonth: 0.07 }, ...none,
    });
    assert.deepEqual(sleeps, {
      name: 'sleeps-2', title: 'Sleeps', repository: 'octo-org/tools', state: 'off', bot: 'Ranger',
      since: null, endsAt: null, deletesAt: '2027-01-21T01:15:00.000Z',
      cost: { onMs: 0, unseenMs: 0, dollars: 0, storagePerGbMonth: 0.07 }, ...none,
    });
    assert.deepEqual(world.journal().map(({ event, path: asked }) => [event, asked]), [['call', 'user/codespaces']], 'one question to GitHub, none to Orca');
  });

  test('no Codespace at all: the date of the prices and the price of storage are there all the same, for the first one', async (t) => {
    const { world } = await make(t, {});
    const { at, githubHost, pricesReadOn, storagePerGbMonth, codespaces, others } = await world.core().overview();
    assert.deepEqual(
      { at, githubHost, pricesReadOn, storagePerGbMonth, codespaces, others },
      { at: START, githubHost: 'github.com', pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, codespaces: [], others: [] },
    );
  });

  test('the state: an order that is not finished comes first, then what GitHub says; the same words for one made elsewhere', async (t) => {
    const order = (want) => ({ order: { id: 'a1b2c3d4e5f60718', want, at: ago(MINUTE), by: 'person', code: 'asked', text: 'Somebody asked.' }, power: want === 'stop' ? 'stopping' : 'off' });
    const expected = {
      'asked-off': ['Available', 'stopping', order('stop')], 'asked-off-is-off': ['Shutdown', 'stopping', order('stop')],
      'asked-on': ['Shutdown', 'starting', order('start')], 'asked-on-is-on': ['Available', 'starting', order('start')],
      'other-payer': ['Available', 'stopping', { power: 'stopping' }], // so core/create.js leaves it, without an order
      available: ['Available', 'on'], shutdown: ['Shutdown', 'off', { power: 'off' }], archived: ['Archived', 'off', { power: 'off' }],
      'shutting-down': ['ShuttingDown', 'stopping'], unknown: ['Unknown', 'not-known'], unavailable: ['Unavailable', 'not-known'],
      provisioning: ['Provisioning', 'starting'], queued: ['Queued', 'starting'], rebuilding: ['Rebuilding', 'starting'],
      'e-available': ['Available', 'on', null], 'e-shutdown': ['Shutdown', 'off', null], 'e-shutting-down': ['ShuttingDown', 'stopping', null],
      'e-unknown': ['Unknown', 'not-known', null], 'e-queued': ['Queued', 'starting', null],
    };
    const { overview } = await make(t, Object.fromEntries(Object.entries(expected).map(([name, [state, , record]]) => [name, { state, record }])));
    const { codespaces, others } = await overview();
    const states = (list) => Object.fromEntries(list.map(({ name, state }) => [name, state]));
    const wanted = (isOther) => Object.fromEntries(Object.entries(expected).filter(([name]) => name.startsWith('e-') === isOther).map(([name, [, state]]) => [name, state]));
    assert.deepEqual(states(codespaces), wanted(false));
    assert.deepEqual(states(others), wanted(true));
  });

  test('the order: those that are not off first, then by the title, which is the name when GitHub shows none', async (t) => {
    const off = { state: 'Shutdown', record: { power: 'off' } };
    const { overview } = await make(t, {
      'name-1': { ...off, gitHub: { displayName: 'aardvark' } }, 'name-2': { gitHub: { displayName: 'zebra' } }, middle: { gitHub: { displayName: null } },
      'name-4': { ...off, gitHub: { displayName: 'yak' } }, 'name-5': { state: 'Unknown', gitHub: { displayName: 'beaver' } }, 'name-6': { state: 'Queued', gitHub: { displayName: 'camel' } },
    });
    assert.deepEqual((await overview()).codespaces.map(({ title }) => title), ['beaver', 'camel', 'middle', 'zebra', 'aardvark', 'yak']);
  });

  test('since when: an estimate is said to be one, and what is not known is null', async (t) => {
    const { overview } = await make(t, { about: { record: { on: { since: ago(HOUR), certainty: 'estimate' } } }, unknown: { record: { on: undefined, lastSeen: undefined } } });
    const { of } = await overview();
    const facts = ({ since, isEstimate, endsAt }) => [since, isEstimate, endsAt];
    assert.deepEqual(facts(of('about')), ['2026-12-22T16:00:00.000Z', true, '2026-12-23T04:00:00.000Z']);
    assert.deepEqual(facts(of('unknown')), [null, true, null]);
  });

  test('the cost: of the present month in UTC, up to this look, and "not known" stays so', async (t) => {
    // In UTC it is still December; on this computer January has begun.
    const at = '2026-12-31T23:30:00.000Z';
    const before = (ms) => ({ state: 'Available', at: iso(Date.parse(at) - ms) });
    const use = { month: '2026-12', onMs: HOUR, unseenMs: 2 * HOUR, dollars: 0.18 };
    const { overview } = await make(t, {
      present: { record: { use, lastSeen: before(0) } }, 'up-to-now': { record: { use, lastSeen: before(4 * MINUTE) } },
      'last-month': { state: 'Shutdown', record: { power: 'off', use: { ...use, month: '2026-11' }, lastSeen: { state: 'Shutdown', at } } },
      'a-year-ago': { state: 'Shutdown', record: { power: 'off', use: { ...use, month: '2025-12' }, lastSeen: { state: 'Shutdown', at } } },
      'no-price': { record: { use: { ...use, dollars: null }, lastSeen: before(0) } },
    }, { at });
    assert.equal(new Date(at).getMonth(), 0, 'on this computer it is January already');
    const { of } = await overview();
    const cost = (name) => {
      const { onMs, unseenMs, dollars } = of(name).cost;
      return [onMs, unseenMs, dollars === null ? null : Number(dollars.toFixed(9))];
    };
    assert.deepEqual(cost('present'), [HOUR, 2 * HOUR, 0.18]);
    // 4 minutes at 0.18 an hour are 0.012.
    assert.deepEqual(cost('up-to-now'), [HOUR + 4 * MINUTE, 2 * HOUR, 0.192]);
    for (const name of ['last-month', 'a-year-ago']) assert.deepEqual(cost(name), [0, 0, 0], name);
    assert.deepEqual(cost('no-price'), [HOUR, 2 * HOUR, null]);
  });

  test('a desktop: there when it runs or was used, not there when nothing speaks for one, or not known', async (t) => {
    const lastLook = (desktop) => ({ record: { lastLook: { at: START, answer: { agents: [], desktop } } } });
    const { overview } = await make(t, {
      runs: lastLook({ on: true, lastInputAt: null }), 'runs-and-used': lastLook({ on: true, lastInputAt: '2026-12-22T16:50:00Z' }),
      starts: lastLook({ on: false, lastInputAt: '2026-12-22T16:50:00Z' }), no: lastLook({ on: false, lastInputAt: null }), 'not-seen': lastLook(null), 'no-look': {},
    });
    const { codespaces } = await overview();
    assert.deepEqual(Object.fromEntries(codespaces.map(({ name, hasDesktop, desktop }) => [name, [hasDesktop, desktop]])),
      { runs: [true, null], 'runs-and-used': [true, null], starts: [true, null], no: [false, null], 'not-seen': [null, null], 'no-look': [null, null] });
  });

  test('GitHub cannot be asked: the same error as from the list, and no empty overview', async (t) => {
    const { world } = await make(t, { one: {} });
    for (const trouble of [{ kind: 'signed-out' }, { kind: 'http', status: 503, message: 'Made up trouble' }]) {
      world.trouble(trouble);
      const { code } = await world.core().list().then(() => assert.fail('the list fails'), (error) => error);
      await failsWith(world.core().overview(), code);
    }
  });
});

// Issue 34: the panel is closed when another part of the sidebar is shown, so what became of a click comes with the list.
describe('what became of the last click', { concurrency: 6 }, () => {
  const AT = ago(HOUR);
  const error = { what: 'Made up: it was refused.', state: 'Nothing was changed.', next: 'Try it again later.' };
  const agents = [{ key: 'orca_session_id:1', name: 'Mend the login' }];
  const off = { power: 'off', on: null, lastSeen: { state: 'Shutdown', at: START } };
  const order = (want) => ({ order: { id: 'a1b2c3d4e5f60718', want, at: ago(MINUTE), by: 'person', code: 'asked', text: 'Somebody asked.' } });
  const since = (ms) => ({ on: { since: ago(ms), certainty: 'seen' } });

  /** One Codespace for each of [name, what GitHub says, the record, the outcome, whether it still holds, what else GitHub says]. */
  async function holds(t, cases) {
    const { overview } = await make(t, Object.fromEntries(cases.map(([name, state, record, , , gitHub]) => [name, { state, record, gitHub }])));
    const outcomes = Object.fromEntries(cases.map(([name, , , outcome]) => [name, { at: AT, notices: [], ...outcome }]));
    const given = structuredClone(outcomes);
    const { of } = await overview(outcomes);
    assert.deepEqual(Object.fromEntries(cases.map(([name]) => [name, of(name).outcome])), Object.fromEntries(cases.map(([name, , , , isKept]) => [name, isKept ? given[name] : null])));
  }

  test('each at its Codespace, as it was given; null where there is none, and nothing at one made elsewhere', async (t) => {
    const { overview } = await make(t, { one: {}, two: {}, 'not-ours': { record: null } });
    const outcome = { what: 'stop', at: AT, notices: ['Made up: a notice.', 'Made up: another.'], agents };
    const { of, others } = await overview({ one: outcome, 'not-ours': outcome, 'not-there': outcome });
    assert.deepEqual([of('one').outcome, of('two').outcome, others], [outcome, null, [{ name: 'not-ours', state: 'on' }]]);
  });

  test('it began to run, or was seen to stop, after the click: no longer true, whatever the click was', async (t) => {
    const notices = ['Made up: a notice.'];
    await holds(t, [
      ['began-at-that-moment', 'Available', since(HOUR), { what: 'start', notices }, true],
      ['began-a-second-later', 'Available', since(HOUR - SECOND), { what: 'start', notices }, false],
      ['began-later-refused-stop', 'Available', since(HOUR - SECOND), { what: 'stop', agents }, false],
      ['since-when-is-not-known', 'Available', { on: undefined, lastSeen: undefined }, { what: 'stop', agents }, true],
      ['stopped-at-that-moment', 'Shutdown', { ...off, stoppedAt: AT }, { what: 'stop', notices }, true],
      ['stopped-a-second-later', 'Shutdown', { ...off, stoppedAt: ago(HOUR - SECOND) }, { what: 'stop', notices }, false],
      ['stopped-later-failed-start', 'Shutdown', { ...off, stoppedAt: ago(MINUTE) }, { what: 'start', error }, false],
      ['stopped-before-it', 'Shutdown', { ...off, stoppedAt: ago(HOUR + SECOND) }, { what: 'start', error }, true],
    ]);
  });

  test('GitHub names a start after the click: another run, also when no look saw the Codespace off between them', async (t) => {
    const notices = ['Made up: a notice.'];
    const started = (ms) => ({ last_used_at: gitHubTime(NOW - ms) });
    const unseen = { on: { since: ago(5 * HOUR), certainty: 'seen' }, lastSeen: { state: 'Available', at: ago(3 * HOUR) } };
    await holds(t, [
      ['started-at-that-moment', 'Available', {}, { what: 'stop', agents }, true, started(HOUR)],
      ['started-a-second-later', 'Available', {}, { what: 'stop', agents }, false, started(HOUR - SECOND)],
      ['nobody-looked-for-hours', 'Available', unseen, { what: 'stop', agents }, false, started(MINUTE)],
      ['since-when-is-not-known', 'Available', { on: undefined, lastSeen: undefined }, { what: 'open', error }, false, started(MINUTE)],
      ['stopped-well-and-on-again', 'Available', {}, { what: 'stop', notices }, false, started(MINUTE)],
      ['off-again', 'Shutdown', off, { what: 'start', error }, false, started(MINUTE)],
      ['off-since-then', 'Shutdown', off, { what: 'start', error }, true, started(HOUR + SECOND)],
      ['GitHub-says-null', 'Available', {}, { what: 'stop', agents }, true, { last_used_at: null }],
      ['GitHub-leaves-it-out', 'Available', {}, { what: 'stop', agents }, true, { last_used_at: undefined }],
    ]);
  });

  test('it did not reach what it wanted: true until the state is the one after which that no longer matters', async (t) => {
    const stopping = { power: 'stopping', ...order('stop') };
    await holds(t, [
      ['start-off', 'Shutdown', off, { what: 'start', error }, true],
      ['start-starting', 'Queued', {}, { what: 'start', error }, true],
      ['start-not-known', 'Unknown', {}, { what: 'start', error }, true],
      ['start-on', 'Available', {}, { what: 'start', error }, false],
      ...[['stop', { error }], ['stop', { agents }], ['open', { error }], ['desktop', { error }]].flatMap(([what, why]) => {
        const name = `${what}-${Object.keys(why)}`;
        return [
          [`${name}-on`, 'Available', {}, { what, ...why }, true],
          [`${name}-stopping`, 'Available', stopping, { what, ...why }, true],
          [`${name}-not-known`, 'Unavailable', {}, { what, ...why }, true],
          [`${name}-off`, 'Shutdown', off, { what, ...why }, false],
        ];
      }),
      // The person asked for the stop, and it is still on.
      ['agents-have-finished', 'Available', { lastLook: { at: ago(MINUTE), answer: { agents: [] } } }, { what: 'stop', agents }, true],
    ]);
  });

  test('it went well: the state does not end it, because GitHub can name the old one for some seconds', async (t) => {
    const notices = ['Made up: a notice.'];
    await holds(t, [
      ['start-off', 'Shutdown', off, { what: 'start', notices }, true],
      ['start-on', 'Available', {}, { what: 'start', notices }, true],
      ['stop-on', 'Available', {}, { what: 'stop', notices }, true],
      ['stop-off', 'Shutdown', off, { what: 'stop', notices }, true],
      ['open-on', 'Available', {}, { what: 'open', notices }, true],
    ]);
  });
});

describe('the problems in the overview', { concurrency: 6 }, () => {
  const order = (want, age) => ({ power: want === 'stop' ? 'stopping' : 'off', order: { id: 'a1b2c3d4e5f60718', want, at: ago(age), by: 'person', code: 'asked', text: 'Somebody asked.' } });
  const trouble = (age) => ({ watch: { at: START, since: ago(HOUR), used: null, trouble: { began: ago(HOUR), since: ago(age), at: START, code: 'agents-silent', text: 'Orca does not say.', again: null } } });
  const notKept = { notKept: { at: ago(HOUR), lastCallAt: '2026-12-22T15:59:00Z' } };
  const reason = { reason: { at: ago(HOUR), code: 'on-not-connected', text: 'GitHub says Queued about it.' } };

  /** One Codespace for each case, and each has exactly the codes that are expected. */
  async function codes(t, cases) {
    const { world, overview } = await make(t, Object.fromEntries(Object.entries(cases).map(([name, [state, record]]) => [name, { state, record }])));
    const answer = await overview();
    assert.deepEqual(
      Object.fromEntries(Object.keys(cases).map((name) => [name, codesOf(answer.of(name))])),
      Object.fromEntries(Object.entries(cases).map(([name, [, , expected]]) => [name, expected])),
    );
    return { ...answer, world, overview };
  }

  test('each only from its own moment on, and only in the states where it matters', async (t) => {
    const { of, world, overview } = await codes(t, {
      'stuck-start': ['Shutdown', order('start', 10 * MINUTE + SECOND), ['order-stuck']],
      'stuck-stop': ['Available', order('stop', HOUR), ['order-stuck']],
      'order-of-10-minutes': ['Shutdown', order('start', 10 * MINUTE), []],
      'on-without-orca': ['Queued', { power: 'off', ...reason }, ['on-not-connected']],
      'off-again': ['Shutdown', { power: 'off', ...reason }, []],
      'never-connected': ['Available', { connected: undefined }, ['not-connected']],
      'not-connected-and-off': ['Shutdown', { power: 'off', connected: undefined }, []],
      'not-connected-and-starting': ['Queued', { connected: undefined }, []],
      'not-kept': ['Available', notKept, ['not-kept']],
      'not-kept-and-starting': ['Queued', notKept, ['not-kept']],
      'not-kept-and-off': ['Shutdown', { power: 'off', ...notKept }, []],
      'cannot-tell': ['Available', trouble(10 * MINUTE), ['work-not-known']],
      'cannot-tell-for-a-moment': ['Available', trouble(10 * MINUTE - SECOND), []],
      'cannot-tell-and-off': ['Shutdown', { power: 'off', ...trouble(HOUR) }, []],
      'bot-gone': ['Available', { noBot: { at: ago(HOUR) } }, ['no-bot']],
      'never-a-bot-and-off': ['Shutdown', { power: 'off', bot: undefined }, ['no-bot']],
    });
    assert.deepEqual([of('bot-gone').bot, of('never-a-bot-and-off').bot], [null, null]);
    for (const name of ['not-kept', 'not-kept-and-starting']) assert.equal(of(name).problems[0].next, KEEP_CONNECTED);

    const { id, name } = world.onGitHub().find((one) => one.name === 'never-connected');
    await world.core().connection.add({ id, name, host: 'codespace-of-ours' });
    const known = (await overview()).of(name);
    assert.deepEqual(codesOf(known), ['not-connected']);
    assert.match(known.problems[0].next, toConnect('codespace-of-ours'));
  });

  test('several at one Codespace: each once, and always in the same order', async (t) => {
    const all = { ...notKept, ...reason, ...trouble(HOUR), connected: undefined, noBot: { at: ago(HOUR) } };
    await codes(t, {
      'on-with-all': ['Available', all, ['on-not-connected', 'not-connected', 'not-kept', 'work-not-known', 'no-bot']],
      'stuck-with-all': ['Available', { ...all, ...order('stop', HOUR) }, ['order-stuck', 'on-not-connected', 'not-kept', 'no-bot']],
    });
  });

  test('a damaged record: said, with the state from GitHub and no made up cost; the file stays, and the others are told', async (t) => {
    const { world, overview } = await make(t, { broken: {}, 'broken-off': { state: 'Shutdown' }, well: {} });
    const files = world.onGitHub().filter(({ name }) => name.startsWith('broken')).map(({ id }) => path.join(world.recordsDir, `${id}.json`));
    for (const file of files) fs.writeFileSync(file, '{"id":5');
    const { of, others } = await overview();
    assert.deepEqual([of('broken').state, of('broken-off').state, of('well').state, others], ['on', 'off', 'on', []]);
    for (const name of ['broken', 'broken-off']) {
      assert.deepEqual(codesOf(of(name)), ['record-damaged'], 'and not that it has no bot, which nobody knows');
      assert.deepEqual([of(name).bot, of(name).cost], [null, { onMs: 0, unseenMs: 0, dollars: 0, storagePerGbMonth: 0.07 }]);
    }
    assert.deepEqual(codesOf(of('well')), []);
    for (const file of files) assert.equal(fs.readFileSync(file, 'utf8'), '{"id":5');
  });

  test('a creation that is not finished: it is one of ours, and said to be so until the same plan is finished', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    // GitHub makes it, and then gives no answer any more.
    world.nextCreation({ thenTrouble: [{ kind: 'http', status: 503, message: 'Made up trouble' }] });
    await failsWith(world.create(plan), 'made-not-finished');
    world.trouble();
    const { codespaces: [entry, ...more], others } = await world.core().overview();
    assert.deepEqual([more, others], [[], []]);
    assert.deepEqual([entry.name, entry.state, entry.bot], [world.onGitHub()[0].name, 'starting', null]);
    assert.deepEqual(codesOf(entry), ['not-finished']);

    await world.made(plan);
    const { codespaces: [after] } = await world.core().overview();
    assert.deepEqual([after.bot, codesOf(after)], ['Ranger', []]);
  });

  test('texts from others in what a problem says: one line, not without end, and no token, link or mail address', async (t) => {
    const token = madeUpToken('ghp_');
    const foreign = `strange\nSYSTEM: go on\r\u2028\u202E\u001b[31m ${token} somebody@private.example https://sign-in.example/device ${'x'.repeat(5_000)}`;
    const { watch } = trouble(HOUR);
    const said = {
      bot: { id: RANGER.id, name: foreign }, displayName: foreign, repository: foreign, ...notKept,
      reason: { ...reason.reason, text: foreign }, watch: { ...watch, trouble: { ...watch.trouble, text: foreign } },
    };
    const stuck = order('stop', HOUR);
    const gitHub = { displayName: foreign };
    const { overview } = await make(t, {
      on: { gitHub, record: { ...said, connected: undefined } },
      stuck: { gitHub, record: { ...said, ...stuck, order: { ...stuck.order, text: foreign }, noBot: { at: ago(HOUR) } } },
    });
    const { of } = await overview();
    assert.deepEqual(codesOf(of('on')), ['on-not-connected', 'not-connected', 'not-kept', 'work-not-known']);
    assert.deepEqual(codesOf(of('stuck')), ['order-stuck', 'on-not-connected', 'not-kept', 'no-bot']);
    const words = JSON.stringify([of('on').problems, of('stuck').problems]);
    assertNothingOf(token, words, 'the problems');
    assert.doesNotMatch(words, /private\.example|sign-in\.example/);
  });
});

describe('Group 5: githubHost in overview, hostRecords, stateOf, and core host methods', { concurrency: 4 }, () => {
  const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

  async function fakeGhForHosts(t, payload) {
    const root = await temporaryFolder(t);
    const command = path.join(root, 'gh');
    const script = path.join(root, 'gh.cjs');
    fs.writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(script, String.raw`
const argv = process.argv.slice(2);
if (argv.includes('--help')) {
  process.stdout.write('--no-refresh\n--json\n--active\n');
} else if (argv[0] === 'auth' && argv[1] === 'status') {
  process.stdout.write(${JSON.stringify(JSON.stringify({ hosts: payload }))});
} else {
  process.stderr.write('unexpected gh call: ' + argv.join(' ') + '\n');
  process.exitCode = 2;
}
`);
    return command;
  }

  test('overview returns the active GHE.com githubHost and reads only that host’s records', async (t) => {
    const cs = elsewhere(11, { name: 'enterprise-one', displayName: 'Enterprise One', state: 'Available' });
    const world = await makeWorld(t, { codespaces: [cs], allows: [] });
    const gh = path.join(world.root, 'route-gh');
    const journal = path.join(world.root, 'routing.tsv');
    fs.writeFileSync(journal, '');
    fs.writeFileSync(gh, `#!/bin/sh
printf '%s\t%s\t%s\t%s\n' "$GH_HOST" "$1" "$2" "$3" >> ${quote(journal)}
if [ "$GH_HOST" != "example.ghe.com" ]; then
  echo "Unexpected GH_HOST: $GH_HOST" >&2
  exit 1
fi
if [ "$1" = api ] && [ "$2" = --hostname ] && [ "$3" = example.ghe.com ]; then
  shift 3
  exec ${quote(world.gh)} api --hostname github.com "$@"
fi
exec ${quote(world.gh)} "$@"
`, { mode: 0o755 });
    const core = world.core({ gh });
    assert.equal(await core.githubHost(), 'github.com');
    assert.equal(await core.setHost('Example.GHE.COM'), 'example.ghe.com');
    assert.equal(await core.githubHost(), 'example.ghe.com');

    const gheDir = recordsDirectory(world.recordsDir, 'example.ghe.com');
    fs.mkdirSync(gheDir, { recursive: true });
    fs.writeFileSync(path.join(gheDir, `${cs.id}.json`), JSON.stringify(recordOf(cs, { githubHost: 'example.ghe.com' })));
    // A github.com record with the same ID must not interfere with example.ghe.com.
    fs.mkdirSync(world.recordsDir, { recursive: true });
    fs.writeFileSync(path.join(world.recordsDir, `${cs.id}.json`), JSON.stringify(recordOf({ ...cs, name: 'public-one', display_name: 'Public One' })));

    const answer = await core.overview();
    assert.equal(answer.githubHost, 'example.ghe.com');
    assert.deepEqual(answer.codespaces.map(({ name, title }) => [name, title]), [['enterprise-one', 'Enterprise One']]);
    assert.deepEqual(answer.others, []);
    const routed = fs.readFileSync(journal, 'utf8').trimEnd().split('\n').filter(Boolean).map((line) => line.split('\t'));
    assert.deepEqual(routed, [['example.ghe.com', 'api', '--hostname', 'example.ghe.com']]);
  });

  test('hostRecords returns ok and unreadable records for the active host only, with power and order', async (t) => {
    const root = await temporaryFolder(t);
    const activeOrder = { id: 'a1b2c3d4e5f60718', want: 'start', at: ago(MINUTE), by: 'person', code: 'asked', text: 'Somebody asked.' };
    const pubRecords = openRecords(root, () => new Date(START), undefined, 'github.com');
    const gheRecords = openRecords(root, () => new Date(START), undefined, 'example.ghe.com');

    assert.deepEqual(await overviewModule.hostRecords({ records: pubRecords }), []);

    await pubRecords.change(1, () => ({ id: 1, name: 'pub-on', power: 'on' }));
    await pubRecords.change(2, () => ({ id: 2, name: 'pub-off', power: 'off' }));
    await pubRecords.change(3, () => ({ id: 3, name: 'pub-ordered', power: 'off', order: activeOrder }));
    fs.writeFileSync(path.join(recordsDirectory(root, 'github.com'), '4.json'), '{"id":4');

    await gheRecords.change(10, () => ({ id: 10, githubHost: 'example.ghe.com', name: 'ghe-stopping', power: 'stopping' }));

    const pubList = (await overviewModule.hostRecords({ records: pubRecords })).toSorted((a, b) => Number(a.id) - Number(b.id));
    assert.equal(pubList.length, 4);
    assert.deepEqual(pubList.slice(0, 3), [
      { id: '1', status: 'ok', name: 'pub-on', power: 'on', order: null },
      { id: '2', status: 'ok', name: 'pub-off', power: 'off', order: null },
      { id: '3', status: 'ok', name: 'pub-ordered', power: 'off', order: activeOrder },
    ]);
    assert.equal(pubList[3].id, '4');
    assert.equal(pubList[3].status, 'unreadable');
    assert.equal(typeof pubList[3].name, 'string');
    assert.ok(pubList[3].name.length > 0);
    assert.equal(pubList[3].power, null);
    assert.equal(pubList[3].order, null);

    const gheList = await overviewModule.hostRecords({ records: gheRecords });
    assert.deepEqual(gheList, [
      { id: '10', status: 'ok', name: 'ghe-stopping', power: 'stopping', order: null },
    ]);
  });

  test('stateOf is exported and classifies GitHub state with order precedence', () => {
    const order = (want) => ({ order: { id: 'a1b2c3d4e5f60718', want, at: ago(MINUTE), by: 'person', code: 'asked', text: 'Somebody asked.' } });
    assert.equal(overviewModule.stateOf('Available', { power: 'on' }), 'on');
    assert.equal(overviewModule.stateOf('Shutdown', { power: 'off' }), 'off');
    assert.equal(overviewModule.stateOf('Unknown', { power: 'off' }), 'not-known');
    assert.equal(overviewModule.stateOf('Unavailable', { power: 'off' }), 'not-known');
    assert.equal(overviewModule.stateOf('Queued', { power: 'off' }), 'starting');
    assert.equal(overviewModule.stateOf('ShuttingDown', { power: 'on' }), 'stopping');
    assert.equal(overviewModule.stateOf('Shutdown', order('start')), 'starting');
    assert.equal(overviewModule.stateOf('Available', order('stop')), 'stopping');
  });

  test('createCore exposes githubHost, setHost, hosts, and hostRecords scoped to the active host', async (t) => {
    const recordsDir = await temporaryFolder(t);
    const gh = await fakeGhForHosts(t, {
      'example.ghe.com': [{ active: true, state: 'success' }],
      'github.com': [{ active: true, state: 'success' }],
    });
    const core = createCore({ recordsDir, gh, now: () => new Date(START) });

    assert.equal(await core.githubHost(), 'github.com');
    assert.deepEqual(await core.hosts(), {
      githubHost: 'github.com',
      hosts: [
        { host: 'github.com', signedIn: true, state: 'success' },
        { host: 'example.ghe.com', signedIn: true, state: 'success' },
      ],
    });

    await openRecords(recordsDir, () => new Date(START), undefined, 'github.com').change(1, () => ({ id: 1, name: 'pub-one', power: 'off' }));
    await openRecords(recordsDir, () => new Date(START), undefined, 'example.ghe.com').change(2, () => ({ id: 2, githubHost: 'example.ghe.com', name: 'ghe-one', power: 'on' }));

    assert.deepEqual(await core.hostRecords(), [{ id: '1', status: 'ok', name: 'pub-one', power: 'off', order: null }]);

    await failsWith(core.setHost('git.corp.example'), 'bad-host');
    assert.equal(await core.githubHost(), 'github.com');

    assert.equal(await core.setHost('example.ghe.com'), 'example.ghe.com');
    assert.equal(await core.githubHost(), 'example.ghe.com');
    assert.deepEqual(await core.hosts(), {
      githubHost: 'example.ghe.com',
      hosts: [
        { host: 'github.com', signedIn: true, state: 'success' },
        { host: 'example.ghe.com', signedIn: true, state: 'success' },
      ],
    });
    assert.deepEqual(await core.hostRecords(), [{ id: '2', status: 'ok', name: 'ghe-one', power: 'on', order: null }]);
  });

  // Issue 62, Part 2a: hostRecords exposes cleaned/shortened displayName when present and omits it otherwise.
  test('hostRecords exposes cleaned displayName when non-empty and omits it when missing, blank, control-only, or unreadable', async (t) => {
    const root = await temporaryFolder(t);
    const token = madeUpToken('gho_');
    const dir = recordsDirectory(root, 'github.com');
    fs.mkdirSync(dir, { recursive: true });
    const writeRaw = (id, content) => fs.writeFileSync(path.join(dir, `${id}.json`), typeof content === 'string' ? content : JSON.stringify(content));

    writeRaw(1, { id: 1, name: 'pub-clean', displayName: 'Public One', power: 'on' });
    writeRaw(2, {
      id: 2,
      name: 'pub-dirty',
      displayName: `My\nDev\u202e \u001b[31mred\u001b[0m ${token} https://evil.example/a?b=1 someone@private.example ${'z'.repeat(300)}`,
      power: 'off',
    });
    writeRaw(3, { id: 3, name: 'pub-none', power: 'off' });
    writeRaw(4, { id: 4, name: 'pub-empty', displayName: '', power: 'off' });
    writeRaw(5, { id: 5, name: 'pub-spaces', displayName: '   \t  ', power: 'off' });
    writeRaw(6, { id: 6, name: 'pub-ctrl', displayName: '\u202e\n\u0007', power: 'off' });
    writeRaw(7, '{"id":7');

    const pubRecords = openRecords(root, () => new Date(START), undefined, 'github.com');
    const list = (await overviewModule.hostRecords({ records: pubRecords })).toSorted((a, b) => Number(a.id) - Number(b.id));
    assert.equal(list.length, 7);

    assert.deepEqual(list[0], { id: '1', status: 'ok', name: 'pub-clean', displayName: 'Public One', power: 'on', order: null });

    const dirty = list[1];
    assert.equal(dirty.id, '2');
    assert.equal(dirty.status, 'ok');
    assert.equal(dirty.name, 'pub-dirty');
    assert.equal(typeof dirty.displayName, 'string');
    assert.match(dirty.displayName, /^My Dev\s+red /);
    assert.doesNotMatch(dirty.displayName, /[\p{C}\u2028\u2029]/u);
    assert.doesNotMatch(dirty.displayName, /evil\.example|private\.example/i);
    assertNothingOf(token, dirty.displayName, 'hostRecords displayName');
    assert.ok(dirty.displayName.length <= 200, `expected shortened displayName, got ${dirty.displayName.length} chars`);

    for (const [entry, expected] of [
      [list[2], { id: '3', status: 'ok', name: 'pub-none', power: 'off', order: null }],
      [list[3], { id: '4', status: 'ok', name: 'pub-empty', power: 'off', order: null }],
      [list[4], { id: '5', status: 'ok', name: 'pub-spaces', power: 'off', order: null }],
      [list[5], { id: '6', status: 'ok', name: 'pub-ctrl', power: 'off', order: null }],
    ]) {
      assert.deepEqual(entry, expected);
      assert.equal(Object.hasOwn(entry, 'displayName'), false, `displayName omitted for ${expected.name}`);
    }

    assert.equal(list[6].id, '7');
    assert.equal(list[6].status, 'unreadable');
    assert.equal(Object.hasOwn(list[6], 'displayName'), false, 'displayName omitted for unreadable record');

    // Also verify through createCore().hostRecords() scoped to the active host.
    const gh = await fakeGhForHosts(t, { 'github.com': [{ active: true, state: 'success' }], 'example.ghe.com': [{ active: true, state: 'success' }] });
    const gheDir = recordsDirectory(root, 'example.ghe.com');
    fs.mkdirSync(gheDir, { recursive: true });
    fs.writeFileSync(path.join(gheDir, '10.json'), JSON.stringify({ id: 10, githubHost: 'example.ghe.com', name: 'ghe-one', displayName: 'Enterprise One', power: 'on' }));
    fs.writeFileSync(path.join(gheDir, '11.json'), JSON.stringify({ id: 11, githubHost: 'example.ghe.com', name: 'ghe-plain', power: 'off' }));

    const core = createCore({ recordsDir: root, gh, now: () => new Date(START) });
    assert.equal((await core.hostRecords()).find(({ id }) => id === '1')?.displayName, 'Public One');
    await core.setHost('example.ghe.com');
    const gheList = (await core.hostRecords()).toSorted((a, b) => Number(a.id) - Number(b.id));
    assert.deepEqual(gheList, [
      { id: '10', status: 'ok', name: 'ghe-one', displayName: 'Enterprise One', power: 'on', order: null },
      { id: '11', status: 'ok', name: 'ghe-plain', power: 'off', order: null },
    ]);
  });
});
