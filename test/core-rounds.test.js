// Issue 4, task 4.3: one round of the worker (spec time-and-cost: "No work, so it stops", "No stop in
// doubt", "Stopped stays stopped", "The 12 hours", "The person can change the settings"; design,
// "Stopping, and staying stopped"). Seam: `createCore(...).round()`, called as the worker does it, once a
// minute, by the clock of the test; the record that it leaves, and what went to GitHub.
// The decision and the ways of a stop and a start have their own tests (core-decide, core-power). Here it
// counts that a round puts them together rightly, and what it does when the world changes under it.
// After each test `alwaysTrue` goes over every call of `gh` that was made.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { makeOwn, test, YES } from './helpers/change-place.js';
import { openStore } from '../core/store.js';
import { atEnd, failsWith, gitHubTime, HOUR, lockRefused, MINUTE, SECOND, settledOf, until } from './helpers/world.js';

const HOST = 'cs-one';
const SET_MINUTES = 5; // the shortest time without work that can be set
const QUICK = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] };
const DEFAULTS_FOR_KEEPER = '{"programsCount":false}\n';
const SILENT = { kind: 'http', status: 503, message: 'Made up trouble' };

// The parts of this file run side by side: see its end.
const parts = [];
const part = (...given) => parts.push(given);

const iso = (ms) => new Date(ms).toISOString();
const times = (count, value) => Array(count).fill(value);

/** A text for a person: it has these facts, and nothing that a program left in it. */
function says(text, ...facts) {
  assert.match(String(text), /\w+:? \w+/, 'some words');
  assert.doesNotMatch(text, /undefined|NaN|\bnull\b|\[object/);
  for (const fact of facts) assert.match(text, fact);
}

// ---- What Orca and the look say

/** An agent, as Orca tells it. */
const agent = (state, { name = 'the-one', since = '2026-12-22T16:00:00Z' } = {}) => ({
  agentType: 'codex', conversationName: name, address: `orca_session_id:${name}`, state, stateStartedAt: Date.parse(since),
});
const STARTED = Date.parse('2026-12-22T17:00:01Z'); // of the look, by the clock there: only distances count
const agentThere = (state, name = 'seen-there') => ({
  tool: 'claude', name, state, since: '2026-12-22T16:00:00Z', confirmed: true, workspace: '/workspaces/hello', address: `orca_session_id:${name}`,
});
/** What the look on the Codespace says. The last key was typed `keyAgo` before it. */
const lookWith = ({ agents = [], keyAgo = 2 * HOUR, ...more } = {}) => {
  const lastKeyAt = `${iso(STARTED - keyAgo).slice(0, 19)}Z`;
  return {
    check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z', repositories: [], agents, bots: [],
    terminals: [{ device: '/dev/pts/0', lastReadAt: lastKeyAt, orca: true, address: 'term_0', agent: false, tool: null, program: false }],
    lastKeyAt, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] }, desktop: { on: false, lastInputAt: null }, notSeen: [], ...more,
  };
};
const NO_WORK = lookWith();

// ---- One Codespace, its worker, and the minutes

/**
 * An own that is on and connected, with nobody at work. `record` are more parts of its record, `look` is
 * what a look says (null: it cannot connect), `withSibling` keeps the record of the second Codespace.
 */
async function make(t, { state = 'Available', power = 'on', settings, record = {}, agents = [], look = NO_WORK, isConnected = true, withSibling = false, ...options } = {}) {
  const own = await makeOwn(t, { allows: ['POST', 'start'], ...options });
  const { world, id, name } = own;
  if (!withSibling) await world.records.remove(own.sibling.id);
  world.change((now) => {
    now.courses = QUICK;
    now.watch = { record: path.join(world.recordsDir, `${id}.json`), sshConfig: world.sshConfig };
  });
  if (state === 'Shutdown') world.turnOff(name);
  else world.setCodespace(name, { state });
  // The look that is due once after each new connection was made just now, so that a test counts the others.
  // It has its own tests (core-staying-on).
  const lastLook = { at: iso(world.now()), lastUsedAt: own.onGitHub().last_used_at, answer: NO_WORK };
  await world.records.change(id, (current) => ({ ...current, power, settings: { stopAfterMinutes: SET_MINUTES, ...settings }, lastLook, ...record }));

  Object.assign(own, {
    worker: world.core(),
    /** From now on another process does the rounds. */
    newWorker: () => { own.worker = world.core(); },
    /** The answer of one round about this Codespace, and in `own.answers` about all. */
    async round() {
      const answers = await own.worker.round();
      assert.ok(Array.isArray(answers), `round() gives a list, got ${inspect(answers)}`);
      own.answers = answers;
      const mine = answers.filter((one) => String(one.id) === String(id));
      assert.equal(mine.length, 1, `one answer for each Codespace, got ${inspect(answers)}`);
      assert.equal(mine[0].name, name);
      return said(mine[0]);
    },
    /** So many minutes with a round at the end of each, and what each round said. */
    async minutes(count, step = 1) {
      const all = [];
      for (let i = 0; i < count; i += 1) {
        world.pass(step * MINUTE);
        all.push(await own.round());
      }
      return all;
    },
    /** One round, and then the set time: at the next round a look and a stop are due. */
    async due() {
      assert.equal(await own.round(), 'not-yet');
      world.pass(SET_MINUTES * MINUTE);
    },
    /** A round that stands still at `point` while `meanwhile` happens. For "call": after the call of `gh` with this number. */
    async during(point, meanwhile, number = 1) {
      if (point === 'look') world.holdLook();
      else if (point === 'call') world.change((now) => { now.holdCall = { number, when: 'after' }; });
      else world.change((now) => { now.holdAt = point; });
      const round = own.round();
      try {
        await world.reached(point, round);
      } catch (error) {
        await round; // its own error says more
        throw error;
      }
      await meanwhile();
      world.release(point);
      return round;
    },
    hasAgents(...list) {
      world.change(({ orca }) => Object.assign(orca, { hosts: [], environments: [] }));
      world.orcaHas(HOST, list);
    },
    looksSee: (answer) => (answer ? world.lookSays(answer) : fs.rmSync(path.join(world.root, 'look says'), { force: true })),
    /** Somebody does it on GitHub's page. */
    stopElsewhere: () => {
      world.setCodespace(name, { _course: [] });
      world.turnOff(name);
    },
    startElsewhere: () => world.setCodespace(name, { state: 'Available', retention_expires_at: null, last_used_at: gitHubTime(world.now()), _course: [] }),
    /** Somebody asks the plugin to stop it, and GitHub confirms it. */
    stopped: () => world.core().stop(name),
    sent: () => ({ stops: world.stops().length, starts: world.starts().length }),
    fileThere: () => {
      const file = path.join(world.workspaces, '.orca-keeper', 'settings.json');
      return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    },
  });
  if (isConnected) {
    fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
    await world.core().connection.add({ id, name, host: HOST });
    own.hasAgents(...agents);
  }
  own.looksSee(look);
  atEnd(t, () => alwaysTrue(own));
  return own;
}

/** What a round said about one Codespace, in a word. */
function said({ status, error, ...rest }) {
  if (error === undefined) {
    assert.equal(typeof status, 'string', `a status or an error, got ${inspect(rest)}`);
    return status;
  }
  assert.ok(error?.code, `the error has a code, got ${inspect(error)}`);
  return `error ${error.code}`;
}

/**
 * At each call of `gh`, and at the end: the word is never "on" while an order is there; a start goes out
 * only when a person or a bot asked for one; a stop goes out only for an order in the record, and one for
 * lack of work only when there was a look on the Codespace right before.
 */
async function alwaysTrue({ world, name, sibling, record }) {
  const all = world.everyCall();
  for (const [i, { event, method, path: asked, at, seen }] of all.entries()) {
    if (event !== 'call') continue;
    const { power, order } = seen ?? {};
    if (order) assert.equal(power, order.want === 'stop' ? 'stopping' : 'off', `the word while a ${order.want} is asked for`);
    if (method !== 'POST') continue;
    const [, target, want] = /^user\/codespaces\/([^/]+)\/(start|stop)$/.exec(asked) ?? [];
    assert.ok([name, sibling.name].includes(target), `an order for another Codespace: ${asked}`);
    if (want === 'start') {
      assert.equal(target, name);
      assert.equal(order?.want, 'start', 'a start went to GitHub, and nobody asked for it');
      assert.notEqual(order.by, 'plugin', 'the plugin started it by itself');
      assert.ok(at - Date.parse(order.at) <= 10 * MINUTE, 'a start for an old order');
    } else if (target === name) {
      assert.deepEqual([power, order?.want], ['stopping', 'stop'], 'the order is in the record before the stop goes out');
      if (order.by !== 'plugin') continue;
      assert.ok(['no-work', 'held-off'].includes(order.code), `a stop by the plugin because of "${order.code}"`);
      const orderedAt = Date.parse(order.at);
      const looked = all.slice(0, i).some((one) => one.event === 'look' && one.at <= orderedAt && orderedAt - one.at <= 5 * MINUTE);
      if (order.code === 'no-work') assert.ok(looked, 'a stop for lack of work without a look right before');
    }
  }
  const last = await record();
  if (last?.order) assert.notEqual(last.power, 'on');
}

