// Issue 7, task 7.2: what the worker does for the panel, the status bar and the command that shows the panel
// (spec agent-tools, "A small panel", "Clear errors"). Seams: `startPanel({ core, orca, log, everyMs })` of
// core/panel.js with a made-up core and a made-up Orca; the worker itself once; and what the manifest and the
// files of the panel say. What the calls of the core do has its own tests, and so has the panel (test-orca).
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { PluginError } from '../core/errors.js';
import { shortName } from '../core/foreign-text.js';
import { openRecords } from '../core/records.js';
import { settle, stopTimers } from './helpers/clock.js';
import { untilQuiet } from './helpers/quiet.js';
import { assertNoToken, atEnd, elsewhere, madeUpToken, makeWorld, RANGER, START, until } from './helpers/world.js';

const test = it;
// Only the tests fail when the module cannot be loaded, each with the reason.
const { startPanel } = await import('../core/panel.js').catch((error) => ({ startPanel() { throw error; } }));
const REQUESTS = ['act', 'bots', 'dismiss', 'hosts', 'overview', 'password', 'switch-host', 'tools', 'yeses'];
const PASSWORD = 'q7RtZ2mK';
const [ONE, TWO] = ['one-x5v7wq9r', 'two-x5v7wq9r'];
const ADDRESS = 'http://127.0.0.1:46080/vnc.html';
const refused = (code = 'made-up', more = {}) =>
  new PluginError(code, { what: 'Made up: it was refused.', state: 'Nothing was changed.', next: 'Try it again later.', ...more });
const THREE_PARTS = { what: 'Made up: it was refused.', state: 'Nothing was changed.', next: 'Try it again later.' };

/** Orca as a worker sees it: what it was told is in `posts`, `bar` and `shown`. `call(method)` can fail. */
function makeOrca(call = () => {}) {
  const [handlers, commands] = [new Map(), new Map()];
  const seen = { handlers, commands, posts: [], bar: [], shown: [], log: [] };
  // Orca sends all of it as JSON to another process.
  const asJson = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  seen.write = (text) => void seen.log.push(String(text));
  seen.orca = {
    log: seen.write,
    panels: {
      handle: (name, handler) => { handlers.set(name, handler); return { dispose: () => handlers.delete(name) }; },
      post: (event, payload) => void seen.posts.push([event, asJson(payload)]),
    },
    commands: { register: (id, handler) => { commands.set(id, handler); return { dispose: () => commands.delete(id) }; } },
    host: {
      async call(method, params) {
        await new Promise((resolve) => setImmediate(resolve));
        if (method === 'statusBar.update') seen.bar.push(asJson(params));
        if (method === 'notifications.show') seen.shown.push(`${params.title}\n${params.body ?? ''}`);
        await call(method, params);
        return { 'notifications.show': { delivered: true }, 'storage.get': { value: null } }[method] ?? { ok: true };
      },
    },
  };
  seen.request = async (name, input) => {
    assert.ok(handlers.has(name), `the worker answers "${name}"`);
    return asJson(await handlers.get(name)(asJson(input), { panel: { contributionId: 'codespaces' }, signal: new AbortController().signal }));
  };
  seen.acted = (count = 1) => until(() => seen.posts.length >= count && seen.posts.map(([event, payload]) => { assert.equal(event, 'acted'); return payload; }), 'the end of the act');
  return seen;
}

/** The worker's part with a made-up core. `calls` are those of the core that could change something or cost time. */
function begin(t, { core: made = {}, call, everyMs = 3_600_000 } = {}) {
  const seen = makeOrca(call);
  const calls = [];
  const usual = {
    githubHost: async () => 'github.com',
    setHost: async (host) => host,
    hosts: async () => ({ githubHost: 'github.com', hosts: [{ host: 'github.com', signedIn: true, state: 'success' }] }),
    hostRecords: async () => [],
    overview: async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [] }),
    startWithEntry: async () => ({ status: 'on', notices: [] }),
    stop: async () => ({ status: 'stopped', notices: [] }),
    openProject: async () => ({ shown: true }),
    openDesktop: async (name) => ({ name, address: ADDRESS }),
    closeDesktops: async () => {},
    showPassword: async (name) => ({ name, password: PASSWORD }),
    yeses: async () => [],
    bots: async () => [],
    botTools: async () => ({ hasTools: false, isOwn: false }),
    giveTools: async () => ({ hasTools: true, isOwn: true }),
    takeTools: async () => ({ hasTools: false, isOwn: false }),
    countOn: async () => 0,
    showPanel: async () => {},
  };
  const core = Object.fromEntries(Object.entries({ ...usual, ...made }).map(([name, work]) => [name, async (...args) => {
    if (!['overview', 'countOn', 'githubHost'].includes(name)) calls.push([name, ...args]);
    return work(...args);
  }]));
  core.onDesktopEnd = (listener) => { seen.desktopEnds = (name) => listener({ name }); };
  const wrong = [];
  const onUnhandled = (reason) => wrong.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const end = startPanel({ core, orca: seen.orca, log: seen.write, everyMs });
  assert.equal(typeof end, 'function', 'startPanel gives the function that ends it');
  atEnd(t, async () => {
    await end();
    await settle(); // Node tells of a rejection that nobody handled once the turn is over
    process.off('unhandledRejection', onUnhandled);
    assert.deepEqual(wrong, [], 'an unhandled rejection ends the worker');
  });
  return Object.assign(seen, { calls, end });
}

function isThreeParts(error, where) {
  assert.deepEqual(Object.keys(error ?? {}).sort(), ['next', 'state', 'what'], where);
  for (const part of Object.values(error)) assert.match(part, /\w+ \w+/, where);
  assertNoToken(JSON.stringify(error), where);
}

describe('the requests of the panel', () => {
  test('overview: that of the core, and what is under way for which Codespace', async (t) => {
    const waiting = Promise.withResolvers();
    const answer = { at: '2026-12-23T12:00:00.000Z', pricesReadOn: '2026-12-22', others: [{ name: 'other', state: 'on' }], codespaces: [{ name: ONE, state: 'on' }] };
    const worker = begin(t, { core: { overview: async () => answer, stop: () => waiting.promise } });
    assert.deepEqual([...worker.handlers.keys()].sort(), REQUESTS);
    assert.deepEqual(await worker.request('overview', {}), { ...answer, busy: {} });
    await worker.request('act', { name: ONE, what: 'stop' });
    assert.deepEqual(await worker.request('overview', {}), { ...answer, busy: { [ONE]: 'stop' } });
    waiting.resolve({ notices: [] });
    await worker.acted();
    assert.deepEqual(await worker.request('overview', {}), { ...answer, busy: {} });
  });

  test('act: it is begun at once, once for each Codespace, does the right thing, and its end is posted', async (t) => {
    for (const [what, input, call, answer, posted] of [
      ['start', {}, ['startWithEntry', ONE], { status: 'on', notices: [{ code: 'keeper-not-told', text: 'Made up: a notice.' }] }, { notices: ['Made up: a notice.'] }],
      ['stop', {}, ['stop', ONE, { by: 'person', despite: [] }], { status: 'stopped', notices: [] }, { notices: [] }],
      ['stop', { despite: ['orca_session_id:1', 'codex two'] }, ['stop', ONE, { by: 'person', despite: ['orca_session_id:1', 'codex two'] }], { status: 'stopped', notices: [] }, { notices: [] }],
      ['open', {}, ['openProject', ONE], { shown: true }, { notices: [] }],
      ['desktop', {}, ['openDesktop', ONE], { name: ONE, address: ADDRESS }, { notices: [], address: ADDRESS }],
    ]) {
      const waiting = Promise.withResolvers();
      const worker = begin(t, { core: { [call[0]]: () => waiting.promise } });
      const act = (name, how = what) => worker.request('act', { name, what: how, ...input });
      assert.deepEqual(await Promise.all([act(ONE), act(ONE), act(TWO)]), [{ begun: true }, { begun: false }, { begun: true }]);
      assert.deepEqual(await act(ONE, 'start'), { begun: false }, 'nor another thing');
      assert.deepEqual(worker.posts, []);
      const [[method, name, options], ...others] = worker.calls;
      // `despite` may be left out when there is none: that is the same for the core.
      assert.deepEqual([method, name, ...(options ? [{ despite: [], ...JSON.parse(JSON.stringify(options)) }] : [])], call);
      assert.deepEqual(others.map(([, whose]) => whose), [TWO]);

      waiting.resolve(answer);
      const posts = await worker.acted(2);
      assert.deepEqual(posts.find((post) => post.name === ONE), { name: ONE, what, ...posted });
      assert.deepEqual(await act(ONE), { begun: true }, 'and then again');
      await worker.acted(3);
    }
  });

  test('an act that fails: the three parts are posted, without a token, and the next one can begin', async (t) => {
    const token = madeUpToken('gho_');
    for (const error of [refused(), new TypeError(`made up: a fault with ${token}`), 'no error at all']) {
      const worker = begin(t, { core: { startWithEntry: async () => { throw error; } } });
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: true });
      const [{ error: said, ...post }] = await worker.acted();
      assert.deepEqual(post, { name: ONE, what: 'start', notices: [] });
      isThreeParts(said, inspect(error));
      if (error instanceof PluginError) assert.deepEqual(said, THREE_PARTS);
      assertNoToken(worker.log.join('\n'), 'the log');
      assert.deepEqual((await worker.request('overview', {})).busy, {});
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: true });
      await worker.acted(2);
    }
  });

  test('a stop while agents are at work is no error: the agents are posted, each with its key as it is and a name to read', async (t) => {
    const nothing = '\u202e\n\u0007';
    const long = `Mend\nthe login ${madeUpToken('gho_')} ${'and more '.repeat(20)}`;
    const table = [
      // [key, name, tool, what is shown]
      ['orca_session_id:1', 'Mend the login', 'claude', 'Mend the login'],
      ['key \u202e\n of https://made-up.example/1 ', long, 'claude', shortName(long)],
      ['3', null, 'codex', 'codex'], ['4', nothing, 'made\nup', 'made up'], ['5', '', nothing, 'an agent'], ['the-key-6', null, null, 'an agent'],
    ];
    const agents = table.map(([key, name, tool]) => ({ key, name, tool, since: null }));
    const worker = begin(t, { core: { stop: async () => { throw refused('agents-at-work', { agents }); } } });
    await worker.request('act', { name: ONE, what: 'stop' });
    const [{ agents: posted, ...post }] = await worker.acted();
    assert.deepEqual(post, { name: ONE, what: 'stop', notices: [] });
    assert.deepEqual(posted, table.map(([key, , , name]) => ({ key, name })));
  });

  test('the end of a way to the desktop is posted, with the name of its Codespace', async (t) => {
    const worker = begin(t);
    assert.deepEqual(worker.posts, []);
    worker.desktopEnds(TWO);
    await until(() => worker.posts.length > 0, 'the post');
    assert.deepEqual(worker.posts, [['desktop-ended', { name: TWO }]]);
  });

  test('password: it is given to who asks, and goes nowhere else', async (t) => {
    const worker = begin(t);
    assert.deepEqual(await worker.request('password', { name: ONE }), { password: PASSWORD });
    assert.deepEqual(worker.calls, [['showPassword', ONE]]);
    assert.ok(!JSON.stringify([worker.log, worker.posts, worker.bar, worker.shown]).includes(PASSWORD));
  });

  test('yeses, bots and tools: those of the core, and of the bots only those of this computer', async (t) => {
    const yeses = [{ what: 'made', name: ONE, words: 'yes, make it', at: '2026-12-20T19:02:00.000Z' }];
    const bots = [{ id: 'bot-1', name: 'Ranger', paused: false, server: null }, { id: 'bot-2', name: 'Far', paused: false, server: 'cs-one' },
      { id: 'bot-3', name: 'Two\nlines', paused: false, server: null }, { id: 'bot-4', name: '\u202e\n', paused: false, server: null }];
    const worker = begin(t, { core: { yeses: async () => yeses, bots: async () => bots } });
    assert.deepEqual(await worker.request('yeses', {}), { yeses });
    assert.deepEqual(await worker.request('bots', {}), { bots: [{ id: 'bot-1', name: 'Ranger' }, { id: 'bot-3', name: 'Two lines' }, { id: 'bot-4', name: 'bot-4' }] });
    worker.calls.length = 0;
    const answers = [];
    for (const what of ['look', 'give', 'take']) answers.push(await worker.request('tools', { bot: 'bot-1', what }));
    assert.deepEqual(worker.calls, [['botTools', 'bot-1'], ['giveTools', 'bot-1'], ['takeTools', 'bot-1']]);
    assert.deepEqual(answers, [{ hasTools: false, isOwn: false }, { hasTools: true, isOwn: true }, { hasTools: false, isOwn: false }]);
  });

  test('a handler never throws: each failure is an answer with three parts', async (t) => {
    const fails = async () => { throw refused(); };
    const worker = begin(t, { core: { overview: fails, showPassword: fails, yeses: fails, bots: fails, botTools: fails, giveTools: fails, takeTools: fails } });
    for (const [name, input] of [
      ['overview', {}], ['password', { name: ONE }], ['yeses', {}], ['bots', {}], ...['look', 'give', 'take'].map((what) => ['tools', { bot: 'bot-1', what }]),
    ]) assert.deepEqual(await worker.request(name, input), { error: THREE_PARTS }, name);

    worker.calls.length = 0;
    for (const input of [{ name: ONE, what: 'delete' }, { name: ONE, what: 'constructor' }, null]) {
      assert.notEqual((await worker.request('act', input)).begun, true, inspect(input));
    }
    for (const input of [{ bot: 'bot-1', what: 'all' }, undefined]) isThreeParts((await worker.request('tools', input)).error, inspect(input));
    await settle(); // an act that was begun calls the core without waiting for a timer
    assert.deepEqual(worker.calls, [], 'what is not known does nothing');
  });
});

