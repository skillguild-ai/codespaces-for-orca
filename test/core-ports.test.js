// Issue 4, task 4.4: ports are always private (specs connection, "Ports are always private", "An open
// port is closed"). Seam: `createCore(...).closePorts` and `.checkPorts`. `gh` is the stand-in with its
// small GitHub: a call that connects to a Codespace that is not `Available`, a port that is opened, and
// any other form of `gh codespace ports` fail the test, and so does one without a question to GitHub right
// before it that gave `Available`. Whoever holds the lock of the orders is played
// with `openStore`, on the same folder as the core's own.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openStore } from '../core/store.js';
import { makeOwn, test } from './helpers/change-place.js';
import { atEnd, failsWith, lockRefused, MINUTE, SECOND, settledOf, until } from './helpers/world.js';

const HOST = 'cs-one';
const at = (sourcePort, visibility = 'public') => ({ sourcePort, visibility });
const was = (port, how = 'public') => ({ port, was: how });
const REFUSED = 'error updating port 3000 to private: HTTP 403: refused, made up';
/** What the person can do: no tool of a bot, and where. */
const STOP_BY_HAND = /\bstop\b[^.]*\b(?:GitHub|panel|sidebar|Orca)\b|\b(?:GitHub|panel|sidebar|Orca)\b[^.]*\bstop\b/i;
const NOT_LISTED = 'error getting ports of shared servers: made up';
const BAD_GATEWAY = { on: '^GET user/codespaces/', kind: 'http', status: 502, message: 'Made up: bad gateway' };