/**
 * Record and GitHub agree on the word, no order is left, and the reason is this one, or one of these.
 * Gives the record.
 */
async function stands(own, word, code, onGitHub = word === 'on' ? 'Available' : 'Shutdown') {
  const record = await own.record();
  assert.deepEqual([record.power, record.order, own.onGitHub()?.state ?? 'not there'], [word, undefined, onGitHub], inspect(record.reason));
  if (code) assert.ok([code].flat().includes(record.reason?.code), `the reason "${record.reason?.code}", and not "${code}"`);
  says(record.reason?.text);
  assert.equal(iso(Date.parse(record.reason.at)), record.reason.at);
  assert.deepEqual(record.kept, ['as it is'], 'the rest of the record stays');
  return record;
}

/** The record tells since when it is on: from the last look before `changed` at the earliest, to the first one after it. */
function isKnownSince({ on }, changed) {
  assert.equal(on?.certainty, 'seen', inspect(on));
  const after = (Date.parse(on.since) - changed) / MINUTE;
  assert.ok(after >= -5 && after <= 1, `${after} minutes after it went on`);
}

/** One that was stopped because somebody asked for it, `ago` before now. */
async function makeStopped(t, ago, options) {
  const own = await make(t, options);
  assert.equal((await own.stopped()).status, 'stopped');
  own.world.pass(ago);
  return own;
}

/** An order that a worker left when it died. */
const left = (own, want, ago = SECOND) =>
  own.world.records.change(own.id, (current) => ({
    ...current, power: want === 'stop' ? 'stopping' : 'off',
    order: { id: 'a1b2c3d4e5f60718', want, at: iso(own.world.now() - ago), by: 'person', code: 'asked', text: 'Somebody asked for it.', lastUsedAt: own.onGitHub().last_used_at },
  }));

/** The 2 minutes after the last stop are not over: else a test about them shows nothing. */
async function isWithinTheTwoMinutes(own) {
  const age = own.world.now() - Date.parse((await own.record()).stoppedAt);
  assert.ok(age >= 0 && age < 2 * MINUTE, `${age / SECOND} seconds after the stop`);
}

// ----------------------------------------------------------------------------------------------------

part('a round', { concurrency: 8 }, () => {
  test('no record at all: GitHub is not asked, and nor is Orca', async (t) => {
    const own = await make(t);
    await own.world.records.remove(own.id);
    assert.deepEqual(await own.worker.round(), []);
    assert.deepEqual(own.world.everyCall(), []);
  });

  test('several: GitHub is asked once for all, and a damaged record is told and left alone', async (t) => {
    const own = await make(t, { withSibling: true });
    const damagedFile = path.join(own.world.recordsDir, `${own.stranger.id}.json`);
    fs.writeFileSync(damagedFile, '{"id":5');
    own.world.turnOff(own.sibling.name);
    await own.world.records.change(own.sibling.id, (current) => ({ ...current, power: 'off' }));

    assert.equal(await own.round(), 'not-yet');
    const of = ({ id }) => own.answers.find((one) => String(one.id) === String(id));
    assert.equal(own.answers.length, 3);
    assert.deepEqual([of(own.sibling)?.status, of(own.stranger)?.status], ['off', 'unreadable']);
    assert.deepEqual(own.world.calls().map((call) => call.path), ['user/codespaces']);
    assert.equal(fs.readFileSync(damagedFile, 'utf8'), '{"id":5');
    assert.equal(own.onGitHub(own.stranger.name).state, 'Available');
  });

  test('a record that cannot be read: the answer has the name that GitHub gives, and says when it is on and costs money', async (t) => {
    const own = await make(t, { withSibling: true });
    const notThere = { id: 50_000_099 };
    for (const { id } of [own.stranger, own.sibling, notThere]) fs.writeFileSync(path.join(own.world.recordsDir, `${id}.json`), '{"id":5');
    own.world.turnOff(own.sibling.name);
    assert.equal(await own.round(), 'not-yet');
    const of = ({ id }) => own.answers.find((one) => String(one.id) === String(id));
    for (const [one, name] of [[own.stranger, own.stranger.name], [own.sibling, own.sibling.name], [notThere, null]]) {
      const { status, name: told, problem } = of(one);
      assert.deepEqual([status, told], ['unreadable', name]);
      says(problem);
    }
    says(of(own.stranger).problem, /\bon\b/, /\bcosts? money\b/);
    assert.doesNotMatch(of(own.sibling).problem, /\bcosts? money\b/, 'GitHub says that it is off');

    // Without GitHub's list nobody knows its name, and it is told all the same.
    own.world.trouble(SILENT);
    await own.round();
    assert.deepEqual([of(own.stranger).status, of(own.stranger).name], ['unreadable', null]);
    says(of(own.stranger).problem);
  });

  test('a record that is gone when the round comes to read it is "missing", and no trouble', async (t) => {
    // Gone after GitHub's list, and gone while the round writes the settings file.
    await Promise.all([['call', {}], ['ssh', { programsCount: true }]].map(async ([point, settings]) => {
      const own = await make(t, { settings });
      own.world.change((now) => Object.assign(now, point === 'ssh' ? { holdAt: 'ssh' } : { holdCall: { number: 1, when: 'after' } }));
      const round = own.worker.round();
      await own.world.reached(point, round);
      await own.world.records.remove(own.id);
      own.world.release(point);
      const [{ id, status, error, problem }, ...more] = await round;
      assert.deepEqual([String(id), status, error, problem, more], [String(own.id), 'missing', undefined, undefined, []], point);
      assert.equal(await own.record(), null, 'it is not made again');
    }));
  });

  test("Orca's hosts are asked for once in a round, however many are on, and not at all when none is", async (t) => {
    const own = await make(t, { withSibling: true, settings: { stopAfterMinutes: 30 } });
    const { world, sibling } = own;
    await world.core().connection.add({ id: sibling.id, name: sibling.name, host: 'cs-two' });
    world.orcaHas('cs-two', [agent('working')]);
    /** What the round said about both, and how often it asked for the hosts and for the servers. */
    const round = async () => {
      const before = world.journal().length;
      const mine = await own.round();
      const other = said(own.answers.find(({ id }) => String(id) === String(sibling.id)));
      const asked = (command) => world.journal().slice(before).filter((one) => one.event === 'orca' && one.command === command).length;
      // Both start at once. When one fails, the round may be over before the other one has begun.
      await until(() => asked('host list') === asked('environment list'), 'the hosts and the servers to be asked for equally often');
      return [mine, other, asked('host list'), asked('environment list')];
    };
    assert.deepEqual(await round(), ['not-yet', 'agents-work', 1, 1]);
    world.pass(MINUTE);
    assert.deepEqual(await round(), ['not-yet', 'agents-work', 1, 1], 'each round asks anew');

    for (const command of ['host list', 'environment list']) {
      world.change(({ orca }) => { orca.fails = command; });
      world.pass(MINUTE);
      assert.deepEqual(await round(), ['agents-silent', 'agents-silent', 1, 1], command);
      world.change(({ orca }) => { orca.fails = null; });
      world.pass(MINUTE);
      assert.deepEqual(await round(), ['not-yet', 'agents-work', 1, 1], `after ${command} failed`);
    }

    for (const { id, name } of [own, sibling]) {
      world.turnOff(name);
      await world.records.change(id, (current) => ({ ...current, power: 'off' }));
    }
    assert.deepEqual(await round(), ['off', 'off', 0, 0]);
  });

  test('one that hangs holds up no other, and the next round leaves it out', async (t) => {
    const own = await make(t, { withSibling: true });
    await own.due();
    own.world.change((now) => { now.courses = { stop: [[3, 'ShuttingDown'], [150, 'Shutdown']] }; });
    const sibling = async () => (await own.record(own.sibling.id)).reason?.at;
    let next;
    const first = await own.during('look', async () => {
      await until(async () => (await sibling()) === iso(own.world.now()), 'the other one to be done in the same round');
      own.world.pass(MINUTE);
      next = await own.worker.round();
      assert.equal(await sibling(), iso(own.world.now()));
    });
    assert.deepEqual(next.map(({ id }) => String(id)), [String(own.sibling.id)]);
    assert.equal(first, 'stopped');
    assert.deepEqual([own.world.looks().length, own.sent()], [1, { stops: 1, starts: 0 }]);
    assert.equal(await own.round(), 'off', 'when it is done, it is in the answer again');
  });

  test('what each round leaves in the record: the agents, the reason, and how GitHub was', async (t) => {
    const own = await make(t, { agents: [agent('working')] });
    assert.equal(await own.round(), 'agents-work');
    const at = iso(own.world.now());
    const { watch, agents, reason, lastSeen } = await stands(own, 'on', 'agents-work');
    assert.ok(watch);
    assert.deepEqual([agents.at, agents.list.map(({ name, state }) => [name, state])], [at, [['the-one', 'working']]]);
    assert.equal(reason.at, at);
    says(reason.text, /the-one/);
    assert.deepEqual(lastSeen, { state: 'Available', at });
  });
});

