// Issue 4, task 4.3: stop, start, and going on with what was cut off (specs time-and-cost, "Stopped
// stays stopped", "The person can change the settings"; codespaces, "A stop never deletes",
// "Codespaces made elsewhere"; agent-tools, "Clear errors"). Seam: `createCore(...).stop`, `.start`,
// `.goOn`, `.settings.change` and `.delete`, the record that they leave, and the file on the Codespace.
// `gh` is the stand-in with its small GitHub, where a start and a stop take their time as on the real
// one. After each test `make` checks what must hold at every call: see `alwaysTrue`.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeOwn, test, YES } from './helpers/change-place.js';
import { takeLock } from '../core/store.js';
import { atEnd, failsWith, gitHubTime, HOUR, lockRefused, MINUTE, SECOND, settledOf, until } from './helpers/world.js';
import { assertTimes } from './helpers/texts.js';

const HOST = 'cs-one';
const COURSES = { // [seconds after the order, what GitHub says from then on], as seen on the real one
  stop: [[6, 'ShuttingDown'], [48, 'Shutdown']],
  start: [[6, 'Queued'], [8, 'Starting'], [14, 'Available']],
};
const QUICK = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] };
const DEFAULTS_FOR_KEEPER = '{"programsCount":false}\n';
const OTHER = { stop: 'start', start: 'stop' };

const iso = (ms) => new Date(ms).toISOString();
const codes = ({ notices }) => notices.map(({ code }) => code);

/** A text for a person: it has these facts, and nothing that a program left in it. */
function says(text, ...facts) {
  assert.match(String(text), /\w+ \w+ \w+/, 'a sentence');
  assert.doesNotMatch(text, /undefined|NaN|\bnull\b|\[object/);
  assertTimes(text);
  for (const fact of facts) assert.match(text, fact);
}

/** An own that is on, or as given. `record` are more parts of its record. */
async function make(t, { state = 'Available', power = 'on', record = {}, courses = COURSES, ...options } = {}) {
  const own = await makeOwn(t, { allows: ['POST', 'start'], ...options });
  const { world, id, name } = own;
  const keeperFolder = path.join(world.workspaces, '.orca-keeper');
  world.change((now) => {
    now.courses = courses;
    now.watch = { record: path.join(world.recordsDir, `${id}.json`), sshConfig: world.sshConfig };
  });
  if (state === 'Shutdown') world.turnOff(name);
  else world.setCodespace(name, { state });
  await world.records.change(id, (current) => ({ ...current, power, ...record }));
  Object.assign(own, {
    target: name, // the only one that may get an order
    keeperFolder,
    keeperFile: path.join(keeperFolder, 'settings.json'),
    fileThere: () => (fs.existsSync(own.keeperFile) ? fs.readFileSync(own.keeperFile, 'utf8') : null),
    stop: (how) => world.core().stop(name, how),
    start: () => world.core().start(name),
    goOn: (how) => world.core().goOn(name, how),
    change: (change) => world.core().settings.change(name, change),
    sent: () => world.starts().length + world.stops().length,
    /** What GitHub says at these seconds from now, whoever asked for it. */
    course: (...steps) => world.setCodespace(name, { _course: steps.map(([seconds, to]) => ({ at: world.now() + seconds * SECOND, state: to })) }),
    /** An order in the record that nobody works on, `ago` old. `more` are other parts of the record. */
    async ordered(want, { ago = SECOND, ...more } = {}) {
      const order = {
        id: 'a1b2c3d4e5f60718', want, at: iso(world.now() - ago), by: 'person', code: 'asked', text: 'Somebody asked for it.',
        lastUsedAt: own.onGitHub().last_used_at,
      };
      await world.records.change(id, (current) => ({ ...current, power: want === 'stop' ? 'stopping' : 'off', order, ...more }));
    },
    /** What an error that changes nothing leaves as it was. */
    async state() {
      const { power, order, reason, stoppedAt, sent, keeper } = await own.record();
      return { power, order, reason, stoppedAt, sent, keeper, onGitHub: own.onGitHub().state, orders: own.sent() };
    },
    /** Orca knows the Codespace, as after its connection. */
    async connected() {
      fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
      await world.core().connection.add({ id, name, host: HOST });
    },
  });
  atEnd(t, () => alwaysTrue(own));
  return own;
}

/**
 * At each call of `gh`, and at the end: the word is never "on" while an order is there; an order goes
 * out only when somebody asked for just that; no start goes out for an order older than 10 minutes.
 */
async function alwaysTrue({ world, name, target, record }) {
  for (const { method, path: asked, at, seen } of world.calls()) {
    const { power, order } = seen ?? {};
    if (order) assert.equal(power, order.want === 'stop' ? 'stopping' : 'off', `the word while a ${order.want} is asked for`);
    if (method !== 'POST') continue;
    assert.match(asked, new RegExp(`^user/codespaces/${target}/(start|stop)$`), 'an order for no other Codespace');
    if (asked.endsWith('/start')) {
      assert.equal(order?.want, 'start', 'a start went to GitHub, and nobody asked for it');
      assert.ok(at - Date.parse(order.at) <= 10 * MINUTE, `a start for an order that is ${(at - Date.parse(order.at)) / MINUTE} minutes old`);
    } else if (target === name) {
      assert.equal(power, 'stopping', 'the word is written before the stop goes out');
    }
  }
  const last = await record();
  if (last?.order) assert.notEqual(last.power, 'on');
}

/** It is off, also when GitHub had all the time that it needs, and the record says so. */
async function isOff(own, code = 'asked') {
  own.world.settle();
  const record = await own.record();
  assert.deepEqual([record.power, record.order, own.onGitHub().state], ['off', undefined, 'Shutdown']);
  assert.equal(record.reason.code, code);
  says(record.reason.text);
  assert.equal(iso(Date.parse(record.reason.at)), record.reason.at);
  assert.equal(iso(Date.parse(record.stoppedAt)), record.stoppedAt);
  assert.deepEqual(record.kept, ['as it is'], 'the rest of the record stays');
}

/** It is on, the same way, and the keeper there has its settings. */
async function isOn(own, { code = 'started', content = DEFAULTS_FOR_KEEPER } = {}) {
  own.world.settle();
  const record = await own.record();
  assert.deepEqual([record.power, record.order, own.onGitHub().state], ['on', undefined, 'Available']);
  assert.equal(record.reason.code, code);
  says(record.reason.text);
  assert.deepEqual([record.keeper.content, record.keeper.problem, own.fileThere()], [content, undefined, content]);
  assert.equal(record.watch, undefined, 'the time without work counts anew');
  assert.deepEqual(record.kept, ['as it is'], 'the rest of the record stays');
}
const ENDS = { stop: isOff, start: isOn };
const STATUS = { stop: 'stopped', start: 'on' };

/** Every state that the record had while `work` ran, also between two writes: "off + start", "on", ... */
async function statesDuring(own, work) {
  const file = path.join(own.world.recordsDir, `${own.id}.json`);
  const states = [];
  let over = false;
  const watching = (async () => {
    for (;;) {
      const isLast = over; // so that the last state is read after the end
      const { power, order } = JSON.parse(fs.readFileSync(file, 'utf8'));
      const state = order ? `${power} + ${order.want}` : power;
      if (state !== states.at(-1)) states.push(state);
      if (isLast) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
  })();
  try {
    await work();
  } finally {
    over = true;
    await watching;
  }
  return states;
}

// ---- What the look on the Codespace says

const agent = (more) => ({ tool: 'claude', name: null, state: 'working', since: '2026-12-22T16:00:00Z', confirmed: true, workspace: '/workspaces/hello', address: null, ...more });
const lookWith = (agents, more = {}) => ({
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z', repositories: [], agents, bots: [], terminals: [],
  lastKeyAt: null, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] }, desktop: { on: false, lastInputAt: null }, notSeen: [], ...more,
});
/** In the refusal of a stop, when the look on the Codespace did not see all agents. */
const MAY_BE_OTHERS = /There may be others: not all agents could be seen\./;
const BUSY = agent({ name: 'busy-one', address: 'orca_session_id:1' });
const NAMELESS = agent({ tool: 'codex' });

