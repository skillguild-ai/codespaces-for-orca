// Issue 4, task 4.2, first half: the loop of the worker that looks for new connections and tells the
// person. Seam: `watch({ core, host, log, everyMs })`, with a made-up core and a made-up Orca, and
// timers that only the test moves on. Task 4.4: after the news of a full round it looks at the ports.
// Task 6.2: of a connection it tells nobody any more. That is news for the bot (core-news-events).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PluginError } from '../core/errors.js';
import { watch } from '../core/watch.js';
import { settle, stopTimers } from './helpers/clock.js';
import { noted } from './helpers/waiting.js';
import { timersOf } from './helpers/loop-timers.js';

const EVERY = 1_000;
const ready = (n) => ({ id: n, name: `made-${n}-x5v7`, host: `cs-${n}`, repository: `octo-person/hello-${n}`, status: 'ready', path: `/workspaces/hello-${n}` });
const failed = (n, what = `Adding number ${n} broke.`, more = {}) => ({
  ...ready(n), status: 'failed', error: new PluginError('orca-failed', { what, state: 'Nothing was written.', next: 'Look at Orca.' }), ...more,
});
/** The news of the full rounds, one after the other: between two of them are three with no news. */
const full = (...news) => news.flatMap((one) => [one, [], [], []]);
/** The same news in `count` full rounds. A first failure in round 1 is told in round 13, the fourth full one. */
const times = (count, news) => full(...Array(count).fill(news));
const TOLD_AT = 13;
const ALL_ON = [1, 2, 3, 4, 5, 6];

/**
 * A watch on made-up looks: `looks` are the answers one after the other (a function is called), and
 * after the last one there is no news. `call(count, signal, title)` answers for Orca, `log` takes what is logged.
 * `seen.asked` are the arguments of each look, `seen.calls` the notifications with their signal.
 * `ports` are the answers about the ports in the same way, and `seen.ports` what was asked for them. A list
 * stands for the looks while all Codespaces are on.
 */
function begin(t, { looks = [], ports = [], call = () => ({ delivered: true }), log = () => {}, ...options } = {}) {
  const clock = stopTimers(t);
  const seen = { looks: 0, asked: [], ports: [], shown: [], calls: [], log: [] };
  // Collected, because the watch would swallow an assertion that fails inside a call.
  const wrong = [];
  t.after(() => assert.deepEqual(wrong, [], 'each call to Orca is as it must be'));
  const stop = watch({
    core: {
      newConnections(...args) {
        const look = looks[seen.looks] ?? [];
        seen.asked.push(args);
        seen.looks += 1;
        return typeof look === 'function' ? look() : Promise.resolve(look);
      },
      checkPorts(...args) {
        const look = ports[seen.ports.length] ?? [];
        const answer = (looks) => (Array.isArray(looks) ? { looks, on: ALL_ON } : looks);
        // As they are now: the watch may go on with the same list.
        seen.ports.push({ round: seen.looks, shown: seen.shown.length, args: structuredClone(args) });
        return typeof look === 'function' ? Promise.resolve(look()).then(answer) : Promise.resolve(answer(look));
      },
    },
    host: {
      call(method, params, { signal } = {}) {
        if (method !== 'notifications.show') wrong.push(method);
        if (Object.keys(params).sort().join() !== 'body,title') wrong.push(params);
        // Orca refuses longer ones.
        if (params.title.length > 120 || params.body.length > 1_000) wrong.push(`too long: ${params.title.length}, ${params.body.length}`);
        if (!(signal instanceof AbortSignal)) wrong.push('no signal');
        else if (signal.aborted) wrong.push('a signal that has ended already');
        seen.shown.push(`${params.title}\n${params.body}`);
        seen.calls.push({ ...params, signal, round: seen.looks });
        return call(seen.shown.length, signal, params.title);
      },
    },
    log(text) {
      seen.log.push(String(text));
      log();
    },
    ...options,
  });
  assert.equal(typeof stop, 'function', 'watch() gives the function that stops it');
  t.after(stop);
  const pass = async (ms) => {
    clock.tick(ms);
    await settle();
  };
  return {
    seen, stop, pass,
    async rounds(count) {
      for (let i = 0; i < count; i += 1) await pass(options.everyMs ?? 15_000);
    },
  };
}
const start = (t, options) => begin(t, { everyMs: EVERY, ...options });
/** A promise that the test settles. */
const pending = () => Promise.withResolvers();