part('on, and work or none', { concurrency: 8 }, () => {
  test('story: an agent works for 3 minutes, then nobody for 30, by the usual settings; then Orca stays open for 12 hours', async (t) => {
    const own = await make(t, { settings: { stopAfterMinutes: 30 }, agents: [agent('working')] });
    const told = [await own.round(), ...await own.minutes(2)];
    own.hasAgents(agent('done', { since: '2026-12-22T17:02:30Z' }));
    const before = own.world.calls().length;
    // The last sign of work is the round that sees the agent done.
    told.push(...await own.minutes(1), ...await own.minutes(9, 3), ...await own.minutes(2));
    assert.deepEqual(told, [...times(3, 'agents-work'), ...times(12, 'not-yet')]);
    assert.equal(own.world.calls().length - before, 12, 'one question to GitHub for each round');
    assert.deepEqual([own.world.looks(), own.sent()], [[], { stops: 0, starts: 0 }]);
    assert.equal((await own.record()).power, 'on');

    assert.deepEqual(await own.minutes(1), ['stopped']);
    assert.deepEqual([own.world.looks(), own.sent()], [[`${HOST} bash -ls`], { stops: 1, starts: 0 }]);
    const { by, code } = own.world.stops()[0].seen.order;
    assert.deepEqual([by, code], ['plugin', 'no-work']);
    const { reason, stoppedAt } = await stands(own, 'off', 'no-work');
    says(reason.text, /30 minutes/);
    assert.ok(own.world.now() - Date.parse(stoppedAt) < MINUTE);
    assert.equal(own.world.connections().length, 0, 'nothing is new for the keeper');

    assert.deepEqual(await own.minutes(3, 240), times(3, 'off'));
    assert.deepEqual([own.world.looks().length, own.sent()], [1, { stops: 1, starts: 0 }]);
    await stands(own, 'off', 'no-work');
  });

  test('only an agent that waits: it stops after the set time, minute by minute, and the reason names the agent', async (t) => {
    const own = await make(t, { agents: [agent('waiting', { name: 'which-port' })] });
    assert.deepEqual([await own.round(), ...await own.minutes(5)], [...times(5, 'not-yet'), 'stopped']);
    says((await stands(own, 'off', 'no-work')).reason.text, /which-port/);
  });

  test('the look shows a key typed 2 minutes ago: it looks again when the set time from then is over', async (t) => {
    const own = await make(t, { look: lookWith({ keyAgo: 2 * MINUTE }) });
    await own.due();
    assert.equal(await own.round(), 'used');
    own.looksSee(NO_WORK);
    assert.deepEqual(await own.minutes(3), ['not-yet', 'not-yet', 'stopped']);
    assert.equal(own.world.looks().length, 2);
    await stands(own, 'off', 'no-work');
  });

  test('a look that fails stops nothing, and comes again only 5 minutes later', async (t) => {
    const blind = lookWith({ agents: null, notSeen: [{ what: 'agents', where: null, reason: 'orca-gave-no-answer' }] });
    await Promise.all([null, {}, blind].map(async (look) => {
      const own = await make(t, { look });
      await own.due();
      assert.deepEqual([await own.round(), ...await own.minutes(4)], times(5, 'check-failed'), inspect(look));
      assert.deepEqual([own.world.looks().length, own.sent()], [1, { stops: 0, starts: 0 }]);
      says((await stands(own, 'on', 'check-failed')).reason.text, /\bcosts? money\b/);
      own.looksSee(NO_WORK);
      assert.deepEqual(await own.minutes(1), ['stopped']);
      assert.equal(own.world.looks().length, 2);
      await stands(own, 'off', 'no-work');
    }));
  });

  test('an agent at work that only the look sees, or that begins while the look runs: no stop', async (t) => {
    const there = await make(t, { look: lookWith({ agents: [agentThere('working')] }) });
    await there.due();
    assert.equal(await there.round(), 'agents-work');
    says((await stands(there, 'on', 'agents-work')).reason.text, /seen-there/);

    const begins = await make(t);
    await begins.due();
    assert.equal(await begins.during('look', () => begins.hasAgents(agent('working', { name: 'began-now' }))), 'agents-work');
    says((await stands(begins, 'on', 'agents-work')).reason.text, /began-now/);
    assert.deepEqual([there.sent().stops, begins.sent().stops], [0, 0]);
  });

  test('Orca does not know the host, or gives no answer: no stop and no look, however long', async (t) => {
    const unknown = await make(t, { isConnected: false });
    assert.deepEqual([await unknown.round(), ...await unknown.minutes(4, 4)], times(5, 'agents-silent'));

    const own = await make(t);
    assert.deepEqual([await own.round(), ...await own.minutes(3)], times(4, 'not-yet'));
    own.world.change(({ orca }) => { orca.fails = 'host list'; });
    assert.deepEqual(await own.minutes(3, 3), times(3, 'agents-silent'));
    says((await stands(own, 'on', 'agents-silent')).reason.text, /\bcosts? money\b/);
    // What happened in these 9 minutes is not known: the set time begins anew.
    own.world.change(({ orca }) => { orca.fails = null; });
    assert.deepEqual(await own.minutes(6), [...times(5, 'not-yet'), 'stopped']);
    // One after the 9 minutes, in which nobody told the agents, and one before the stop.
    assert.deepEqual([unknown.world.looks().length, own.world.looks().length], [0, 2]);
    assert.equal(unknown.sent().stops, 0);
  });

  test('what keeps it on holds in a round too: never, a time that was set, a stop that would delete', async (t) => {
    await Promise.all([
      ['never', { settings: { stopAfterMinutes: 'never' } }],
      ['stay-on-until', { settings: { stayOnUntil: '2026-12-22T19:00:00Z' }, record: { keeper: { at: '2026-12-22T16:59:00.000Z', content: '{"programsCount":false,"stayOnUntil":"2026-12-22T19:00:00Z"}\n' } } }],
      ['stop-would-delete', {}],
    ].map(async ([code, options]) => {
      const own = await make(t, options);
      if (code === 'stop-would-delete') own.world.setCodespace(own.name, { retention_period_minutes: 0 });
      assert.deepEqual([await own.round(), ...await own.minutes(3, 4)], times(4, code));
      assert.deepEqual([own.world.looks().length, own.world.connections().length, own.sent().stops], [0, 0, 0]);
      await stands(own, 'on', code);
    }));
  });

  test('the file for the keeper is written when it is behind, and again until it is there', async (t) => {
    const content = '{"programsCount":true}\n';
    const own = await make(t, { settings: { programsCount: true } });
    own.world.trouble({ on: '^ssh$', kind: 'network' });
    assert.equal(await own.round(), 'not-yet');
    says((await stands(own, 'on')).keeper.problem);
    assert.deepEqual(await own.minutes(1), ['not-yet']);
    assert.equal(own.world.connections().length, 2);
    own.world.trouble();
    assert.deepEqual(await own.minutes(2), ['not-yet', 'not-yet']);
    const { keeper } = await stands(own, 'on');
    assert.deepEqual([keeper.content, keeper.problem, own.fileThere()], [content, undefined, content]);
    assert.equal(own.world.connections().length, 3, 'once it is there, nothing connects');
  });
});