describe('stop', { concurrency: 6 }, () => {
  test('stop: the word "stopping" goes first, then the order, and "off" only when GitHub says that it is off', async (t) => {
    const own = await make(t);
    const lastUsedAt = own.onGitHub().last_used_at;
    let answer;
    const states = await statesDuring(own, async () => { answer = await own.stop(); });

    assert.deepEqual([answer?.status, answer?.name], ['stopped', own.name]);
    assert.deepEqual(states, ['on', 'stopping + stop', 'off']);
    says(answer.text);
    assert.equal(own.world.stops().length, 1, 'GitHub goes on saying Available for 6 seconds, and one order is enough');
    const [{ at, seen }] = own.world.stops();
    const { id, at: orderedAt, ...order } = seen.order;
    assert.ok(id);
    assert.ok(Date.parse(orderedAt) <= at);
    assert.deepEqual([order.want, order.by, order.code, order.lastUsedAt], ['stop', 'person', 'asked', lastUsedAt]);
    const off = at + 48 * SECOND;
    const stoppedAt = Date.parse(answer.stoppedAt);
    assert.ok(stoppedAt >= off && stoppedAt <= off + 10 * SECOND, `GitHub said it at about ${iso(off)}: ${answer.stoppedAt}`);
    assert.equal((await own.record()).stoppedAt, answer.stoppedAt);
    assert.equal(own.world.connections().length, 0);
    await isOff(own);
  });

  test('stop while agents work: they are named and nothing changes, until the call names each of them', async (t) => {
    const own = await make(t);
    await own.connected();
    const others = ['waiting', 'blocked', 'done', 'unknown'].map((state) => agent({ name: `not-busy-${state}`, state, address: `term_${state}` }));
    own.world.lookSays(lookWith([...others, BUSY, NAMELESS]));
    const before = await own.state();

    const first = await failsWith(own.stop(), 'agents-at-work');
    assert.deepEqual(first.agents.map(({ tool, name, since }) => [tool, name, since]), [
      ['claude', 'busy-one', '2026-12-22T16:00:00Z'], ['codex', null, '2026-12-22T16:00:00Z'],
    ]);
    const keys = first.agents.map(({ key }) => key);
    assert.equal(keys[0], 'orca_session_id:1');
    assert.match(keys[1], /codex/);
    says(first.message, /busy-one/, /codex/, /despite/, /orca_session_id:1/);
    assert.doesNotMatch(first.message, /not-busy/);
    assert.doesNotMatch(first.message, MAY_BE_OTHERS, 'the look saw them all');
    assert.deepEqual(await own.state(), before);

    assert.deepEqual(own.world.looks(), [`${HOST} bash -ls`]);
    const [, seconds] = /^CHECK_SECONDS=(\d+)$/m.exec(own.world.lookInput());
    assert.ok(Number(seconds) <= 60, `the look takes at most 60 seconds, not ${seconds}`);

    // One that began since then is an error again, and doing what that error says is enough.
    own.world.lookSays(lookWith([BUSY, NAMELESS, agent({ name: 'began-since', address: 'orca_session_id:2' })]));
    const second = await failsWith(own.stop({ despite: keys }), 'agents-at-work');
    says(second.message, /began-since/);
    assert.deepEqual(await own.state(), before);
    const answer = await own.stop({ despite: second.agents.map(({ key }) => key) });
    assert.deepEqual([answer.status, answer.notices], ['stopped', []]);
    await isOff(own);
  });

  test('stop when the look fails or does not see the agents: Orca is asked, and names the one at work', async (t) => {
    const since = '2026-12-22T16:00:00Z';
    const shown = [{ agentType: 'claude', conversationName: 'busy-one', address: 'orca_session_id:1', state: 'working', stateStartedAt: Date.parse(since) }];
    // One in a workspace that the sidebar hides: Orca gives no address for it.
    const hidden = [{ paneKey: 'pane-hidden', agent: 'claude', title: 'busy-one', state: 'working' }];
    for (const [look, orcaKnows, expected] of [
      [null, [shown], { tool: 'claude', name: 'busy-one', since }],
      [lookWith(null, { notSeen: [{ what: 'agents', where: null, reason: 'orca-gave-no-answer' }] }), [[], hidden], { tool: 'claude', name: 'busy-one', since: null }],
    ]) {
      const own = await make(t);
      await own.connected();
      if (look) own.world.lookSays(look);
      own.world.orcaHas(HOST, ...orcaKnows);
      const before = await own.state();
      const { agents, message } = await failsWith(own.stop(), 'agents-at-work');
      const [{ key, ...one }, ...more] = agents;
      assert.deepEqual([one, more], [expected, []]);
      if (orcaKnows[0] === shown) assert.equal(key, 'orca_session_id:1');
      else for (const part of [/claude/, /busy-one/]) assert.match(key, part);
      says(message, /busy-one/, MAY_BE_OTHERS);
      assert.deepEqual(await own.state(), before);
      assert.deepEqual(codes(await own.stop({ despite: [key] })), []);
      await isOff(own);
    }
  });

  test('stop when nobody can say who is at work: it goes on, and says so', async (t) => {
    for (const isConnected of [true, false]) {
      const own = await make(t);
      if (isConnected) await own.connected(); // but the look fails, and Orca does not know the host
      const answer = await own.stop();
      assert.deepEqual([answer?.status, codes(answer ?? { notices: [] })], ['stopped', ['agents-not-known']]);
      says(answer.notices[0].text, /agent/i);
      assert.equal(own.world.looks().length, isConnected ? 1 : 0);
      await isOff(own);
    }
  });

  test('stop would delete: nothing changes, also when GitHub does not say how long it keeps it', async (t) => {
    const own = await make(t);
    for (const retention_period_minutes of [0, null]) {
      own.world.setCodespace(own.name, { retention_period_minutes });
      const before = await own.state();
      const { message } = await failsWith(own.stop(), 'stop-would-delete');
      says(message, /delet/i, /everything/i);
      assert.deepEqual(await own.state(), before);
    }

    // One that is off already cannot be lost by it.
    own.world.turnOff(own.name);
    assert.equal((await own.stop()).status, 'stopped');
    assert.equal(own.sent(), 0);
  });

  test('stop would delete, seen only when the order is to go out: nothing goes out, and the word is "on" again', async (t) => {
    const own = await make(t);
    await own.ordered('stop');
    own.world.setCodespace(own.name, { retention_period_minutes: 0 });
    says((await failsWith(own.goOn(), 'stop-would-delete')).message, /delet/i);
    const { power, order, onGitHub, orders } = await own.state();
    assert.deepEqual([power, order, onGitHub, orders], ['on', undefined, 'Available', 0]);
  });

  test('stop of one that is off: no order goes out, the word is "off", and an old start is forgotten', async (t) => {
    const old = 5 * MINUTE;
    for (const [state, unfinished] of [['Shutdown', false], ['Archived', false], ['Shutdown', true]]) {
      const own = await make(t, { state });
      if (unfinished) await own.ordered('start', { ago: old, sent: { want: 'start', at: iso(own.world.now() - old) } });
      const answer = await own.stop();
      assert.deepEqual([answer?.status, answer?.name], ['stopped', own.name]);
      const { power, order } = await own.record();
      assert.deepEqual([power, order], ['off', undefined]);
      assert.deepEqual(await own.goOn(), { status: 'nothing' });
      assert.deepEqual([own.sent(), own.onGitHub().state], [0, state]);
    }
  });

  test('stop of one without a record, or with a damaged one: only the order and the wait, and it says what the plugin cannot do', async (t) => {
    const own = await make(t);
    const damagedFile = path.join(own.world.recordsDir, `${own.stranger.id}.json`);
    own.target = own.stranger.name;
    for (const damaged of [undefined, '{"id":5']) {
      own.world.turnOn(own.stranger.name);
      if (damaged) fs.writeFileSync(damagedFile, damaged);
      const answer = await own.world.core().stop(own.stranger.name);
      assert.deepEqual([answer?.status, answer?.name], ['stopped', own.stranger.name]);
      assert.ok(codes(answer).includes('no-record'), codes(answer).join());
      says(answer.notices.find(({ code }) => code === 'no-record').text);
      assert.equal(own.onGitHub(own.stranger.name).state, 'Shutdown');
      assert.equal(fs.existsSync(damagedFile) ? fs.readFileSync(damagedFile, 'utf8') : undefined, damaged);
    }
    assert.deepEqual([own.world.stops().length, own.world.looks()], [2, []]);
    assert.equal(own.onGitHub().state, 'Available', 'the one of the plugin stays on');

    own.world.turnOn(own.stranger.name);
    own.world.setCodespace(own.stranger.name, { retention_period_minutes: 0 });
    await failsWith(own.world.core().stop(own.stranger.name), 'stop-would-delete');
    await failsWith(own.world.core().stop('nowhere'), 'not-found');
    assert.equal(own.world.stops().length, 2);
  });

  test('stop again: a minute after an order that did nothing, and never while it shuts down', async (t) => {
    const own = await make(t);
    own.world.change((state) => {
      state.nextPowerOrders = [{ works: false }, { course: [[1, 'ShuttingDown'], [90, 'Shutdown']] }];
    });
    assert.equal((await own.stop())?.status, 'stopped');
    const [first, second, ...more] = own.world.stops().map(({ at }) => at);
    assert.ok(second - first >= MINUTE && second - first <= 70 * SECOND, `${(second - first) / SECOND} seconds`);
    assert.deepEqual(more, []);
    await isOff(own);
  });

  for (const [why, trouble, course, said] of [
    ['HTTP 503', { on: '/stop$', kind: 'http', status: 503, message: 'Made up trouble' }, undefined, /Made up trouble/],
    ['ShuttingDown', undefined, [[1, 'ShuttingDown']], /ShuttingDown/],
  ]) {
    test(`stop not confirmed (${why}): after about 3 minutes it says what GitHub said and that it may cost money, and goOn ends it later`, async (t) => {
      const own = await make(t, { courses: QUICK });
      if (trouble) own.world.trouble(trouble);
      if (course) own.world.change((state) => { state.nextPowerOrders = [{ course }]; });
      const began = own.world.now();
      const { message } = await failsWith(own.stop(), 'stop-not-confirmed');
      const minutes = (own.world.now() - began) / MINUTE;
      assert.ok(minutes >= 2.5 && minutes <= 4, `after ${minutes} minutes`);
      const { power, order, reason } = await own.record();
      assert.deepEqual([power, order?.want, reason.code], ['stopping', 'stop', 'stop-not-confirmed']);
      for (const text of [message, reason.text]) says(text, /\bon\b/, /\bcosts? money\b/i, said);

      own.world.trouble();
      if (course) own.world.turnOff(own.name);
      assert.equal((await own.goOn()).status, 'stopped');
      await isOff(own);
    });
  }

  test('stop: gh prints too much at each order, so it is not confirmed, and it says that and not that nothing was changed', async (t) => {
    const own = await make(t);
    own.world.trouble({ on: '/stop$', kind: 'much' });
    const { message } = await failsWith(own.stop(), 'stop-not-confirmed');
    const { power, order, reason } = await own.record();
    assert.deepEqual([power, order?.want, reason.code], ['stopping', 'stop', 'stop-not-confirmed']);
    for (const text of [message, reason.text]) {
      says(text, /too much/i);
      assert.doesNotMatch(text, /Nothing was changed|Check the network|made-up-output/);
    }
  });
});

