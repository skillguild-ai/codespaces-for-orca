// Issue 6, task 6.1: the loop of the worker that brings the news to the person, and what it logs. Seam:
// `startNews({ core, host, log, everyMs })` with a made-up core and a made-up Orca, and timers that only
// the test moves on. What is told, and when, has its own tests (core-news), and so has the worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { settle, stopTimers } from './helpers/clock.js';
import { noted } from './helpers/waiting.js';
import { timersOf } from './helpers/loop-timers.js';

// Only the tests fail when the module cannot be loaded, each with the reason.
const { startNews } = await import('../core/news.js').catch((error) => ({ startNews() { throw error; } }));

const EVERY = 15_000;
const breaks = (text) => () => Promise.reject(new Error(text));

/**
 * `passes` are the answers one after the other: the problems of a pass, or a function that gets what
 * `tellNews` gets. After the last one all is well. `call(signal)` answers for Orca.
 */
function begin(t, { passes = [], call = () => ({ delivered: true }), ...options } = {}) {
  const clock = stopTimers(t);
  const seen = { passes: 0, shown: [], log: [] };
  const wrong = [];
  const onUnhandled = (reason) => wrong.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const stop = startNews({
    core: {
      async tellNews(order) {
        const pass = passes[seen.passes] ?? [];
        seen.passes += 1;
        return typeof pass === 'function' ? pass(order) : { told: [], problems: pass };
      },
    },
    host: {
      async call(method, params, { signal } = {}) {
        if (method !== 'notifications.show' || Object.keys(params).sort().join() !== 'body,title') wrong.push([method, params]);
        seen.shown.push(params);
        return call(signal);
      },
    },
    log: (text) => seen.log.push(String(text)),
    ...options,
  });
  assert.equal(typeof stop, 'function', 'startNews() gives the function that ends it');
  t.after(() => {
    stop();
    process.off('unhandledRejection', onUnhandled);
    assert.deepEqual(wrong, [], 'only notifications, and nothing unhandled');
  });
  const pass = async (ms = EVERY) => {
    clock.tick(ms);
    await settle();
  };
  return {
    seen, stop, pass,
    /** All the passes that were given, and how many lines the log had after each. */
    async all() {
      const lines = [];
      for (let i = 0; i < passes.length; i += 1) {
        await pass();
        lines.push(seen.log.length);
      }
      return lines;
    },
  };
}

for (const [name, options, every] of [['15 seconds unless given', {}, EVERY], ['another time', { everyMs: 1_000 }, 1_000]]) {
  test(`loop: a pass each time, the first one after that time, and never two at once (${name})`, async (t) => {
    const slow = Promise.withResolvers();
    const { seen, stop, pass } = begin(t, { passes: [[], () => slow.promise], ...options });
    await pass(every - 1);
    assert.equal(seen.passes, 0);
    await pass(1);
    assert.equal(seen.passes, 1);
    for (let i = 0; i < 5; i += 1) await pass(every);
    assert.equal(seen.passes, 2, 'the second one is still under way');
    slow.resolve({ told: [], problems: [] });
    await settle();
    await pass(every);
    assert.equal(seen.passes, 3);
    stop();
    stop();
    await pass(10 * every);
    assert.equal(seen.passes, 3, 'ended');
  });
}

test('tell: it is a notification of Orca, cut to what Orca takes', async (t) => {
  const { seen, pass } = begin(t, {
    passes: [async ({ tell }) => {
      await tell('No bot', 'for one of them');
      await tell('t'.repeat(121), `first ${'b'.repeat(1_000)}`);
      return { told: [], problems: [] };
    }],
  });
  await pass();
  const [short, long] = seen.shown;
  assert.deepEqual(short, { title: 'No bot', body: 'for one of them' });
  assert.ok(long.title.length <= 120 && long.title.startsWith('t'.repeat(100)), long.title);
  assert.ok(long.body.length <= 1_000 && long.body.startsWith(`first ${'b'.repeat(900)}`), long.body);
  assert.deepEqual(seen.log, []);
});

test('tell: it rejects when Orca did not show it, refused, or gave no answer within 30 seconds', async (t) => {
  // As in Orca, a call that nobody answers ends when its signal does.
  const never = (signal) => new Promise((resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); });
  const answers = [() => ({ delivered: false }), () => { throw new Error('refused'); }, never];
  const ends = [];
  const { pass } = begin(t, {
    call: (signal) => answers[ends.length](signal),
    passes: [async ({ tell }) => {
      for (const _ of answers) ends.push(await tell('No bot', 'for one of them').then(() => 'shown', () => 'rejected'));
      return { told: [], problems: [] };
    }],
  });
  await pass();
  assert.deepEqual(ends, ['rejected', 'rejected']);
  await pass(29_999);
  assert.equal(ends.length, 2, 'it still waits');
  await pass(1);
  assert.deepEqual(ends, ['rejected', 'rejected', 'rejected']);
});

test('log: each problem is one line until a pass does not have it, and a new line when it comes again', async (t) => {
  const { seen, all } = begin(t, { passes: [['list A'], ['list A'], ['list A', 'note B'], ['note B'], ['note B', 'list A'], [], ['note B']] });
  assert.deepEqual(await all(), [1, 1, 2, 2, 3, 3, 4]);
  for (const [i, part] of ['list A', 'note B', 'list A', 'note B'].entries()) assert.ok(seen.log[i].includes(part), `"${part}" in: ${seen.log[i]}`);
});

test('log: a pass that fails as a whole is one line while it lasts, a new one when it comes again, and the loop goes on', async (t) => {
  const { seen, all } = begin(t, { passes: [breaks('Nothing can be read.'), breaks('Nothing can be read.'), [], breaks('Nothing can be read.')] });
  assert.deepEqual(await all(), [1, 1, 1, 2]);
  for (const line of seen.log) assert.match(line, /Nothing can be read/);
  assert.equal(seen.passes, 4);
});

test('log: when the log itself throws, nothing is left unhandled, and the next pass comes', async (t) => {
  const { seen, all } = begin(t, { passes: [['list A'], breaks('Nothing can be read.'), []], log: () => { throw new Error('Orca takes no line'); } });
  await all();
  assert.equal(seen.passes, 3);
});

test('its timer keeps no process alive, before the first pass and after it', async (t) => {
  const module = JSON.stringify(new URL('../core/news.js', import.meta.url));
  // Each timer by itself: the first one, and the one set after a pass that the test drives by hand.
  await timersOf(t, {
    everyMs: 60_000,
    what: 'the news',
    start: `const { startNews } = await import(${module});
      startNews({ core: { async tellNews() { return { told: [], problems: [] }; } }, host: { async call() {} }, log() {}, everyMs: 60000 });`,
  });
  // The first has nothing but the timer. The second lives by an interval of its own until the first pass.
  for (const [everyMs, before, pass] of [[60_000, '', ''], [50, 'const own = setInterval(() => {}, 1000);', 'clearInterval(own);']]) {
    const code = `import { startNews } from ${module}; ${before}
      startNews({ core: { async tellNews() { ${pass} return { told: [], problems: [] }; } }, host: { async call() {} }, log() {}, everyMs: ${everyMs} });`;
    // A process that the timer keeps alive never ends: a hang (helpers/waiting.js).
    await noted(promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]), `the end of a process with nothing but the news, every ${everyMs} ms`);
  }
});