part('on, and GitHub says something else', { concurrency: 8 }, () => {
  test('stopped elsewhere while an agent works: "off" at the next round, with who was at work and when, and it stays off', async (t) => {
    await Promise.all(['Shutdown', 'Archived'].map(async (state) => {
      const own = await make(t, { agents: [agent('working', { name: 'was-busy' }), agent('done', { name: 'was-done' })] });
      assert.deepEqual([await own.round(), ...await own.minutes(2)], times(3, 'agents-work'));
      own.stopElsewhere();
      own.world.setCodespace(own.name, { state });
      assert.deepEqual(await own.minutes(1), ['stopped-elsewhere']);
      const { reason, stoppedAt } = await stands(own, 'off', 'stopped-elsewhere', state);
      says(reason.text, /was-busy/, /17:02/);
      assert.doesNotMatch(reason.text, /was-done/);
      assert.equal(stoppedAt, iso(own.world.now()));
      assert.deepEqual(await own.minutes(3, 200), times(3, 'off'));
      assert.deepEqual([own.sent(), own.world.looks(), own.world.connections()], [{ stops: 0, starts: 0 }, [], []]);
      await stands(own, 'off', 'stopped-elsewhere', state);
    }));
  });

  test('story: GitHub stops it at the 12 hours while the computer sleeps: it stays off, and the last sight of the agent is told', async (t) => {
    const own = await make(t, { agents: [agent('working', { name: 'was-busy' })] });
    assert.deepEqual([await own.round(), ...await own.minutes(1)], times(2, 'agents-work'));
    own.world.pass(9 * HOUR);
    own.stopElsewhere();
    own.world.pass(5 * HOUR);
    own.newWorker();
    assert.equal(await own.round(), 'stopped-elsewhere');
    says((await stands(own, 'off', 'stopped-elsewhere')).reason.text, /was-busy/, /2026-12-22 17:01 UTC/);
    assert.deepEqual(await own.minutes(3), times(3, 'off'));
    assert.deepEqual(own.sent(), { stops: 0, starts: 0 });
  });

  test('not there any more: "off", and the error "gone" once', async (t) => {
    await Promise.all(['404', 'Deleted', 'Moved', 'Failed'].map(async (how) => {
      const own = await make(t);
      assert.equal(await own.round(), 'not-yet');
      if (how === '404') own.world.setCodespace(own.name, { _looksLeft: 0 });
      else own.world.setCodespace(own.name, { state: how });
      assert.deepEqual(await own.minutes(1), ['error gone'], how);
      assert.deepEqual(await own.minutes(2), ['off', 'off'], how);
      await stands(own, 'off', 'gone', how === '404' ? 'not there' : how);
      assert.deepEqual(own.sent(), { stops: 0, starts: 0 });
    }));
  });

  test('not in the list, but there: it stays "on"', async (t) => {
    const own = await make(t);
    own.world.setCodespace(own.name, { _hiddenFor: 1 });
    assert.deepEqual([await own.round(), ...await own.minutes(1)], ['not-yet', 'not-yet']);
    assert.deepEqual(own.world.calls().slice(0, 2).map((call) => call.path), ['user/codespaces', `user/codespaces/${own.name}`]);
    await stands(own, 'on');
  });

  test('another account is signed in, or nobody says which: "not found" says nothing, and it stays "on"', async (t) => {
    const planId = 'a1b2c3d4e5f60718';
    const own = await make(t, { record: { planId } });
    const plans = path.join(own.world.recordsDir, 'plans');
    fs.mkdirSync(plans, { recursive: true });
    fs.writeFileSync(path.join(plans, `${planId}.json`), JSON.stringify({ id: planId, status: 'made', account: 'octo-person' }));
    const signIn = (login) => own.world.change((state) => { state.account = { ...state.account, login }; });

    signIn('octo-other');
    assert.deepEqual([await own.round(), ...await own.minutes(1)], ['github-silent', 'github-silent']);
    own.world.trouble({ on: '^GET user$', ...SILENT });
    assert.deepEqual(await own.minutes(1), ['github-silent']);
    await stands(own, 'on', 'github-silent');
    own.world.trouble();
    signIn('octo-person');
    assert.deepEqual(await own.minutes(1), ['not-yet']);
    own.world.setCodespace(own.name, { _looksLeft: 0 });
    assert.deepEqual(await own.minutes(1), ['error gone']);
    assert.deepEqual(own.sent(), { stops: 0, starts: 0 });
  });

  // Issue 57, after the review of pull request 62: a list of another account lacks one that is off. What the
  // round notes of that may not stand for a look at the Codespace.
  const signInAs = (own, login) => own.world.change((state) => { state.account = { ...state.account, login }; });

  test('off, started elsewhere during a long gap, and missing from the list of another account: the next round under the right one knows no start time, and the gap is not watched', async (t) => {
    const own = await makeStopped(t, 0);
    assert.deepEqual(await own.minutes(1), ['off']);
    const { lastSeen, use } = await own.record();
    assert.equal(lastSeen?.state, 'Shutdown', 'the last real sight of it');
    const seenAt = Date.parse(lastSeen.at);
    const unseenBefore = use?.unseenMs ?? 0;

    own.world.pass(HOUR); // the computer sleeps
    own.startElsewhere();
    own.world.pass(HOUR);
    signInAs(own, 'octo-other');
    await own.round();
    const otherRound = own.world.now();
    own.world.pass(MINUTE);
    signInAs(own, 'octo-person');
    assert.equal(await own.round(), 'started-elsewhere');

    const record = await stands(own, 'on', 'started-elsewhere');
    assert.notEqual(record.on?.certainty, 'seen', `no start time was seen: ${inspect(record.on)}`);
    assert.notEqual(record.on?.since, iso(otherRound), 'the round under the other account is no start time');
    assert.equal((record.use?.unseenMs ?? 0) - unseenBefore, own.world.now() - seenAt, 'from the last sight of it on, nobody watched');
  });

  test('off, and missing from the list of another account: the first round that has it in the list again notes what GitHub says', async (t) => {
    const own = await makeStopped(t, 0);
    assert.deepEqual(await own.minutes(1), ['off']);
    signInAs(own, 'octo-other');
    await own.minutes(1);
    const between = (await own.record()).lastSeen;
    signInAs(own, 'octo-person');
    assert.deepEqual(await own.minutes(1), ['off']);

    const { lastSeen } = await own.record();
    assert.equal(lastSeen?.state, 'Shutdown', `what GitHub says now, not ${inspect(between)}`);
    if (between?.state !== 'Shutdown') assert.equal(lastSeen.at, iso(own.world.now()), 'noted at this round');
    await stands(own, 'off');
  });

  test('neither on nor off: the word stays, and what comes next is seen', async (t) => {
    const own = await make(t);
    for (const state of ['Starting', 'Unavailable', 'ShuttingDown']) {
      own.world.setCodespace(own.name, { state });
      assert.deepEqual(await own.minutes(1), ['not-ready']);
      says((await stands(own, 'on', 'not-ready', state)).reason.text, new RegExp(state));
    }
    own.stopElsewhere();
    assert.deepEqual(await own.minutes(1), ['stopped-elsewhere']);
    assert.deepEqual([own.sent(), own.world.looks()], [{ stops: 0, starts: 0 }, []]);
  });

  test('GitHub is silent for 10 minutes: nothing is stopped, the word stays, and the set time begins anew', async (t) => {
    await Promise.all([SILENT, { kind: 'network' }, { kind: 'answer', stdout: '<html>' }, { kind: 'signed-out' }].map(async (trouble) => {
      const own = await make(t);
      assert.deepEqual([await own.round(), ...await own.minutes(3)], times(4, 'not-yet'));
      own.world.trouble(trouble);
      const before = own.world.calls().length;
      assert.deepEqual(await own.minutes(4, 2), times(4, 'github-silent'), inspect(trouble));
      assert.deepEqual(own.world.calls().slice(before).map((call) => call.path), times(4, 'user/codespaces'));
      says((await stands(own, 'on', 'github-silent')).reason.text, /\bcosts? money\b/, ...(trouble === SILENT ? [/Made up trouble/] : []));
      own.world.trouble();
      assert.deepEqual(await own.minutes(6), [...times(5, 'not-yet'), 'stopped']);
      assert.deepEqual([own.world.looks().length, own.sent().stops], [2, 1], 'one look after the silence, and one before the stop');
    }));
  });

  test('GitHub is silent, and it stops meanwhile: "off" as soon as GitHub says so', async (t) => {
    const own = await make(t, { agents: [agent('working')] });
    assert.equal(await own.round(), 'agents-work');
    own.world.trouble(SILENT);
    own.stopElsewhere();
    assert.deepEqual(await own.minutes(2), times(2, 'github-silent'));
    assert.equal((await own.record()).power, 'on');
    own.world.trouble();
    assert.deepEqual(await own.minutes(2), ['stopped-elsewhere', 'off']);
    says((await stands(own, 'off', 'stopped-elsewhere')).reason.text, /the-one/, /2026-12-22 17:00 UTC/);
  });
});