describe('stop, when not all is seen', { concurrency: 6 }, () => {
  const notAll = (agents, what) => lookWith(agents, { notSeen: [{ what, where: null, reason: 'list-shortened' }] });

  test('a list of agents that is not whole, with nobody at work, is no answer: Orca is asked, and if it cannot say either, the answer tells', async (t) => {
    await Promise.all([[[], 'agents'], [[agent({ name: 'done-one', state: 'done' })], 'agents'], [[], 'everything']].map(async ([agents, what]) => {
      const own = await make(t);
      await own.connected();
      own.world.lookSays(notAll(agents, what));
      own.world.orcaHas(HOST, [{ agentType: 'claude', conversationName: 'busy-one', address: 'orca_session_id:1', state: 'working', stateStartedAt: 0 }]);
      const before = await own.state();
      const error = await failsWith(own.stop(), 'agents-at-work');
      assert.deepEqual(error.agents.map(({ name }) => name), ['busy-one']);
      says(error.message, MAY_BE_OTHERS);
      assert.deepEqual(await own.state(), before);

      own.world.change(({ orca }) => { orca.fails = 'host list'; });
      const answer = await own.stop();
      assert.deepEqual([answer.status, codes(answer)], ['stopped', ['agents-not-known']], what);
      await isOff(own);
    }));
  });

  test('somebody at work in a list that is not whole counts at once, and a yes to that name is enough', async (t) => {
    const own = await make(t);
    await own.connected();
    own.world.lookSays(notAll([BUSY], 'agents'));
    const { agents, message } = await failsWith(own.stop(), 'agents-at-work');
    assert.deepEqual(agents.map(({ name }) => name), ['busy-one']);
    says(message, /busy-one/, MAY_BE_OTHERS);
    assert.deepEqual(own.world.journal().filter(({ event }) => event === 'orca'), []);
    assert.equal((await own.stop({ despite: agents.map(({ key }) => key) })).status, 'stopped');
    await isOff(own);
  });

  test('GitHub says Unknown or Unavailable and no time of keeping: the order stays, and it ends when GitHub says that it is off', async (t) => {
    await Promise.all(['Unknown', 'Unavailable'].map(async (state) => {
      const own = await make(t, { state });
      const { retention_period_minutes: kept } = own.onGitHub();
      await own.ordered('stop');
      own.world.setCodespace(own.name, { retention_period_minutes: undefined });
      const words = [];
      const wait = async (ms) => {
        own.world.pass(ms);
        const { power, order } = await own.record();
        words.push(`${power} + ${order?.want}`);
        if (words.length === 3) {
          own.world.setCodespace(own.name, { retention_period_minutes: kept });
          own.world.turnOff(own.name);
        }
      };
      assert.equal((await own.world.core({ wait }).goOn(own.name))?.status, 'stopped');
      assert.deepEqual(words, Array(3).fill('stopping + stop'));
      assert.equal(own.sent(), 0, 'a stop could delete it');
      await isOff(own);
    }));
  });

  test('the time of keeping is gone in the middle of a stop, and it is only starting: the word is "on" when GitHub says Available, and not before', async (t) => {
    await Promise.all([null, 0].map(async (kept) => {
      const own = await make(t, { state: 'Starting' });
      await own.ordered('stop');
      own.world.setCodespace(own.name, { retention_period_minutes: kept });
      own.course([12, 'Available']);
      const seen = [];
      const wait = async (ms) => {
        const { power, order } = await own.record();
        seen.push(`${own.onGitHub().state}: ${power} + ${order?.want}`);
        own.world.pass(ms);
      };
      const { message } = await failsWith(own.world.core({ wait }).goOn(own.name), 'stop-would-delete');
      says(message, /delet/i);
      const { power, order, reason, onGitHub } = await own.state();
      assert.deepEqual([power, order, reason.code, onGitHub], ['on', undefined, 'stop-would-delete', 'Available'], `${kept}`);
      assert.deepEqual(seen, Array(3).fill('Starting: stopping + stop'));
      assert.equal(own.sent(), 0);
    }));
  });

  test('one without a record that is gone: the error says so, and no stop goes out', async (t) => {
    await Promise.all(['Deleted', 'Moved', 'Failed'].map(async (state) => {
      const own = await make(t);
      own.target = own.stranger.name;
      own.world.setCodespace(own.stranger.name, { state });
      says((await failsWith(own.world.core().stop(own.stranger.name), 'gone')).message);
      assert.equal(own.sent(), 0);
    }));
  });
});