function assertFailed(text, n, what = `Adding number ${n} broke.`) {
  for (const part of [`cs-${n}`, `/workspaces/hello-${n}`, what]) assert.ok(text?.includes(part), `"${part}" in: ${text}`);
  assert.match(text, /\bserver\b/i);
  assert.match(text, /\bnot\b[^.]*\badded\b/i);
  assert.match(text, /\bagain\b|\btr(?:y|ies|ying)\b|\bretr(?:y|ies|ying)\b/i);
  assert.doesNotMatch(text, /\b(?:is|codespace) connected\b/i, 'that is not known');
  assert.doesNotMatch(text, /undefined|null|\[object/);
}
/** The lines of the log that have this in them. */
const lines = (seen, part) => seen.log.filter((text) => text.includes(part));
/** An answer that never comes: the call ends when its signal does, as in Orca. */
const never = (signal) => new Promise((resolve, reject) => { signal?.addEventListener('abort', () => reject(signal.reason)); });

for (const [name, everyMs, every] of [['given', EVERY, EVERY], ['15 seconds unless given', undefined, 15_000]]) {
  test(`the time between two looks: ${name}, counted from the end of the last one`, async (t) => {
    const slow = pending();
    const { seen, pass } = begin(t, { looks: [() => slow.promise], ...(everyMs && { everyMs }) });
    await pass(0);
    assert.equal(seen.looks, 0, 'not at once');
    await pass(every - 1);
    assert.equal(seen.looks, 0);
    await pass(1);
    assert.equal(seen.looks, 1);

    for (let i = 0; i < 5; i += 1) await pass(every);
    assert.equal(seen.looks, 1, 'never two at once');
    slow.resolve([]);
    await settle();
    await pass(every - 1);
    assert.equal(seen.looks, 1);
    await pass(1);
    assert.equal(seen.looks, 2);
    await pass(every);
    assert.equal(seen.looks, 3);
    assert.deepEqual([seen.shown, seen.log], [[], []], 'no news, no word');
  });
}

test('ready: the watch tells nobody and logs nothing, also beside one that is told', async (t) => {
  const { seen, rounds } = start(t, { looks: [[ready(1), ready(2)], [ready(3)], [], [], ...times(4, [ready(4), failed(5)])] });
  await rounds(4);
  assert.deepEqual([seen.shown, seen.log], [[], []]);
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 1);
  assertFailed(seen.shown[0], 5);
  assert.equal(seen.log.length, 1);
});

// ---- The rhythm of the rounds

/** What a look was asked for: 'full', or the ids that are left out of one for the new ones. */
function kindOf(args) {
  const [{ onlyNew = false, except = [], ...rest } = {}] = args;
  assert.deepEqual([args.length <= 1, rest], [true, {}], 'one argument at most, with these two alone');
  if (onlyNew) return [...except].sort();
  assert.deepEqual(except, [], 'a full look leaves nothing out');
  return 'full';
}

test('the first round and each fourth one are full, the three between are for the new ones, also after rounds that failed', async (t) => {
  const breaks = () => Promise.reject(new Error('made up'));
  const { seen, rounds } = start(t, { looks: [[], [], [], [], breaks, breaks] });
  await rounds(13);
  assert.deepEqual(seen.asked.map(kindOf), ['full', [], [], [], 'full', [], [], [], 'full', [], [], [], 'full']);
});

test('one that failed is left out until the next full round, whichever round it failed in', async (t) => {
  const { seen, rounds } = start(t, {
    looks: [
      [failed(1), ready(5)], [failed(2)], () => Promise.reject(new Error('made up')), [],
      [failed(2), ready(1)], [], [failed(3)], [],
      [failed(3)], [], [], [],
      [], [],
    ],
  });
  await rounds(14);
  assert.deepEqual(seen.asked.map(kindOf), ['full', [1], [1, 2], [1, 2], 'full', [2], [2], [2, 3], 'full', [3], [3], [3], 'full', []]);
});

// ---- One that fails

test('failed: the person hears of it after three minutes, once, and nothing more from the watch when it works later', async (t) => {
  const { seen, rounds } = start(t, { looks: [...times(7, [failed(1)]), ...full([ready(1)])] });
  await rounds(TOLD_AT - 1);
  assert.deepEqual(seen.shown, [], 'not before');
  await rounds(1);
  assert.equal(seen.shown.length, 1);
  assertFailed(seen.shown[0], 1);
  await rounds(12);
  assert.equal(seen.shown.length, 1, 'not again');
  await rounds(4);
  assert.equal(seen.shown.length, 1);
});