/** A text for a person: it has these facts, nothing that a program left in it, and no address of a port. */
function says(text, ...facts) {
  assert.match(String(text), /\w+ \w+ \w+/, 'a sentence');
  assert.doesNotMatch(text, /undefined|NaN|\bnull\b|\[object|app\.github\.dev|127\.0\.0\.1|localhost/);
  assert.doesNotMatch(text, /codespaces?_[a-z]/, 'no name of a tool: a person reads it');
  for (const fact of facts) assert.match(text, fact);
}

/** An own that is on. `ports` are those on its Codespace; `lists` and `changes` say what goes wrong with them. */
async function make(t, { ports = [], lists = [], changes = {}, record = {}, allows = ['port'] } = {}) {
  const own = await makeOwn(t, { allows });
  const { world, id, name } = own;
  world.change((state) => {
    state.watch = { record: path.join(world.recordsDir, `${id}.json`), sshConfig: world.sshConfig };
    Object.assign(state, { portLists: lists, portChanges: changes });
  });
  world.setCodespace(name, { _ports: ports });
  await world.records.change(id, (now) => ({ ...now, ...record }));
  Object.assign(own, {
    close: () => world.core().closePorts(name),
    check: async (options) => (await world.core().checkPorts(options)).looks,
    on: async (options) => (await world.core().checkPorts(options)).on.toSorted(),
    note: (more, which = id) => world.records.change(which, (now) => ({ ...now, ...more })),
    /** The calls of `gh codespace ports`: "list", or the number of the port that is made private. */
    ports: () => world.calls().filter(({ kind }) => ['ports', 'port'].includes(kind)).map(({ port }) => port ?? 'list'),
    /** How often GitHub was asked for this Codespace: once before the lock, then right before each call for its ports. */
    questions: () => world.calls().filter(({ path: asked }) => asked === `user/codespaces/${name}`).length,
    /** The lock of its orders, which a look and a stop take. */
    ordersLock: path.join(world.recordsDir, 'orders', `${id}.lock`),
    /** Somebody else works on the orders of this Codespace, until the function that this gives is called. */
    async lock() {
      const { promise, resolve } = Promise.withResolvers();
      const taken = Promise.withResolvers();
      const work = openStore(path.join(world.recordsDir, 'orders'), () => false).hold(String(id), 1_000, () => (taken.resolve(), promise));
      await Promise.race([taken.promise, work]);
      atEnd(t, resolve);
      return resolve;
    },
  });
  // With each first list: the word is "on", there is no order, and GitHub was asked right before.
  atEnd(t, () => {
    const calls = world.calls();
    const first = calls.findIndex(({ kind, name: which }) => kind === 'ports' && which === name);
    if (first < 0) return;
    assert.deepEqual([calls[first].seen.power, calls[first].seen.order], ['on', undefined]);
    assert.ok(calls.slice(0, first).filter(({ path: asked }) => asked === `user/codespaces/${name}`).length >= 1);
  });
  return own;
}

describe('closePorts', { concurrency: 6 }, () => {
  // `tried`: the ports that gh was asked to make private, in this order.
  for (const [name, { ports, lists, changes }, { status, closed = [], open = [], tried = [], text = [] }] of [
    ['no port', {}, { status: 'private' }],
    ['private ones only', { ports: [at(3000, 'private'), at(8080, 'private')] }, { status: 'private' }],
    ['one that is public', { ports: [at(3000)] }, { status: 'set-back', closed: [was(3000)], tried: [3000], text: [/3000/, /everyone/i] }],
    ['one that is open to the organization', { ports: [at(3000, 'org')] }, { status: 'set-back', closed: [was(3000, 'org')], tried: [3000], text: [/3000/, /organi[sz]ation/i] }],
    ['a word that the plugin does not know counts as open', { ports: [at(3000, 'team')] }, { status: 'set-back', closed: [was(3000, 'team')], tried: [3000], text: [/3000/] }],
    ['two open ones beside a private one', { ports: [at(3000), at(8080, 'private'), at(4000, 'org')] },
      { status: 'set-back', closed: [was(3000), was(4000, 'org')], tried: [3000, 4000], text: [/3000/, /4000/, /everyone/i, /organi[sz]ation/i] }],
    ['the port is gone after it', { ports: [at(3000)], changes: { 3000: { fails: REFUSED, becomes: 'gone' } } }, { status: 'set-back', closed: [was(3000)], tried: [3000], text: [/3000/] }],
    ['gh says that it failed, but the port is private', { ports: [at(3000)], changes: { 3000: { fails: REFUSED, becomes: 'private' } } }, { status: 'set-back', closed: [was(3000)], tried: [3000], text: [/3000/] }],
    ['gh says success, but the port is still public', { ports: [at(3000)], changes: { 3000: { becomes: 'public' } } }, { status: 'open', open: [was(3000)], tried: [3000], text: [/3000/, /\bstop/i] }],
    ['it fails and stays open', { ports: [at(3000)], changes: { 3000: { fails: REFUSED } } }, { status: 'open', open: [was(3000)], tried: [3000], text: [/3000/, /refused, made up/, /\bstop/i] }],
    ['one fails beside one that works', { ports: [at(3000), at(4000)], changes: { 3000: { fails: REFUSED } } },
      { status: 'open', closed: [was(4000)], open: [was(3000)], tried: [3000, 4000], text: [/3000/, /refused, made up/, /\bstop/i] }],
    ['a new one opens between the two lists', { ports: [at(3000)], lists: [null, { opens: [at(5000)] }] }, { status: 'open', closed: [was(3000)], open: [was(5000)], tried: [3000], text: [/5000/, /\bstop/i] }],
    ['a private one is opened between the two lists', { ports: [at(3000), at(8080, 'private')], lists: [null, { opens: [at(8080, 'org')] }] },
      { status: 'open', closed: [was(3000)], open: [was(8080, 'org')], tried: [3000], text: [/8080/, /\bstop/i] }],
    ['the second list fails', { ports: [at(3000), at(4000, 'org')], lists: [null, { fails: NOT_LISTED }] },
      { status: 'open', open: [was(3000), was(4000, 'org')], tried: [3000, 4000], text: [/3000/, /4000/, /\bstop/i, /shared servers: made up/] }],
    ['the second list has another form', { ports: [at(3000)], lists: [null, { says: '{}' }] }, { status: 'open', open: [was(3000)], tried: [3000], text: [/3000/, /\bstop/i] }],
    ['the first list fails', { ports: [at(3000)], lists: [{ fails: NOT_LISTED }] }, { status: 'not-known', text: [/shared servers: made up/] }],
    ['it cannot connect', { ports: [at(3000)], lists: [{ fails: 'error connecting to codespace: made up' }] }, { status: 'not-known', text: [/connecting to codespace: made up/] }],
  ]) {
    test(`${name}: ${status}`, async (t) => {
      const own = await make(t, { ports, lists, changes });
      const before = await own.record();
      const { text: said, ...answer } = await own.close();
      const byPort = (all) => all?.toSorted((a, b) => a.port - b.port);
      assert.deepEqual({ ...answer, closed: byPort(answer.closed), open: byPort(answer.open) }, { id: own.id, name: own.name, status, closed, open });
      says(said, ...text, ...(status === 'open' ? [STOP_BY_HAND] : []));
      const calls = ['list', ...tried, ...(tried.length > 0 ? ['list'] : [])];
      assert.deepEqual(own.ports(), calls, 'nothing is tried again');
      assert.equal(own.questions(), 1 + calls.length);
      assert.deepEqual(await own.record(), before);
    });
  }

  // ---- It goes off during the look, or GitHub does not say how it is

  for (const [when, happens, calls] of [ // `happens` gets what is true after that call
    ['the first list', (after) => ({ lists: [after] }), ['list']],
    ['the first change', (after) => ({ changes: { 3000: after } }), ['list', 3000]],
    ['the last change', (after) => ({ changes: { 4000: after } }), ['list', 3000, 4000]],
  ]) {
    test(`it goes off after ${when}: no further call that connects, GitHub is not asked again, and nothing is proven`, async (t) => {
      await Promise.all(['ShuttingDown', 'Shutdown', 'Unavailable', 'gone'].map(async (then) => {
        const own = await make(t, { ports: [at(3000), at(4000, 'org'), at(8080, 'private')], ...happens({ then }) });
        const { text, ...answer } = await own.close();
        assert.deepEqual(answer, { id: own.id, name: own.name, status: 'open', closed: [], open: [was(3000), was(4000, 'org')] }, then);
        says(text, /3000/, /4000/, /\bnot on\b|\bno longer on\b|\boff\b/i);
        assert.doesNotMatch(text, /\bask for\b|\bstop (?:it|the)\b|\ba stop of\b/i, 'no stop is offered');
        assert.deepEqual([own.ports(), own.questions()], [calls, 1 + calls.length + 1], then);
      }));
    });
  }

  for (const [name, { times, after, lists = [], changes = {} }, { calls, closed = [], open = [], status = 'open', reasons = 1 }] of [
    ['before the first change', { times: 1, after: 'list' }, { calls: ['list', 4000, 'list'], closed: [was(4000)], open: [was(3000)] }],
    ['before the first change, and somebody else set it back', { times: 1, after: 'list', lists: [{}, { opens: [at(3000, 'private')] }] },
      { calls: ['list', 4000, 'list'], status: 'set-back', closed: [was(3000), was(4000)], reasons: 0 }],
    ['before each change', { times: 2, after: 'list' }, { calls: ['list', 'list'], open: [was(3000), was(4000)] }],
    ['before the second list', { times: 1, after: 4000 }, { calls: ['list', 3000, 4000], open: [was(3000), was(4000)] }],
    ['from the first list on', { times: 3, after: 'list' }, { calls: ['list'], open: [was(3000), was(4000)] }],
  ]) {
    test(`GitHub gives no answer ${name}: only the call after that question is left out, and the reason is told once`, async (t) => {
      const trouble = { thenTrouble: [{ ...BAD_GATEWAY, times }] };
      const own = await make(t, {
        ports: [at(3000), at(4000)],
        lists: after === 'list' ? [{ ...lists[0], ...trouble }, ...lists.slice(1)] : lists,
        changes: after === 'list' ? changes : { [after]: trouble },
      });
      const { text, ...answer } = await own.close();
      assert.deepEqual(answer, { id: own.id, name: own.name, status, closed, open });
      says(text, ...open.map(({ port }) => new RegExp(port)));
      if (reasons) assert.equal(text.match(/bad gateway/g)?.length, reasons, text);
      assert.deepEqual([own.ports(), own.questions()], [calls, 5], 'each call has a question of its own');
    });
  }

  // ---- The end of its time: a stop waits 120 seconds for the lock

  test('many open ports: no change begins later than 40 seconds after the lock, and the second list says what is open', async (t) => {
    const own = await make(t, {
      ports: [3001, 3002, 3003, 3004, 3005, 3006].map((port) => at(port)),
      lists: [null, { opens: [at(3006, 'private')] }], // somebody else set it back
    });
    // The question before the lock takes 30 seconds, the first list 5, and each change 15.
    own.world.change((state) => { state.takes = [30, 0, 5, ...Array(6).fill([0, 15]).flat()].map((seconds) => seconds * SECOND); });
    const { text, status, closed, open } = await own.close();
    assert.deepEqual(own.ports(), ['list', 3001, 3002, 3003, 'list']);
    assert.deepEqual([status, closed, open], ['open', [3001, 3002, 3003, 3006].map((port) => was(port)), [was(3004), was(3005)]]);
    says(text, /3004/, /3005/);
    const noTime = text.match(/[^.]*\btime\b[^.]*/gi);
    assert.deepEqual([noTime?.length, noTime?.[0].match(/300\d/g)], [1, ['3004', '3005']], `for which there was no time left, once: ${text}`);
  });

  test('the worst case: all is over 100 seconds after the lock', async (t) => {
    const own = await make(t, { ports: [3001, 3002, 3003, 3004, 3005, 3006].map((port) => at(port)) });
    // A change that begins just at 40 seconds, and from there on each call takes all the time that it may.
    own.world.change((state) => { state.takes = [30, 10, 20, 5, 5, ...Array(6).fill([10, 20]).flat()].map((seconds) => seconds * SECOND); });
    const began = own.world.now() + 30 * SECOND;
    assert.equal((await own.close()).status, 'open');
    assert.equal(own.ports().at(-1), 'list');
    assert.ok(own.ports().length > 2 && own.world.now() - began <= 100 * SECOND, `${(own.world.now() - began) / SECOND} seconds`);
  });

  test('an answer of another form is not known, and nothing is changed', async (t) => {
    const forms = ['', 'no JSON', 'null', '{}', '{"ports":[]}', '[7]', '[null]', '[{"sourcePort":3000}]', '[{"visibility":"public"}]'];
    const own = await make(t, { ports: [at(3000)], lists: forms.map((form) => ({ says: form })) });
    for (const form of forms) {
      const { status, closed, open, text } = await own.close();
      assert.deepEqual([status, closed, open], ['not-known', [], []], form);
      says(text);
    }
    assert.deepEqual(own.ports(), forms.map(() => 'list'));
  });

  test('refused: not there, not made by the plugin, or a damaged record', async (t) => {
    const own = await make(t, { ports: [at(3000)] });
    const { world } = own;
    await failsWith(world.core().closePorts('nowhere'), 'not-found');
    await failsWith(world.core().closePorts(own.stranger.name), 'not-made-here');
    fs.writeFileSync(path.join(world.recordsDir, `${own.id}.json`), '{"id":5');
    await failsWith(own.close(), 'record-unreadable');
    assert.deepEqual(own.ports(), []);
  });

  // ---- Never with one that is off, or that somebody stops or starts

  const ORDER = { id: 'a1b2c3d4e5f60718', want: 'stop', at: '2026-12-22T16:59:59.000Z', by: 'person', code: 'asked', text: 'Somebody asked for it.', lastUsedAt: null };
  const STATES = ['Shutdown', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'Archived', 'Rebuilding'];
  /** What can keep the plugin from a look, each as a change of an own that is on. */
  const NOT_NOW = [
    ...['stopping', 'off'].map((power) => [`the word "${power}"`, (own) => own.note({ power })]),
    ['an order', (own) => own.note({ order: ORDER })],
    ['a start that is asked for', (own) => own.note({ power: 'off', order: { ...ORDER, want: 'start' } })],
    ...STATES.map((state) => [state, (own) => own.world.setCodespace(own.name, { state })]),
  ];

  test('not on, or something else is under way: not looked, and no `gh codespace` runs', async (t) => {
    const own = await make(t, { ports: [at(3000)] });
    own.world.change((state) => { state.looksUntilOff = null; });
    for (const [name, happen] of NOT_NOW) {
      await own.note({ power: 'on', order: undefined });
      own.world.setCodespace(own.name, { state: 'Available' });
      await happen(own);
      const { text, ...answer } = await own.close();
      assert.deepEqual(answer, { id: own.id, name: own.name, status: 'not-looked', closed: [], open: [] }, name);
      says(text);
      assert.deepEqual(own.ports(), [], name);
    }
  });

  test('it is seen under the lock: what happens while another call is at work on its orders counts', async (t) => {
    const silent = ['GitHub gives no answer', (own) => own.world.trouble(BAD_GATEWAY)];
    const statuses = { nothing: 'set-back', [silent[0]]: 'not-known' };
    await Promise.all([['nothing', () => {}], silent, ...NOT_NOW.filter(([name]) => ['the word "stopping"', 'an order', 'ShuttingDown', 'Shutdown'].includes(name))].map(async ([name, happen]) => {
      const own = await make(t, { ports: [at(3000)] });
      own.world.change((state) => { state.looksUntilOff = null; });
      const release = await own.lock();
      const waits = lockRefused(t, own.ordersLock);
      const look = own.close();
      const ended = settledOf(look);
      // It waits for the lock, or it went on: it asked for the ports, or it ended.
      await until(() => waits() || own.ports().length > 0 || ended(), 'the look to wait for the lock of the orders');
      assert.deepEqual(own.ports(), [], name);
      assert.ok(own.world.calls().length > 0, 'GitHub was asked before the lock');
      await happen(own);
      release();
      const { status, text } = await look;
      assert.equal(status, statuses[name] ?? 'not-looked', name);
      if (status === 'not-known') says(text, /bad gateway/);
      if (name !== 'nothing') assert.deepEqual(own.ports(), [], name);
    }));
  });

  test('another call is at work on its orders for longer than 10 seconds: not looked', async (t) => {
    const own = await make(t, { ports: [at(3000)] });
    await own.lock();
    // Its clock is fast, so that nobody waits for the 10 seconds.
    const child = await own.child('closePorts', [own.name], { CLOCK_SPEED: '20' });
    child.go();
    const { result, error } = await child.done();
    assert.deepEqual([error, result?.status, result?.closed, result?.open], [undefined, 'not-looked', [], []]);
    assert.deepEqual(own.ports(), []);
  });

  for (const [point, happens] of [
    ['the first list', { lists: [{ hold: true }] }],
    ['the change of a port', { changes: { 3000: { hold: true } } }],
    ['the second list', { lists: [null, { hold: true }] }],
  ]) {
    // Each gives the stop, and whether it asked for the lock of the orders while the look had it.
    for (const [who, stopIn] of [
      ['the same process', (t, own) => [own.core.stop(own.name), lockRefused(t, own.ordersLock)]],
      ['another process', async (t, own) => {
        const child = await own.child('stop', [own.name], { LOCK_REFUSED: own.ordersLock });
        child.go();
        const stop = child.done().then(({ result, error }) => result ?? assert.fail(error.message));
        return [stop, child.lockRefused];
      }],
    ]) {
      test(`a stop from ${who} during ${point}: its order goes to GitHub only after the look`, async (t) => {
        const own = await make(t, { ports: [at(3000)], allows: ['port', 'POST'], ...happens });
        own.core = own.world.core();
        // Taken once, so that the lock of the orders is there to be watched, whether the look takes it or not.
        await openStore(path.join(own.world.recordsDir, 'orders'), () => false).hold(String(own.id), 0, () => {});
        const look = own.core.closePorts(own.name);
        await own.world.reached('ports', look);
        const [stop, waits] = await stopIn(t, own);
        stop.catch(() => {}); // looked at below
        const ended = settledOf(stop);
        await until(async () => (await own.record()).order?.want === 'stop', 'the stop to be in the record');
        // It waits for the lock, or it went on: to GitHub, or to its end.
        await until(() => waits() || own.world.stops().length > 0 || ended(), 'the stop to wait for the lock of the orders');
        assert.equal(own.world.stops().length, 0);
        own.world.release('ports');
        assert.equal((await look).status, 'set-back');
        assert.equal((await stop).status, 'stopped');
        const kinds = own.world.calls().map(({ kind, method }) => (method === 'POST' ? 'stop' : kind));
        assert.ok(kinds.indexOf('stop') > kinds.lastIndexOf('ports'), kinds.join());
        assert.deepEqual(own.ports(), ['list', 3000, 'list']);
      });
    }
  }
});

// Alone, because it changes `setTimeout` for all of this process: the limit of a program that is started
// goes by it. The call that hangs is ended as soon as it stands there, as if its time was over.
test('the limits: 20 seconds for each call for the ports, 10 for each question under the lock; one that hangs counts as failed', async (t) => {
  const real = globalThis.setTimeout;
  let limits = [];
  let last;
  t.mock.method(globalThis, 'setTimeout', (work, ms, ...rest) => {
    limits.push(ms);
    last = work;
    return real(work, ms, ...rest);
  });
  for (const [name, happens, status, open, calls, holdCall] of [
    ['the question before the first list', {}, 'not-known', [], [], 2],
    ['the first list', { lists: [{ hold: true }] }, 'not-known', [], ['list']],
    ['the question before the change', {}, 'open', [was(3000)], ['list', 'list'], 4],
    ['the change', { changes: { 3000: { hold: true } } }, 'open', [was(3000)], ['list', 3000, 'list']],
    ['the question before the second list', {}, 'open', [was(3000)], ['list', 3000], 6],
    ['the second list', { lists: [null, { hold: true }] }, 'open', [was(3000)], ['list', 3000, 'list']],
  ]) {
    const own = await make(t, { ports: [at(3000)], ...happens });
    if (holdCall) own.world.change((state) => { state.holdCall = { number: holdCall, when: 'before' }; });
    limits = [];
    const look = own.close();
    await own.world.reached(holdCall ? 'call' : 'ports', look);
    last();
    const answer = await look;
    assert.deepEqual([answer.status, answer.closed, answer.open], [status, [], open], name);
    says(answer.text, /\bin time\b|\bseconds\b|\btimed? ?-?out\b/i);
    assert.deepEqual(own.ports(), calls, name);
    const all = own.world.calls();
    assert.equal(limits.length, all.length, 'each call of gh has a limit');
    all.forEach(({ kind }, i) => {
      const most = kind === 'api' ? (i === 0 ? 30 : 10) : 20;
      assert.ok(limits[i] <= most * SECOND, `${name}: call ${i + 1} (${kind}) may take ${limits[i]} ms`);
    });
  }
});

describe('checkPorts', { concurrency: 6 }, () => {
  const CONNECTED = { at: '2026-12-22T16:30:00.000Z', path: '/workspaces/hello', server: 'e-one' };
  const ON = { since: '2026-12-22T16:00:00.000Z', certainty: 'seen' };
  /** Connected to Orca, with a name there. Its sibling is off, unless a test turns it on. */
  async function makeConnected(t, options = {}) {
    const own = await make(t, { ...options, record: { connected: CONNECTED, on: ON, ...options.record } });
    fs.mkdirSync(path.dirname(own.world.sshConfig), { recursive: true });
    await own.world.core().connection.add({ id: own.id, name: own.name, host: HOST });
    await own.note({ power: 'off' }, own.sibling.id);
    return own;
  }
  const nobodyAsked = async (own, options, what) => {
    const before = own.world.journal().length;
    assert.deepEqual(await own.check(options), [], what);
    assert.equal(own.world.journal().length, before, `${what}: nobody is asked`);
  };

  test('one look for each that is on, with its key and its name in Orca; those in `done` are left out', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)] });
    await own.note({ power: 'on', connected: CONNECTED, on: ON }, own.sibling.id);
    const told = await own.check({});
    assert.equal(told.length, 2);
    const [mine, other] = [own.id, own.sibling.id].map((id) => told.find((one) => one.id === id));
    for (const [{ key, text, ...rest }, expected] of [
      [mine, { id: own.id, name: own.name, host: HOST, status: 'set-back', closed: [was(3000)], open: [] }],
      [other, { id: own.sibling.id, name: own.sibling.name, host: own.sibling.name, status: 'private', closed: [], open: [] }],
    ]) {
      assert.deepEqual(rest, expected);
      assert.ok(typeof key === 'string' && key, 'a key');
      says(text);
    }
    assert.notEqual(mine.key, other.key, 'the times of both are the same, and yet each has its own key');

    assert.deepEqual((await own.check({ done: [mine.key, 'another'] })).map(({ id, key }) => [id, key]), [[own.sibling.id, other.key]]);
    await nobodyAsked(own, { done: [other.key, mine.key] }, 'all are done');
  });

  test('`on` has each that is on without an order, whether it was looked at or not, but none that is gone', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)] });
    const { world, id, sibling } = own;
    await own.note({ power: 'on' }, sibling.id);
    const done = (await own.check({})).map(({ key }) => key);
    const both = [id, sibling.id].toSorted();
    const before = world.journal().length;
    assert.deepEqual(await own.on({ done }), both, 'both are done');
    assert.equal(world.journal().length, before, 'it comes from the records alone');

    await own.note({ power: 'off' }, sibling.id);
    assert.deepEqual(await own.on({ done }), [id]);
    await own.note({ power: 'on', order: { id: 'a1b2c3d4e5f60718', want: 'stop', at: '2026-12-22T16:59:59.000Z' } }, sibling.id);
    assert.deepEqual(await own.on({ done }), [id]);
    fs.writeFileSync(path.join(world.recordsDir, `${sibling.id}.json`), '{"id":5');
    assert.deepEqual(await own.on({ done }), [id]);

    world.setCodespace(own.name, { state: 'Shutdown' });
    assert.deepEqual(await own.on({}), [id], 'off elsewhere: the record still says "on"');
    world.trouble(BAD_GATEWAY);
    assert.deepEqual(await own.on({}), [id], 'GitHub not reached says nothing about it');
    world.trouble();
    world.setCodespace(own.name, { _looksLeft: 0 });
    assert.deepEqual(await world.core().checkPorts({}), { looks: [], on: [] }, 'deleted elsewhere');
  });

  test('left out, and nobody is asked: not on, an order, no good record', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)] });
    const file = path.join(own.world.recordsDir, `${own.id}.json`);
    const good = fs.readFileSync(file, 'utf8');
    for (const [name, happen] of [
      ['stopping', () => own.note({ power: 'stopping' })],
      ['off', () => own.note({ power: 'off' })],
      ['an order', () => own.note({ order: { id: 'a1b2c3d4e5f60718', want: 'stop', at: '2026-12-22T16:59:59.000Z' } })],
      ['a damaged record', () => fs.writeFileSync(file, good.slice(0, 40))],
      ['no record', () => fs.rmSync(file)],
    ]) {
      await happen();
      await nobodyAsked(own, {}, name);
      fs.writeFileSync(file, good);
    }
    assert.equal((await own.check({})).length, 1);
  });

  test('one that is on and that Orca never connected to: one look after its start, and one more after its first connection', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)], record: { connected: undefined } });
    const [first, ...others] = await own.check({});
    assert.deepEqual([first?.id, first?.status, first?.closed, others], [own.id, 'set-back', [was(3000)], []]);
    says(first.text, /3000/);
    await nobodyAsked(own, { done: [first.key] }, 'before it is connected');

    await own.note({ connected: CONNECTED });
    const [second, ...more] = await own.check({ done: [first.key] });
    assert.deepEqual([second?.id, second?.status, more], [own.id, 'private', []]);
    await nobodyAsked(own, { done: [second.key] }, 'after its first connection');
  });

  test('the key moves with the start, the connection and the look there, and with nothing else', async (t) => {
    const own = await makeConnected(t);
    const later = (minutes) => new Date(Date.parse(ON.since) + minutes * MINUTE).toISOString();
    const keys = [(await own.check({}))[0].key];
    for (const [name, change] of [
      ['the first look there', { lastLook: { at: later(40), answer: { agents: [] } } }],
      ['another look there', { lastLook: { at: later(41), answer: { agents: [] } } }],
      ['another start', { on: { ...ON, since: later(42) } }],
      ['another connection', { connected: { ...CONNECTED, at: later(43) } }],
    ]) {
      await own.note(change);
      const [one, ...more] = await own.check({ done: keys });
      assert.deepEqual([one?.status, more, keys.includes(one?.key)], ['private', [], false], name);
      keys.push(one.key);
      await nobodyAsked(own, { done: [one.key] }, `after ${name}`);
    }
    const { on, connected, lastLook } = await own.record();
    for (const [name, change] of Object.entries({
      'what the look found': { lastLook: { ...lastLook, answer: { agents: [{ tool: 'claude' }] } } },
      'how sure the time is': { on: { ...on, certainty: 'estimate' } },
      'where the project is': { connected: { ...connected, path: '/workspaces/other' } },
      'the last time that it was seen': { lastSeen: { state: 'Available', at: later(50) }, lastSeenOnAt: later(50) },
      'the reason, the settings and all the rest': {
        reason: { at: later(51), code: 'started', text: 'Made up.' }, sent: { want: 'start', at: later(51) }, stoppedAt: later(51), settings: { programsCount: true },
        keeper: { at: later(51), content: '{}' }, watch: { at: later(51) }, machine: 'other', kept: ['changed'],
      },
    })) {
      await own.note(change);
      await nobodyAsked(own, { done: [keys.at(-1)] }, name);
    }
  });

  test('GitHub is not reached for one: not known, with the reason, and the other has its answer', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)] });
    await own.note({ power: 'on', connected: CONNECTED }, own.sibling.id);
    own.world.trouble({ on: `GET user/codespaces/${own.name}`, kind: 'http', status: 502, message: 'Made up: bad gateway' });
    const told = await own.check({});
    assert.equal(told.length, 2);
    const { key, text, ...rest } = told.find(({ id }) => id === own.id);
    assert.deepEqual(rest, { id: own.id, name: own.name, host: HOST, status: 'not-known', closed: [], open: [] });
    assert.ok(key);
    says(text, /bad gateway/);
    assert.equal(told.find(({ id }) => id === own.sibling.id).status, 'private');
  });

  test('one that is not Available: not looked, with its key', async (t) => {
    const own = await makeConnected(t, { ports: [at(3000)] });
    own.world.setCodespace(own.name, { state: 'Shutdown' });
    const [{ key, status }, ...more] = await own.check({});
    assert.deepEqual([typeof key, status, more], ['string', 'not-looked', []]);
    assert.deepEqual(own.ports(), []);
  });

  test('gone meanwhile, the Codespace or its record: no entry, and the other has its answer', async (t) => {
    await Promise.all(['the Codespace', 'the record'].map(async (name) => {
      const own = await makeConnected(t, { ports: [at(3000)] });
      await own.note({ power: 'on', connected: CONNECTED }, own.sibling.id);
      const release = await own.lock(); // so that its look cannot end before
      const waits = lockRefused(t, own.ordersLock);
      const look = own.world.core().checkPorts({});
      const ended = settledOf(look);
      await until(() => waits() || ended(), 'the look to wait for the lock of the orders');
      assert.ok(own.world.calls().some(({ path: asked }) => asked === `user/codespaces/${own.name}`), 'GitHub was asked before the lock');
      if (name === 'the record') await own.world.records.remove(own.id);
      else own.world.setCodespace(own.name, { _looksLeft: 0 });
      release();
      const { looks, on } = await look;
      assert.deepEqual([looks.map(({ id, status }) => [id, status]), on], [[[own.sibling.id, 'private']], [own.sibling.id]], name);
    }));
  });
});