// Issue 34: a panel is closed when another part of the sidebar is shown. So the worker keeps what became of a click.
describe('what became of the last click at each Codespace', () => {
  const NOTICE = { code: 'made-up', text: 'Made up: a notice.' };
  const AGENTS = [{ key: 'orca_session_id:1', name: 'Mend the login', tool: 'claude', since: null }];
  const stopRefused = async () => { throw refused('agents-at-work', { agents: AGENTS }); };

  /** A worker whose core gives back each outcome that it gets, but none of those in `over`. `given` has what it got at each look. */
  function make(t, core = {}) {
    const [given, over] = [[], new Set()];
    const worker = begin(t, { core: {
      startWithEntry: async () => ({ status: 'on', notices: [NOTICE] }),
      async overview(outcomes) {
        given.push(structuredClone(outcomes));
        if (worker.isDown) throw refused();
        const codespaces = [ONE, TWO].map((name) => ({ name, state: 'on', outcome: over.has(name) ? null : (outcomes?.[name] ?? null) }));
        return { at: '2026-12-23T12:00:00.000Z', pricesReadOn: '2026-12-22', others: [], codespaces };
      },
      ...core,
    } });
    let ends = 0;
    return Object.assign(worker, {
      given, over,
      /** A click, up to its end. */
      async clicks(name, what) {
        assert.deepEqual(await worker.request('act', { name, what }), { begun: true });
        return (await worker.acted(ends += 1)).at(-1);
      },
      /** What the panel gets for each of the two at a look. */
      look: async () => Object.fromEntries((await worker.request('overview', {})).codespaces.map(({ name, outcome }) => [name, outcome])),
    });
  }

  test('it goes to the core with each look, and on to the panel: what the post said, which click and when it ended', async (t) => {
    for (const [what, core, expected] of [
      ['start', {}, { notices: [NOTICE.text] }],
      ['start', { startWithEntry: async () => { throw refused(); } }, { notices: [], error: THREE_PARTS }],
      ['stop', { stop: stopRefused }, { notices: [], agents: [{ key: 'orca_session_id:1', name: 'Mend the login' }] }],
      ['desktop', { openDesktop: async () => ({ address: ADDRESS, notices: [NOTICE] }) }, { notices: [NOTICE.text] }], // and no address
      // Such as a port that was open and is shut again, before the desktop did not come.
      ['desktop', { openDesktop: async () => { throw refused('desktop-not-reached', { notices: [{ text: NOTICE.text }] }); } }, { notices: [NOTICE.text], error: THREE_PARTS }],
    ]) {
      const worker = make(t, core);
      const { name, address, ...post } = await worker.clicks(ONE, what);
      assert.deepEqual([name, address, post], [ONE, what === 'desktop' && !expected.error ? ADDRESS : undefined, { what, ...expected }], 'the post stays as it is');
      for (let i = 0; i < 2; i += 1) {
        const { [ONE]: outcome, [TWO]: none } = await worker.look();
        assert.deepEqual([outcome, none], [{ what, at: outcome?.at, ...expected }, null], `${what}, look ${i + 1}`);
        assert.equal(outcome.at, new Date(outcome.at).toISOString());
        assert.deepEqual(worker.given.at(-1), { [ONE]: outcome }, 'the core got it by the name of the Codespace');
      }
    }
  });

  test('its time is that of the end, not of the click', async (t) => {
    const [click, end] = ['2026-12-23T12:00:00.000Z', '2026-12-23T12:03:07.000Z'];
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(click) }); // only the test moves the clock
    const waiting = Promise.withResolvers();
    const worker = make(t, { startWithEntry: () => waiting.promise });
    assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: true });
    t.mock.timers.setTime(Date.parse(end));
    waiting.resolve({ notices: [NOTICE] });
    await worker.acted();
    assert.equal((await worker.look())[ONE]?.at, end);
  });

  test('nothing is kept of an act with nothing to say, nor of a password, given or refused', async (t) => {
    let isRefused = false;
    const worker = make(t, { showPassword: async () => { if (isRefused) throw refused(); return { password: PASSWORD }; } });
    for (const what of ['stop', 'open', 'desktop']) await worker.clicks(ONE, what);
    for (isRefused of [false, true]) await worker.request('password', { name: ONE });
    await worker.look();
    assert.deepEqual(worker.given, [{}]);
  });

  test('it is kept before it is posted, and also when the post fails', async (t) => {
    const worker = make(t);
    const looks = [];
    worker.orca.panels.post = (event) => { looks.push([event, worker.look()]); throw new Error('made up: no panel'); };
    await worker.request('act', { name: ONE, what: 'start' });
    await until(() => looks.length > 0, 'the post');
    const [[event, atThePost]] = looks;
    assert.equal(event, 'acted');
    for (const look of [atThePost, worker.look()]) assert.deepEqual((await look)[ONE]?.notices, [NOTICE.text]);
  });

  test('"dismiss" forgets that of its Codespace alone', async (t) => {
    const worker = make(t, { stop: stopRefused });
    await worker.clicks(ONE, 'stop');
    await worker.clicks(TWO, 'stop');
    for (let i = 0; i < 2; i += 1) assert.deepEqual(await worker.request('dismiss', { name: ONE }), { dismissed: true }, 'also when there is none');
    await worker.look();
    assert.deepEqual(Object.keys(worker.given.at(-1)), [TWO]);
  });

  test('one for which the core gave null is forgotten for good; a look that fails forgets nothing', async (t) => {
    const worker = make(t);
    await worker.clicks(ONE, 'start');
    await worker.clicks(TWO, 'start');
    worker.isDown = true;
    assert.deepEqual(await worker.request('overview', {}), { error: THREE_PARTS });
    worker.isDown = false;
    assert.deepEqual(Object.values(await worker.look()).map((outcome) => outcome?.notices), [[NOTICE.text], [NOTICE.text]]);
    worker.over.add(ONE);
    assert.equal((await worker.look())[ONE], null);
    worker.over.clear();
    await worker.look();
    assert.deepEqual(Object.keys(worker.given.at(-1)), [TWO]);
  });

  test('a new click there forgets it when it begins; one that is not taken, or at another Codespace, does not', async (t) => {
    const waiting = Promise.withResolvers();
    const worker = make(t, { stop: () => waiting.promise });
    await worker.clicks(ONE, 'start');
    assert.deepEqual(await worker.request('act', { name: ONE, what: 'delete' }), { begun: false });
    await worker.request('act', { name: TWO, what: 'stop' });
    assert.deepEqual((await worker.look())[ONE]?.notices, [NOTICE.text]);
    assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
    assert.deepEqual([await worker.look(), worker.given.at(-1)], [{ [ONE]: null, [TWO]: null }, {}]);
    waiting.resolve({ notices: [] });
    await worker.acted(3);
    await worker.look();
    assert.deepEqual(worker.given.at(-1), {}, 'and it does not come back');
  });

  test('one that comes while a look is under way is not lost, whatever that look says of the one before', async (t) => {
    for (const hadOne of [false, true]) {
      let held;
      const answers = [];
      const worker = make(t, {
        stop: stopRefused,
        overview(outcomes) {
          answers.push(structuredClone(outcomes));
          return held?.promise ?? { codespaces: [{ name: ONE, outcome: outcomes?.[ONE] ?? null }] };
        },
      });
      if (hadOne) await worker.clicks(ONE, 'start');
      held = Promise.withResolvers();
      const looking = worker.request('overview', {});
      await until(() => answers.length === 1, 'the look');
      await worker.request('act', { name: ONE, what: 'stop' });
      await worker.acted(hadOne ? 2 : 1);
      held.resolve({ codespaces: [{ name: ONE, outcome: null }] });
      await looking;
      held = undefined;
      assert.deepEqual((await worker.look())[ONE]?.agents, [{ key: 'orca_session_id:1', name: 'Mend the login' }], hadOne ? 'after another one' : 'the first one');
    }
  });
});

// ---- What a person reads there. Some of it was written by others: a title, a branch, the words of gh.