test('failed for the first time between two full rounds: told at the first try after twelve rounds', async (t) => {
  const { seen, rounds } = start(t, { looks: [[], [failed(1)], [], [], ...times(5, [failed(1)])] });
  await rounds(16);
  assert.deepEqual(seen.shown, []);
  await rounds(1);
  assert.equal(seen.shown.length, 1);
  assertFailed(seen.shown[0], 1);
});

test('failed: each Codespace has its own three minutes, and the last reason is told', async (t) => {
  const { seen, rounds } = start(t, {
    looks: full([failed(1)], [failed(1), failed(2)], [failed(1, 'Another trouble.'), failed(2)], [failed(1, 'The last trouble.'), failed(2)], [failed(1), failed(2)], [failed(2)]),
  });
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 1);
  assertFailed(seen.shown[0], 1, 'The last trouble.');
  await rounds(4);
  assert.equal(seen.shown.length, 2);
  assertFailed(seen.shown[1], 2);
  await rounds(4);
  assert.equal(seen.shown.length, 2);
});

for (const [name, well] of [['is ready', [ready(1)]], ['is not named in a full round', []]]) {
  test(`failed, then it ${name}: all about it is forgotten, so the log has it again and the three minutes begin anew`, async (t) => {
    const { seen, rounds } = start(t, { looks: [...times(2, [failed(1)]), ...full(well), ...times(5, [failed(1)]), ...full(well), ...times(5, [failed(1)])] });
    const told = () => seen.shown.filter((text) => text.includes('Adding number 1 broke.'));
    await rounds(12);
    assert.equal(lines(seen, 'Adding number 1 broke.').length, 1);
    await rounds(TOLD_AT - 1); // the first failure after it was well is in round 13
    assert.deepEqual(told(), []);
    assert.equal(lines(seen, 'Adding number 1 broke.').length, 2);
    await rounds(1);
    assert.equal(told().length, 1);
    assertFailed(told()[0], 1);
    await rounds(11); // to the end of the rounds in which it was well again
    await rounds(TOLD_AT);
    assert.equal(told().length, 2, 'and so once more after the next time that it was well');
    assert.equal(lines(seen, 'Adding number 1 broke.').length, 3);
  });
}

test('a full round that fails as a whole counts for no Codespace, neither as failed nor as well', async (t) => {
  const breaks = () => Promise.reject(new Error('the lists are gone'));
  const { seen, rounds } = start(t, { looks: [...times(2, [failed(1)]), breaks, [], [], [], breaks, [], [], [], ...times(2, [failed(1)])] });
  await rounds(TOLD_AT);
  assert.deepEqual(seen.shown, [], 'no try, no word');
  await rounds(4);
  assert.equal(seen.shown.length, 1, 'the three minutes went on');
  assertFailed(seen.shown[0], 1);
  assert.equal(lines(seen, 'Adding number 1 broke.').length, 1, 'and it is still the same trouble');
});

test('failed: the log has it at once, with the host and the message, one line as long as it is the same trouble', async (t) => {
  const { seen, rounds } = start(t, {
    looks: full([failed(1), failed(2, 'Adding number 1 broke.')], [failed(1), failed(2, 'Now it is beta.')], [failed(1), failed(2, 'Now it is beta.')], [failed(1), failed(2, 'Adding number 1 broke.')]),
  });
  await rounds(1);
  assert.equal(seen.log.length, 2, seen.log.join('\n'));
  for (const [host, { error }] of [['cs-1', failed(1)], ['cs-2', failed(2, 'Adding number 1 broke.')]]) {
    assert.equal(seen.log.filter((text) => text.includes(host) && text.includes(error.message)).length, 1, seen.log.join('\n'));
  }
  await rounds(4);
  assert.equal(seen.log.length, 3, 'only what is new');
  assert.ok(seen.log[2].includes('cs-2') && seen.log[2].includes('Now it is beta.'), seen.log[2]);
  await rounds(4);
  assert.equal(seen.log.length, 3);
  await rounds(4);
  assert.equal(seen.log.length, 4, 'the earlier trouble is back');
  assert.ok(seen.log[3].includes('cs-2') && seen.log[3].includes('Adding number 1 broke.'), seen.log[3]);
});