describe('start', { concurrency: 6 }, () => {
  test('start: the word is "off" until GitHub says that it is on and the settings are there, then "on"', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off', record: { watch: { from: 'before' } } });
    let answer;
    const states = await statesDuring(own, async () => { answer = await own.start(); });

    assert.deepEqual([answer?.status, answer?.name, answer?.notices], ['on', own.name, []]);
    assert.deepEqual(states, ['off', 'off + start', 'on']);
    const { id, name, state, stopped, machine } = answer.codespace;
    assert.deepEqual([id, name, state, stopped, machine.cores], [own.id, own.name, 'Available', false, 2]);
    says(answer.text, /minute/, /Settings, Remote hosts\b/, /Connect\b/);
    assert.equal(own.world.starts().length, 1, 'GitHub goes on saying Shutdown for 6 seconds, and one order is enough');

    const calls = own.world.calls();
    const at = calls.findIndex(({ kind }) => kind === 'ssh');
    assert.deepEqual([calls[at - 1].method, calls[at - 1].path], ['GET', `user/codespaces/${own.name}`], 'GitHub was asked right before it connected');
    assert.equal(own.world.connections().length, 1);
    await isOn(own);
  });

  test('start: the keeper gets the settings of this Codespace, in a file that only the person can read', async (t) => {
    const settings = { programsCount: true, stayOnUntil: '2026-12-22T21:00:00Z', stopAfterMinutes: 90 };
    const content = '{"programsCount":true,"stayOnUntil":"2026-12-22T21:00:00Z"}\n';
    const mode = (file) => (fs.statSync(file).mode & 0o777).toString(8);
    const own = await make(t, { state: 'Shutdown', power: 'off', record: { settings } });
    await own.start();
    assert.equal(own.fileThere(), content);
    assert.deepEqual([mode(own.keeperFolder), mode(own.keeperFile)], ['700', '600']);
    assert.deepEqual([fs.readdirSync(own.keeperFolder), fs.readdirSync(own.world.homeThere)], [['settings.json'], []]);
    await isOn(own, { content });
  });

  test('start: an old settings file is replaced whole, also when the connection ends in the middle', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    const old = '{"programsCount":true}\n';
    const makeOld = (folder) => {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(folder, 'log'), 'the log of the keeper\n');
      fs.writeFileSync(path.join(folder, 'settings.json'), old, { mode: 0o644 });
    };
    makeOld(own.keeperFolder);
    // Another name for the same file: it shows whether somebody wrote into it.
    const sameFile = path.join(own.world.root, 'as a reader has it open');
    fs.linkSync(own.keeperFile, sameFile);

    assert.equal((await own.start())?.status, 'on');
    await isOn(own);
    assert.equal(fs.readFileSync(sameFile, 'utf8'), old);
    assert.equal((fs.statSync(own.keeperFile).mode & 0o777).toString(8), '600');
    assert.deepEqual(fs.readdirSync(own.keeperFolder).sort(), ['log', 'settings.json']);

    // bash runs each line as it comes in.
    const lines = own.world.change((state) => state.keeper.script).split('\n');
    for (let count = 1; count <= lines.length; count += 1) {
      const workspaces = path.join(own.world.root, `cut-${count}`);
      makeOld(path.join(workspaces, '.orca-keeper'));
      const input = `${lines.slice(0, count).join('\n')}\n`.replaceAll('/workspaces', workspaces);
      const home = own.world.homeThere;
      spawnSync('/bin/bash', ['-s'], { input, cwd: home, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home } });
      const now = fs.readFileSync(path.join(workspaces, '.orca-keeper', 'settings.json'), 'utf8');
      assert.ok([old, DEFAULTS_FOR_KEEPER].includes(now), `cut after line ${count}, the file is ${JSON.stringify(now)}`);
    }
  });

  test('start when the settings file cannot be written: it is on all the same, tried once, and it says so', async (t) => {
    const before = { at: '2026-12-21T17:00:00.000Z', content: '{"programsCount":true}\n' };
    for (const breaks of [
      ({ world }) => world.trouble({ on: '^ssh$', kind: 'network' }),
      ({ world }) => world.trouble({ on: '^ssh$', kind: 'silent' }), // ends well, and did nothing
      ({ keeperFolder }) => fs.writeFileSync(keeperFolder, 'a file where the folder should be'),
    ]) {
      const own = await make(t, { state: 'Shutdown', power: 'off', record: { keeper: before } });
      breaks(own);
      const answer = await own.start();
      assert.deepEqual([answer?.status, codes(answer ?? { notices: [] })], ['on', ['keeper-not-told']]);
      says(answer.notices[0].text, /setting/i);
      assert.equal(own.world.connections().length, 1);
      const { power, order, keeper, reason } = await own.record();
      assert.deepEqual([power, order, keeper.content, reason.code], ['on', undefined, before.content, 'started']);
      says(keeper.problem);
    }
  });

  test('start of one that is on: nothing goes out', async (t) => {
    const own = await make(t);
    const before = await own.state();
    const answer = await own.start();
    assert.deepEqual([answer?.status, answer?.name, answer?.codespace.state], ['on', own.name, 'Available']);
    assert.deepEqual(await own.state(), before);
    assert.equal(own.world.connections().length, 0);
  });

  test('start when the word and GitHub differ: GitHub counts, and only a start that is needed goes out', async (t) => {
    for (const [state, power, starts] of [['Available', 'off', 0], ['Starting', 'off', 0], ['Shutdown', 'on', 1]]) {
      const own = await make(t, { state, power });
      if (state === 'Starting') own.course([12, 'Available']);
      assert.equal((await own.start())?.status, 'on');
      assert.equal(own.world.starts().length, starts, `${state}, "${power}"`);
      await isOn(own);
    }
  });

  test('start of one without a record or with a damaged one, or without gh: nothing goes out', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    fs.writeFileSync(path.join(own.world.recordsDir, `${own.sibling.id}.json`), '{"id":5');
    await failsWith(own.world.core().start(own.stranger.name), 'not-made-here');
    await failsWith(own.world.core().start(own.sibling.name), 'record-unreadable');
    await failsWith(own.world.core().start('nowhere'), 'not-found');
    await failsWith(own.world.core({ gh: path.join(own.world.root, 'no gh') }).start(own.name), 'gh-missing');
    const { power, order, orders } = await own.state();
    assert.deepEqual([power, order, orders], ['off', undefined, 0]);
  });

  test('start refused: nothing was started, the order is gone, and it says why', async (t) => {
    for (const [trouble, code, said] of [
      [{ kind: 'http', status: 402, message: 'Made up: pay first' }, 'start-refused', /Made up: pay first/],
      [{ kind: 'http', status: 403, message: 'Made up: not allowed' }, 'start-refused', /Made up: not allowed/],
      [{ kind: 'http', status: 422, message: 'Made up: not possible' }, 'start-refused', /Made up: not possible/],
      [{ kind: 'signed-out' }, 'signed-out', /gh auth login/],
    ]) {
      const own = await make(t, { state: 'Shutdown', power: 'off' });
      own.world.trouble({ on: '/start$', ...trouble });
      says((await failsWith(own.start(), code)).message, said);
      const { power, order, reason, onGitHub } = await own.state();
      assert.deepEqual([power, order, onGitHub], ['off', undefined, 'Shutdown']);
      assert.ok(reason.code === 'start-refused' || reason.code === code, reason.code);
      says(reason.text, said);
      own.world.trouble();
      assert.deepEqual(await own.goOn(), { status: 'nothing' }, 'it is not tried again by itself');
      assert.equal(own.world.starts().length, 1);
    }
  });

  test('start again: half a minute after an order that did nothing, or when somebody stopped it meanwhile', async (t) => {
    for (const event of [{ works: false }, { course: [[3, 'Starting'], [8, 'Shutdown']] }]) {
      const own = await make(t, { state: 'Shutdown', power: 'off' });
      own.world.change((state) => { state.nextPowerOrders = [event]; });
      assert.equal((await own.start())?.status, 'on');
      const [first, second, ...more] = own.world.starts().map(({ at }) => at);
      assert.ok(second - first >= 30 * SECOND && second - first <= 45 * SECOND, `${(second - first) / SECOND} seconds`);
      assert.deepEqual(more, []);
      await isOn(own);
    }
  });

  test('start not confirmed: after about 3 minutes it says that it may cost money and is not connected, and goOn ends it later', async (t) => {
    for (const [trouble, course] of [
      [{ kind: 'network' }, undefined], // GitHub is silent from right after the order
      [undefined, [[3, 'Starting']]],
    ]) {
      const own = await make(t, { state: 'Shutdown', power: 'off' });
      await own.ordered('start');
      if (trouble) own.world.trouble(trouble);
      if (course) own.world.change((state) => { state.nextPowerOrders = [{ course }]; });
      const began = own.world.now();
      const { message } = await failsWith(own.goOn(), 'start-not-confirmed');
      const minutes = (own.world.now() - began) / MINUTE;
      assert.ok(minutes >= 2.5 && minutes <= 4, `after ${minutes} minutes`);
      const { power, order, reason } = await own.record();
      assert.deepEqual([power, order?.want, reason.code], ['off', 'start', 'start-not-confirmed']);
      for (const text of [message, reason.text]) says(text, /\bon\b/, /\bcosts? money\b/i, /not connected/i);

      own.world.trouble();
      if (course) own.world.turnOn(own.name);
      assert.equal((await own.goOn()).status, 'on');
      await isOn(own);
    }
  });
});