part('something happens in the middle of a round', { concurrency: 8 }, () => {
  test('somebody asks for a stop while the round looks: that one counts, and one stop goes out', async (t) => {
    const own = await make(t);
    await own.due();
    let stop;
    const status = await own.during('look', async () => {
      stop = own.world.core().stop(own.name);
      stop.catch(() => {}); // looked at below
      await until(async () => (await own.record()).power !== 'on', 'the stop to be in the record');
    });
    assert.equal(status, 'asked-meanwhile');
    assert.equal((await stop).status, 'stopped');
    assert.equal(own.sent().stops, 1);
    assert.equal(own.world.stops()[0].seen.order.by, 'person');
    await stands(own, 'off', 'asked');
    assert.deepEqual(await own.minutes(1), ['off']);
  });

  test('somebody stops it and starts it again while the round looks: what the round saw is old, and it stays on', async (t) => {
    const own = await make(t);
    await own.due();
    // The locks that a round could hold: of the record, and of the orders, which is taken once so that it is there.
    const { recordsDir } = own.world;
    await openStore(path.join(recordsDir, 'orders'), () => false).hold(String(own.id), 0, () => {});
    /** From now on: whether this process asked for one of them while somebody else had it. */
    const waitsForALock = () => {
      const refusals = [`${own.id}.lock`, path.join('orders', `${own.id}.lock`)].map((file) => lockRefused(t, path.join(recordsDir, file)));
      return () => refusals.some((refused) => refused());
    };
    let start;
    const status = await own.during('look', async () => {
      // Each to its end, unless it waits for the round.
      const ended = (call, waits) => {
        const done = settledOf(call);
        return until(() => done() || waits(), 'it to end, or to wait for a lock');
      };
      const stopWaits = waitsForALock();
      const stop = own.world.core().stop(own.name);
      await ended(stop, stopWaits);
      await until(async () => stopWaits() || (await own.record()).power !== 'on', 'the stop to be in the record');
      const startWaits = waitsForALock();
      start = own.world.core().start(own.name);
      await ended(start, startWaits);
    });
    assert.equal(status, 'asked-meanwhile');
    assert.equal((await start).status, 'on');
    await stands(own, 'on', 'started');
    assert.ok(own.world.stops().every(({ seen }) => seen.order.by === 'person'));
    assert.deepEqual(await own.minutes(6), [...times(5, 'not-yet'), 'stopped'], 'the set time counts from the start');
  });

  test('a start for one that is on: nothing goes out, and a stop that was due comes only when the set time from then is over', async (t) => {
    await Promise.all([false, true].map(async (duringTheLook) => {
      const own = await make(t);
      await own.due();
      let answer;
      const start = async () => { answer = await own.world.core().start(own.name); };
      if (duringTheLook) assert.equal(await own.during('look', start), 'asked-meanwhile');
      else await start();
      assert.deepEqual([answer?.status, answer?.name, answer?.codespace?.state], ['on', own.name, 'Available']);
      assert.deepEqual([own.sent(), own.world.connections()], [{ stops: 0, starts: 0 }, []]);
      await stands(own, 'on');

      assert.deepEqual([await own.round(), ...await own.minutes(5)], [...times(5, 'not-yet'), 'stopped'], `during the look: ${duringTheLook}`);
      await stands(own, 'off', 'no-work');
    }));
  });

  test('a setting changes while the round looks: never, or a longer time, holds at once', async (t) => {
    await Promise.all([['never', 'never'], [60, 'not-yet']].map(async ([stopAfterMinutes, code]) => {
      const own = await make(t);
      await own.due();
      const status = await own.during('look', () => own.world.core().settings.change(own.name, { stopAfterMinutes }));
      assert.equal(status, code);
      assert.equal(own.sent().stops, 0);
      assert.equal((await stands(own, 'on', code)).settings.stopAfterMinutes, stopAfterMinutes, 'the round does not write over it');
    }));
  });

  test('it goes off by itself while the round asks Orca: nothing connects, and the next round says "off"', async (t) => {
    const own = await make(t);
    await own.due();
    const status = await own.during('orca worktree ps', () => own.stopElsewhere());
    if (status !== 'stopped-elsewhere') assert.deepEqual(await own.minutes(1), ['stopped-elsewhere']);
    assert.deepEqual([own.world.looks(), own.sent()], [[], { stops: 0, starts: 0 }]);
    await stands(own, 'off', 'stopped-elsewhere');
  });

  test('GitHub falls silent right before the stop goes out: the word is "stopping" and says that it costs money, and a later round ends it', async (t) => {
    const own = await make(t);
    await own.due();
    const status = await own.during('look', () => own.world.trouble({ ...SILENT, until: own.world.now() + 5 * MINUTE }));
    assert.equal(status, 'error stop-not-confirmed');
    const { power, order, reason } = await own.record();
    assert.deepEqual([power, order?.want, reason.code, own.onGitHub().state], ['stopping', 'stop', 'stop-not-confirmed', 'Available']);
    says(reason.text, /\bcosts? money\b/);
    own.newWorker();
    assert.deepEqual(await own.minutes(2), ['stopped', 'off']);
    await stands(own, 'off', 'no-work');
  });
});

part('the computer sleeps', { concurrency: 8 }, () => {
  test('between two rounds: no old look counts, and it stops only when the set time was watched anew', async (t) => {
    const own = await make(t);
    assert.deepEqual([await own.round(), ...await own.minutes(4)], times(5, 'not-yet'));
    own.world.pass(8 * HOUR);
    assert.deepEqual([await own.round(), ...await own.minutes(4)], times(5, 'not-yet'));
    assert.deepEqual([own.world.looks(), own.sent().stops], [[`${HOST} bash -ls`], 0], 'the one look after the sleep');
    assert.deepEqual(await own.minutes(1), ['stopped']);
    assert.equal(own.world.looks().length, 2);
  });

  for (const [point, where] of [['call', 'after the list of GitHub'], ['orca worktree ps', 'while Orca is asked'], ['look', 'during the look on the Codespace']]) {
    test(`in the middle of a round, ${where}: what was seen before is old, so no stop`, async (t) => {
      const own = await make(t);
      await own.due();
      const status = await own.during(point, () => own.world.pass(8 * HOUR));
      assert.notEqual(status, 'stopped');
      assert.equal(own.sent().stops, 0);
      await stands(own, 'on');
      const looks = own.world.looks().length;
      assert.deepEqual(await own.minutes(4), times(4, 'not-yet'));
      assert.equal(own.world.looks().length, looks);
      const rest = await own.minutes(2);
      assert.equal(rest.at(-1) === 'stopped' || rest.at(-1) === 'off', true, rest.join());
      await stands(own, 'off', 'no-work');
    });
  }

  test('in the middle of a round that finds it on right after a stop: hours later that is a start by somebody', async (t) => {
    const own = await makeStopped(t, 60 * SECOND);
    own.startElsewhere();
    await own.during('call', () => own.world.pass(8 * HOUR));
    if ((await own.record()).power !== 'on') await own.minutes(1);
    await stands(own, 'on', 'started-elsewhere');
    assert.equal(own.sent().stops, 1);
  });
});