for (const [name, answer] of [
  ['answers that it was not delivered', () => ({ delivered: false })],
  ['answers nothing', () => undefined],
  ['answers without a word on it', () => ({})],
  ['refuses the call', () => Promise.reject(new Error('refused, made up'))],
  ['throws', () => { throw new Error('refused, made up'); }],
]) {
  test(`failed, and Orca ${name}: told again at the next failed try until it is delivered, with one line in the log`, async (t) => {
    const { seen, rounds } = start(t, { looks: times(8, [failed(1)]), call: (count) => (count < 4 ? answer() : { delivered: true }) });
    await rounds(TOLD_AT);
    assert.equal(seen.shown.length, 1);
    assert.equal(seen.log.length, 2, `the trouble, and that it was not shown: ${seen.log.join('\n')}`);
    await rounds(3);
    assert.equal(seen.shown.length, 1, 'not before the next failed try');
    await rounds(1);
    assert.equal(seen.shown.length, 2);
    await rounds(8);
    assert.equal(seen.shown.length, 4);
    for (const text of seen.shown) assertFailed(text, 1);
    assert.equal(seen.log.length, 2, seen.log.join('\n'));
    await rounds(4);
    assert.equal(seen.shown.length, 4, 'delivered, so not again');
  });
}

// ---- The call to Orca

test('a long reason: the end of the reason is cut, and nothing else', async (t) => {
  const long = `The reason begins here. ${'made up and long '.repeat(400)}The reason ends here.`;
  const fits = `Begins. ${'made up '.repeat(60)}Ends.`; // about 500 characters
  const { seen, rounds } = start(t, { looks: times(4, [failed(1, long), failed(2, fits)]) });
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 2);
  assertFailed(seen.shown[0], 1, 'The reason begins here.');
  assert.ok(!seen.shown[0].includes('The reason ends here.'));
  assertFailed(seen.shown[1], 2, fits);
});

test('a long name does not make a notification that Orca refuses', async (t) => {
  const host = 'cs-1'.padEnd(200, '-long');
  const { seen, rounds } = start(t, { looks: times(4, [failed(1, undefined, { host })]) });
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 1);
  assertFailed(seen.shown[0], 1);
});

test('a call that never answers ends after 30 seconds, counted from its own beginning, and the rounds go on', async (t) => {
  const { seen, pass, rounds } = start(t, { looks: times(5, [failed(1), failed(2)]), call: (count, signal) => (count < 3 ? never(signal) : { delivered: true }) });
  await rounds(TOLD_AT);
  const logged = seen.log.length;
  for (const count of [1, 2]) {
    assert.equal(seen.shown.length, count);
    const { signal } = seen.calls[count - 1];
    await pass(29_999);
    assert.deepEqual([signal.aborted, seen.shown.length, seen.looks], [false, count, TOLD_AT]);
    await pass(1);
    assert.equal(signal.aborted, true);
    assert.ok(seen.log.length > logged, 'it is logged');
  }
  await rounds(4);
  assert.equal(seen.looks, TOLD_AT + 4);
  assertFailed(seen.shown[2], 1);
});

test('a call about one that failed and never answers: it ends, and does not count as told', async (t) => {
  const { seen, pass, rounds } = start(t, { looks: times(6, [failed(1)]), call: (count, signal) => (count === 1 ? never(signal) : { delivered: true }) });
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 1);
  await pass(30_000);
  await rounds(4);
  assert.equal(seen.shown.length, 2);
  await rounds(4);
  assert.equal(seen.shown.length, 2);
});

// ---- The ports

let keys = 0;
/** The answer about the ports of one Codespace, each time with a new key, as after another look there. */
const port = (n, status, text = `Port 300${n}: ${status}, made up.`, more = {}) => ({
  key: `key ${(keys += 1)}`, host: `cs-${n}`, id: n, name: `made-${n}-x5v7`, status, closed: [], open: [], text, ...more,
});
const TITLES = { 'set-back': 'A port was open', open: 'A port is open', 'not-known': 'Ports not checked' };
function assertPort(call, n, status, text = `Port 300${n}: ${status}, made up.`) {
  assert.equal(call?.title, TITLES[status]);
  for (const part of [`cs-${n}`, text]) assert.ok(call.body.includes(part), `"${part}" in: ${call.body}`);
}

test('the ports: asked for after the news of each full round, also when that round failed, and in no other', async (t) => {
  const breaks = () => Promise.reject(new Error('made up'));
  const { seen, rounds } = start(t, { looks: [...full([ready(1)], breaks, []), ...times(4, [failed(1)])] });
  await rounds(12);
  assert.deepEqual(seen.ports.map(({ round }) => round), [1, 5, 9]);
  await rounds(TOLD_AT);
  assert.deepEqual([seen.ports.at(-1).round, seen.ports.at(-1).shown], [25, 1], 'the news of the round come first');
  for (const { args: [how, ...more] } of seen.ports) assert.deepEqual([how, more], [{ done: [] }, []]);
});