describe('start, refused after one that may have been taken', { concurrency: 6 }, () => {
  const LOST = { status: 502 };
  const SLOW = [[45, 'Starting'], [50, 'Available']]; // so long GitHub goes on saying Shutdown
  const REFUSED = [
    ['start-refused', /HTTP 403/, { status: 403, works: false }],
    ['start-refused', /HTTP 422/, { status: 422, works: false }],
    ['signed-out', /gh auth login/, null], // nobody is signed in from after the first start on
  ];
  /** A start whose first order has this end, and whose next ones are refused for good. */
  async function refusedLater(t, first, next) {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    own.world.change((state) => { state.nextPowerOrders = [first, ...(next ? Array(20).fill(next) : [])]; });
    const wait = async (ms) => {
      own.world.pass(ms);
      if (!next) own.world.trouble({ on: '/start$', kind: 'signed-out' });
    };
    return { own, start: () => own.world.core({ wait }).start(own.name) };
  }

  test('that is no proof that it is off: no more goes out, and it is "on" when GitHub says so', async (t) => {
    await Promise.all(REFUSED.map(async ([code, , next]) => {
      const { own, start } = await refusedLater(t, { ...LOST, course: SLOW }, next);
      assert.equal((await start())?.status, 'on', code);
      assert.equal(own.world.starts().length, 2, 'the one that was lost, and the one that was refused');
      await isOn(own);
    }));
  });

  test('when it is still off a minute after the first one: the words of the refusal, and the order is gone', async (t) => {
    await Promise.all(REFUSED.map(async ([code, words, next]) => {
      const { own, start } = await refusedLater(t, { ...LOST, works: false }, next);
      says((await failsWith(start(), code)).message, words);
      const [first, ...more] = own.world.starts();
      const seconds = (own.world.now() - first.at) / SECOND;
      assert.ok(seconds >= 60 && seconds <= 70, `after ${seconds} seconds`);
      assert.equal(more.length, 1);
      const { power, order, reason, onGitHub } = await own.state();
      assert.deepEqual([power, order, onGitHub], ['off', undefined, 'Shutdown']);
      says(reason.text, words);
      assert.deepEqual(await own.goOn(), { status: 'nothing' });
    }));
  });

  test('the same for the next process, when the first one died after its start or after the refusal', async (t) => {
    await Promise.all([1, 2].map(async (starts) => {
      const { own } = await refusedLater(t, { ...LOST, course: SLOW }, { status: 403, works: false });
      own.world.change((state) => { state.holdCall = { number: starts === 1 ? 3 : 5, when: 'after' }; }); // two looks, a start, a look, a start
      const child = await own.child('start', [own.name]);
      child.go();
      await own.world.reached('call', child.done());
      await child.kill();
      process.kill(own.world.calls().at(-1).pid, 'SIGKILL');
      assert.equal(own.world.starts().length, starts);
      assert.equal((await own.goOn())?.status, 'on', `died after start ${starts}`);
      await isOn(own);
    }));
  });

  test('not confirmed while GitHub says Unknown or Unavailable: it may be on, and nobody says that it is', async (t) => {
    await Promise.all(['Unknown', 'Unavailable'].map(async (state) => {
      const own = await make(t, { state: 'Shutdown', power: 'off' });
      own.world.change((now) => { now.nextPowerOrders = [{ course: [[3, state]] }]; });
      const { message } = await failsWith(own.start(), 'start-not-confirmed');
      for (const text of [message, (await own.record()).reason.text]) {
        says(text, new RegExp(state), /\bmay be on\b/, /\bcosts? money\b/);
        assert.doesNotMatch(text, /\bis on\b/);
      }
    }));
  });
});