part('off, without an order', { concurrency: 8 }, () => {
  test('off, not there, shutting down, or no answer: nothing is done and nothing is lost', async (t) => {
    const own = await makeStopped(t, 10 * MINUTE);
    const before = await stands(own, 'off', 'asked');
    const looks = own.world.looks().length;
    assert.equal(await own.round(), 'off');
    own.world.trouble(SILENT);
    assert.deepEqual(await own.minutes(1), ['off']);
    own.world.trouble();
    own.world.setCodespace(own.name, { state: 'ShuttingDown' });
    await own.minutes(1);
    own.world.setCodespace(own.name, { _looksLeft: 0 });
    assert.deepEqual(await own.minutes(1), ['off']);
    const { power, reason, stoppedAt, order } = await own.record();
    assert.deepEqual([power, reason, stoppedAt, order], ['off', before.reason, before.stoppedAt, undefined]);
    assert.deepEqual([own.sent(), own.world.looks().length, own.world.connections()], [{ stops: 1, starts: 0 }, looks, []]);
  });

  test('on again within 2 minutes after the stop: it is stopped once more, whoever asked for the first one', async (t) => {
    await Promise.all([[30 * SECOND, false], [110 * SECOND, false], [30 * SECOND, true]].map(async ([after, byPerson]) => {
      const own = await make(t);
      if (byPerson) await own.stopped();
      else {
        await own.due();
        assert.equal(await own.round(), 'stopped');
      }
      own.world.pass(after);
      own.startElsewhere();
      assert.equal(await own.round(), 'stopped');
      await stands(own, 'off', 'held-off');
      const { order } = own.world.stops().at(-1).seen;
      assert.deepEqual([order.by, order.code], ['plugin', 'held-off']);
      assert.deepEqual(await own.minutes(3), times(3, 'off'));
      assert.deepEqual(own.sent(), { stops: 2, starts: 0 });
    }));
  });

  test('on again after that one stop more: somebody wants it on, and it stays on', async (t) => {
    const own = await makeStopped(t, 30 * SECOND);
    own.startElsewhere();
    assert.equal(await own.round(), 'stopped');
    own.world.pass(30 * SECOND);
    own.startElsewhere();
    assert.equal(await own.round(), 'started-elsewhere');
    await stands(own, 'on', 'started-elsewhere');
    assert.deepEqual(await own.minutes(2), times(2, 'not-yet'));
    assert.deepEqual(own.sent(), { stops: 2, starts: 0 });
  });

  test('after a start that somebody asked for, the next stop has its own 2 minutes', async (t) => {
    const own = await makeStopped(t, 30 * SECOND);
    own.startElsewhere();
    assert.equal(await own.round(), 'stopped');
    own.world.pass(10 * MINUTE);
    assert.equal((await own.world.core().start(own.name)).status, 'on');
    own.world.pass(MINUTE);
    await own.stopped();
    own.world.pass(30 * SECOND);
    own.startElsewhere();
    assert.equal(await own.round(), 'stopped');
    await stands(own, 'off', 'held-off');
    assert.equal(own.sent().stops, 4);
  });

  test('on again within the 2 minutes when a stop would delete it: no stop is asked for, and it is one that was started elsewhere', async (t) => {
    await Promise.all([null, 0].flatMap((kept) => [[kept, 'Available'], [kept, 'Starting']]).map(async ([kept, state]) => {
      const what = `${kept} minutes, ${state}`;
      const own = await makeStopped(t, 20 * SECOND);
      const before = own.world.everyCall().length;
      own.startElsewhere();
      own.world.setCodespace(own.name, { retention_period_minutes: kept, state });
      if (state === 'Starting') {
        assert.equal(await own.round(), 'on-not-connected', what);
        await stands(own, 'off', 'on-not-connected', 'Starting');
        own.world.pass(30 * SECOND);
        own.world.setCodespace(own.name, { state: 'Available' });
      }
      await isWithinTheTwoMinutes(own);
      assert.equal(await own.round(), 'started-elsewhere', what);
      await stands(own, 'on', 'started-elsewhere');
      assert.equal(own.fileThere(), DEFAULTS_FOR_KEEPER, 'the keeper hears of it');
      assert.deepEqual(own.world.everyCall().slice(before).filter(({ seen }) => seen?.order), [], 'no order was in the record');
      assert.equal(own.sent().stops, 1);
    }));
  });

  test('on again within the 2 minutes, and GitHub says Unknown or Unavailable: no order, and it is stopped once more when it is Available', async (t) => {
    await Promise.all(['Unknown', 'Unavailable'].map(async (state) => {
      const own = await makeStopped(t, 20 * SECOND);
      const before = own.world.everyCall().length;
      own.startElsewhere();
      own.world.setCodespace(own.name, { state });
      assert.doesNotMatch(await own.round(), /^error|^stopped/);
      const { power, order } = await own.record();
      assert.deepEqual([power, order, own.sent().stops, own.onGitHub().state], ['off', undefined, 1, state]);
      assert.deepEqual(own.world.everyCall().slice(before).filter(({ seen }) => seen?.order), [], 'no order was in the record');

      own.world.pass(30 * SECOND);
      own.world.setCodespace(own.name, { state: 'Available' });
      await isWithinTheTwoMinutes(own);
      assert.equal(await own.round(), 'stopped', state);
      await stands(own, 'off', 'held-off');
      assert.equal(own.sent().stops, 2);
    }));
  });

  test('stopped once more, and then on by whatever way: the next stop has its own 2 minutes', async (t) => {
    await Promise.all([
      ['started elsewhere', async (own) => {
        own.startElsewhere();
        assert.equal(await own.round(), 'started-elsewhere');
      }],
      ['started by a person', (own) => own.world.core().start(own.name)],
      ['a stop that would delete it', async (own) => {
        own.startElsewhere();
        await left(own, 'stop');
        const { retention_period_minutes: kept } = own.onGitHub();
        own.world.setCodespace(own.name, { retention_period_minutes: 0 });
        assert.equal(await own.round(), 'error stop-would-delete');
        own.world.setCodespace(own.name, { retention_period_minutes: kept });
      }],
    ].map(async ([way, getsOn]) => {
      const own = await makeStopped(t, 30 * SECOND);
      own.startElsewhere();
      assert.equal(await own.round(), 'stopped');
      own.world.pass(30 * SECOND);
      await getsOn(own);
      await stands(own, 'on');
      const { stops } = own.sent();

      await own.stopped();
      own.world.pass(30 * SECOND);
      own.startElsewhere();
      assert.equal(await own.round(), 'stopped', way);
      await stands(own, 'off', 'held-off');
      assert.equal(own.sent().stops, stops + 2);
    }));
  });

  test('a start that was asked for ends the 2 minutes, also when GitHub refuses it: who starts it there then keeps it', async (t) => {
    const refused = (trouble) => (own) => {
      own.world.trouble({ on: '/start$', ...trouble });
      return () => own.startElsewhere();
    };
    await Promise.all([
      ['the sign-in is lost', 'signed-out', refused({ kind: 'signed-out' })],
      ['403', 'start-refused', refused({ kind: 'http', status: 403, message: 'Made up: no' })],
      ['a 502, then a 403, and the first one took effect late', 'start-refused', (own) => {
        own.world.change((state) => {
          state.nextPowerOrders = [{ status: 502, course: [[74, 'Starting'], [78, 'Available']] }, { status: 403, works: false }];
        });
        return () => own.world.pass(20 * SECOND);
      }],
    ].map(async ([name, code, prepare]) => {
      const own = await makeStopped(t, 10 * SECOND);
      const { stoppedAt } = await own.record();
      const getsOn = prepare(own);
      await failsWith(own.world.core().start(own.name), code);
      own.world.trouble();
      assert.equal((await stands(own, 'off', code === 'signed-out' ? undefined : code)).stoppedAt, stoppedAt, `${name}: it was off since then`);
      getsOn();
      await isWithinTheTwoMinutes(own);
      assert.equal(await own.round(), 'started-elsewhere', name);
      await stands(own, 'on', 'started-elsewhere');
      assert.equal(own.sent().stops, 1, name);
    }));
  });

  test('a refused start, on after all, and then a stop that somebody asked for: that stop has its own 2 minutes', async (t) => {
    await Promise.all([false, true].map(async (aRoundSawIt) => {
      const own = await makeStopped(t, 20 * SECOND);
      own.world.trouble({ on: '/start$', kind: 'http', status: 403, message: 'Made up: no' });
      await failsWith(own.world.core().start(own.name), 'start-refused');
      own.world.trouble();
      own.startElsewhere();
      if (aRoundSawIt) assert.equal(await own.round(), 'started-elsewhere');
      assert.equal((await own.stopped()).status, 'stopped');
      own.world.pass(30 * SECOND);
      own.startElsewhere();
      assert.equal(await own.round(), 'stopped', `a round before the stop: ${aRoundSawIt}`);
      await stands(own, 'off', 'held-off');
      assert.equal(own.sent().stops, 3);
    }));
  });

  test('somebody asks for a start while the round asks GitHub about one that is on again within the 2 minutes: the start wins', async (t) => {
    const own = await makeStopped(t, 30 * SECOND);
    own.startElsewhere();
    let start;
    // The second call: GitHub's list was the first one.
    await own.during('call', async () => {
      start = own.world.core().start(own.name);
      start.catch(() => {}); // looked at below
      await until(async () => (await own.record()).order?.want === 'start', 'the start to be in the record');
    }, 2);
    assert.equal((await start).status, 'on');
    await stands(own, 'on', 'started');
    assert.equal(own.sent().stops, 1);
    assert.deepEqual(await own.minutes(1), ['not-yet']);
  });

  test('story: started on the page of GitHub: it is left on, the keeper hears of it, and the set time counts from then', async (t) => {
    const own = await makeStopped(t, 121 * SECOND);
    own.startElsewhere();
    assert.equal(await own.round(), 'started-elsewhere');
    const { keeper } = await stands(own, 'on', 'started-elsewhere');
    assert.deepEqual([keeper.content, keeper.problem, own.fileThere()], [DEFAULTS_FOR_KEEPER, undefined, DEFAULTS_FOR_KEEPER]);
    const [first, ...told] = await own.minutes(6);
    assert.equal(first, 'not-yet');
    const end = told.indexOf('stopped');
    assert.ok(end === 3 || end === 4, `5 minutes from the round that saw it, or from the next: ${told.join()}`);
    assert.deepEqual(told.slice(0, end), times(end, 'not-yet'));
    await stands(own, 'off', 'no-work');
    assert.deepEqual([own.sent(), own.world.connections().length], [{ stops: 2, starts: 0 }, 1]);
  });

  test('on, whatever the record says of before: no time of a stop, or a start of ours that came too late', async (t) => {
    const old = { at: '2026-12-22T08:00:00.000Z', code: 'start-not-finished', text: 'It was not finished in time.' };
    await Promise.all([{}, { reason: old, sent: { want: 'start', at: old.at }, stoppedAt: '2026-12-22T07:00:00.000Z' }].map(async (record) => {
      const own = await make(t, { power: 'off', record });
      assert.equal(await own.round(), 'started-elsewhere');
      await stands(own, 'on', 'started-elsewhere');
      assert.deepEqual(own.sent(), { stops: 0, starts: 0 });
    }));
  });

  test('started elsewhere, and the keeper cannot be told: the word is "on" all the same, and it is told later', async (t) => {
    const own = await makeStopped(t, 10 * MINUTE);
    own.startElsewhere();
    own.world.trouble({ on: '^ssh$', kind: 'network' });
    assert.equal(await own.round(), 'started-elsewhere');
    says((await stands(own, 'on', 'started-elsewhere')).keeper.problem);
    own.world.trouble();
    assert.deepEqual(await own.minutes(1), ['not-yet']);
    const { keeper } = await stands(own, 'on');
    assert.deepEqual([keeper.problem, own.fileThere()], [undefined, DEFAULTS_FOR_KEEPER]);
  });

  test('on, but not Available: the word stays "off", and the record says that it may cost money and is not connected', async (t) => {
    const own = await makeStopped(t, 10 * MINUTE);
    for (const state of ['Starting', 'Unavailable']) {
      own.world.setCodespace(own.name, { state });
      await own.minutes(1);
      says((await stands(own, 'off', 'on-not-connected', state)).reason.text, /\bcosts? money\b/, /not connected/i);
    }
    own.startElsewhere();
    assert.deepEqual(await own.minutes(1), ['started-elsewhere']);
    await stands(own, 'on', 'started-elsewhere');
    assert.deepEqual(own.sent(), { stops: 1, starts: 0 });
  });

  test('off for a while, and then started elsewhere: it is known since when it is on', async (t) => {
    await Promise.all([6, 9, 12].map(async (count) => {
      const own = await makeStopped(t, 0);
      assert.deepEqual(await own.minutes(count), times(count, 'off'));
      const changed = own.world.now();
      own.startElsewhere();
      assert.deepEqual(await own.minutes(1), ['started-elsewhere']);
      isKnownSince(await own.record(), changed);
    }));
  });

  test('started elsewhere 3 minutes after a stop: it is on since then, and not since the start before the stop', async (t) => {
    await Promise.all(['no work', 'asked for'].map(async (why) => {
      const own = await make(t, { state: 'Shutdown', power: 'off' });
      await own.world.core().start(own.name);
      const before = (await own.record()).on;
      assert.equal(before?.certainty, 'seen', 'it is known since when it was on the first time');
      if (why === 'no work') assert.deepEqual([await own.round(), ...await own.minutes(5)], [...times(5, 'not-yet'), 'stopped']);
      else await own.stopped();
      const { stoppedAt } = await own.record();

      assert.deepEqual(await own.minutes(2), ['off', 'off']);
      own.world.pass(30 * SECOND);
      const changed = own.world.now();
      own.startElsewhere();
      assert.deepEqual(await own.minutes(1), ['started-elsewhere']);
      const record = await own.record();
      assert.ok(Date.parse(record.on?.since) >= Date.parse(stoppedAt), `${why}: stopped at ${stoppedAt}, and on: ${inspect(record.on)}`);
      isKnownSince(record, changed);
    }));
  });

  test('off for a while, and then starting for more than 5 minutes: it is known since when it is on', async (t) => {
    const own = await makeStopped(t, 0);
    assert.deepEqual(await own.minutes(6), times(6, 'off'));
    const changed = own.world.now();
    own.world.setCodespace(own.name, { state: 'Starting' });
    assert.deepEqual(await own.minutes(8), times(8, 'on-not-connected'));
    await stands(own, 'off', 'on-not-connected', 'Starting');
    own.startElsewhere();
    assert.deepEqual(await own.minutes(1), ['started-elsewhere']);
    isKnownSince(await own.record(), changed);
  });

  test('somebody starts it right after the round read the record: what the start wrote stays', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    const off = await own.record();
    // What a real start leaves in the record. Then all is as before it.
    await own.world.core().start(own.name);
    const started = await stands(own, 'on', 'started');
    assert.equal(started.lastSeen.state, 'Available');
    await own.world.records.change(own.id, () => off);
    own.world.turnOff(own.name);

    // The start has the lock of the record, and the round comes to it with what it read before.
    const refused = lockRefused(t, path.join(own.world.recordsDir, `${own.id}.lock`));
    let round;
    await own.world.records.change(own.id, async () => {
      round = own.round();
      round.catch(() => {}); // looked at below
      await until(refused, 'the round to stand at the lock of the record');
      own.world.turnOn(own.name);
      return started;
    });
    assert.doesNotMatch(await round, /^error/);
    assert.deepEqual(await own.record(), started);
  });

  test('a deletion begins while the round writes the settings file of one that was started elsewhere: the word does not become "on"', async (t) => {
    const own = await makeStopped(t, 10 * MINUTE, { allows: ['POST', 'start', 'DELETE'] });
    own.startElsewhere();
    const connection = [own.world.childOptions.ssh, HOST];
    const plan = await own.world.core().planDelete(own.name, { connection });
    own.world.change((state) => { state.nextOrders = [{ works: false, network: true }]; });
    await own.during('ssh', () => failsWith(own.world.core().delete({ planId: plan.id, yes: YES, connection }), 'delete-not-confirmed'));
    const { power, order } = await own.record();
    assert.deepEqual([power, order, own.onGitHub().state], ['off', undefined, 'Available']);
    assert.equal(own.world.orders().length, 1);
    await own.minutes(1);
    assert.equal((await own.record()).power, 'off', 'and it stays so in the next round');
  });

  test('a deletion with a yes is at work: hands off, until its time is over', async (t) => {
    const own = await make(t, { allows: ['POST', 'start', 'DELETE'] });
    const connection = [own.world.childOptions.ssh, HOST];
    const start = own.world.now();
    const plan = await own.world.core().planDelete(own.name, { connection });
    own.world.change((state) => { state.nextOrders = [{ works: false, network: true }]; });
    await assert.rejects(own.world.core().delete({ planId: plan.id, yes: YES, connection }), { code: 'delete-not-confirmed' });
    assert.equal((await own.record()).power, 'off');

    // Within the plan's 24 hours the deletion may still go on, so the round keeps its hands off.
    for (const later of [MINUTE, 23 * HOUR - MINUTE]) {
      own.world.pass(later);
      await own.round();
      const { power, order } = await own.record();
      assert.deepEqual([power, order, own.sent(), own.world.connections().length], ['off', undefined, { stops: 0, starts: 0 }, 0], `${(own.world.now() - start) / HOUR} hours after the plan`);
    }

    own.world.pass(HOUR + MINUTE); // past the 24 hours
    assert.equal(await own.round(), 'started-elsewhere', 'it is on and costs money, and nobody deletes it');
    await stands(own, 'on', 'started-elsewhere');
  });
});