describe('the texts for the panel', () => {
  const OWN_LINKS = ['https://github.com/codespaces', 'https://www.githubstatus.com', 'https://cli.github.com'];
  const nasty = () => `Made up:\nthe first\u202e words \u001b[31mred\u001b[0m \u2028 ${madeUpToken('gho_')} https://evil.example/a?b=1 HTTPS://EVIL.example somebody@private.example ${'and more '.repeat(300)}`;
  /** All texts in an answer but those that go through as they are. */
  const textsIn = (value, key) => {
    if (typeof value === 'string') return ['key', 'id', 'address', 'password'].includes(key) ? [] : [value];
    return value && typeof value === 'object' ? Object.entries(value).flatMap(([name, inner]) => textsIn(inner, name)) : [];
  };
  const isPlain = (value, where) => {
    for (const text of textsIn(value)) {
      assert.doesNotMatch(text, /[\p{C}\u2028\u2029]/u, where);
      assert.ok(text.length <= 1_000, `${where}: ${text.length} characters`);
      assertNoToken(text, where);
      assert.doesNotMatch(text, /private\.example|evil\.example/i, where);
    }
  };
  const isNasty = (text, where) => assert.match(text, /^Made up: the first\s+words /, `${where}: the rest stays`);

  test('whatever others wrote is one plain line of at most 1000 characters, in every answer and every post', async (t) => {
    const parts = () => ({ what: nasty(), state: nasty(), next: nasty() });
    const fails = async () => { throw new PluginError('made-up', parts()); };
    const bad = begin(t, { core: { overview: fails, showPassword: fails, yeses: fails, bots: fails, botTools: fails, startWithEntry: fails, stop: async () => { throw new Error(nasty()); } } });
    const errors = [];
    for (const [name, input] of [['overview', {}], ['password', { name: ONE }], ['yeses', {}], ['bots', {}], ['tools', { bot: 'bot-1', what: 'look' }]]) errors.push([name, (await bad.request(name, input)).error]);
    await bad.request('act', { name: ONE, what: 'start' });
    errors.push(['acted', (await bad.acted())[0].error]);
    for (const [where, error] of errors) {
      isPlain(error, where);
      for (const part of ['what', 'state', 'next']) isNasty(error[part], `${where}, ${part}`);
    }
    await bad.request('act', { name: TWO, what: 'stop' });
    isPlain((await bad.acted(2))[1], 'a fault');

    const texts = () => ({ title: nasty(), repository: nasty(), bot: nasty(), problems: [{ code: 'no-bot', text: nasty(), next: nasty() }] });
    const good = begin(t, { core: {
      overview: async () => ({ at: '2026-12-23T12:00:00.000Z', pricesReadOn: '2026-12-22', others: [{ name: nasty(), state: 'on' }], codespaces: [{ name: ONE, state: 'on', ...texts(), desktop: { address: ADDRESS } }] }),
      yeses: async () => [{ what: 'made', name: ONE, words: nasty(), at: '2026-12-20T19:02:00.000Z' }],
      startWithEntry: async () => ({ status: 'on', notices: [{ code: 'one', text: nasty() }, { code: 'two', text: 'Made up: the second.' }] }),
    } });
    const overview = await good.request('overview', {});
    isPlain(overview, 'overview');
    const [codespace] = overview.codespaces;
    for (const text of [codespace.title, codespace.repository, codespace.bot, codespace.problems[0].text, codespace.problems[0].next, overview.others[0].name]) isNasty(text, 'overview');
    assert.deepEqual([codespace.name, codespace.desktop], [ONE, { address: ADDRESS }]);
    const yeses = await good.request('yeses', {});
    isPlain(yeses, 'yeses');
    isNasty(yeses.yeses[0].words, 'yeses');
    await good.request('act', { name: ONE, what: 'start' });
    const [{ notices }] = await good.acted();
    isPlain(notices, 'notices');
    isNasty(notices[0], 'notices');
    assert.equal(notices[1], 'Made up: the second.');
  });

  test('so it is with what became of a click, when it comes with the overview; a key stays as it is', async (t) => {
    const key = 'key \u202e\n of https://made-up.example/1 ';
    const worker = begin(t, { core: {
      overview: async (outcomes = {}) => ({ codespaces: [ONE, TWO].map((name) => ({ name, outcome: outcomes[name] ?? null })) }),
      startWithEntry: async () => { throw new PluginError('made-up', { what: nasty(), state: nasty(), next: nasty() }); },
      openProject: async () => ({ notices: [{ code: 'one', text: nasty() }] }),
      stop: async () => { throw refused('agents-at-work', { agents: [{ key, name: nasty(), tool: 'claude' }] }); },
    } });
    const outcomeOf = async (name) => {
      const answer = await worker.request('overview', {});
      isPlain(answer, 'overview');
      return answer.codespaces.find((one) => one.name === name).outcome ?? assert.fail(`the outcome at ${name}`);
    };
    await worker.request('act', { name: ONE, what: 'start' });
    await worker.request('act', { name: TWO, what: 'open' });
    await worker.acted(2);
    const { error } = await outcomeOf(ONE);
    for (const part of ['what', 'state', 'next']) isNasty(error[part], part);
    isNasty((await outcomeOf(TWO)).notices[0], 'notice');
    await worker.request('act', { name: ONE, what: 'stop' });
    await worker.acted(3);
    assert.deepEqual((await outcomeOf(ONE)).agents, [{ key, name: shortName(nasty()) }]);
  });

  /** What the panel gets for these parts of an error. */
  const saidFor = async (t, parts) => {
    let error;
    const worker = begin(t, { core: { yeses: async () => { throw error; } } });
    const all = [];
    for (const part of parts) {
      error = refused('made-up', part);
      all.push((await worker.request('yeses', {})).error);
    }
    return all;
  };

  test('the three links of the plugin itself stay, and one that only looks like them goes', async (t) => {
    const own = `Look at ${OWN_LINKS[0]}. Or at ${OWN_LINKS[1]}, or get it (${OWN_LINKS[2]}).`;
    const others = ['https://cli.github.com.evil.example', 'https://github.com/codespaces/made-up', 'https://github.com/codespaces.evil.example/x', 'https://github.com/codespaces-made-up', 'https://www.githubstatus.com@evil.example/', 'https://github.com/octo-person'];
    const [first, ...rest] = await saidFor(t, [{ next: own }, ...others.map((link) => ({ next: `Look at ${link} for it.` }))]);
    assert.equal(first.next, own);
    rest.forEach(({ next }, i) => {
      assert.doesNotMatch(next, /https?:|evil|made-up|octo/, others[i]);
      assert.match(next, /^Look at .* for it\.$/);
    });
  });

  const FALLBACK = 'Try again in a moment, or ask your bot about it.';

  test('no name of a tool: the sentence stays without it where it can, else the sentence goes', async (t) => {
    const table = [
      ['Look at the Codespace in a minute, with codespaces_look.', 'Look at the Codespace in a minute.'],
      ['Ask for the start again with codespace_start.', 'Ask for the start again.'],
      ['Look at https://github.com/codespaces, or ask for the stop again with codespace_stop.', 'Look at https://github.com/codespaces, or ask for the stop again.'],
      ['Wait a little and look again with codespaces_look, or ask for a stop with codespace_stop.', 'Wait a little and look again, or ask for a stop.'],
      ['Start it with codespace_start, then ask again.', 'Start it, then ask again.'],
      ['Tell the person. To end it, ask for its deletion with codespace_delete: that says first what would be lost.', 'Tell the person. To end it, ask for its deletion: that says first what would be lost.'],
      ['Call codespace_start for it: that writes the entry.', FALLBACK],
      ['Then call codespace_yes again with the same plan. When the entry was changed by hand, show the change to the person first.', 'When the entry was changed by hand, show the change to the person first.'],
      ['Try it again later.', 'Try it again later.'],
    ];
    const said = await saidFor(t, table.map(([next]) => ({ next })));
    assert.deepEqual(said.map(({ next }) => next), table.map(([, expected]) => expected));
    const [inside] = await saidFor(t, [{ next: 'Look whether the Codespace can be reached (codespaces_look with inside), then try again.' }]);
    assert.ok(['Look whether the Codespace can be reached, then try again.', FALLBACK].includes(inside.next), inside.next);

    const notice = { code: 'made-up', text: 'Made up: the port is open. A stop of the Codespace shuts it: codespace_stop.' };
    const words = 'yes, codespace_yes it , please';
    const worker = begin(t, { core: { startWithEntry: async () => ({ notices: [notice] }), yeses: async () => [{ what: 'made', name: ONE, words, at: '2026-12-20T19:02:00.000Z' }] } });
    await worker.request('act', { name: ONE, what: 'start' });
    assert.deepEqual((await worker.acted())[0].notices, ['Made up: the port is open. A stop of the Codespace shuts it.']);
    assert.equal((await worker.request('yeses', {})).yeses[0].words, words, 'the words of a yes stay as they were said');
  });

  test('so for every text of the core that names a tool', async (t) => {
    const folder = new URL('../core/', import.meta.url);
    const TOOL = /codespaces?_[a-z]/;
    const real = fs.readdirSync(folder).filter((name) => name.endsWith('.js') && !['tools.js', 'tool-texts.js', 'news-texts.js'].includes(name))
      .flatMap((name) => fs.readFileSync(new URL(name, folder), 'utf8').split('\n'))
      .filter((line) => !/^\s*\/\//.test(line))
      .flatMap((line) => [...line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map(([, a, b, c]) => a ?? b ?? c))
      .filter((text) => TOOL.test(text) && text.includes(' '))
      .map((text) => text.replace(/\$\{[^}]*\}/g, 'made-up').trim());
    assert.ok(real.length >= 20, `${real.length} texts found`);
    const first = 'Made up: it failed.';
    // What a name leaves behind when only the name went. Some stand in the text of the core too ("the other call,").
    const LOOSE = /\b(?:with|call|in|to|or|and)[.,;:)]/gi;
    const loose = (text, end) => (text.match(LOOSE) ?? []).filter((found) => found === end).length;
    const said = await saidFor(t, real.map((text) => ({ what: `${first} ${text}`, state: `${first} ${text}`, next: text })));
    said.forEach((error, i) => {
      for (const part of ['what', 'state', 'next']) {
        const text = error[part];
        const where = `${part}: "${real[i]}" became "${text}"`;
        assert.doesNotMatch(text, TOOL, where);
        assert.doesNotMatch(text, /[,;:(]\s*[.,;:)]|\s[.,;:)](?=\s|$)|\(\s|\s\s|^\s|\s$/, where);
        for (const end of text.match(LOOSE) ?? []) assert.ok(loose(text, end) <= loose(real[i], end), `${where}: "${end}"`);
        assert.doesNotMatch(text, /\b(?:call|pass it to) (?:again|once|for|with)\b/i, where);
        if (part === 'next') assert.match(text, /^\S+ .*\S$/, where);
        else assert.ok(text.startsWith(first), where);
      }
    });
  });
});

describe('the status bar', () => {
  const EVERY = 30;
  const texts = ({ bar }) => bar.map(({ id, text }) => [id, text]);
  const item = (text) => ['codespaces', text];

  test('it says how many are on: at the start, at each time, and only when that is another number', async (t) => {
    let count = 0;
    let asked = 0;
    const worker = begin(t, { everyMs: EVERY, core: { countOn: async () => { asked += 1; return count; } } });
    const passes = async (more = 3) => { const enough = asked + more; await until(() => asked >= enough, 'the next looks'); };
    await passes();
    assert.deepEqual(worker.bar, [], 'the manifest says already that none is on');
    for (const next of [1, 2, 0]) {
      count = next;
      await passes();
    }
    assert.deepEqual(texts(worker), [item('1 Codespace on'), item('2 Codespaces on'), item('No Codespace on')]);
    for (const { tooltip } of worker.bar) assert.match(tooltip, /Codespace/);
  });

  test('it is right at the start and right after an act, without waiting for the time', async (t) => {
    let count = 1;
    const worker = begin(t, { core: { countOn: async () => count, stop: async () => { count = 0; return { notices: [] }; } } });
    await until(() => worker.bar.length === 1, 'the number at the start');
    await worker.request('act', { name: ONE, what: 'stop' });
    await until(() => worker.bar.length === 2, 'the number after the act');
    assert.deepEqual(texts(worker), [item('1 Codespace on'), item('No Codespace on')]);
  });

  test('a look or an update that fails is made good at the next time', async (t) => {
    let [looks, updates] = [0, 0];
    const worker = begin(t, {
      everyMs: EVERY,
      core: { countOn: async () => { if ((looks += 1) === 1) throw refused(); return 2; } },
      call: (method) => { if (method === 'statusBar.update' && (updates += 1) === 1) throw new Error('unavailable'); },
    });
    await until(() => updates >= 2, 'a second update');
    const enough = looks + 3;
    await until(() => looks >= enough, 'more looks');
    assert.deepEqual(texts(worker), [item('2 Codespaces on'), item('2 Codespaces on')], 'the one that failed, and one more');
  });

  test('the end stops the looks and closes the desktops', async (t) => {
    let asked = 0;
    const clock = stopTimers(t);
    const worker = begin(t, { everyMs: EVERY, core: { countOn: async () => (asked += 1) } });
    await settle();
    clock.tick(EVERY);
    await settle();
    assert.equal(asked, 2, 'a look at the start, and one at the time');
    await worker.end();
    clock.tick(EVERY * 5);
    await settle();
    assert.equal(asked, 2, 'no look after the end');
    assert.deepEqual(worker.calls, [['closeDesktops']]);
  });
});