describe('goOn', { concurrency: 6 }, () => {
  test('goOn: without an order it does nothing, whatever GitHub says', async (t) => {
    for (const [state, power] of [['Available', 'on'], ['Shutdown', 'off'], ['Shutdown', 'on'], ['Available', 'off']]) {
      const own = await make(t, { state, power });
      const before = await own.state();
      assert.deepEqual(await own.goOn(), { status: 'nothing' });
      assert.deepEqual(await own.state(), before);
    }
  });

  test('goOn: finds it by the id of its record too, and takes the word "stopping" alone for an order to stop', async (t) => {
    const own = await make(t, { power: 'stopping' });
    const answer = await own.world.core().goOn(own.id);
    assert.deepEqual([answer?.status, answer?.name], ['stopped', own.name]);
    own.world.settle();
    const { power, order } = await own.record();
    assert.deepEqual([power, order, own.onGitHub().state], ['off', undefined, 'Shutdown']);
  });

  test('goOn: while another process is at work it is busy, or waits and gives what came of that order', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const child = await own.child('start', [own.name]);
    child.go();
    await own.world.reached('ssh', child.done());
    const before = await own.state();
    assert.deepEqual(await own.goOn(), { status: 'busy' });
    assert.deepEqual(await own.state(), before);
    const refused = lockRefused(t, path.join(own.world.recordsDir, 'orders', `${own.id}.lock`));
    const waiting = own.goOn({ waitMs: 60_000 });
    waiting.catch(() => {}); // looked at below
    // Only now has it surely read the order. Before that, the other process could end it, and "nothing" would be right.
    await until(refused, 'goOn to stand at the lock');
    own.world.release('ssh');
    assert.equal((await child.done()).result?.status, 'on');
    const { status, name } = await waiting;
    assert.deepEqual([status, name], ['on', own.name]);
    assert.equal(own.world.starts().length, 1);
    await isOn(own);
    assert.deepEqual(await own.goOn({ waitMs: 20_000 }), { status: 'nothing' });
  });

  test('a stop while another call is at work for more than 2 minutes: busy, and the order stays for whoever goes on', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const first = await own.child('start', [own.name]);
    first.go();
    await own.world.reached('ssh', first.done());
    // Its clock is fast, so that nobody waits for the 2 minutes.
    const second = await own.child('stop', [own.name], { CLOCK_SPEED: '60' });
    second.go();
    const { error } = await second.done();
    assert.equal(error?.code, 'busy');
    says(error.message);
    const { power, order } = await own.record();
    assert.deepEqual([power, order?.want, own.world.stops().length], ['stopping', 'stop', 0]);

    own.world.release('ssh');
    assert.equal((await first.done()).error?.code, 'overtaken');
    assert.equal((await own.goOn())?.status, 'stopped');
    await isOff(own);
  });

  // GitHub in trouble while an order is under way: it ends as asked as soon as GitHub works again.
  const http = (status) => ({ kind: 'http', status, message: 'Made up by the test' });
  const SIGNED_OUT = { kind: 'signed-out' };
  const NO_CLEAR_ANSWER = [http(409), http(429), http(408), http(500), http(502), { kind: 'network' }];
  for (const want of ['stop', 'start']) {
    const ready = (t) => make(t, { state: want === 'stop' ? 'Available' : 'Shutdown', courses: QUICK });

    test(`${want}: an order that GitHub does not take goes out again at the next look`, async (t) => {
      // A start ends with a clear no. A stop never does.
      const troubles = want === 'stop' ? [...NO_CLEAR_ANSWER, http(402), http(403), SIGNED_OUT] : NO_CLEAR_ANSWER;
      await Promise.all(troubles.map(async (trouble) => {
        const own = await ready(t);
        await own.ordered(want);
        own.world.trouble({ on: `/${want}$`, until: own.world.now() + 22 * SECOND, ...trouble });
        const said = JSON.stringify(trouble);
        assert.equal((await own.goOn())?.status, STATUS[want], said);
        const times = own.world[`${want}s`]().map(({ at }) => at);
        assert.ok(times.length >= 4, `${said}: ${times.length} orders`);
        for (const [i, at] of times.slice(1).entries()) assert.ok(at - times[i] <= 10 * SECOND, `${said}: ${(at - times[i]) / SECOND} seconds`);
        await ENDS[want](own);
      }));
    });

    test(`${want}: GitHub gives no good answer for two minutes, or did it and answered with an error`, async (t) => {
      const troubles = [{ kind: 'network' }, http(503), { kind: 'answer', stdout: '<html>' }, ...(want === 'stop' ? [SIGNED_OUT] : [])];
      await Promise.all([...troubles.map((trouble) => ({ trouble })), { event: { status: 502 } }, { event: { network: true } }].map(async (one) => {
        const own = await ready(t);
        await own.ordered(want);
        if (one.trouble) own.world.trouble({ ...one.trouble, until: own.world.now() + 2 * MINUTE });
        else own.world.change((state) => { state.nextPowerOrders = [one.event]; });
        assert.equal((await own.goOn())?.status, STATUS[want], JSON.stringify(one));
        await ENDS[want](own);
      }));
    });
  }

  test('gone: somebody deleted it in the middle, so the word is "off", the order is gone, and it says so', async (t) => {
    for (const [want, last] of [['stop', 'gone'], ['stop', 'Deleted'], ['stop', 'Moved'], ['start', 'gone'], ['start', 'Deleted'], ['start', 'Failed']]) {
      const own = await make(t, { state: want === 'stop' ? 'Available' : 'Shutdown' });
      own.world.change((state) => { state.nextPowerOrders = [{ course: [[3, want === 'stop' ? 'ShuttingDown' : 'Starting'], [12, last]] }]; });
      says((await failsWith(want === 'stop' ? own.stop() : own.start(), 'gone')).message);
      const { power, order, reason } = await own.record();
      assert.deepEqual([power, order, reason.code], ['off', undefined, 'gone'], `${want}, ${last}`);
      says(reason.text);
      assert.equal(own.sent(), 1);
    }
  });

  test('another account is signed in: its 404 says nothing about the Codespace, and the order waits for the right one', async (t) => {
    const right = { login: 'octo-person', id: 1001, type: 'User' };
    const other = { login: 'octo-other', id: 4004, type: 'User' };
    const planId = '0123456789abcdef';
    await Promise.all(['stop', 'start'].flatMap((want) => ['back in time', 'back too late', 'really gone'].map(async (then) => {
      const own = await make(t, { state: want === 'stop' ? 'Available' : 'Shutdown', courses: QUICK, record: { planId } });
      const plans = path.join(own.world.recordsDir, 'plans');
      fs.mkdirSync(plans, { recursive: true });
      fs.writeFileSync(path.join(plans, `${planId}.json`), JSON.stringify({ id: planId, status: 'made', name: own.name, account: right.login }));
      await own.ordered(want);
      const signIn = (account) => own.world.change((state) => { state.account = account; });
      const said = `${want}, ${then}`;

      if (then === 'really gone') { // the right account is signed in
        own.world.setCodespace(own.name, { _looksLeft: 0 });
        await failsWith(own.goOn(), 'gone');
        return;
      }
      signIn(other);
      if (then === 'back in time') {
        let waits = 0;
        const wait = async (ms) => {
          own.world.pass(ms);
          waits += 1;
          if (waits === 4) signIn(right);
        };
        assert.equal((await own.world.core({ wait }).goOn(own.name))?.status, STATUS[want], said);
      } else {
        const { message } = await failsWith(own.goOn(), `${want}-not-confirmed`);
        const { power, order, reason } = await own.record();
        assert.deepEqual([power, order?.want, reason.code], [want === 'stop' ? 'stopping' : 'off', want, `${want}-not-confirmed`], said);
        says(message, /octo-person/, /octo-other/, /gh auth switch/);
        says(reason.text, /octo-person/, /octo-other/);
        assert.equal(own.sent(), 0, said);
        signIn(right);
        assert.equal((await own.goOn())?.status, STATUS[want], said);
      }
      await ENDS[want](own);
    })));
  });

  // ---- Old orders

  test('an old start: after 10 minutes no start goes out any more, but one that is on is finished', async (t) => {
    for (const [name, { state = 'Shutdown', ago, sentAgo, course = [] }, starts, ends] of [
      ['9 minutes', { ago: 9 * MINUTE }, 1, 'on'],
      ['a second over 10', { ago: 10 * MINUTE + SECOND }, 0, 'off'],
      ['a night, and off', { ago: 9 * HOUR, sentAgo: 9 * HOUR }, 0, 'off'],
      ['a night, and on', { ago: 9 * HOUR, state: 'Available' }, 0, 'on'],
      ['11 minutes, and on its way', { ago: 11 * MINUTE, state: 'Starting', course: [[12, 'Available']] }, 0, 'on'],
      ['11 minutes, and what went out just now does not show yet', { ago: 11 * MINUTE, sentAgo: 5 * SECOND, course: [[4, 'Starting'], [12, 'Available']] }, 0, 'on'],
    ]) {
      const own = await make(t, { state });
      await own.ordered('start', { ago, ...(sentAgo && { sent: { want: 'start', at: iso(own.world.now() - sentAgo) } }) });
      own.course(...course);
      if (ends === 'on') {
        assert.equal((await own.goOn())?.status, 'on', name);
        await isOn(own);
      } else {
        const askedAt = `${iso(own.world.now() - ago).slice(0, 16).replace('T', ' ')} UTC`;
        says((await failsWith(own.goOn(), 'start-not-finished')).message, new RegExp(askedAt));
        const { power, order, reason, onGitHub } = await own.state();
        assert.deepEqual([power, order, reason.code, onGitHub], ['off', undefined, 'start-not-finished', 'Shutdown'], name);
        says(reason.text);
        assert.deepEqual(await own.goOn(), { status: 'nothing' });
      }
      assert.equal(own.world.starts().length, starts, name);
    }
  });

  test('a start that grows old while GitHub refuses it: the last order goes out within the 10 minutes', async (t) => {
    const own = await make(t, { state: 'Shutdown' });
    await own.ordered('start', { ago: 9 * MINUTE + 40 * SECOND });
    own.world.trouble({ on: '/start$', ...http(409) });
    await failsWith(own.goOn(), 'start-not-finished');
    assert.ok(own.world.starts().length >= 2);
    const { power, order } = await own.record();
    assert.deepEqual([power, order], ['off', undefined]);
  });

  test('an old stop: one that somebody started since then stays on, and only that one', async (t) => {
    // "Used" is GitHub's `last_used_at`: it moves with a start, and not with a connection (measured on 2026-12-23).
    for (const [name, { ago, sentAgo, used = true, state = 'Available', course = [] }, stops] of [
      ['older than 10 minutes, used since', { ago: 11 }, 0],
      ['the same, and its stop went out 11 minutes ago', { ago: 11, sentAgo: 11 }, 0],
      ['the same, and it is not on yet: wait', { ago: 11, state: 'Starting', course: [[12, 'Available']] }, 0],
      ['a stop went out in the last 10 minutes: GitHub refused it, and a start since the order moved the time', { ago: 25, sentAgo: 9 }, 1],
      ['not used since', { ago: 11, used: false }, 1],
      ['used since, and not older than 10 minutes', { ago: 9 }, 1],
    ]) {
      const own = await make(t, { state });
      await own.ordered('stop', { ago: ago * MINUTE, ...(sentAgo && { sent: { want: 'stop', at: iso(own.world.now() - sentAgo * MINUTE) } }) });
      if (used) own.world.setCodespace(own.name, { last_used_at: gitHubTime(own.world.now() - 2 * MINUTE) });
      own.course(...course);
      assert.equal((await own.goOn())?.status, stops ? 'stopped' : 'on', name);
      assert.deepEqual([own.world.stops().length, own.world.starts().length], [stops, 0], name);
      await (stops ? isOff(own) : isOn(own, { code: 'started-elsewhere' }));
    }
  });

  test('a stop during which somebody starts it: it is stopped once more', async (t) => {
    const own = await make(t);
    own.world.change((state) => {
      state.nextPowerOrders = [{ course: [[3, 'ShuttingDown'], [12, 'Available', { usedAgain: true }]] }];
    });
    assert.equal((await own.stop())?.status, 'stopped');
    assert.equal(own.world.stops().length, 2);
    await isOff(own);
  });
});