test('the ports: the next look waits for the end of the one at the ports', async (t) => {
  const slow = pending();
  const { seen, rounds } = start(t, { ports: [() => slow.promise] });
  await rounds(3);
  assert.equal(seen.looks, 1);
  slow.resolve([]);
  await settle();
  await rounds(1);
  assert.equal(seen.looks, 2);
});

test('the ports: a key is done after each status but "not-looked", also when Orca did not show it', async (t) => {
  const [first, second] = [['private', 'set-back', 'open', 'not-known', 'not-looked'].map((status, i) => port(i + 1, status)), [port(6, 'private'), port(5, 'not-looked')]];
  const { seen, rounds } = start(t, { ports: [first, second], call: () => ({ delivered: false }) });
  await rounds(9);
  const done = seen.ports.map(({ args }) => args[0].done.toSorted());
  const four = first.slice(0, 4).map(({ key }) => key);
  assert.deepEqual(done, [[], four.toSorted(), [...four, second[0].key].toSorted()]);
});

test('the ports: a notification for what was open, is open, or is not known, and none for the rest', async (t) => {
  const { seen, rounds } = start(t, { ports: [['private', 'set-back', 'open', 'not-known', 'not-looked'].map((status, i) => port(i + 1, status))] });
  await rounds(8);
  assert.equal(seen.calls.length, 3);
  for (const [n, status] of [[2, 'set-back'], [3, 'open'], [4, 'not-known']]) assertPort(seen.calls.find(({ body }) => body.includes(`cs-${n}`)), n, status);
});

for (const [name, answers, told] of [ // one answer for each full round; `told` are those that are told
  ['open, with the same text', [port(1, 'open'), port(1, 'open'), port(1, 'open')], [0]],
  ['not known, with the same text', [port(1, 'not-known'), port(1, 'not-known')], [0]],
  ['another text, and the first one again', [port(1, 'open', 'Alpha is open.'), port(1, 'open', 'Beta is open.'), port(1, 'open', 'Alpha is open.')], [0, 1, 2]],
  ['well in between', [port(1, 'open'), port(1, 'private'), port(1, 'open')], [0, 2]],
  ['not known, and well in between', [port(1, 'not-known'), port(1, 'private'), port(1, 'not-known')], [0, 2]],
  ['set back in between', [port(1, 'open'), port(1, 'set-back'), port(1, 'open')], [0, 1, 2]],
  ['not looked in between', [port(1, 'open'), port(1, 'not-looked'), port(1, 'open')], [0]],
  ['set back each time', [port(1, 'set-back'), port(1, 'set-back')], [0, 1]],
  ['the same text for another Codespace', [port(1, 'open', 'The same.'), port(2, 'open', 'The same.'), port(1, 'open', 'The same.')], [0, 1]],
]) {
  test(`the ports, what is told again: ${name}`, async (t) => {
    const { seen, rounds } = start(t, { ports: answers.map((one) => [one]) });
    await rounds(answers.length * 4 + 4);
    assert.equal(seen.calls.length, told.length, seen.shown.join('\n'));
    told.forEach((which, i) => assertPort(seen.calls[i], answers[which].id, answers[which].status, answers[which].text));
  });
}

for (const [status, name, answer] of [
  ['open', 'answers that it was not delivered', () => ({ delivered: false })],
  ['set-back', 'answers that it was not delivered', () => ({ delivered: false })],
  ['not-known', 'answers that it was not delivered', () => ({ delivered: false })],
  ['open', 'refuses the call', () => Promise.reject(new Error('refused, made up'))],
  ['open', 'throws', () => { throw new Error('refused, made up'); }],
  ['open', 'never answers', (signal) => never(signal)],
]) {
  test(`the ports, "${status}", and Orca ${name}: told again at the next rounds until it is delivered, without a new look there`, async (t) => {
    const { seen, pass, rounds } = start(t, { ports: [[port(1, status)]], call: (count, signal) => (count < 3 ? answer(signal) : { delivered: true }) });
    await rounds(1);
    assert.equal(seen.calls.length, 1);
    for (let i = 0; i < 8; i += 1) {
      await pass(30_000); // the time after which a call without an answer ends
      await rounds(1);
    }
    assert.equal(seen.calls.length, 3, 'delivered, so not again');
    for (const call of seen.calls) assertPort(call, 1, status);
    assert.equal(seen.log.length, 2, `the text, and once that it was not shown: ${seen.log.join('\n')}`);
    assert.ok(seen.ports.length > 1);
    for (const { args } of seen.ports.slice(1)) assert.equal(args[0].done.length, 1, 'its key is done');
  });
}