part('an order is there', { concurrency: 8 }, () => {
  test('a round ends a stop and a start that were cut off, also when GitHub gives no list', async (t) => {
    await Promise.all([['stop', 'Available', 'stopped', 'off'], ['start', 'Shutdown', 'on', 'on']].flatMap((one) => [[...one, false], [...one, true]]).map(async ([want, state, status, word, noList]) => {
      const own = await make(t, { state });
      await left(own, want);
      if (noList) own.world.trouble({ on: '^GET user/codespaces$', ...SILENT });
      assert.equal(await own.round(), status);
      await stands(own, word);
      assert.deepEqual(own.sent(), { stops: 0, starts: 0, [`${want}s`]: 1 });
    }));
  });

  test('the word "stopping" alone, as after a creation that was cut off, is an order to stop', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'stopping' });
    assert.equal(await own.round(), 'stopped');
    const { power, order } = await own.record();
    assert.deepEqual([power, order, own.sent()], ['off', undefined, { stops: 0, starts: 0 }]);
  });

  test('a start that GitHub refuses, or that is hours old: the error is in the answer, and no round tries it again', async (t) => {
    const refused = await make(t, { state: 'Shutdown' });
    await left(refused, 'start');
    refused.world.trouble({ on: '/start$', kind: 'http', status: 402, message: 'Made up: pay first' });
    assert.equal(await refused.round(), 'error start-refused');
    const old = await make(t, { state: 'Shutdown' });
    await left(old, 'start', 9 * HOUR);
    assert.equal(await old.round(), 'error start-not-finished');
    for (const [own, starts] of [[refused, 1], [old, 0]]) {
      own.world.trouble();
      assert.deepEqual(await own.minutes(2), ['off', 'off']);
      assert.equal(own.sent().starts, starts);
      await stands(own, 'off');
    }
  });

  test('another process is at work on it: busy, and nothing is done', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const child = await own.child('start', [own.name]);
    child.go();
    await own.world.reached('ssh', child.done());
    assert.equal(await own.round(), 'busy');
    assert.equal((await own.record()).power, 'off');
    own.world.release('ssh');
    assert.equal((await child.done()).result?.status, 'on');
    assert.deepEqual(await own.minutes(1), ['not-yet']);
    assert.equal(own.sent().starts, 1);
    await stands(own, 'on');
  });
});

// ---- Two workers, and a worker that dies

/** Where a round has something to do: how it comes to that, and how it must end. */
const SITUATIONS = {
  'no work': {
    async make(t) {
      const own = await make(t);
      await own.due();
      return own;
    },
    ends: ['off', 'no-work'],
    stops: 1,
  },
  'on again right after a stop': {
    async make(t) {
      const own = await makeStopped(t, 30 * SECOND);
      own.startElsewhere();
      return own;
    },
    ends: ['off', 'held-off'],
    stops: 2,
  },
  'started elsewhere': {
    async make(t) {
      const own = await makeStopped(t, 10 * MINUTE);
      own.startElsewhere();
      return own;
    },
    ends: ['on', 'started-elsewhere'],
    stops: 1,
  },
  'stopped elsewhere': {
    async make(t) {
      const own = await make(t, { agents: [agent('working')] });
      assert.equal(await own.round(), 'agents-work');
      own.stopElsewhere();
      return own;
    },
    ends: ['off', 'stopped-elsewhere'],
    stops: 0,
  },
};

/** It ended rightly, and the round after it changes nothing and has no error. */
async function endsAs(own, { ends: [word, code], stops }, { isLostOnTheWay = false } = {}) {
  // The slower one of two workers may have done a round of its own by then.
  await stands(own, word, word === 'on' ? [code, 'not-yet'] : code);
  if (word === 'on') assert.equal(own.fileThere(), DEFAULTS_FOR_KEEPER);
  const sent = own.sent();
  assert.equal(sent.starts, 0);
  assert.ok(sent.stops === stops || (isLostOnTheWay && sent.stops === stops + 1), `${sent.stops} stops, and not ${stops}`);
  own.newWorker();
  assert.deepEqual(await own.minutes(1), [word === 'on' ? 'not-yet' : 'off']);
  await stands(own, word);
  assert.deepEqual(own.sent(), sent);
}