// ---- Two processes, and processes that die

/**
 * A process does `want` and stands still at its call of `gh` with this number, before GitHub got it or
 * after. There it dies, or it lives and is let go when somebody asked for the other thing. Gives
 * "past" when the process had fewer calls, "no order" when no order was in the record at that moment.
 */
async function cutOff(t, { want, number, when, dies, then }) {
  const own = await make(t, { state: want === 'stop' ? 'Available' : 'Shutdown', power: want === 'stop' ? 'on' : 'off', courses: QUICK });
  const before = await own.state();
  own.world.change((state) => { state.holdCall = { number, when }; });
  const child = await own.child(want, [own.name]);
  child.go();
  const stands = path.join(own.world.childOptions.github, 'reached-call');
  await until(() => fs.existsSync(stands) || child.lines.some((line) => 'done' in line), `call ${number}`);
  if (!fs.existsSync(stands)) {
    assert.equal((await child.done()).error, undefined);
    await ENDS[want](own);
    return 'past';
  }
  if (dies) {
    await child.kill();
    process.kill(own.world.calls().at(-1).pid, 'SIGKILL'); // `gh` lives longer than who started it
  }
  const { order, power } = await own.record();

  if (!order) {
    if (!dies) {
      own.world.release('call');
      await child.done();
      return 'no order';
    }
    assert.deepEqual(await own.goOn(), { status: 'nothing' });
    if (power === before.power) assert.deepEqual(await own.state(), before, 'it had not begun');
    else await ENDS[want](own); // it was done
    return 'no order';
  }
  if (then === want) {
    assert.equal((await own.goOn())?.status, STATUS[want]);
  } else if (dies) {
    await own[then]();
  } else {
    const newer = own[then]();
    newer.catch(() => {}); // looked at below
    await until(async () => (await own.record()).order?.id !== order.id, `the ${then} to be in the record`);
    own.world.release('call');
    const { error } = await child.done();
    assert.equal(error?.code, 'overtaken', `the ${want} says that it was overtaken`);
    says(error.message, new RegExp(`\\b${then}`, 'i'));
    await newer;
  }
  await ENDS[then](own);
  return 'cut off';
}

describe('cut off at every call', { concurrency: 4 }, () => {
  for (const want of ['stop', 'start']) {
    for (const [name, how] of [
      [`${want}: the process dies before a call reaches GitHub, and goOn ends it`, { when: 'before', dies: true, then: want }],
      [`${want}: the process dies after GitHub did what a call asks, and goOn ends it`, { when: 'after', dies: true, then: want }],
      [`${want}: the process dies, and then somebody asks for a ${OTHER[want]}`, { when: 'after', dies: true, then: OTHER[want] }],
      [`${want}: another process asks for a ${OTHER[want]} meanwhile: the newer one wins, the older one says so`, { when: 'after', dies: false, then: OTHER[want] }],
    ]) {
      test(name, async (t) => {
        const results = [];
        while (!results.includes('past')) {
          const numbers = [1, 2, 3].map((i) => results.length + i);
          assert.ok(numbers[0] < 30, 'the process comes to an end');
          results.push(...await Promise.all(numbers.map(async (number) => {
            try {
              return await cutOff(t, { want, number, ...how });
            } catch (error) {
              error.message = `at call ${number}: ${error.message}`;
              throw error;
            }
          })));
        }
        // At least at the order itself, and at two looks after it.
        assert.ok(results.filter((result) => result === 'cut off').length >= 3, results.join(', '));
      });
    }
  }
});

describe('a call that waited for another process', { concurrency: 6 }, () => {
  /** Another process is at work on it, a change of a setting, until `end()`. Meanwhile `want` is asked for, and waits. */
  async function waits(t, want, options) {
    const own = await make(t, options);
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const other = await own.child('settings.change', [own.name, { programsCount: true }]);
    other.go();
    await own.world.reached('ssh', other.done());
    if (want === 'start') await own.world.records.change(own.id, (now) => ({ ...now, power: 'off' }));
    const waiting = own[want]();
    waiting.catch(() => {}); // looked at by the test
    await until(async () => (await own.record()).order?.want === want, `the ${want} to be in the record`);
    return { own, waiting, end: async () => { own.world.release('ssh'); await other.done(); } };
  }

  test('its order is gone: it says "stopped" or "on" only when GitHub says so now, whatever the word is', async (t) => {
    await Promise.all([
      ['stop', 'Shutdown', 'stopped'],
      ['stop', 'Available', 'overtaken'],
      ['stop', 'Starting', 'overtaken'],
      ['stop', 'not there', 'overtaken'],
      ['stop', 'silent', 'overtaken'],
      ['start', 'Available', 'on'],
      ['start', 'Shutdown', 'overtaken'],
      ['start', 'Starting', 'overtaken'],
      ['start', 'silent', 'overtaken'],
    ].map(async ([want, onGitHub, expected]) => {
      const { own, waiting, end } = await waits(t, want);
      await own.world.records.change(own.id, (now) => ({ ...now, power: want === 'stop' ? 'off' : 'on', order: undefined }));
      if (onGitHub === 'Shutdown') own.world.turnOff(own.name);
      else if (onGitHub === 'not there') own.world.setCodespace(own.name, { _looksLeft: 0 });
      else if (onGitHub === 'silent') own.world.trouble({ on: '^GET', kind: 'http', status: 503, message: 'Made up trouble' });
      else own.world.setCodespace(own.name, { state: onGitHub });
      await end();
      const said = `${want}, and GitHub: ${onGitHub}`;
      if (expected === 'overtaken') says((await failsWith(waiting, 'overtaken').catch((error) => { throw new Error(`${said}: ${error.message}`); })).message);
      else assert.equal((await waiting)?.status, expected, said);
      assert.equal(own.sent(), 0, said);
    }));
  });

  test('a stop waits, and a deletion begins: nobody says that GitHub stopped it while it is on', async (t) => {
    const own = await make(t, { allows: ['POST', 'DELETE'] });
    own.world.lookSays(lookWith([]));
    const connection = [own.world.childOptions.ssh, HOST];
    const plan = await own.world.core().planDelete(own.name, { connection });
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const other = await own.child('settings.change', [own.name, { programsCount: true }]);
    other.go();
    await own.world.reached('ssh', other.done());
    const stop = own.stop();
    stop.catch(() => {}); // looked at below
    await until(async () => (await own.record()).order?.want === 'stop', 'the stop to be in the record');

    own.world.change((state) => { state.holdAt = 'DELETE'; });
    const removal = own.world.core().delete({ planId: plan.id, yes: YES, connection });
    await own.world.reached('DELETE', removal);
    own.world.release('ssh');
    await other.done();
    try {
      await failsWith(stop, 'overtaken');
      assert.deepEqual([own.onGitHub().state, own.sent()], ['Available', 0]);
    } finally {
      own.world.release('DELETE');
      await removal.catch(() => {});
    }
  });
});