/** Orca shows nothing before round 9. Gives what it showed from then on, as the texts of the notifications. */
const fromRoundNine = ({ looks }) => ({ delivered: looks >= 9 });
async function shownFromRoundNine(t, ports) {
  let watched;
  const { seen, rounds } = (watched = start(t, { ports, call: () => fromRoundNine(watched.seen) }));
  await rounds(8);
  const texts = (from, to = Infinity) => seen.calls.filter(({ round }) => round >= from && round < to).map(({ body }) => /made up \d/.exec(body)?.[0]);
  const early = texts(5, 9);
  await rounds(13);
  return { seen, early, told: texts(9) };
}
const later = (n, status, number) => port(n, status, `Port 300${n}: made up ${number}.`);

for (const [name, second, told] of [
  ['private', [later(1, 'private', 2)], ['made up 1']],
  ['open', [later(1, 'open', 2)], ['made up 1', 'made up 2']],
  ['not known', [later(1, 'not-known', 2)], ['made up 1', 'made up 2']],
  ['set back', [later(1, 'set-back', 2)], ['made up 1', 'made up 2']],
  ['set back with the same text', [later(1, 'set-back', 1)], ['made up 1', 'made up 1']],
  ['not looked at', [later(1, 'not-looked', 2)], ['made up 1']],
  ['off or deleted', { looks: [], on: [2] }, ['made up 1']],
]) {
  test(`the ports, "set-back" that waits, and at the next look it is ${name}: it is told all the same, once`, async (t) => {
    const found = await shownFromRoundNine(t, [[later(1, 'set-back', 1)], second]);
    assert.ok(found.early.includes('made up 1'), 'tried at the round of that look too');
    // Which goes first is said for two of "set-back" only.
    assert.deepEqual(name.startsWith('set back') ? found.told : found.told.toSorted(), told);
  });
}

for (const status of ['open', 'not-known']) {
  test(`the ports, "${status}" that waits for one that is off or deleted: not told any more, and all about it is forgotten`, async (t) => {
    const [first, other, again] = [later(1, status, 1), later(2, status, 2), later(1, status, 1)];
    const { seen, early, told } = await shownFromRoundNine(t, [[first, other], { looks: [], on: [2] }, [], [again], [later(1, status, 1)]]);
    assert.deepEqual(early, ['made up 2'], 'the other one is still on');
    assert.deepEqual(told, ['made up 2', 'made up 1'], 'on again with the same text: told, and then not again');
    assert.deepEqual(seen.ports.slice(1, 4).map(({ args }) => args[0].done.toSorted()), [[first.key, other.key].toSorted(), [other.key], [other.key]]);
  });
}

test('the ports: a key goes when its Codespace is not on, also when all was told, and when "set-back" still waits', async (t) => {
  const looks = [port(1, 'private'), port(2, 'open'), port(3, 'set-back')];
  const { seen, rounds } = start(t, { ports: [looks, { looks: [], on: [] }], call: (count, signal, title) => ({ delivered: title !== TITLES['set-back'] }) });
  await rounds(9);
  assert.deepEqual(seen.ports.map(({ args }) => args[0].done.length), [0, 3, 0]);
  assert.ok(seen.calls.some(({ round, title }) => round === 9 && title === TITLES['set-back']));
});

test('the ports: a look that fails says nothing about who is on, so all is kept', async (t) => {
  const first = later(1, 'open', 1);
  const { seen, told } = await shownFromRoundNine(t, [[first], () => Promise.reject(new Error('made up'))]);
  assert.deepEqual([told, seen.ports[2].args[0].done], [['made up 1'], [first.key]]);
});

test('the ports: the same failure of a notification is one line, also when new looks give the same text', async (t) => {
  for (const status of ['open', 'not-known']) {
    await t.test(status, async (each) => {
      const { seen, rounds } = start(each, { ports: Array.from({ length: 4 }, () => [port(1, status)]), call: () => ({ delivered: false }) });
      await rounds(16);
      assert.ok(seen.calls.length >= 4);
      assert.equal(seen.log.length, 2, seen.log.join('\n'));
    });
  }
});