test('the command "show" opens the panel; when that fails the person is told, and it is logged', async (t) => {
  const good = begin(t);
  await good.commands.get('show')(undefined, { signal: new AbortController().signal });
  assert.deepEqual([good.calls, good.shown, good.log], [[['showPanel']], [], []]);

  const bad = begin(t, { core: { showPanel: async () => { throw refused('orca-failed'); } } });
  await bad.commands.get('show')(undefined, { signal: new AbortController().signal });
  assert.equal(bad.shown.length, 1);
  assert.match(bad.shown[0], /Try it again later/, 'with what the person can do');
  assert.ok(bad.log.length > 0);
});

test('an old Orca without panels and commands: the status bar works, and nothing fails', async (t) => {
  const seen = makeOrca();
  const { panels, commands, ...old } = seen.orca;
  let desktopEnds;
  const end = startPanel({ core: { githubHost: async () => 'github.com', countOn: async () => 1, closeDesktops: async () => {}, onDesktopEnd: (listener) => { desktopEnds = listener; } }, orca: old, log: seen.write, everyMs: 3_600_000 });
  atEnd(t, end);
  await until(() => seen.bar.length === 1, 'the status bar');
  desktopEnds?.({ name: ONE });
});

// ---- The worker itself

describe('worker.mjs', () => {
  // It makes a core of its own, in the home folder, and starts `gh` and `orca` by their names. So both are
  // others here before it is loaded.
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'codespaces-for-orca-home-'));
  const { HOME, PATH } = process.env;
  after(() => {
    Object.assign(process.env, { HOME, PATH });
    fs.rmSync(home, { recursive: true, force: true });
  });

  test('activate starts all of it with the real core, and deactivate ends it', async (t) => {
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    for (const name of ['gh', 'orca', 'ssh']) fs.writeFileSync(path.join(bin, name), '#!/bin/sh\necho "made up: no network" >&2\nexit 1\n', { mode: 0o755 });
    Object.assign(process.env, { HOME: home, PATH: bin });
    const records = openRecords(path.join(home, '.codespaces-for-orca'));
    const note = (id, power) => records.change(id, () => ({ id, name: `made-up-${id}`, power }));
    await note(7, 'on');
    const worker = await import('../worker.mjs');
    const seen = makeOrca();
    const clock = stopTimers(t);
    const texts = () => seen.bar.map(({ text }) => text);
    // A look reads the records, then tells the status bar: once the work is quiet, a look that was begun is told.
    const quiet = (what) => untilQuiet(`the end of the work ${what}`);

    await worker.default(seen.orca);
    await quiet('of the start');
    assert.deepEqual(texts(), ['1 Codespace on'], 'the number at the start');
    assert.deepEqual([[...seen.handlers.keys()].sort(), [...seen.commands.keys()]], [REQUESTS, ['show']]);
    await note(8, 'on');
    clock.tick(60_000);
    await quiet('that the minute began');
    assert.deepEqual(texts(), ['1 Codespace on', '2 Codespaces on'], 'the number after a minute');
    await worker.deactivate();
    await note(9, 'on');
    clock.tick(60_000);
    await quiet('after the end');
    assert.deepEqual(texts(), ['1 Codespace on', '2 Codespaces on'], 'no look after the end');
  });
});

// ---- The manifest and the files

describe('the manifest and the files of the panel', () => {
  const root = new URL('../', import.meta.url);
  const manifest = JSON.parse(fs.readFileSync(new URL('orca-plugin.json', root), 'utf8'));

  test('one panel drawn by Orca, the command that shows it, on the status bar item; and no new right', () => {
    const { panels = [], commands = [], statusBarItems } = manifest.contributes;
    assert.deepEqual(panels.map(({ id, ui, entry }) => ({ id, ui, entry })), [{ id: 'codespaces', ui: 'components', entry: 'panel.tsx' }]);
    assert.deepEqual(commands.map(({ id }) => id), ['show']);
    assert.deepEqual(statusBarItems.map(({ id, command, text }) => ({ id, command, text })), [{ id: 'codespaces', command: 'show', text: 'No Codespace on' }]);
    for (const { title } of [...panels, ...commands]) assert.match(title, /Codespaces/);
    assert.deepEqual(manifest.capabilities.map(({ kind }) => kind).sort(), ['notifications:show', 'storage:own']);
    assert.equal(manifest.engines.orca, '>=1.4.319');
  });

  // Orca loads the panel into a page without Node. Its test kit runs it in Node, and would not notice.
  test('the panel imports only "orca" and files beside it, and so do these', () => {
    const seen = new Set();
    const walk = (url) => {
      if (seen.has(url.href)) return;
      seen.add(url.href);
      const code = fs.readFileSync(url, 'utf8');
      for (const [, from] of code.matchAll(/(?:\bfrom|\bimport|\bimport\s*\()\s*['"]([^'"]+)['"]/g)) {
        if (from === 'orca') continue;
        assert.match(from, /^\.\.?\//, `${url.pathname} imports ${from}`);
        walk(['', '.ts', '.tsx', '.js'].map((end) => new URL(`${from}${end}`, url)).find((file) => fs.existsSync(file)) ?? assert.fail(`${from} is not there`));
      }
    };
    walk(new URL('panel.tsx', root));
  });
});

// ---- Group 5: status bar host display, dynamic OUR_LINKS, hosts, and switch-host safety

describe('Group 5: status bar host display and dynamic OUR_LINKS', () => {
  const EVERY = 30;

  test('status bar omits github.com on github.com, includes githubHost in text and tooltip on GHE.com, and updates immediately on startup even with 0 on', async (t) => {
    const clock = stopTimers(t);
    let count = 0;
    const ghe = begin(t, {
      everyMs: EVERY,
      core: {
        githubHost: async () => 'example.ghe.com',
        countOn: async () => count,
      },
    });
    await settle();
    assert.equal(ghe.bar.length, 1, 'initial GHE status bar update with 0 on');
    assert.equal(ghe.bar[0].id, 'codespaces');
    assert.equal(ghe.bar[0].text, 'No Codespace on · example.ghe.com');
    assert.match(ghe.bar[0].tooltip, /example\.ghe\.com/);

    clock.tick(EVERY * 3);
    await settle();
    assert.equal(ghe.bar.length, 1, 'no duplicate update when count and host stay unchanged');

    for (const [next, expected] of [[1, '1 Codespace on · example.ghe.com'], [2, '2 Codespaces on · example.ghe.com'], [0, 'No Codespace on · example.ghe.com']]) {
      count = next;
      clock.tick(EVERY);
      await settle();
      assert.equal(ghe.bar.at(-1).text, expected);
      assert.match(ghe.bar.at(-1).tooltip, /example\.ghe\.com/);
    }

    // Contrast: on github.com, neither text nor tooltip includes github.com.
    const pub = begin(t, { core: { githubHost: async () => 'github.com', countOn: async () => 1 } });
    await settle();
    assert.equal(pub.bar.length, 1, 'github.com status bar update');
    assert.equal(pub.bar[0].text, '1 Codespace on');
    assert.doesNotMatch(pub.bar[0].text, /github\.com/);
    assert.doesNotMatch(pub.bar[0].tooltip, /github\.com/);
  });

  test('status bar updates immediately on switch-host even when count stays 0', async (t) => {
    let activeHost = 'github.com';
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        countOn: async () => 0,
      },
    });
    await settle();
    assert.deepEqual(worker.bar, [], 'manifest already shows 0 on github.com');

    assert.deepEqual(await worker.request('switch-host', { githubHost: 'example.ghe.com' }), { githubHost: 'example.ghe.com' });
    await settle();
    assert.equal(worker.bar.length, 1, 'immediate bar update after switch to GHE.com');
    assert.equal(worker.bar[0].text, 'No Codespace on · example.ghe.com');
    assert.match(worker.bar[0].tooltip, /example\.ghe\.com/);

    assert.deepEqual(await worker.request('switch-host', { githubHost: 'github.com' }), { githubHost: 'github.com' });
    await settle();
    assert.equal(worker.bar.length, 2, 'immediate bar update after switch back to github.com');
    assert.equal(worker.bar[1].text, 'No Codespace on');
    assert.doesNotMatch(worker.bar[1].tooltip, /example\.ghe\.com|github\.com/);
  });

  test('OUR_LINKS allows only the active host /codespaces link plus githubstatus and cli.github.com, and updates on switch', async (t) => {
    let activeHost = 'example.ghe.com';
    let nextText = '';
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        yeses: async () => { throw refused('made-up', { next: nextText }); },
      },
    });

    const ownGhe = 'Look at https://example.ghe.com/codespaces. Or at https://www.githubstatus.com, or get it (https://cli.github.com).';
    nextText = ownGhe;
    assert.equal((await worker.request('yeses', {})).error.next, ownGhe);

    for (const bad of [
      'https://github.com/codespaces',
      'https://other.ghe.com/codespaces',
      'https://example.ghe.com/codespaces/made-up',
      'https://example.ghe.com.evil.example/codespaces',
      'https://example-ghe-com/codespaces',
      'https://example.ghe.com/octo-person',
    ]) {
      nextText = `Look at ${bad} for it.`;
      const { error } = await worker.request('yeses', {});
      assert.doesNotMatch(error.next, /https?:|github\.com|other\.ghe|evil|made-up|octo/, `stripped on example.ghe.com: ${bad}`);
      assert.match(error.next, /^Look at .* for it\.$/);
    }

    // Switch to github.com: now github.com/codespaces is allowed and example.ghe.com/codespaces is stripped.
    assert.deepEqual(await worker.request('switch-host', { githubHost: 'github.com' }), { githubHost: 'github.com' });
    nextText = 'Look at https://github.com/codespaces for it.';
    assert.equal((await worker.request('yeses', {})).error.next, 'Look at https://github.com/codespaces for it.');
    nextText = 'Look at https://example.ghe.com/codespaces for it.';
    const stripped = (await worker.request('yeses', {})).error.next;
    assert.doesNotMatch(stripped, /https?:|example\.ghe\.com/, 'example.ghe.com/codespaces stripped when active host is github.com');
  });
});