part('two workers at the same time', { concurrency: 6 }, () => {
  for (const [name, situation] of Object.entries(SITUATIONS)) {
    test(`${name}: both do a round at the same moment, and it is done once`, async (t) => {
      await Promise.all([1, 2].map(async () => {
        const own = await situation.make(t);
        const workers = await Promise.all([1, 2].map(() => own.child('round', [])));
        const moment = Date.now() + 100;
        for (const worker of workers) worker.go(moment);
        for (const { result, error } of await Promise.all(workers.map((worker) => worker.done()))) {
          assert.equal(error, undefined);
          assert.equal(result?.length, 1, `round() gives a list of one, got ${inspect(result)}`);
        }
        await endsAs(own, situation);
      }));
    });

    test(`${name}: one has the list of GitHub and stands still while the other does it all`, async (t) => {
      const own = await situation.make(t);
      own.world.change((state) => { state.holdCall = { number: 1, when: 'after' }; });
      const slow = await own.child('round', []);
      slow.go();
      await own.world.reached('call', slow.done());
      const other = await own.round();
      assert.doesNotMatch(other, /^error/);
      own.world.release('call');
      const { result, error } = await slow.done();
      assert.equal(error, undefined);
      assert.equal(result?.length, 1);
      await endsAs(own, situation);
    });
  }

  test('started elsewhere: while one worker writes the settings file, the other leaves it alone, and the file is written once', async (t) => {
    const own = await SITUATIONS['started elsewhere'].make(t);
    own.world.change((state) => { state.holdAt = 'ssh'; });
    const slow = await own.child('round', []);
    slow.go();
    await own.world.reached('ssh', slow.done());
    const [record, before] = [await own.record(), own.world.calls().length];
    assert.equal(await own.round(), 'busy');
    assert.deepEqual(await own.record(), record);
    assert.deepEqual(own.world.calls().slice(before).map((call) => call.path), ['user/codespaces']);
    own.world.release('ssh');
    assert.deepEqual((await slow.done()).result?.map(({ status }) => status), ['started-elsewhere']);
    assert.equal(own.world.connections().length, 1);
    await endsAs(own, SITUATIONS['started elsewhere']);
    assert.equal(own.world.connections().length, 1);
  });

  test('one stands still in its look while the other stops it: one stop, and "off" stays', async (t) => {
    const own = await SITUATIONS['no work'].make(t);
    own.world.holdLook();
    const slow = await own.child('round', []);
    slow.go();
    await own.world.reached('look', slow.done());
    await own.round();
    own.world.release('look');
    assert.equal((await slow.done()).error, undefined);
    if ((await own.record()).power === 'on') await own.round();
    await endsAs(own, SITUATIONS['no work']);
  });

  test('one saw it off and stands still while somebody starts it: the word stays "on"', async (t) => {
    const own = await make(t, { state: 'Shutdown', power: 'off' });
    own.world.change((state) => { state.holdCall = { number: 1, when: 'after' }; });
    const slow = await own.child('round', []);
    slow.go();
    await own.world.reached('call', slow.done());
    assert.equal((await own.world.core().start(own.name)).status, 'on');
    own.world.release('call');
    assert.equal((await slow.done()).error, undefined);
    await stands(own, 'on', ['started', 'not-yet']);
    assert.deepEqual(await own.minutes(1), ['not-yet']);
    assert.deepEqual(own.sent(), { stops: 0, starts: 1 });
  });
});

/**
 * A worker does a round and stands still at its call of `gh` with this number, before GitHub got it or
 * after. There it dies, or somebody asks for a stop or a start and then it goes on. Gives "past" when the
 * round had fewer calls.
 */
async function cutOff(t, situation, { number, when, then }) {
  const own = await situation.make(t);
  own.world.change((state) => { state.holdCall = { number, when }; });
  const worker = await own.child('round', []);
  worker.go();
  const stands_ = path.join(own.world.childOptions.github, 'reached-call');
  await until(() => fs.existsSync(stands_) || worker.lines.some((line) => 'done' in line), `call ${number}`);
  if (!fs.existsSync(stands_)) {
    const { result, error } = await worker.done();
    assert.equal(error, undefined);
    assert.equal(result?.length, 1, `round() gives a list of one, got ${inspect(result)}`);
    own.world.change((state) => { state.holdCall = null; });
    await endsAs(own, situation);
    return 'past';
  }

  if (then === 'dies') {
    await worker.kill();
    process.kill(own.world.calls().at(-1).pid, 'SIGKILL'); // `gh` lives longer than who started it
    own.newWorker();
    assert.doesNotMatch(await own.round(), /^error/);
    // An order that never reached GitHub stands in the list of the calls all the same.
    await endsAs(own, situation, { isLostOnTheWay: when === 'before' });
    return 'cut off';
  }

  const before = (await own.record()).order;
  const asked = own.world.core()[then](own.name);
  asked.catch(() => {}); // looked at below
  let over = false;
  asked.then(() => (over = true), () => (over = true));
  await until(async () => over || ((await own.record()).order?.id ?? null) !== (before?.id ?? null), `the ${then} to be in the record`);
  own.world.release('call');
  assert.equal((await worker.done()).error, undefined);
  assert.equal((await asked).status, then === 'stop' ? 'stopped' : 'on');
  own.newWorker();
  if (then === 'stop') {
    await stands(own, 'off');
    assert.deepEqual(await own.minutes(1), ['off']);
  } else {
    // Without an order to stop it was on all the time, and the start only begins the set time anew.
    await stands(own, 'on', before ? 'started' : undefined);
    if (!before) assert.deepEqual(own.sent(), { stops: 0, starts: 0 });
    assert.deepEqual(await own.minutes(1), ['not-yet']);
  }
  return 'cut off';
}

part('cut off at every call', { concurrency: 6 }, () => {
  for (const [name, how, least] of [
    ['no work', { when: 'before', then: 'dies' }, 4],
    ['no work', { when: 'after', then: 'dies' }, 4],
    ['on again right after a stop', { when: 'after', then: 'dies' }, 3],
    ['started elsewhere', { when: 'after', then: 'dies' }, 1],
    ['stopped elsewhere', { when: 'after', then: 'dies' }, 1],
    ['no work', { when: 'after', then: 'stop' }, 4],
    ['no work', { when: 'after', then: 'start' }, 4],
  ]) {
    test(`${name}: ${how.then === 'dies' ? `the worker dies ${how.when} each call, and the next round ends it` : `somebody asks for a ${how.then} at each call, and gets it`}`, async (t) => {
      const results = [];
      while (!results.includes('past')) {
        const numbers = [1, 2, 3].map((i) => results.length + i);
        assert.ok(numbers[0] < 20, 'the round comes to an end');
        results.push(...await Promise.all(numbers.map(async (number) => {
          try {
            return await cutOff(t, SITUATIONS[name], { number, ...how });
          } catch (error) {
            error.message = `at call ${number}: ${error.message}`;
            throw error;
          }
        })));
      }
      assert.ok(results.filter((result) => result === 'cut off').length >= least, results.join(', '));
    });
  }
});

// ---- Long stories by chance, always the same ones

/** Numbers between 0 and 1 that look like chance and are the same in every run (mulberry32). */
function chance(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32;
  };
}

part('the word against GitHub', { concurrency: 6 }, () => {
  for (const seed of [1, 2, 3, 4]) {
    test(`20 minutes in which anything happens, number ${seed}: after each round the word is what GitHub says`, async (t) => {
      const next = chance(seed);
      const own = await make(t);
      const { world, name } = own;
      let working = false;
      let quietFrom = world.now(); // no stop for lack of work may come before the set time from here
      let troubleUntil = 0;
      const story = [];
      const events = {
        nothing() {},
        works() { working = true; own.hasAgents(agent('working', { since: iso(world.now()) })); },
        ends() { working = false; own.hasAgents(agent('done', { since: iso(world.now()) })); quietFrom = world.now(); },
        stoppedElsewhere() { if (own.onGitHub().state === 'Available') own.stopElsewhere(); },
        startedElsewhere() { if (own.onGitHub().state === 'Shutdown') { own.startElsewhere(); quietFrom = world.now(); } },
        sleep() { world.pass(3 * HOUR); quietFrom = world.now(); },
        silent() { troubleUntil = world.now() + 3 * MINUTE; world.trouble({ ...SILENT, until: troubleUntil }); },
        personStops: () => world.core().stop(name, { despite: ['orca_session_id:the-one'] }).catch(() => {}),
        async personStarts() {
          const { power } = await own.record();
          await world.core().start(name).then(() => { if (power !== 'on') quietFrom = world.now(); }, () => {}); // it may be on already
        },
        newWorker: () => own.newWorker(),
      };
      const often = ['nothing', 'nothing', 'nothing', 'nothing', 'nothing', 'nothing', 'nothing', 'ends'];
      const names = [...often, ...Object.keys(events)];

      for (let i = 0; i < 20; i += 1) {
        const event = names[Math.floor(next() * names.length)];
        await events[event]();
        world.pass(MINUTE);
        const isSilent = world.now() < troubleUntil;
        const before = world.stops().length;
        const answer = await own.round();
        story.push(`${i} ${event}: ${answer}`);
        const { power, order, reason } = await own.record();
        const seen = `${power}${order ? ` + ${order.want}` : ''}, GitHub ${own.onGitHub().state}\n${story.join('\n')}`;
        if (!isSilent) {
          assert.equal(order, undefined, seen);
          assert.equal(own.onGitHub().state, power === 'on' ? 'Available' : 'Shutdown', seen);
        } else if (power !== 'on' && own.onGitHub().state === 'Available' && order) {
          says(reason.text);
        }
        for (const { at, seen: { order: sentFor } } of world.stops().slice(before)) {
          if (sentFor.code !== 'no-work') continue;
          assert.ok(!working, `a stop while an agent works: ${seen}`);
          assert.ok(at - quietFrom >= SET_MINUTES * MINUTE, `a stop ${(at - quietFrom) / MINUTE} minutes after the last work: ${seen}`);
        }
      }
    });
  }
});

describe('core.round', { concurrency: 3 }, () => {
  for (const given of parts) describe(...given);
});