test('the ports: a long text is cut, and what comes first in it stays', async (t) => {
  const { seen, rounds } = start(t, { ports: [[port(1, 'open', `Port 3000 is open. ${'made up and long '.repeat(400)}`)]] });
  await rounds(1);
  assertPort(seen.calls[0], 1, 'open', 'Port 3000 is open.');
});

test('the ports: the log has each text once in a row', async (t) => {
  const [alpha, beta] = ['Alpha is open.', 'Beta is open.'].map((text) => () => [port(1, 'open', text)]);
  const { seen, rounds } = start(t, { ports: [alpha, alpha, beta, beta, alpha] });
  await rounds(8);
  assert.equal(lines(seen, 'Alpha is open.').length, 1, seen.log.join('\n'));
  assert.ok(lines(seen, 'Alpha is open.')[0].includes('cs-1'));
  await rounds(12);
  assert.deepEqual([lines(seen, 'Alpha is open.').length, lines(seen, 'Beta is open.').length], [2, 1], seen.log.join('\n'));
});

for (const [name, fail] of [['rejects', (why) => Promise.reject(why)], ['throws', (why) => { throw why; }]]) {
  test(`the look at the ports ${name}: logged once in a row, and the rounds go on`, async (t) => {
    const breaks = () => fail(new Error('the reason is delta'));
    const { seen, rounds } = start(t, { looks: full([], [ready(1)]), ports: [breaks, breaks, [port(2, 'set-back')], breaks] });
    await rounds(8);
    assert.deepEqual([seen.looks, seen.ports.length, seen.shown], [8, 2, []]);
    assert.equal(lines(seen, 'the reason is delta').length, 1, seen.log.join('\n'));
    await rounds(5);
    assertPort(seen.calls[0], 2, 'set-back');
    assert.equal(lines(seen, 'the reason is delta').length, 2, 'it worked in between');
  });
}

test('the ports: stopped during the news before them, there is no look', async (t) => {
  const news = pending();
  const { seen, stop, rounds } = start(t, { looks: [() => news.promise] });
  await rounds(1);
  stop();
  news.resolve([]);
  await settle();
  assert.deepEqual([seen.looks, seen.ports], [1, []]);
});

for (const [name, end] of [
  ['finds something', ({ resolve }) => resolve(['set-back', 'open', 'not-known'].map((status, i) => port(i + 1, status)))],
  ['fails', ({ reject }) => reject(new Error('made up'))],
]) {
  test(`the ports: stopped during the look at them, which then ${name}: nothing is told or logged, and there is no further round`, async (t) => {
    const look = pending();
    const { seen, stop, rounds } = start(t, { ports: [() => look.promise] });
    await rounds(1);
    assert.equal(seen.ports.length, 1);
    stop();
    end(look);
    await settle();
    await rounds(5);
    assert.deepEqual([seen.looks, seen.ports.length, seen.shown, seen.log], [1, 1, [], []]);
  });
}

// ---- What breaks

for (const [name, fail] of [
  ['rejects', (why) => Promise.reject(why)],
  ['throws', (why) => { throw why; }],
]) {
  test(`a look that ${name}: the reason is logged once and not at each round, and the watch goes on`, async (t) => {
    const same = () => fail(new Error('the reason is alpha'));
    const { seen, rounds } = start(t, { looks: [same, same, same, same, () => fail(new Error('now it is beta')), () => fail(undefined), [ready(1)]] });
    await rounds(4);
    assert.equal(seen.looks, 4);
    assert.equal(seen.log.filter((text) => text.includes('the reason is alpha')).length, 1, seen.log.join('\n'));
    await rounds(1);
    assert.equal(seen.log.filter((text) => text.includes('now it is beta')).length, 1, 'another reason is logged');
    await rounds(2);
    assert.equal(seen.looks, 7);
  });

  test(`a round that ${name}: its reason is logged again when a full round worked in between, and only then`, async (t) => {
    const breaks = () => fail(new Error('the reason is alpha'));
    const { seen, rounds } = start(t, { looks: [breaks, [], breaks, [], [], breaks, breaks, []] });
    await rounds(4);
    assert.equal(lines(seen, 'the reason is alpha').length, 1, 'a round for the new ones looks at less, so it proves nothing');
    await rounds(3);
    assert.equal(lines(seen, 'the reason is alpha').length, 2);
  });

  test(`a notification whose call ${name}: logged, the next one is shown, and the watch goes on`, async (t) => {
    const { seen, rounds } = start(t, {
      looks: times(5, [failed(1), failed(2), failed(3)]),
      call: (count) => (count < 3 ? fail(count === 1 ? new Error('the reason is gamma') : undefined) : { delivered: true }),
    });
    await rounds(TOLD_AT);
    assert.equal(seen.shown.length, 3);
    assertFailed(seen.shown[2], 3);
    assert.ok(seen.log.some((text) => text.includes('the reason is gamma')), seen.log.join('\n'));
    await rounds(4);
    assert.equal(seen.looks, TOLD_AT + 4);
    assert.equal(seen.shown.length, 5, 'the two that were not shown, once more');
  });
}