describe('Group 5: hosts and switch-host requests', () => {
  const activeOrder = { id: 'a1b2c3d4e5f60718', want: 'start', at: '2026-12-23T11:59:00.000Z', by: 'person', code: 'asked', text: 'Somebody asked.' };

  test('hosts returns core.hosts() and wraps failures into three-part errors keeping cli.github.com link', async (t) => {
    const payload = {
      githubHost: 'github.com',
      hosts: [
        { host: 'github.com', signedIn: true, state: 'success' },
        { host: 'example.ghe.com', signedIn: false, state: 'timeout' },
      ],
    };
    const good = begin(t, { core: { hosts: async () => payload } });
    assert.deepEqual(await good.request('hosts', {}), payload);

    const oldGh = new PluginError('gh-too-old', {
      what: 'Your version of gh is too old to list signed-in hosts (gh 2.81 or newer is needed).',
      state: 'No host list was read.',
      next: 'Update gh to 2.81 or newer from https://cli.github.com and try again.',
    });
    const bad = begin(t, { core: { hosts: async () => { throw oldGh; } } });
    const { error } = await bad.request('hosts', {});
    isThreeParts(error, 'hosts failure');
    assert.match(error.what, /2\.81/);
    assert.match(error.next, /https:\/\/cli\.github\.com/);
  });

  test('switch-host rejects invalid hosts without calling setHost or closeDesktops', async (t) => {
    const worker = begin(t);
    for (const bad of ['', null, undefined, 123, 'https://example.ghe.com', 'git.corp.example', 'a.b.ghe.com', 'example.ghe.com:443', 'example.ghe.com/path']) {
      const answer = await worker.request('switch-host', { githubHost: bad });
      isThreeParts(answer.error, `invalid host ${inspect(bad)}`);
    }
    assert.deepEqual(worker.calls, []);
  });

  test('switch-host is a no-op when already on that host, even with Codespaces on or busy, and keeps outcomes', async (t) => {
    const waiting = Promise.withResolvers();
    let seenOutcomes;
    const worker = begin(t, {
      core: {
        githubHost: async () => 'example.ghe.com',
        overview: async (outcomes) => {
          seenOutcomes = structuredClone(outcomes);
          return { at: '2026-12-23T12:00:00.000Z', githubHost: 'example.ghe.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'on', outcome: outcomes?.[ONE] ?? null }] };
        },
        hostRecords: async () => [{ id: '1', status: 'ok', name: ONE, power: 'on', order: null }],
        startWithEntry: async () => ({ status: 'on', notices: [{ code: 'n', text: 'Made up: a notice.' }] }),
        stop: () => waiting.promise,
      },
    });
    await worker.request('act', { name: ONE, what: 'start' });
    await worker.acted(1);
    await worker.request('act', { name: TWO, what: 'stop' });
    worker.calls.length = 0;

    assert.deepEqual(await worker.request('switch-host', { githubHost: 'Example.GHE.COM' }), { githubHost: 'example.ghe.com' });
    assert.deepEqual(worker.calls, [], 'no setHost or closeDesktops on no-op');
    await worker.request('overview', {});
    assert.ok(seenOutcomes?.[ONE]?.notices?.includes('Made up: a notice.'), 'outcomes preserved on no-op');

    waiting.resolve({ notices: [] });
    await worker.acted(2);
  });

  test('switch-host refuses while busy is non-empty, naming busy Codespaces, without switching, closing desktops, or clearing outcomes', async (t) => {
    const waiting = Promise.withResolvers();
    let activeHost = 'github.com';
    let seenOutcomes;
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        overview: async (outcomes) => {
          seenOutcomes = structuredClone(outcomes);
          return { at: '2026-12-23T12:00:00.000Z', githubHost: activeHost, pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'off', outcome: outcomes?.[ONE] ?? null }] };
        },
        startWithEntry: async () => ({ status: 'on', notices: [{ code: 'n', text: 'Made up: kept outcome.' }] }),
        stop: () => waiting.promise,
      },
    });
    await worker.request('act', { name: ONE, what: 'start' });
    await worker.acted(1);
    await worker.request('act', { name: TWO, what: 'stop' });
    worker.calls.length = 0;

    const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
    isThreeParts(error, 'busy refusal');
    assert.match(`${error.what} ${error.state} ${error.next}`, new RegExp(TWO));
    assert.equal(activeHost, 'github.com');
    assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    await worker.request('overview', {});
    assert.ok(seenOutcomes?.[ONE]?.notices?.includes('Made up: kept outcome.'), 'outcomes not cleared on refusal');

    waiting.resolve({ notices: [] });
    await worker.acted(2);
  });

  test('switch-host refuses when any plugin-made Codespace is on, starting, stopping, or not-known by overview state, deduplicates names, and asks to stop in the panel', async (t) => {
    for (const state of ['on', 'starting', 'stopping', 'not-known']) {
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [
              { name: ONE, state },
              { name: TWO, state: 'off' },
            ],
          }),
          // ONE also appears active in hostRecords to check name deduplication.
          hostRecords: async () => [
            { id: '1', status: 'ok', name: ONE, power: 'on', order: null },
            { id: '2', status: 'ok', name: TWO, power: 'off', order: null },
          ],
        },
      });
      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, `refusal for state ${state}`);
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.equal(whole.split(ONE).length - 1, 1, `names ${ONE} once (deduplicated) for state ${state}: ${whole}`);
      assert.doesNotMatch(whole, new RegExp(TWO), `does not name off Codespace ${TWO}`);
      assert.match(whole, /stop/i, `tells person to stop it for state ${state}`);
      assert.match(whole, /panel/i, `mentions stopping in the panel for state ${state}`);
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    }
  });

  test('switch-host refuses when hostRecords shows power !== off, active order, or unreadable record even if overview says off', async (t) => {
    for (const [label, record] of [
      ['power on', { id: '1', status: 'ok', name: ONE, power: 'on', order: null }],
      ['power stopping', { id: '1', status: 'ok', name: ONE, power: 'stopping', order: null }],
      ['active order', { id: '1', status: 'ok', name: ONE, power: 'off', order: activeOrder }],
      ['unreadable record', { id: '7', status: 'unreadable', name: '7', power: null, order: null }],
    ]) {
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [{ name: ONE, state: 'off' }],
          }),
          hostRecords: async () => [record],
        },
      });
      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, label);
      assert.match(`${error.what} ${error.state} ${error.next}`, new RegExp(record.name), `names ${record.name} for ${label}`);
      assert.equal(activeHost, 'github.com', label);
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), [], label);
    }
  });

  test('switch-host ignores Codespaces in others (not made by the plugin)', async (t) => {
    let activeHost = 'github.com';
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        overview: async () => ({
          at: '2026-12-23T12:00:00.000Z',
          githubHost: activeHost,
          pricesReadOn: '2026-12-22',
          others: [
            { name: 'not-ours-on', state: 'on' },
            { name: 'not-ours-starting', state: 'starting' },
            { name: 'not-ours-stopping', state: 'stopping' },
          ],
          codespaces: [{ name: ONE, state: 'off' }],
        }),
        hostRecords: async () => [{ id: '1', status: 'ok', name: ONE, power: 'off', order: null }],
      },
    });
    assert.deepEqual(await worker.request('switch-host', { githubHost: 'example.ghe.com' }), { githubHost: 'example.ghe.com' });
    assert.equal(activeHost, 'example.ghe.com');
  });

  test('switch-host falls back to hostRecords when overview fails: refuses active/unreadable records and allows clean off records', async (t) => {
    const overviewFails = async () => { throw refused('gh-failed'); };

    for (const [label, records] of [
      ['record power on', [{ id: '1', status: 'ok', name: ONE, power: 'on', order: null }]],
      ['record power stopping', [{ id: '1', status: 'ok', name: ONE, power: 'stopping', order: null }]],
      ['record active order', [{ id: '1', status: 'ok', name: ONE, power: 'off', order: activeOrder }]],
      ['record unreadable', [{ id: '9', status: 'unreadable', name: '9', power: null, order: null }]],
    ]) {
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: overviewFails,
          hostRecords: async () => records,
        },
      });
      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, `unreachable refusal: ${label}`);
      assert.match(`${error.what} ${error.state} ${error.next}`, new RegExp(records[0].name), label);
      assert.equal(activeHost, 'github.com', label);
    }

    for (const [label, records] of [
      ['no records', []],
      ['all off with no order', [{ id: '1', status: 'ok', name: ONE, power: 'off', order: null }, { id: '2', status: 'ok', name: TWO, power: 'off', order: null }]],
    ]) {
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: overviewFails,
          hostRecords: async () => records,
        },
      });
      assert.deepEqual(await worker.request('switch-host', { githubHost: 'example.ghe.com' }), { githubHost: 'example.ghe.com' }, label);
      assert.equal(activeHost, 'example.ghe.com', label);
    }
  });

  test('switch-host closes desktops, persists normalized host, clears outcomes, and updates status bar', async (t) => {
    let activeHost = 'github.com';
    let seenOutcomes;
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        overview: async (outcomes) => {
          seenOutcomes = structuredClone(outcomes);
          return { at: '2026-12-23T12:00:00.000Z', githubHost: activeHost, pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'off', outcome: outcomes?.[ONE] ?? null }] };
        },
        startWithEntry: async () => ({ status: 'on', notices: [{ code: 'n', text: 'Made up: old host notice.' }] }),
        hostRecords: async () => [{ id: '1', status: 'ok', name: ONE, power: 'off', order: null }],
      },
    });
    await worker.request('act', { name: ONE, what: 'start' });
    await worker.acted(1);
    await worker.request('overview', {});
    assert.ok(seenOutcomes?.[ONE]?.notices?.includes('Made up: old host notice.'));
    worker.calls.length = 0;

    assert.deepEqual(await worker.request('switch-host', { githubHost: 'Example.GHE.COM' }), { githubHost: 'example.ghe.com' });
    assert.equal(activeHost, 'example.ghe.com');
    const calledNames = worker.calls.map(([name]) => name);
    assert.ok(calledNames.includes('closeDesktops'), 'closed open desktops');
    assert.deepEqual(worker.calls.find(([name]) => name === 'setHost'), ['setHost', 'example.ghe.com']);
    await worker.request('overview', {});
    assert.deepEqual(seenOutcomes, {}, 'outcomes cleared on switch');
    await settle();
    assert.equal(worker.bar.at(-1)?.text, 'No Codespace on · example.ghe.com', 'status bar updated');
  });

  test('real createCore integration: enforces stateOf (including not-known) and disk records, persists host.json, and keeps old records on switch back', async (t) => {
    const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
    const csOn = elsewhere(1, { name: 'pub-one', displayName: 'Public One', state: 'Available' });
    const world = await makeWorld(t, { codespaces: [csOn], allows: [] });
    const enterpriseWorld = await makeWorld(t, { codespaces: [], allows: [] });
    const gh = path.join(world.root, 'route-gh');
    const journal = path.join(world.root, 'routing.tsv');
    fs.writeFileSync(journal, '');
    fs.writeFileSync(gh, `#!/bin/sh
printf '%s\t%s\t%s\t%s\n' "$GH_HOST" "$1" "$2" "$3" >> ${quote(journal)}
case "$GH_HOST" in
  github.com) target=${quote(world.gh)} ;;
  example.ghe.com) target=${quote(enterpriseWorld.gh)} ;;
  *) echo "Unexpected GH_HOST: $GH_HOST" >&2; exit 1 ;;
esac
if [ "$1" = api ] && [ "$2" = --hostname ]; then
  if [ "$3" != "$GH_HOST" ]; then
    echo "Mismatched --hostname $3 vs GH_HOST $GH_HOST" >&2
    exit 1
  fi
  shift 3
  exec "$target" api --hostname github.com "$@"
fi
exec "$target" "$@"
`, { mode: 0o755 });
    const core = world.core({ gh });
    const pubRecords = openRecords(world.recordsDir, () => new Date(START), undefined, 'github.com');
    await pubRecords.change(csOn.id, () => ({ id: csOn.id, name: 'pub-one', displayName: 'Public One', power: 'on', bot: { id: RANGER.id, name: RANGER.name } }));

    const seen = makeOrca();
    const end = startPanel({ core, orca: seen.orca, log: seen.write, everyMs: 3_600_000 });
    atEnd(t, end);
    await until(() => seen.bar.length === 1 && seen.bar[0].text === '1 Codespace on', 'initial real status bar');

    // Refused while pub-one is on (both GitHub Available and record power: on).
    const onRefusal = await seen.request('switch-host', { githubHost: 'example.ghe.com' });
    isThreeParts(onRefusal.error, 'real core refusal while on');
    const onText = `${onRefusal.error.what} ${onRefusal.error.state} ${onRefusal.error.next}`;
    assert.match(onText, /Public One/);
    assert.doesNotMatch(onText, /pub-one/);
    assert.equal(await core.githubHost(), 'github.com');

    // Record says off, but GitHub says Unknown (stateOf -> 'not-known'): still refused while list is read!
    await pubRecords.change(csOn.id, (rec) => ({ ...rec, power: 'off' }));
    world.setCodespace('pub-one', { state: 'Unknown' });
    const unknownRefusal = await seen.request('switch-host', { githubHost: 'example.ghe.com' });
    isThreeParts(unknownRefusal.error, 'real core refusal while not-known');
    const unknownText = `${unknownRefusal.error.what} ${unknownRefusal.error.state} ${unknownRefusal.error.next}`;
    assert.match(unknownText, /Public One/);
    assert.doesNotMatch(unknownText, /pub-one/);
    assert.equal(await core.githubHost(), 'github.com');

    // Unreachable GitHub + record power: on -> refused; record power: off -> allowed!
    world.trouble({ kind: 'http', status: 503, message: 'down' });
    await pubRecords.change(csOn.id, (rec) => ({ ...rec, power: 'on' }));
    const offlineRefusal = await seen.request('switch-host', { githubHost: 'example.ghe.com' });
    isThreeParts(offlineRefusal.error, 'real core offline refusal');
    const offlineText = `${offlineRefusal.error.what} ${offlineRefusal.error.state} ${offlineRefusal.error.next}`;
    assert.match(offlineText, /Public One/);
    assert.doesNotMatch(offlineText, /pub-one/);
    assert.equal(await core.githubHost(), 'github.com');

    await pubRecords.change(csOn.id, (rec) => ({ ...rec, power: 'off' }));
    assert.deepEqual(await seen.request('switch-host', { githubHost: 'example.ghe.com' }), { githubHost: 'example.ghe.com' });
    assert.equal(await core.githubHost(), 'example.ghe.com');
    const hostFile = JSON.parse(fs.readFileSync(path.join(world.recordsDir, 'settings', 'host.json'), 'utf8'));
    assert.deepEqual(hostFile, { githubHost: 'example.ghe.com' });
    await untilQuiet('status bar update after switch');
    assert.equal(seen.bar.at(-1)?.text, 'No Codespace on · example.ghe.com', 'status bar shows example.ghe.com');

    // Switch back to github.com: checks example.ghe.com cleanly and keeps prior github.com record intact.
    assert.deepEqual(await seen.request('switch-host', { githubHost: 'github.com' }), { githubHost: 'github.com' });
    assert.equal(await core.githubHost(), 'github.com');
    assert.deepEqual((await core.hostRecords()).map(({ id, name, power }) => ({ id, name, power })), [{ id: String(csOn.id), name: 'pub-one', power: 'off' }]);
    const routed = fs.readFileSync(journal, 'utf8').trimEnd().split('\n').filter(Boolean).map((line) => line.split('\t'));
    assert.ok(routed.some(([host, cmd, flag, hostname]) => host === 'example.ghe.com' && cmd === 'api' && flag === '--hostname' && hostname === 'example.ghe.com'), 'queried example.ghe.com before switching back');
  });

  // Issue 62, Part 1: click guard during in-progress switch-host.
  test('act returns { begun: false } without invoking core actions, adding to busy, or posting acted while switch-host is in progress, and works normally afterward', async (t) => {
    // Case A: switch-host held open in overview(), then refuses.
    {
      const overviewStarted = Promise.withResolvers();
      const overviewGate = Promise.withResolvers();
      let holdOverview = true;
      const worker = begin(t, {
        core: {
          overview: () => {
            if (holdOverview) {
              holdOverview = false;
              overviewStarted.resolve();
              return overviewGate.promise;
            }
            return Promise.resolve({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'on' }] });
          },
        },
      });

      const switching = worker.request('switch-host', { githubHost: 'example.ghe.com' });
      await overviewStarted.promise;

      assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: false }, 'start blocked while switching');
      assert.deepEqual(await worker.request('act', { name: TWO, what: 'stop' }), { begun: false }, 'stop blocked while switching');
      await settle();
      assert.deepEqual(worker.calls.filter(([method]) => ['startWithEntry', 'stop'].includes(method)), [], 'no core action invoked during switch');
      assert.deepEqual(worker.posts, [], 'no acted event posted during switch');
      assert.deepEqual((await worker.request('overview', {})).busy, {}, 'nothing added to busy during switch');

      overviewGate.resolve({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'on' }] });
      const refusedSwitch = await switching;
      isThreeParts(refusedSwitch.error, 'refused switch');

      // Positive contrast: once switch-host refuses, act works as normal.
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true }, 'act allowed after switch refusal');
      const [post] = await worker.acted(1);
      assert.equal(post.name, ONE);
      assert.equal(post.what, 'stop');
      assert.deepEqual(worker.calls.filter(([method]) => method === 'stop').map(([, name]) => name), [ONE]);
    }

    // Case B: switch-host held open in hostRecords(), then completes.
    {
      let activeHost = 'github.com';
      const recordsStarted = Promise.withResolvers();
      const recordsGate = Promise.withResolvers();
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: activeHost, pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, state: 'off' }] }),
          hostRecords: () => {
            recordsStarted.resolve();
            return recordsGate.promise;
          },
        },
      });

      const switching = worker.request('switch-host', { githubHost: 'example.ghe.com' });
      await recordsStarted.promise;

      assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: false }, 'start blocked while awaiting hostRecords');
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: false }, 'stop blocked while awaiting hostRecords');
      await settle();
      assert.deepEqual((await worker.request('overview', {})).busy, {}, 'busy remains empty while awaiting hostRecords');
      assert.deepEqual(worker.calls.filter(([method]) => ['startWithEntry', 'stop'].includes(method)), [], 'no core action invoked');
      assert.deepEqual(worker.posts, [], 'no acted post');

      recordsGate.resolve([]);
      assert.deepEqual(await switching, { githubHost: 'example.ghe.com' });

      // Positive contrast: once switch-host completes, act works as normal.
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'start' }), { begun: true }, 'act allowed after switch completion');
      const [post] = await worker.acted(1);
      assert.equal(post.name, ONE);
      assert.equal(post.what, 'start');
      assert.deepEqual(worker.calls.filter(([method]) => method === 'startWithEntry').map(([, name]) => name), [ONE]);
    }
  });

  // Issue 62, Part 2b: busy refusal names display titles from prior overview and/or hostRecords, with fallback.
  test('switch-host busy refusal names display titles from prior overview and hostRecords, falling back to machine name when absent or blank', async (t) => {
    // Subcase 1: title cached from prior overview(); blank title falls back to machine name.
    {
      const waitOne = Promise.withResolvers();
      const waitTwo = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [
              { name: ONE, title: 'Alpha Workspace', state: 'on' },
              { name: TWO, title: '   ', state: 'on' },
            ],
          }),
          hostRecords: async () => [],
          stop: (name) => (name === ONE ? waitOne.promise : waitTwo.promise),
        },
      });

      await worker.request('overview', {});
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      assert.deepEqual(await worker.request('act', { name: TWO, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, 'busy refusal from prior overview');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.match(whole, /Alpha Workspace/, 'uses panel display title from prior overview');
      assert.doesNotMatch(whole, new RegExp(ONE), 'omits raw machine name when display title is known');
      assert.match(whole, new RegExp(TWO), 'falls back to machine name when title is blank');
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);

      waitOne.resolve({ notices: [] });
      waitTwo.resolve({ notices: [] });
      await worker.acted(2);
    }

    // Subcase 2: no prior overview(); display title comes from hostRecords() displayName.
    {
      const waiting = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(t, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          hostRecords: async () => [{ id: '2', status: 'ok', name: TWO, displayName: 'Disk Backend', power: 'on', order: null }],
          stop: () => waiting.promise,
        },
      });

      assert.deepEqual(await worker.request('act', { name: TWO, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, 'busy refusal from hostRecords');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.match(whole, /Disk Backend/, 'uses displayName from hostRecords when no prior overview ran');
      assert.doesNotMatch(whole, new RegExp(TWO), 'omits raw machine name when hostRecords has displayName');
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);

      waiting.resolve({ notices: [] });
      await worker.acted(1);
    }
  });

  // Issue 62, Part 2c: live overview refusal uses cs.title and deduplicates against active hostRecords.
  test('switch-host live overview refusal uses cs.title and deduplicates against active hostRecords without leaking machine name or stale disk title', async (t) => {
    for (const state of ['on', 'starting', 'stopping', 'not-known']) {
      for (const [label, record] of [
        ['record without displayName', { id: '1', status: 'ok', name: ONE, power: 'on', order: null }],
        ['record with different displayName', { id: '1', status: 'ok', name: ONE, displayName: 'Stale Disk Title', power: 'on', order: null }],
      ]) {
        let activeHost = 'github.com';
        const worker = begin(t, {
          core: {
            githubHost: async () => activeHost,
            setHost: async (host) => { activeHost = host; return host; },
            overview: async () => ({
              at: '2026-12-23T12:00:00.000Z',
              githubHost: activeHost,
              pricesReadOn: '2026-12-22',
              others: [],
              codespaces: [
                { name: ONE, title: 'Live Panel Title', state },
                { name: TWO, title: 'Quiet Off Box', state: 'off' },
              ],
            }),
            hostRecords: async () => [
              record,
              { id: '2', status: 'ok', name: TWO, displayName: 'Quiet Off Box', power: 'off', order: null },
            ],
          },
        });
        const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
        isThreeParts(error, `${state} / ${label}`);
        const whole = `${error.what} ${error.state} ${error.next}`;
        assert.equal(whole.split('Live Panel Title').length - 1, 1, `shows live title once (${state}, ${label}): ${whole}`);
        assert.doesNotMatch(whole, new RegExp(ONE), `omits machine name (${state}, ${label})`);
        assert.doesNotMatch(whole, /Stale Disk Title/, `does not duplicate stale disk title (${state}, ${label})`);
        assert.doesNotMatch(whole, /Quiet Off Box/, `omits off Codespace title (${state}, ${label})`);
        assert.doesNotMatch(whole, new RegExp(TWO), `omits off Codespace name (${state}, ${label})`);
        assert.equal(activeHost, 'github.com');
        assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
      }
    }
  });

  // Issue 62, Part 2d: record-only and offline fallback refusal title precedence and fallbacks.
  test('switch-host record-only and offline refusals prefer live cs.title, then record displayName, then machine name, then record id', async (t) => {
    const overviewFails = async () => { throw refused('gh-failed'); };

    for (const [label, overview, records, expected, forbidden] of [
      [
        'overview off with live title + active record with different displayName',
        async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, title: 'Live Off Title', state: 'off' }] }),
        [{ id: '1', status: 'ok', name: ONE, displayName: 'Disk Title', power: 'on', order: null }],
        'Live Off Title',
        [ONE, 'Disk Title'],
      ],
      [
        'overview off with live title + record with active order',
        async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, title: 'Live Order Title', state: 'off' }] }),
        [{ id: '1', status: 'ok', name: ONE, power: 'off', order: activeOrder }],
        'Live Order Title',
        [ONE],
      ],
      [
        'overview missing Codespace + record-only displayName',
        async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [] }),
        [{ id: '1', status: 'ok', name: ONE, displayName: 'Disk Only Box', power: 'stopping', order: null }],
        'Disk Only Box',
        [ONE],
      ],
      [
        'offline overview + record power on with displayName',
        overviewFails,
        [{ id: '1', status: 'ok', name: ONE, displayName: 'Offline On Box', power: 'on', order: null }],
        'Offline On Box',
        [ONE],
      ],
      [
        'offline overview + record power stopping with displayName',
        overviewFails,
        [{ id: '1', status: 'ok', name: ONE, displayName: 'Offline Stopping Box', power: 'stopping', order: null }],
        'Offline Stopping Box',
        [ONE],
      ],
      [
        'offline overview + record active order with displayName',
        overviewFails,
        [{ id: '1', status: 'ok', name: ONE, displayName: 'Offline Ordered Box', power: 'off', order: activeOrder }],
        'Offline Ordered Box',
        [ONE],
      ],
      [
        'offline overview + record without displayName falls back to name',
        overviewFails,
        [{ id: '1', status: 'ok', name: ONE, power: 'on', order: null }],
        ONE,
        [],
      ],
      [
        'offline overview + record without displayName or name falls back to id',
        overviewFails,
        [{ id: '42', status: 'ok', name: '', power: 'on', order: null }],
        '42',
        [],
      ],
      [
        'offline overview + unreadable record falls back to id',
        overviewFails,
        [{ id: '9', status: 'unreadable', name: '9', power: null, order: null }],
        '9',
        [],
      ],
    ]) {
      await t.test(label, async (st) => {
        let activeHost = 'github.com';
        const worker = begin(st, {
          core: {
            githubHost: async () => activeHost,
            setHost: async (host) => { activeHost = host; return host; },
            overview,
            hostRecords: async () => records,
          },
        });
        const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
        isThreeParts(error, label);
        const whole = `${error.what} ${error.state} ${error.next}`;
        assert.ok(whole.includes(expected), `${label}: expected "${expected}" in "${whole}"`);
        for (const bad of forbidden) {
          assert.ok(!whole.includes(bad), `${label}: did not expect "${bad}" in "${whole}"`);
        }
        assert.equal(activeHost, 'github.com', label);
        assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), [], label);
      });
    }
  });

  // Issue 62, Part 2e: fallback on blank/control-only titles and sanitization of unsafe text in refusal messages.
  test('switch-host falls back on blank or control-only titles and sanitizes foreign text in refusal titles', async (t) => {
    const overviewFails = async () => { throw refused('gh-failed'); };

    for (const blank of ['', '   ', '\t\n', '\u202e\n\u0007']) {
      await t.test(`blank/control-only title ${inspect(blank)}`, async (st) => {
        // Live overview with blank/control-only title falls back to machine name.
        {
          const worker = begin(st, {
            core: {
              overview: async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, title: blank, state: 'on' }] }),
              hostRecords: async () => [],
            },
          });
          const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
          isThreeParts(error, `live blank ${inspect(blank)}`);
          assert.match(`${error.what} ${error.state} ${error.next}`, new RegExp(ONE), `live blank ${inspect(blank)}`);
        }

        // Offline hostRecords with blank/control-only displayName falls back to machine name, or to id when name is empty.
        for (const [record, expected] of [
          [{ id: '1', status: 'ok', name: ONE, displayName: blank, power: 'on', order: null }, ONE],
          [{ id: '42', status: 'ok', name: '', displayName: blank, power: 'on', order: null }, '42'],
        ]) {
          const worker = begin(st, {
            core: {
              overview: overviewFails,
              hostRecords: async () => [record],
            },
          });
          const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
          isThreeParts(error, `offline blank ${inspect(blank)} -> ${expected}`);
          assert.ok(`${error.what} ${error.state} ${error.next}`.includes(expected), `offline blank ${inspect(blank)} -> ${expected}`);
        }
      });
    }

    // Foreign/unsafe text in titles is sanitized in live, offline, and busy refusal messages.
    await t.test('sanitizes foreign text in live, offline, and busy refusals', async (st) => {
      const unsafe = `Dev\nBox\u202e \u001b[31mred\u001b[0m ${madeUpToken('gho_')} https://evil.example/a?b=1 somebody@private.example`;
      const checkSanitized = (error, label) => {
        isThreeParts(error, label);
        assert.match(error.what, /Dev\s+Box/, `${label}: keeps safe title text`);
        assert.doesNotMatch(error.what, new RegExp(ONE), `${label}: omits raw machine name`);
        assert.doesNotMatch(error.what, /[\p{C}\u2028\u2029]/u, `${label}: no control chars`);
        assert.doesNotMatch(error.what, /evil\.example|private\.example/i, `${label}: strips links and addresses`);
        assert.ok(error.what.length <= 1_000, `${label}: bounded length`);
      };

      // Live overview refusal
      {
        const worker = begin(st, {
          core: {
            overview: async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, title: unsafe, state: 'on' }] }),
            hostRecords: async () => [],
          },
        });
        checkSanitized((await worker.request('switch-host', { githubHost: 'example.ghe.com' })).error, 'live unsafe title');
      }

      // Offline hostRecords refusal
      {
        const worker = begin(st, {
          core: {
            overview: overviewFails,
            hostRecords: async () => [{ id: '1', status: 'ok', name: ONE, displayName: unsafe, power: 'on', order: null }],
          },
        });
        checkSanitized((await worker.request('switch-host', { githubHost: 'example.ghe.com' })).error, 'offline unsafe title');
      }

      // Busy refusal with cached unsafe title
      {
        const waiting = Promise.withResolvers();
        const worker = begin(st, {
          core: {
            overview: async () => ({ at: '2026-12-23T12:00:00.000Z', githubHost: 'github.com', pricesReadOn: '2026-12-22', others: [], codespaces: [{ name: ONE, title: unsafe, state: 'on' }] }),
            hostRecords: async () => [],
            stop: () => waiting.promise,
          },
        });
        await worker.request('overview', {});
        await worker.request('act', { name: ONE, what: 'stop' });
        checkSanitized((await worker.request('switch-host', { githubHost: 'example.ghe.com' })).error, 'busy unsafe title');
        waiting.resolve({ notices: [] });
        await worker.acted(1);
      }
    });
  });

  // Issue 62, Part 2f: host switch clears cached titles so previous host titles do not leak across hosts.
  test('switch-host clears cached titles so previous host titles do not leak to a Codespace with the same machine name on the new host', async (t) => {
    let activeHost = 'github.com';
    let overviewDown = false;
    let currentRecords = [];
    let currentStop = Promise.withResolvers();
    const worker = begin(t, {
      core: {
        githubHost: async () => activeHost,
        setHost: async (host) => { activeHost = host; return host; },
        overview: async () => {
          if (overviewDown) throw refused('gh-failed');
          return {
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: activeHost === 'github.com' ? [{ name: ONE, title: 'Old Public Title', state: 'off' }] : [],
          };
        },
        hostRecords: async () => currentRecords,
        stop: () => currentStop.promise,
      },
    });

    // Populate title cache on github.com and confirm it is used before switching.
    await worker.request('overview', {});
    assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
    const beforeSwitch = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
    isThreeParts(beforeSwitch.error, 'busy refusal before host switch');
    const beforeText = `${beforeSwitch.error.what} ${beforeSwitch.error.state} ${beforeSwitch.error.next}`;
    assert.match(beforeText, /Old Public Title/, 'cached title used on github.com before switch');
    assert.doesNotMatch(beforeText, new RegExp(ONE));

    currentStop.resolve({ notices: [] });
    await worker.acted(1);

    // Switch to example.ghe.com succeeds.
    assert.deepEqual(await worker.request('switch-host', { githubHost: 'example.ghe.com' }), { githubHost: 'example.ghe.com' });
    assert.equal(activeHost, 'example.ghe.com');

    // On example.ghe.com, a Codespace with the same machine name ONE has no overview/displayName yet: old title must not leak on busy refusal.
    currentStop = Promise.withResolvers();
    assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
    const afterBusy = await worker.request('switch-host', { githubHost: 'github.com' });
    isThreeParts(afterBusy.error, 'busy refusal on new host');
    const afterBusyText = `${afterBusy.error.what} ${afterBusy.error.state} ${afterBusy.error.next}`;
    assert.doesNotMatch(afterBusyText, /Old Public Title/, 'previous host title does not leak into busy refusal on new host');
    assert.match(afterBusyText, new RegExp(ONE), 'falls back to machine name on new host');

    currentStop.resolve({ notices: [] });
    await worker.acted(2);

    // Also verify offline record-only refusal on new host does not leak previous host title.
    overviewDown = true;
    currentRecords = [{ id: '99', status: 'ok', name: ONE, power: 'on', order: null }];
    const afterOffline = await worker.request('switch-host', { githubHost: 'github.com' });
    isThreeParts(afterOffline.error, 'offline refusal on new host');
    const afterOfflineText = `${afterOffline.error.what} ${afterOffline.error.state} ${afterOffline.error.next}`;
    assert.doesNotMatch(afterOfflineText, /Old Public Title/, 'previous host title does not leak into offline refusal on new host');
    assert.match(afterOfflineText, new RegExp(ONE), 'falls back to machine name in offline refusal on new host');
  });

  // Issue 62, Round 2 Finding 1: busy names stay present if an in-flight click finishes while switch-host awaits hostRecords().
  test('switch-host busy refusal keeps naming busy Codespaces even if the in-flight click finishes while awaiting hostRecords', async (t) => {
    await t.test('prior overview cached title survives in-flight stop finishing while awaiting hostRecords', async (st) => {
      const stopGate = Promise.withResolvers();
      const recordsStarted = Promise.withResolvers();
      const recordsGate = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [{ name: ONE, title: 'Alpha Workspace', state: 'on' }],
          }),
          hostRecords: () => {
            recordsStarted.resolve();
            return recordsGate.promise;
          },
          stop: () => stopGate.promise,
        },
      });

      await worker.request('overview', {});
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const switching = worker.request('switch-host', { githubHost: 'example.ghe.com' });
      await Promise.race([recordsStarted.promise, switching]);

      stopGate.resolve({ status: 'stopped', notices: [] });
      await worker.acted(1);
      await settle();

      recordsGate.resolve([]);
      const { error } = await switching;
      isThreeParts(error, 'busy race with prior overview');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.match(error.what, /Alpha Workspace/, `still names cached display title: ${error.what}`);
      assert.doesNotMatch(whole, new RegExp(ONE), 'omits raw machine name');
      assert.doesNotMatch(whole, /for\s*\./, `does not produce empty busy target: ${whole}`);
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    });

    await t.test('no prior overview uses hostRecords displayName when in-flight stop finishes while awaiting hostRecords', async (st) => {
      const stopGate = Promise.withResolvers();
      const recordsStarted = Promise.withResolvers();
      const recordsGate = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          hostRecords: () => {
            recordsStarted.resolve();
            return recordsGate.promise;
          },
          stop: () => stopGate.promise,
        },
      });

      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const switching = worker.request('switch-host', { githubHost: 'example.ghe.com' });
      await recordsStarted.promise;

      stopGate.resolve({ status: 'stopped', notices: [] });
      await worker.acted(1);
      await settle();

      recordsGate.resolve([{ id: '1', status: 'ok', name: ONE, displayName: 'Disk Backend', power: 'on', order: null }]);
      const { error } = await switching;
      isThreeParts(error, 'busy race with hostRecords displayName');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.match(error.what, /Disk Backend/, `names displayName from hostRecords: ${error.what}`);
      assert.doesNotMatch(whole, new RegExp(ONE), 'omits raw machine name');
      assert.doesNotMatch(whole, /for\s*\./, `does not produce empty busy target: ${whole}`);
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    });

    await t.test('no prior overview falls back to machine name when in-flight stop finishes and hostRecords rejects', async (st) => {
      const stopGate = Promise.withResolvers();
      const recordsStarted = Promise.withResolvers();
      const recordsGate = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          hostRecords: () => {
            recordsStarted.resolve();
            return recordsGate.promise;
          },
          stop: () => stopGate.promise,
        },
      });

      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const switching = worker.request('switch-host', { githubHost: 'example.ghe.com' });
      await recordsStarted.promise;

      stopGate.resolve({ status: 'stopped', notices: [] });
      await worker.acted(1);
      await settle();

      recordsGate.reject(refused('disk-failed'));
      const { error } = await switching;
      isThreeParts(error, 'busy race with rejected hostRecords');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.match(error.what, new RegExp(ONE), `falls back to machine name when hostRecords rejects: ${error.what}`);
      assert.doesNotMatch(whole, /for\s*\./, `does not produce empty busy target: ${whole}`);
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    });
  });

  // Issue 62, Round 2 Finding 2: valid panel card titles matching /codespaces?_[a-z_]+/ must not erase switch-refusal reasons.
  test('switch-host refusals preserve display titles matching codespace_* or codespaces_* while still sanitizing unsafe text and stripping tool names from ordinary core errors', async (t) => {
    const assertPreservedTitles = (error, title, otherTitle, label) => {
      isThreeParts(error, label);
      assert.notEqual(error.what, 'It did not work.', `${label}: refusal reason must not collapse to fallback`);
      assert.ok(error.what.includes(title), `${label}: expected "${title}" in "${error.what}"`);
      assert.ok(error.what.includes(otherTitle), `${label}: expected "${otherTitle}" in "${error.what}"`);
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.doesNotMatch(whole, new RegExp(`${ONE}|${TWO}`), `${label}: omits raw machine names`);
    };

    for (const title of ['codespace_demo 1234567890', 'codespaces_app 1234567890']) {
      await t.test(`live overview refusal preserves "${title}" and second blocker`, async (st) => {
        let activeHost = 'github.com';
        const worker = begin(st, {
          core: {
            githubHost: async () => activeHost,
            setHost: async (host) => { activeHost = host; return host; },
            overview: async () => ({
              at: '2026-12-23T12:00:00.000Z',
              githubHost: activeHost,
              pricesReadOn: '2026-12-22',
              others: [],
              codespaces: [
                { name: ONE, title, state: 'on' },
                { name: TWO, title: 'Studio 123', state: 'on' },
              ],
            }),
            hostRecords: async () => [],
          },
        });
        const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
        assertPreservedTitles(error, title, 'Studio 123', `live overview (${title})`);
        assert.equal(activeHost, 'github.com');
        assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
      });
    }

    await t.test('offline hostRecords refusal preserves codespace_demo title and second blocker', async (st) => {
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => { throw refused('gh-failed'); },
          hostRecords: async () => [
            { id: '1', status: 'ok', name: ONE, displayName: 'codespace_demo 1234567890', power: 'on', order: null },
            { id: '2', status: 'ok', name: TWO, displayName: 'Studio 123', power: 'on', order: null },
          ],
        },
      });
      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      assertPreservedTitles(error, 'codespace_demo 1234567890', 'Studio 123', 'offline hostRecords');
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name)), []);
    });

    await t.test('busy refusal with prior overview cache preserves codespace_demo title and second blocker', async (st) => {
      const waitOne = Promise.withResolvers();
      const waitTwo = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: activeHost,
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [
              { name: ONE, title: 'codespace_demo 1234567890', state: 'on' },
              { name: TWO, title: 'Studio 123', state: 'on' },
            ],
          }),
          hostRecords: async () => [],
          stop: (name) => (name === ONE ? waitOne.promise : waitTwo.promise),
        },
      });
      await worker.request('overview', {});
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      assert.deepEqual(await worker.request('act', { name: TWO, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      const switchCalls = worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name));
      waitOne.resolve({ notices: [] });
      waitTwo.resolve({ notices: [] });
      await worker.acted(2);
      assertPreservedTitles(error, 'codespace_demo 1234567890', 'Studio 123', 'busy with overview cache');
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(switchCalls, []);
    });

    await t.test('busy refusal with hostRecords preserves codespace_demo title and second blocker', async (st) => {
      const waitOne = Promise.withResolvers();
      const waitTwo = Promise.withResolvers();
      let activeHost = 'github.com';
      const worker = begin(st, {
        core: {
          githubHost: async () => activeHost,
          setHost: async (host) => { activeHost = host; return host; },
          hostRecords: async () => [
            { id: '1', status: 'ok', name: ONE, displayName: 'codespace_demo 1234567890', power: 'on', order: null },
            { id: '2', status: 'ok', name: TWO, displayName: 'Studio 123', power: 'on', order: null },
          ],
          stop: (name) => (name === ONE ? waitOne.promise : waitTwo.promise),
        },
      });
      assert.deepEqual(await worker.request('act', { name: ONE, what: 'stop' }), { begun: true });
      assert.deepEqual(await worker.request('act', { name: TWO, what: 'stop' }), { begun: true });
      worker.calls.length = 0;

      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      const switchCalls = worker.calls.filter(([name]) => ['setHost', 'closeDesktops'].includes(name));
      waitOne.resolve({ notices: [] });
      waitTwo.resolve({ notices: [] });
      await worker.acted(2);
      assertPreservedTitles(error, 'codespace_demo 1234567890', 'Studio 123', 'busy with hostRecords');
      assert.equal(activeHost, 'github.com');
      assert.deepEqual(switchCalls, []);
    });

    await t.test('codespace_demo title with control chars, token, foreign URL, email, and excessive length stays preserved and sanitized', async (st) => {
      const unsafe = `codespace_demo\n1234567890\u202e \u001b[31mred\u001b[0m ${madeUpToken('gho_')} https://evil.example/x somebody@private.example`;
      const overlong = `codespace_demo 1234567890 ${'longword '.repeat(140)}`;
      assert.ok(overlong.length > 1_000);
      const checkSafe = (error, label) => {
        isThreeParts(error, label);
        assert.notEqual(error.what, 'It did not work.', `${label}: must not collapse to fallback`);
        assert.ok(error.what.includes('codespace_demo'), `${label}: preserves codespace_demo in "${error.what}"`);
        assert.doesNotMatch(error.what, new RegExp(ONE), `${label}: omits raw machine name`);
        assert.doesNotMatch(error.what, /[\p{C}\u2028\u2029]/u, `${label}: strips control chars`);
        assert.doesNotMatch(error.what, /evil\.example|private\.example/i, `${label}: strips foreign URL and email`);
        assert.ok(error.what.length <= 1_000, `${label}: enforces max length <= 1000 (got ${error.what.length})`);
      };

      for (const [label, codespaces] of [
        ['live unsafe single title', [{ name: ONE, title: unsafe, state: 'on' }]],
        ['overlong single title', [{ name: ONE, title: overlong, state: 'on' }]],
        [
          'many blockers exceeding 1000 chars',
          [
            { name: ONE, title: 'codespace_demo 1234567890', state: 'on' },
            ...Array.from({ length: 25 }, (_, i) => ({
              name: `extra-${i}-x5v7wq9r`,
              title: `Workspace ${String(i + 1).padStart(2, '0')} ${'segment '.repeat(6)}`,
              state: 'on',
            })),
          ],
        ],
      ]) {
        await st.test(label, async (sst) => {
          const worker = begin(sst, {
            core: {
              overview: async () => ({
                at: '2026-12-23T12:00:00.000Z',
                githubHost: 'github.com',
                pricesReadOn: '2026-12-22',
                others: [],
                codespaces,
              }),
              hostRecords: async () => [],
            },
          });
          const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
          checkSafe(error, label);
        });
      }

      await st.test('offline unsafe single title', async (sst) => {
        const worker = begin(sst, {
          core: {
            overview: async () => { throw refused('gh-failed'); },
            hostRecords: async () => [{ id: '1', status: 'ok', name: ONE, displayName: unsafe, power: 'on', order: null }],
          },
        });
        const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
        checkSafe(error, 'offline unsafe single title');
      });

      await st.test('busy unsafe single title', async (sst) => {
        const waiting = Promise.withResolvers();
        const worker = begin(sst, {
          core: {
            overview: async () => ({
              at: '2026-12-23T12:00:00.000Z',
              githubHost: 'github.com',
              pricesReadOn: '2026-12-22',
              others: [],
              codespaces: [{ name: ONE, title: unsafe, state: 'on' }],
            }),
            hostRecords: async () => [],
            stop: () => waiting.promise,
          },
        });
        await worker.request('overview', {});
        await worker.request('act', { name: ONE, what: 'stop' });
        const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
        waiting.resolve({ notices: [] });
        await worker.acted(1);
        checkSafe(error, 'busy unsafe single title');
      });
    });

    await t.test('ordinary core errors thrown during switch-host still strip bot tool instructions', async (st) => {
      const worker = begin(st, {
        core: {
          overview: async () => ({
            at: '2026-12-23T12:00:00.000Z',
            githubHost: 'github.com',
            pricesReadOn: '2026-12-22',
            others: [],
            codespaces: [],
          }),
          hostRecords: async () => [],
          setHost: async () => {
            throw new PluginError('host-save-failed', {
              what: 'Could not save the GitHub host. Look at the Codespace in a minute, with codespaces_look.',
              state: 'Nothing was changed.',
              next: 'Ask for the stop again with codespace_stop.',
            });
          },
        },
      });
      const { error } = await worker.request('switch-host', { githubHost: 'example.ghe.com' });
      isThreeParts(error, 'ordinary switch-host core error');
      const whole = `${error.what} ${error.state} ${error.next}`;
      assert.doesNotMatch(whole, /codespaces?_[a-z_]+/, `strips tool names from ordinary switch-host errors: ${whole}`);
      assert.match(error.what, /Could not save the GitHub host/, 'keeps non-tool explanation in what');
      assert.match(error.next, /Ask for the stop again\./, 'strips tool name while keeping guidance in next');
    });
  });
});