describe('the key for the settings file', { concurrency: 6 }, () => {
  test('it takes a while, and the Codespace goes off meanwhile: nothing connects to it', async (t) => {
    await Promise.all(['start', 'settings.change'].map(async (method) => {
      const own = await make(t, { power: method === 'start' ? 'off' : 'on' });
      const key = path.join(own.world.recordsDir, 'connection.lock');
      const lock = await takeLock(key, 0);
      let child;
      try {
        // It runs in another process, which says when it asks for the lock of the key while this one has it.
        child = await own.child(method, method === 'start' ? [own.name] : [own.name, { programsCount: true }], { LOCK_REFUSED: key });
        child.go();
        const ended = settledOf(child.done());
        const has = method === 'start' ? ({ order }) => order : ({ settings }) => settings?.programsCount;
        await until(async () => has(await own.record()), `the ${method} to be in the record`);
        // It waits for the key, or it went on: it connected, or it ended.
        await until(() => child.lockRefused() || own.world.connections().length > 0 || ended(), `the ${method} to wait for the key`);
        own.world.turnOff(own.name);
      } finally {
        lock.close();
      }
      const { error } = await child.done();
      assert.equal(error, undefined, method);
      // The small GitHub refuses a connection to one that is off, and the test then fails at its end.
      if (method === 'start') await isOn(own);
      else assert.deepEqual([own.world.connections().length, own.onGitHub().state], [0, 'Shutdown']);
    }));
  });

  test('it cannot be had: the word is "on" all the same, and the answer says that the keeper was not told', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    const key = path.join(own.world.recordsDir, 'ssh-key');
    fs.mkdirSync(path.join(key, 'in the way'), { recursive: true });
    atEnd(t, () => fs.chmodSync(key, 0o700));
    const answer = await own.start();
    assert.deepEqual([answer?.status, codes(answer)], ['on', ['keeper-not-told']]);
    const { power, order, keeper } = await own.record();
    assert.deepEqual([power, order, own.world.connections().length], ['on', undefined, 0]);
    says(keeper.problem);
  });
});

describe('settings.change with the file for the keeper', { concurrency: 6 }, () => {
  test('a change on one that is on: the file is written at once, and only when the keeper has to know', async (t) => {
    const own = await make(t);
    for (const [change, connections, content] of [
      [{ stopAfterMinutes: 60 }, 0, null],
      [{ programsCount: false }, 0, null], // its default, so nothing new for the keeper
      [{ programsCount: true }, 1, '{"programsCount":true}\n'],
      [{ programsCount: true, tellBeforeEndMinutes: 5 }, 1, '{"programsCount":true}\n'],
      [{ stayOnUntil: '2026-12-22T21:00:00Z' }, 2, '{"programsCount":true,"stayOnUntil":"2026-12-22T21:00:00Z"}\n'],
      [{ programsCount: false, stayOnUntil: null }, 3, DEFAULTS_FOR_KEEPER],
    ]) {
      const answer = await own.change(change);
      const said = JSON.stringify(change);
      assert.equal(own.world.connections().length, connections, said);
      assert.equal(own.fileThere(), content, said);
      assert.ok(!codes(answer).includes('keeper-not-told'), said);
      const { keeper, power } = await own.record();
      assert.deepEqual([keeper?.content ?? null, keeper?.problem, power], [content, undefined, 'on'], said);
    }
  });

  test('a change on one that is off, or has an order: it is kept, and nothing connects', async (t) => {
    for (const [state, power, want] of [
      ['Shutdown', 'on'], ['Shutdown', 'off'], ['Available', 'off'], ['ShuttingDown', 'on'], ['Available', 'stopping', 'stop'], ['Available', 'off', 'start'],
    ]) {
      const own = await make(t, { state, power });
      if (want) await own.ordered(want);
      const before = await own.state();
      await own.change({ programsCount: true });
      assert.equal((await own.record()).settings.programsCount, true);
      assert.deepEqual([own.world.connections().length, await own.state()], [0, before], `${state}, "${power}", ${want}`);
    }
  });

  test('a change that does not reach the keeper: it is kept, and the answer and the record say that it does not hold there yet', async (t) => {
    const own = await make(t);
    own.world.trouble({ on: '^ssh$', kind: 'network' });
    const answer = await own.change({ programsCount: true });
    assert.equal(answer.settings.programsCount, true);
    assert.ok(codes(answer).includes('keeper-not-told'), codes(answer).join());
    says(answer.notices.find(({ code }) => code === 'keeper-not-told').text);
    const { settings, keeper, power } = await own.record();
    assert.deepEqual([settings.programsCount, power], [true, 'on']);
    says(keeper.problem);
    assert.notEqual(keeper.content, '{"programsCount":true}\n');
  });

  test('a change, and the Codespace prints too much at the connection: it is kept, and the answer and the record say why it does not hold there yet', async (t) => {
    const own = await make(t);
    own.world.trouble({ on: '^ssh$', kind: 'much' });
    const answer = await own.change({ programsCount: true });
    const { settings, keeper } = await own.record();
    assert.deepEqual([answer.settings.programsCount, settings.programsCount], [true, true]);
    for (const text of [answer.notices.find(({ code }) => code === 'keeper-not-told')?.text, keeper.problem]) {
      says(text, /too much/i);
      assert.doesNotMatch(text, /Nothing was changed|Check the network|made-up-output/);
    }
  });

  test('a stop during the connection of a change waits for its end: gh would start the Codespace again', async (t) => {
    const own = await make(t);
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const child = await own.child('settings.change', [own.name, { programsCount: true }]);
    child.go();
    await own.world.reached('ssh', child.done());
    const waits = lockRefused(t, path.join(own.world.recordsDir, 'orders', `${own.id}.lock`));
    const stop = own.stop();
    stop.catch(() => {}); // looked at below
    const ended = settledOf(stop);
    await until(async () => (await own.record()).order?.want === 'stop', 'the stop to be in the record');
    // It waits for the lock of the orders, or it went on: to GitHub, or to its end.
    await until(() => waits() || own.world.stops().length > 0 || ended(), 'the stop to wait for the lock of the orders');
    assert.equal(own.world.stops().length, 0);
    own.world.release('ssh');
    assert.equal((await child.done()).error, undefined);
    assert.equal((await stop).status, 'stopped');
    await isOff(own);
    assert.equal((await own.record()).settings.programsCount, true);
  });
});

describe('a deletion and an open order', { concurrency: 6 }, () => {
  /** The person said yes to the deletion, and GitHub is going to refuse it. Gives the second call. */
  async function yesToDelete(own) {
    own.world.change((state) => { state.nextOrders = [{ works: false, status: 403 }]; });
    own.world.lookSays(lookWith([]));
    const connection = [own.world.childOptions.ssh, HOST];
    const plan = await own.world.core().planDelete(own.name, { connection });
    return () => own.world.core().delete({ planId: plan.id, yes: YES, connection });
  }

  test('refused: the order is gone with the word "off", in one write, and nothing that was cut off goes on', async (t) => {
    for (const [want, state, states] of [
      ['start', 'Shutdown', ['off + start', 'off']],
      ['stop', 'Available', ['stopping + stop', 'off', 'stopping']],
    ]) {
      const own = await make(t, { state, allows: ['POST', 'start', 'DELETE'] });
      await own.ordered(want);
      const remove = await yesToDelete(own);
      assert.deepEqual(await statesDuring(own, () => failsWith(remove(), 'delete-refused')), states);
      assert.equal(own.sent(), 0);
      if (want === 'start') assert.deepEqual(await own.goOn(), { status: 'nothing' });
    }
  });

  test('refused, and somebody asked for something meanwhile: that order and its word stay', async (t) => {
    for (const [want, state, power] of [['start', 'Shutdown', 'off'], ['stop', 'Available', 'stopping']]) {
      const own = await make(t, { state, power: 'on', allows: ['POST', 'start', 'DELETE'] });
      const remove = await yesToDelete(own);
      own.world.change((now) => { now.holdAt = 'DELETE'; });
      const refused = failsWith(remove(), 'delete-refused');
      await own.world.reached('DELETE', refused);
      await own.ordered(want);
      own.world.release('DELETE');
      await refused;
      const { power: now, order } = await own.record();
      assert.deepEqual([now, order?.want], [power, want]);
      assert.equal((await own.goOn())?.status, STATUS[want]);
      await ENDS[want](own);
    }
  });
});