test('a notification that Orca did not deliver is logged', async (t) => {
  const { seen, rounds } = start(t, { looks: times(4, [failed(1)]), call: async () => ({ delivered: false }) });
  await rounds(TOLD_AT);
  assert.equal(seen.shown.length, 1);
  assert.equal(seen.log.length, 2, 'the trouble, and that nobody heard of it');
  await rounds(1);
  assert.equal(seen.looks, TOLD_AT + 1);
});

test('a log that throws does not stop it either', async (t) => {
  const { seen, rounds } = start(t, {
    looks: [() => Promise.reject(new Error('made up')), [failed(1)]],
    log: () => { throw new Error('no log'); },
  });
  await rounds(3);
  assert.equal(seen.looks, 3);
  assert.ok(seen.log.length >= 2, 'both troubles were to be logged');
});

test('a log that throws just when a notification failed does not stop it either', async (t) => {
  let hasFailed = false;
  const { seen, rounds } = start(t, {
    looks: times(5, [failed(1)]),
    call: () => {
      hasFailed = true;
      return Promise.reject(new Error('made up too'));
    },
    log: () => { if (hasFailed) throw new Error('no log'); },
  });
  await rounds(TOLD_AT);
  assert.deepEqual([seen.shown.length, lines(seen, 'made up too').length], [1, 1], 'it was to be logged');
  await rounds(4);
  assert.deepEqual([seen.looks, seen.shown.length], [TOLD_AT + 4, 2], 'it goes on, and tries once more');
});

test('stopped between two looks, also twice: no further look', async (t) => {
  const { seen, stop, rounds } = start(t);
  await rounds(1);
  stop();
  stop();
  await rounds(3);
  assert.equal(seen.looks, 1);
});

test('stopped before the first look: none', async (t) => {
  const { seen, stop, rounds } = start(t);
  stop();
  await rounds(3);
  assert.equal(seen.looks, 0);
});

for (const [name, end] of [
  ['finds news', ({ resolve }) => resolve([ready(1), failed(2)])],
  ['fails', ({ reject }) => reject(new Error('made up'))],
]) {
  test(`stopped during a look that then ${name}: no notification and no further look`, async (t) => {
    const slow = pending();
    const { seen, stop, rounds } = start(t, { looks: [() => slow.promise] });
    await rounds(1);
    assert.equal(seen.looks, 1);
    stop();
    end(slow);
    await settle();
    await rounds(3);
    assert.deepEqual([seen.looks, seen.shown], [1, []]);
  });
}

test('its timer keeps no process alive, before the first look and after it', async (t) => {
  const module = JSON.stringify(new URL('../core/watch.js', import.meta.url));
  // Each timer by itself: the first one, and the one set after a look that the test drives by hand.
  await timersOf(t, {
    everyMs: 60_000,
    what: 'the watch',
    start: `const { watch } = await import(${module});
      watch({ core: { async newConnections() { return []; }, async checkPorts() { return { looks: [], on: [] }; } }, host: { async call() {} }, log() {}, everyMs: 60000 });`,
  });
  // The first has nothing but the timer. The second lives by an interval of its own until the first look.
  for (const [everyMs, before, look] of [[60_000, '', ''], [50, 'const own = setInterval(() => {}, 1000);', 'clearInterval(own);']]) {
    const code = `import { watch } from ${module}; ${before}
      watch({ core: { async newConnections() { ${look} return []; }, async checkPorts() { return { looks: [], on: [] }; } }, host: { async call() {} }, log() {}, everyMs: ${everyMs} });`;
    // A process that the timer keeps alive never ends: a hang (helpers/waiting.js).
    await noted(promisify(execFile)(process.execPath, ['--input-type=module', '-e', code]), `the end of a process with nothing but the watch, every ${everyMs} ms`);
  }
});
