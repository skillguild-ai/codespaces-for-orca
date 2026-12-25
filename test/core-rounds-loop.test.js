// Issue 4, task 4.3: the loop of the worker that does a round over the Codespaces each minute, and what it
// logs. Seam: `startRounds({ core, log, everyMs })` with a made-up core, and timers that only the test
// moves on. The rounds themselves have their own tests (core-rounds), and so has the worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PluginError } from '../core/errors.js';
import { startRounds } from '../core/rounds.js';
import { settle, stopTimers } from './helpers/clock.js';

const MINUTE = 60_000;
const ids = { 'made-one': 50_000_001, 'made-two': 50_000_002 };
const well = (name) => ({ id: ids[name], name, status: 'not-yet' });
const trouble = (name, what = 'GitHub did not confirm the stop.') => ({
  id: ids[name], name, error: new PluginError('made-up', { what, state: 'It may still be on.', next: 'Look at GitHub.' }),
});
/** A record that cannot be read. GitHub's list may have no name for it. */
const unreadable = (name, problem, shownAs = name) => ({ id: ids[name], name: shownAs, status: 'unreadable', problem });
const breaks = (text) => () => Promise.reject(new Error(text));

/** `rounds` are the answers one after the other: a list, or a function that is called. After the last one all is well. */
function begin(t, rounds = [], options = {}) {
  const clock = stopTimers(t);
  const seen = { rounds: 0, log: [] };
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const stop = startRounds({
    core: {
      round() {
        const answer = rounds[seen.rounds] ?? [];
        seen.rounds += 1;
        return typeof answer === 'function' ? answer() : Promise.resolve(answer);
      },
    },
    log: (text) => seen.log.push(String(text)),
    ...options,
  });
  assert.equal(typeof stop, 'function', 'startRounds() gives the function that ends it');
  t.after(() => {
    stop();
    process.off('unhandledRejection', onUnhandled);
    assert.deepEqual(unhandled, []);
  });
  const pass = async (ms) => {
    clock.tick(ms);
    await settle();
  };
  return {
    seen, stop, pass,
    /** All the rounds that were given, and how many lines the log had after each. */
    async all() {
      const lines = [];
      for (let i = 0; i < rounds.length; i += 1) {
        await pass(MINUTE);
        lines.push(seen.log.length);
      }
      return lines;
    },
  };
}

test('loop: a round each minute, the first one after a minute, and none waits for the one before', async (t) => {
  const never = () => new Promise(() => {});
  const { seen, stop, pass } = begin(t, [never, never, never]);
  await pass(MINUTE - 1);
  assert.equal(seen.rounds, 0);
  await pass(1);
  assert.equal(seen.rounds, 1);
  await pass(MINUTE);
  await pass(MINUTE);
  assert.equal(seen.rounds, 3);
  stop();
  stop();
  await pass(10 * MINUTE);
  assert.equal(seen.rounds, 3);
});

test('loop: another time between two rounds', async (t) => {
  const { seen, pass } = begin(t, [], { everyMs: 1_000 });
  for (let i = 0; i < 3; i += 1) await pass(1_000);
  assert.equal(seen.rounds, 3);
});

test('log: a trouble that stays is one line with the name of its Codespace, and a new line when it comes again', async (t) => {
  const { seen, all } = begin(t, [
    [well('made-one'), trouble('made-two')],
    [well('made-one'), trouble('made-two')],
    [trouble('made-one'), trouble('made-two')], // the same words about another one
    [trouble('made-one'), trouble('made-two', 'GitHub said no.')],
    [trouble('made-one'), well('made-two')],
    [trouble('made-one'), trouble('made-two', 'GitHub said no.')], // it was over
  ]);
  assert.deepEqual(await all(), [1, 1, 2, 3, 3, 4]);
  for (const [i, parts] of [['made-two', 'did not confirm'], ['made-one', 'did not confirm'], ['made-two', 'said no'], ['made-two', 'said no']].entries()) {
    for (const part of parts) assert.ok(seen.log[i].includes(part), `"${part}" in: ${seen.log[i]}`);
  }
});

test('log: a round that says nothing about a Codespace does not end its trouble', async (t) => {
  // A stop that is not confirmed takes 3 minutes each time, and the rounds in between leave it out.
  const { seen, all } = begin(t, [[trouble('made-one')], [], [], [trouble('made-one')], breaks('Nothing can be read.'), [trouble('made-one')]]);
  assert.deepEqual(await all(), [1, 1, 1, 1, 2, 2], seen.log.join(' | '));
});

test('log: a whole round that fails is one line while it lasts, a new one when it comes again, and the rounds go on', async (t) => {
  const { seen, all } = begin(t, [breaks('Nothing can be read.'), breaks('Nothing can be read.'), [], breaks('Nothing can be read.')]);
  assert.deepEqual(await all(), [1, 1, 1, 2]);
  for (const line of seen.log) assert.match(line, /Nothing can be read/);
  assert.equal(seen.rounds, 4);
});

for (const shownAs of ['made-one', null]) {
  test(`log: a record that cannot be read is one line, a new one when it changes or comes back, and one that is gone is none (its name: ${shownAs})`, async (t) => {
    const DAMAGED = 'Its record is damaged, and GitHub says that it is on: it costs money.';
    const LESS = 'Its record is damaged.';
    const bad = (problem) => unreadable('made-one', problem, shownAs);
    const gone = { id: 50_000_003, name: null, status: 'missing' };
    const { seen, all } = begin(t, [
      [bad(DAMAGED), well('made-two')],
      [bad(DAMAGED), well('made-two')],
      [], // an earlier round is still at work on it
      [bad(DAMAGED)],
      [bad(LESS)],
      [well('made-one')],
      [bad(LESS), gone],
      [bad(LESS), gone],
    ]);
    assert.deepEqual(await all(), [1, 1, 1, 1, 2, 2, 3, 3], seen.log.join(' | '));
    for (const [i, problem] of [DAMAGED, LESS, LESS].entries()) {
      for (const part of [problem, shownAs ?? '50000001']) assert.ok(seen.log[i].includes(part), `"${part}" in: ${seen.log[i]}`);
    }
  });
}

test('log: when the log itself throws, nothing is left unhandled, and the next round comes', async (t) => {
  const { seen, all } = begin(
    t,
    [[trouble('made-one')], breaks('Nothing can be read.'), [unreadable('made-two', 'Its record is damaged.')], []],
    { log: () => { throw new Error('Orca takes no line'); } },
  );
  await all();
  assert.equal(seen.rounds, 4);
});
