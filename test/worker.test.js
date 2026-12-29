// Issue 1: the plugin loads, shows its status bar item, and says once, on a system
// that is not macOS, that it was tested on macOS only.
// Seam: `activate(orca)` and the manifest. The stand-in below plays Orca.
// Issue 4, task 4.2: from then until `deactivate()` it looks for new connections.
// Issue 4, task 4.3: and in the same time it does a round over the Codespaces each minute (after the news).
// Issue 6, task 6.1: and it tells the person which Codespace has no bot (after the watch).
// Task 6.2: what the watch finds is news for the bot, and the person hears nothing of it.
// Issue 7, task 7.1: and `activate` writes the script that starts the tool server (at the end).
// Issue 53: also in Bun, with a program that was tried; and at each round when the script is gone or names what is gone.
// Issue 65: a start renews an older copy of bin/connect.sh in the records folder once, under the lock of the connection.
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { trackChildren } from './helpers/children.js';
import { programRuns, realPause, settle, stopTimers, untilAtRest, untilInRealTime } from './helpers/clock.js';
import { addRepository, LISTS, makeNoticePlace } from './helpers/notice-place.js';
import { isQuiet, QUIET_TURNS, untilQuiet } from './helpers/quiet.js';
import { note, runToEnd } from './helpers/waiting.js';
import { assertAnswers, BAD, lockFolder, makeOrca, namedIn, NO_RIGHTS, onlyThere, pretendBun, SERVER, writeHanging, writeProgram } from './helpers/tool-programs.js';
import { atEnd, lockRefused, RANGER, temporaryFolder, until } from './helpers/world.js';
import { takeLock } from '../core/store.js';
import { writeLauncher } from '../core/tool-launcher.js';

// The worker makes a core of its own, which works in the home folder. Before the worker is loaded this
// becomes an empty one, so that no look reaches the records and the SSH configuration of a person.
const HOME = mkdtempSync(join(realpathSync(tmpdir()), 'codespaces-for-orca-home-'));
process.env.HOME = HOME;
after(() => rmSync(HOME, { recursive: true, force: true }));
const worker = await import('../worker.mjs');
const activate = worker.default;

const manifest = JSON.parse(
  readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'),
);
const manifestItems = manifest.contributes?.statusBarItems ?? [];

function hostError(code) {
  return Object.assign(new Error(code), { code });
}

const failing = (code) => () => {
  throw hostError(code);
};

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * One start of Orca on `platform`, with what the plugin stored before.
 * `answers` replaces the answer of a method, by name. `before(shown, isBack)` runs while `activate` still waits
 * (`isBack()` says whether it came back), `meanwhile(shown)` after it, before the worker is told to stop. `log` gets
 * what the worker logs.
 * Returns what the person got to see, and what is stored at the moment `activate` resolves:
 * the next start gets only that, as after a real restart.
 */
async function start({ platform, stored = {}, answers = {}, before = () => {}, meanwhile = () => {}, log = () => {} }) {
  const storage = new Map(Object.entries(stored));
  const shown = []; // every notification the plugin asked for
  const bar = new Map(manifestItems.map((item) => [item.id, { ...item }]));

  const orca = {
    log,
    host: {
      async call(method, params) {
        // Orca answers from another process, never in the same turn.
        await nextTurn();
        if (method === 'notifications.show') shown.push(`${params.title}\n${params.body ?? ''}`);
        if (answers[method]) return answers[method](params);
        switch (method) {
          case 'notifications.show':
            return { delivered: true };
          case 'storage.get':
            return { value: storage.get(params.key) ?? null };
          case 'storage.set':
            // Orca keeps JSON, not the object itself.
            storage.set(params.key, JSON.parse(JSON.stringify(params.value)));
            return { ok: true };
          case 'statusBar.update': {
            const item = bar.get(params.id);
            if (!item) throw hostError('invalid_params');
            Object.assign(item, params);
            return { ok: true };
          }
          default:
            throw hostError('unknown_method');
        }
      },
    },
  };

  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  process.on('unhandledRejection', onUnhandled);
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
  let isWell = false;
  let failure;
  const children = trackChildren();
  try {
    let rejectedWith = null;
    let isBack = false;
    const starting = (async () => activate(orca))().catch((error) => {
      rejectedWith = error;
    }).finally(() => (isBack = true));
    await before(shown, () => isBack);
    await starting;
    const result = {
      rejectedWith,
      unhandled,
      shown: [...shown],
      stored: Object.fromEntries(storage),
      bar: [...bar.values()],
    };
    await meanwhile(shown);
    // Node reports a rejection nobody handled a little later: give a call left behind time to fail.
    for (let turn = 0; turn < 5; turn += 1) await nextTurn();
    isWell = true;
    return result;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    worker.deactivate?.();
    Object.defineProperty(process, 'platform', realPlatform);
    // What is at work by then goes on to its end. The next test has the same home folder and the same PATH.
    // After a failure the programs that the start began are ended, so that its work ends too and the
    // failure stays the one that the test tells. A stop while this waits names that failure.
    if (isWell) await untilAtRest();
    else {
      const first = String(failure?.message ?? failure).split('\n')[0];
      const done = note(`the work that a failed start left, ended before the next test (it failed with: ${first})`);
      let reaping = null;
      try {
        await untilAtRest(() => {
          reaping ??= children.reap().finally(() => (reaping = null));
        });
        await reaping;
      } finally {
        done();
      }
    }
    children.stop();
    process.off('unhandledRejection', onUnhandled);
  }
}

function assertIsTheNotice(text) {
  assert.match(text, /macOS/, 'the notice names macOS');
  assert.match(text, /\btested\b/i, 'the notice says that it is about testing');
}

for (const platform of ['darwin', 'linux']) {
  test(`status bar: one item, which says that no Codespace is on (${platform})`, async () => {
    const { bar } = await start({ platform });

    assert.equal(bar.length, 1, 'the plugin has one status bar item');
    assert.equal(bar[0].id, 'codespaces');
    assert.equal(bar[0].text, 'No Codespace on');
    assert.notEqual(bar[0].visible, false, 'the item is not hidden');
  });
}

test('access: the manifest asks for notifications and its own storage, and for nothing else', () => {
  const kinds = (manifest.capabilities ?? []).map((capability) => capability.kind).sort();
  assert.deepEqual(kinds, ['notifications:show', 'storage:own']);
});

for (const platform of ['linux', 'win32']) {
  test(`notice: said at the first start on ${platform}, and not again after a restart`, async () => {
    const first = await start({ platform });
    assert.equal(first.shown.length, 1, 'said one time at the first start');
    assertIsTheNotice(first.shown[0]);

    const second = await start({ platform, stored: first.stored });
    assert.deepEqual(second.shown, [], 'not said again at the second start');

    const third = await start({ platform, stored: second.stored });
    assert.deepEqual(third.shown, [], 'not said again at the third start');
  });
}

test('notice: nothing is said on macOS, where the same start on Linux says it', async () => {
  const mac = await start({ platform: 'darwin' });
  const linux = await start({ platform: 'linux' });

  assert.deepEqual(mac.shown, []);
  assert.equal(linux.shown.length, 1);
});

for (const [name, answer] of [
  ['Orca answers that it was not delivered', () => ({ delivered: false })],
  ['the call fails', failing('unavailable')],
]) {
  test(`notice: when ${name}, the next start says it`, async () => {
    const first = await start({
      platform: 'linux',
      answers: { 'notifications.show': answer },
    });
    assert.equal(first.shown.length, 1, 'the first start tried');

    const second = await start({ platform: 'linux', stored: first.stored });
    assert.equal(second.shown.length, 1, 'the second start says it, since nobody saw the first');
    assertIsTheNotice(second.shown[0]);

    const third = await start({ platform: 'linux', stored: second.stored });
    assert.deepEqual(third.shown, [], 'now it reached the person, so it is not said again');
  });
}

test('notice: silent when the plugin cannot read whether it was said, and the next start says it', async () => {
  const first = await start({
    platform: 'linux',
    answers: { 'storage.get': failing('unavailable') },
  });
  assert.deepEqual(first.shown, [], 'silent while it cannot know');

  const second = await start({ platform: 'linux', stored: first.stored });
  assert.equal(second.shown.length, 1, 'said once it can read that it was not said');
  assertIsTheNotice(second.shown[0]);
});

const METHODS = ['notifications.show', 'storage.get', 'storage.set', 'statusBar.update'];

for (const broken of [...METHODS.map((method) => [method]), METHODS]) {
  const name = broken.length === 1 ? broken[0] : 'every host call';

  test(`failure: ${name} fails, and the worker lives on, keeps its item and recovers`, async () => {
    const answers = Object.fromEntries(broken.map((method) => [method, failing('unavailable')]));

    for (const platform of ['darwin', 'linux']) {
      const { rejectedWith, unhandled, bar } = await start({ platform, answers });
      assert.equal(rejectedWith, null, `activate resolves on ${platform}`);
      assert.deepEqual(unhandled, [], `no unhandled rejection on ${platform}`);
      assert.equal(bar[0]?.text, 'No Codespace on', `the item still says it on ${platform}`);
    }

    // The failure left nothing behind that keeps the notice from being said, once.
    const failed = await start({ platform: 'linux', answers });
    const healthy = await start({ platform: 'linux', stored: failed.stored });
    const later = await start({ platform: 'linux', stored: healthy.stored });
    const reached = broken.includes('notifications.show') ? 0 : failed.shown.length;
    assert.ok(reached + healthy.shown.length >= 1, 'the notice reached the person');
    assert.deepEqual(later.shown, [], 'and is not said after that');
  });
}

// ---- The watch for new connections

/** A home folder with one Codespace on which Orca's server stands, and a PATH with the stand-ins alone. */
async function makeHome(t) {
  const place = await makeNoticePlace(t);
  const { world } = place;
  const links = [
    [world.recordsDir, '.codespaces-for-orca'], [join(world.root, 'home', '.ssh'), '.ssh'], [world.gh, 'bin/gh'], [world.orca, 'bin/orca'],
  ];
  mkdirSync(join(HOME, 'bin'), { recursive: true });
  for (const [target, name] of links) symlinkSync(target, join(HOME, name));
  const { PATH } = process.env;
  process.env.PATH = join(HOME, 'bin');
  t.after(() => {
    process.env.PATH = PATH;
    for (const [, name] of links) rmSync(join(HOME, name), { recursive: true, force: true });
  });
  return place;
}

/**
 * Waits for a condition while the timers stand still. Their time goes on only when the work waits for nothing but a
 * timer (it is quiet, see helpers/quiet.js): then one that waits for a lock tries again, and no program reaches its time limit,
 * because none runs but those that the test holds. Real time moves nothing. With no deadline: see helpers/waiting.js.
 */
async function untilStill(clock, condition, what, held = () => 0) {
  const done = note(what);
  try {
    for (let quiet = 0; !(await condition()); ) {
      await nextTurn();
      quiet = isQuiet(held()) ? quiet + 1 : 0;
      if (quiet === 0) {
        await realPause(5); // the end of what is under way; it decides nothing
      } else if (quiet === QUIET_TURNS) {
        clock.tick(5);
        quiet = 0;
      }
    }
  } finally {
    done();
  }
}

/**
 * Waits until nothing is under way for QUIET_TURNS turns in a row: no program, no request on a file (helpers/quiet.js
 * counts those that process.getActiveResourcesInfo() leaves out) and no real timer. Meanwhile the time goes on only
 * when no program runs: no program's time limit is spent while it runs. With no deadline: see helpers/waiting.js.
 */
async function untilDone(clock) {
  const done = note('nothing to be under way any more, with the time going on while no program runs');
  try {
    for (let quiet = 0; quiet < QUIET_TURNS; ) {
      await nextTurn();
      quiet = isQuiet() && !process.getActiveResourcesInfo().includes('Timeout') ? quiet + 1 : 0;
      if (quiet > 0) continue;
      await realPause(10); // the end of what is under way; it decides nothing
      if (!programRuns()) clock.tick(5);
    }
  } finally {
    done();
  }
}

/**
 * Moves the time on by `ms`, to the next pass of the two loops that look each 15 seconds (the watch and the
 * news), and waits until both have ended it. No program of theirs runs then, so the time can go on.
 * With `isHeld` one of them may stay in its pass.
 */
async function nextPass(clock, ms, isHeld = () => false) {
  const before = clock.timesSet(15_000);
  clock.tick(ms);
  await untilStill(clock, () => clock.timesSet(15_000) - before >= (isHeld() ? 1 : 2), 'the end of the pass', () => (isHeld() ? 1 : 0));
}
const portsWereSeen = ({ world }) => world.calls().some(({ kind }) => kind === 'ports');

for (const [name, options] of [
  ['as usual', { platform: 'darwin' }],
  ['also when the notice about the system failed', { platform: 'linux', answers: { 'storage.get': failing('unavailable') } }],
]) {
  test(`watch: activate starts it, ${name}; it looks at nothing at once, adds the project after 15 seconds, and tells the person nothing`, async (t) => {
    const place = await makeHome(t);
    const [one] = place.all;
    const clock = stopTimers(t);
    const { unhandled } = await start({
      ...options,
      async meanwhile(shown) {
        clock.tick(14_999);
        await untilQuiet('the end of what the tick began'); // a look that it began has started its programs, and they wrote themselves down
        assert.deepEqual([place.asked(), shown], [[], []], 'nothing before the time');
        await nextPass(clock, 1);
        assert.deepEqual([portsWereSeen(place), shown], [true, []]);
      },
    });
    assert.deepEqual(unhandled, []);
    assert.equal((await place.record(one)).connected?.path, one.path);
  });
}

test('watch: deactivate stops it, also twice, and activate can start it again', async (t) => {
  const place = await makeHome(t);
  const [one] = place.all;
  const clock = stopTimers(t);
  const stopped = async (shown) => {
    worker.deactivate();
    worker.deactivate();
    clock.tick(60_000);
    await untilQuiet('the end of what the tick began');
    assert.deepEqual([place.asked(), shown], [[], []]);
  };
  await start({ platform: 'darwin', meanwhile: stopped });
  await start({
    platform: 'darwin',
    async meanwhile(shown) {
      await nextPass(clock, 15_000);
      const asked = place.asked().filter((line) => line.startsWith('orca ') && line !== 'orca orchestration send');
      assert.deepEqual(asked, ['orca bot list', ...LISTS, addRepository(one)], 'one look, from the second start');
      assert.deepEqual([portsWereSeen(place), shown], [true, []]);
    },
  });
});

test('watch: it goes on while Orca has not answered about the notice on the system, and deactivate in that time ends it for good', async (t) => {
  const place = await makeHome(t);
  const [one] = place.all;
  const answer = Promise.withResolvers();
  const asked = Promise.withResolvers();
  const clock = stopTimers(t);
  await start({
    platform: 'linux',
    answers: {
      'storage.get': () => {
        asked.resolve();
        return answer.promise;
      },
    },
    async before() {
      await asked.promise; // now `activate` waits for that answer
      worker.deactivate();
      answer.resolve({ value: true });
    },
    async meanwhile(shown) {
      clock.tick(60_000);
      await untilQuiet('the end of what the tick began');
      assert.deepEqual([place.asked(), shown], [[], []], 'no look after it');
    },
  });

  const later = Promise.withResolvers();
  const askedLater = Promise.withResolvers();
  await start({
    platform: 'linux',
    answers: {
      'storage.get': () => {
        askedLater.resolve();
        return later.promise;
      },
    },
    async before() {
      try {
        await askedLater.promise;
        await nextPass(clock, 15_000);
        assert.ok((await place.record(one)).connected, 'while that answer is still missing');
      } finally {
        later.resolve({ value: true });
      }
    },
  });
});

// ---- The news

test('news: activate starts it, a Codespace without a bot is told after 15 seconds, and deactivate ends it', async (t) => {
  const place = await makeHome(t);
  const [one] = place.all;
  place.orca({ hosts: [], environments: [] }); // the watch for new connections has nothing to tell
  // As before 6.1, and GitHub showed it just now.
  await place.note(one, { kind: undefined, bot: undefined, lastSeen: { state: 'Available', at: new Date().toISOString() } });
  const clock = stopTimers(t);
  const quiet = async (shown, ms, what) => {
    clock.tick(ms);
    await untilQuiet('the end of what the tick began');
    assert.deepEqual(shown, [], what);
  };
  await start({
    platform: 'darwin',
    async meanwhile(shown) {
      worker.deactivate();
      await quiet(shown, 60_000, 'ended before the first pass');
    },
  });
  const { unhandled } = await start({
    platform: 'darwin',
    async meanwhile(shown) {
      await quiet(shown, 14_999, 'nothing before the time');
      await nextPass(clock, 1);
      const [text, ...more] = shown;
      assert.ok(text && more.length === 0, `one notification, and not ${shown.length}`);
      for (const part of [one.repository, 'bot']) assert.ok(text.includes(part), `"${part}" in: ${text}`);
      assert.ok((await place.record(one)).news, 'it is noted');
    },
  });
  assert.deepEqual(unhandled, []);
});

test('news, from end to end: the watch finds a connection, and its bot gets one letter, however long that one is on its way', async (t) => {
  const place = await makeHome(t);
  const { world, all: [one] } = place;
  const SEND = 'orca orchestration send';
  const letters = () => world.journal().filter(({ command }) => command === 'orchestration send');
  world.change((state) => { state.holdAt = SEND; });
  const clock = stopTimers(t);
  const { unhandled } = await startStill(clock, {
    atEnd: () => world.release(SEND), // else a failure on the way leaves the letter there
    async meanwhile(shown) {
      const isHeld = () => letters().length > 0;
      await nextPass(clock, 15_000, isHeld); // the watch finds the connection
      if (!isHeld()) await nextPass(clock, 15_000, isHeld); // the news can have looked just before that
      assert.equal(letters().length, 1, 'the letter is on its way');
      await nextPass(clock, 15_000, isHeld);
      // A second pass would have written its letter down by the time all else is quiet, also when it is held too.
      await untilQuiet('the end of what the tick began', { held: () => 1, unless: () => letters().length > 1 });
      assert.equal(letters().length, 1, 'no second pass while the first one is at work');

      const before = clock.timesSet(15_000);
      world.release(SEND);
      await untilStill(clock, () => clock.timesSet(15_000) > before, 'the end of the pass with the letter');
      await nextPass(clock, 15_000);
      const [{ argv }, ...more] = letters();
      assert.deepEqual([more, shown], [[], []], 'told once, and to the bot alone');
      const after = (flag) => argv[argv.indexOf(flag) + 1];
      assert.equal(after('--to'), `bot:${RANGER.id}`);
      for (const part of [one.host, one.repository, one.path, one.environment]) assert.ok(after('--body').includes(part), `"${part}" in: ${after('--body')}`);
    },
  });
  assert.deepEqual(unhandled, []);
});

// ---- The round of each minute

/**
 * A home folder with one Codespace whose stop somebody asked for, and whose process died: "stopping" and
 * the order stand in its record. `isOff`: GitHub had stopped it by then, so no order has to go out.
 */
async function makeUnfinishedStop(t, { isOff = false } = {}) {
  const place = await makeHome(t);
  const { world, all: [one] } = place;
  place.orca({ hosts: [], environments: [] }); // the watch for new connections has nothing to do
  world.change((state) => {
    state.allows = ['POST'];
    state.courses.stop = [[0, 'Shutdown']]; // the clock of this GitHub stands still
  });
  if (isOff) world.turnOff(one.name);
  const order = { id: 'a1b2c3d4e5f60718', want: 'stop', at: new Date(Date.now() - 60_000).toISOString(), by: 'person', code: 'asked', text: 'Somebody asked for the stop.' };
  await place.note(one, { power: 'stopping', order: { ...order, lastUsedAt: world.onGitHub()[0].last_used_at } });
  return {
    ...place,
    one,
    isDone: async () => (await place.record(one)).power === 'off',
    /** Each round begins with GitHub's list, and nothing else asks for it. */
    rounds: () => world.calls().filter((call) => call.method === 'GET' && call.path === 'user/codespaces').length,
  };
}

/** As `start`, with timers that stand still in `meanwhile`: they are let go at its end, whatever happens there, after `atEnd`. */
const startStill = (clock, options) =>
  start({
    platform: 'darwin',
    ...options,
    meanwhile: async (shown) => {
      try {
        await options.meanwhile(shown);
      } finally {
        options.atEnd?.();
        clock.letGo();
      }
    },
  });

test('round: a stop that was cut off is ended by the worker after a minute, and not before', async (t) => {
  const place = await makeUnfinishedStop(t);
  const { world, one } = place;
  const clock = stopTimers(t);
  const begun = Date.now();
  const { unhandled } = await startStill(clock, {
    async meanwhile() {
      clock.tick(59_999);
      await untilQuiet('the end of what the tick began');
      assert.deepEqual([world.calls(), (await place.record(one)).power], [[], 'stopping'], 'nothing before the time');
      clock.tick(1);
      await untilStill(clock, () => world.stops().length > 0, 'the stop to go out');
      await untilStill(clock, async () => {
        if (await place.isDone()) return true;
        // Between two looks at GitHub are 5 seconds. Not while a program runs, for it has a time limit.
        if (!programRuns()) clock.tick(1_000);
        return false;
      }, 'the word "off"');
    },
  });
  assert.deepEqual(unhandled, []);
  assert.deepEqual([world.stops().length, world.starts().length, world.onGitHub()[0].state], [1, 0, 'Shutdown']);
  const { order, reason, stoppedAt, kept } = await place.record(one);
  assert.deepEqual([order, reason.code, kept], [undefined, 'asked', ['as it is']]);
  const ended = Date.now();
  assert.ok(begun <= Date.parse(stoppedAt) && Date.parse(stoppedAt) <= ended, `${stoppedAt} lies in the test, from ${new Date(begun).toISOString()} to ${new Date(ended).toISOString()}`);
});

test('round: one that fails is logged, and ends neither the worker nor the rounds after it', async (t) => {
  const place = await makeUnfinishedStop(t, { isOff: true });
  const { recordsDir } = place.world;
  const clock = stopTimers(t);
  const logged = [];
  const { unhandled, rejectedWith } = await startStill(clock, {
    log: (text) => logged.push(String(text)),
    async meanwhile() {
      // The folder of the records cannot be read for a while: the whole round fails.
      renameSync(recordsDir, `${recordsDir} aside`);
      writeFileSync(recordsDir, 'no folder');
      const lines = () => logged.filter((line) => line.includes('.codespaces-for-orca')).length;
      await nextPass(clock, 59_999);
      const before = lines(); // of the loops that look each 15 seconds. The same trouble gives no other
      assert.ok(before > 0);
      clock.tick(1);
      await untilStill(clock, () => lines() > before, 'a line of the round');
      assert.equal(place.rounds(), 0);
      rmSync(recordsDir);
      renameSync(`${recordsDir} aside`, recordsDir);
      clock.tick(60_000);
      await untilStill(clock, place.isDone, 'the next round to do its work');
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
});

test('round: deactivate ends it, twice and also in the middle of one, and activate starts it again', async (t) => {
  const place = await makeUnfinishedStop(t, { isOff: true });
  const { world } = place;
  const clock = stopTimers(t);
  const noMore = async (count) => {
    worker.deactivate();
    worker.deactivate();
    clock.tick(120_000);
    await untilQuiet('the end of what the tick began', { unless: () => place.rounds() > count });
    assert.equal(place.rounds(), count, 'no new round');
  };
  await start({ platform: 'darwin', meanwhile: () => noMore(0) }); // the timers go on standing still

  world.change((state) => { state.holdCall = { number: 1, when: 'after' }; });
  await startStill(clock, {
    async meanwhile() {
      clock.tick(59_999);
      // A round that came now would be held at its first call, after it was written down.
      await untilQuiet('the end of what the tick began', { unless: () => place.rounds() > 0 });
      assert.equal(place.rounds(), 0, 'a minute from the second start, and not from the first');
      clock.tick(1);
      await untilStill(clock, () => existsSync(join(world.childOptions.github, 'reached-call')), 'the round after the second start');
      worker.deactivate();
      world.release('call');
      await untilDone(clock); // while it is at work on this Codespace, a new round would leave it out
      await noMore(1);
    },
  });
});

// ---- The launcher of the tool server

// Each `activate` writes it into the home folder. `makeHome` puts a link where that folder is, so each
// test, also those above, begins without it.
beforeEach(() => rmSync(join(HOME, '.codespaces-for-orca'), { recursive: true, force: true }));

test('launcher: after activate it is in the home folder, and runs the server beside this worker with the program of the worker', async (t) => {
  const logged = [];
  const { rejectedWith, unhandled } = await start({ platform: 'darwin', log: (text) => logged.push(String(text)) });
  assert.deepEqual([rejectedWith, unhandled, logged], [null, [], []]);
  const launcher = join(HOME, '.codespaces-for-orca', 'bin', 'tools.sh');
  assert.ok(existsSync(launcher), 'the launcher is there');

  // What runs in the end tells it itself, before the server begins.
  const [probe, report] = ['probe.mjs', 'report.json'].map((name) => join(HOME, name));
  t.after(() => [probe, report].forEach((file) => rmSync(file, { force: true })));
  writeFileSync(probe, `
    import { writeFileSync } from 'node:fs';
    const { execPath, argv, env } = process;
    writeFileSync(${JSON.stringify(report)}, JSON.stringify([execPath, argv.slice(1), env.ELECTRON_RUN_AS_NODE]));
  `);
  const { status, stdout, stderr } = await runToEnd(launcher, [], {
    env: { HOME, PATH: '/usr/bin:/bin', NODE_OPTIONS: `--import=${pathToFileURL(probe)}` },
  });
  assert.deepEqual([status, stdout], [0, ''], stderr);
  assert.deepEqual(JSON.parse(readFileSync(report, 'utf8')), [process.execPath, [fileURLToPath(new URL('../bin/server.js', import.meta.url))], '1'],
    'the program of the worker runs the server, with ELECTRON_RUN_AS_NODE');
});

test('launcher: when it cannot be written, activate logs that and goes through, and the watch still adds the project', async (t) => {
  const place = await makeHome(t);
  const [one] = place.all;
  const inTheWay = join(place.world.recordsDir, 'bin');
  writeFileSync(inTheWay, 'no folder');
  const clock = stopTimers(t);
  const logged = [];
  const { rejectedWith, unhandled } = await start({
    platform: 'darwin',
    log: (text) => logged.push(String(text)),
    async meanwhile() {
      // The timers stand still, so no other part of the worker had anything to log yet.
      assert.equal(logged.length, 1, `one line in the log: ${JSON.stringify(logged)}`);
      assert.match(logged[0], /tools/i, 'it says what could not be written');
      await nextPass(clock, 15_000);
      assert.ok(portsWereSeen(place));
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  assert.equal((await place.record(one)).connected?.path, one.path);
  assert.equal(readFileSync(inTheWay, 'utf8'), 'no folder', 'what was in the way is still there');
});

// ---- The same in Bun, and with another copy of the plugin (issue 53)

const RECORDS = join(HOME, '.codespaces-for-orca');
const LAUNCHER = join(RECORDS, 'bin', 'tools.sh');
const isOurs = () => namedIn(LAUNCHER)?.server === SERVER;
const scriptText = () => (existsSync(LAUNCHER) ? readFileSync(LAUNCHER, 'utf8') : null);

/** Another copy of the plugin that works, in a folder whose name has a quote. `write` makes the script as that copy does. */
async function makeOtherCopy(t) {
  const folder = join(await temporaryFolder(t), "somebody's copy");
  const program = writeProgram(join(folder, 'program'), 'node');
  const server = join(folder, 'server.js');
  writeFileSync(server, '');
  return { program, server, write: () => writeLauncher({ dir: RECORDS, program, server }) };
}

/** Waits for what the test itself writes while a worker runs with stopped timers. The worker can have the lock then, and who waits for a lock sleeps by the clock of the test. */
async function keepGoing(clock, writing) {
  let isOver = false;
  const done = writing.finally(() => { isOver = true; });
  done.catch(() => {}); // whoever waits for it below gets the error
  await untilStill(clock, () => isOver, 'the script that the test writes');
  return done;
}
/**
 * Waits for the script of this copy, and until the worker is done with it: the script is in place a moment before
 * its lock is free. Writing the same script once more waits for that lock and changes nothing.
 */
async function untilOurs(clock, what) {
  await untilStill(clock, isOurs, what);
  await keepGoing(clock, writeLauncher({ dir: RECORDS, ...namedIn(LAUNCHER) }));
  await untilDone(clock);
}

for (const [layout, platform] of [['mac', 'darwin'], ['linux', 'linux']]) {
  test(`launcher: in Bun, with Orca as on ${layout}, the script of an older version makes room for one that runs this server with Orca's own program, also when a Node is on the PATH`, async (t) => {
    const folder = await temporaryFolder(t);
    const orca = makeOrca(folder, layout);
    writeProgram(join(folder, 'bin', 'node'), 'node');
    onlyThere(t, { PATH: [join(folder, 'bin')], resources: orca.resources });
    await (await makeOtherCopy(t)).write();
    pretendBun(t);
    const { rejectedWith, unhandled } = await start({ platform, meanwhile: () => until(isOurs, 'the script of this copy') });
    assert.deepEqual([rejectedWith, unhandled], [null, []]);
    const { program } = namedIn(LAUNCHER);
    assert.ok(orca.programs.includes(program), `Orca's own program, and not ${program}`);
    await assertAnswers(LAUNCHER, join(folder, 'home'));
    assert.deepEqual(orca.opened(), [], 'Orca was never opened as an app');
  });
}

for (const kind of [null, ...BAD]) {
  test(`launcher: in Bun, a program that ${kind ?? 'is not there'} is passed over, Orca's own and the first Node on the PATH, and the next Node is taken`, async (t) => {
    const folder = await temporaryFolder(t);
    const [first, second] = ['first', 'second'].map((name) => join(folder, name, 'node'));
    const orca = kind && makeOrca(folder, 'mac', kind);
    if (kind) writeProgram(first, kind);
    writeProgram(second, 'node');
    onlyThere(t, { PATH: [first, second].map((file) => join(file, '..')), resources: orca?.resources });
    pretendBun(t);
    await start({ platform: 'darwin', meanwhile: () => until(isOurs, 'the script') });
    assert.equal(namedIn(LAUNCHER).program, second);
    await assertAnswers(LAUNCHER, join(folder, 'home'));
  });
}

test('launcher: in Bun with no program that can run the server, activate goes through, the log says it in one line however many rounds follow, and there is no script until such a program is there', async (t) => {
  const folder = await temporaryFolder(t);
  const node = writeProgram(join(folder, 'node'), 'has no node:sqlite');
  onlyThere(t, { PATH: [folder] });
  pretendBun(t);
  const clock = stopTimers(t);
  const logged = [];
  const { rejectedWith, unhandled } = await startStill(clock, {
    log: (text) => logged.push(String(text)),
    async meanwhile() {
      const lines = () => logged.filter((line) => /tools/i.test(line));
      await untilStill(clock, () => lines().length > 0, 'a line in the log');
      for (let round = 0; round < 3; round += 1) {
        clock.tick(60_000);
        await untilDone(clock);
      }
      assert.equal(lines().length, 1, `one line: ${JSON.stringify(logged)}`);
      assert.equal(scriptText(), null);

      writeProgram(node, 'node');
      clock.tick(60_000);
      await untilStill(clock, isOurs, 'the script, now that there is a program');
      assert.equal(namedIn(LAUNCHER).program, node, 'the script names the program that is there now');
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
});

test('launcher: in Bun with no program that can run the server, a script that works stays as it was, at the start and at the rounds', async (t) => {
  onlyThere(t, { PATH: [await temporaryFolder(t)] });
  await (await makeOtherCopy(t)).write();
  const before = scriptText();
  pretendBun(t);
  const clock = stopTimers(t);
  const { rejectedWith, unhandled } = await startStill(clock, {
    async meanwhile() {
      await untilDone(clock);
      clock.tick(60_000);
      await untilDone(clock);
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  assert.equal(scriptText(), before);
});

test('launcher: in Bun, with the script of another copy that works and no program at the start, the rounds go on trying until this copy wrote its own once, and then leave a working one of another copy alone', async (t) => {
  const folder = await temporaryFolder(t);
  onlyThere(t, { PATH: [folder] });
  const other = await makeOtherCopy(t);
  await other.write();
  const before = scriptText();
  pretendBun(t);
  const clock = stopTimers(t);
  const round = async () => {
    clock.tick(60_000);
    await untilDone(clock);
  };
  const { unhandled } = await startStill(clock, {
    async meanwhile() {
      await untilDone(clock);
      await round();
      assert.equal(scriptText(), before, 'no program yet');

      const node = writeProgram(join(folder, 'node'), 'node');
      clock.tick(60_000);
      await untilOurs(clock, 'the script of this copy, now that there is a program');
      assert.equal(namedIn(LAUNCHER).program, node);

      await keepGoing(clock, other.write());
      for (let i = 0; i < 2; i += 1) await round();
      assert.equal(scriptText(), before, 'left alone after that');
    },
  });
  assert.deepEqual(unhandled, []);
});

test('launcher: in Bun, activate comes back in time although three programs hang, and none of them outlives the search', async (t) => {
  const folder = await temporaryFolder(t);
  const folders = ['first', 'second', 'third'].map((name) => join(folder, name));
  const hanging = folders.map((each) => writeHanging(t, join(each, 'node')));
  onlyThere(t, { PATH: folders });
  pretendBun(t);
  const clock = stopTimers(t);
  const { rejectedWith, unhandled } = await start({
    platform: 'darwin',
    // Orca gives a worker 10 seconds for it. The worker comes back after 5 seconds of its timers, and not sooner:
    // each program that hangs costs 5 seconds of them too, so a worker that waited for the search would need 15.
    async before(shown, isBack) {
      await untilInRealTime(() => hanging[0].alive().length > 0, 'the search to start the first program');
      clock.tick(4_999);
      await settle();
      assert.equal(isBack(), false, 'activate is still under way after 4999 ms');
      clock.tick(1);
      await settle();
      assert.equal(isBack(), true, 'activate came back after 5 seconds, while the search goes on');
      assert.deepEqual(hanging[2].started(), [], 'the third program was not tried yet');
    },
    async meanwhile() {
      for (const next of hanging.slice(1)) {
        await untilInRealTime(() => next.alive().length > 0, 'the search to start the next program');
        clock.tick(5_000);
      }
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  await until(() => hanging.every(({ alive }) => alive().length === 0), 'the end of the programs that hang');
});

test('launcher: when its folder cannot be written, the log says it once however many rounds follow', { skip: NO_RIGHTS }, async (t) => {
  mkdirSync(join(RECORDS, 'bin'), { recursive: true, mode: 0o700 });
  lockFolder(t, join(RECORDS, 'bin'));
  onlyThere(t, { PATH: [await temporaryFolder(t)] });
  const clock = stopTimers(t);
  const logged = [];
  await startStill(clock, {
    log: (text) => logged.push(String(text)),
    async meanwhile() {
      const lines = () => logged.filter((line) => line.includes('EACCES'));
      await untilStill(clock, () => lines().length > 0, 'a line in the log');
      for (let round = 0; round < 3; round += 1) {
        clock.tick(60_000);
        await untilDone(clock);
      }
      assert.equal(logged.length, 1, `one line: ${JSON.stringify(logged)}`);
    },
  });
});

test('launcher: a script that lost its right to be started gets it back at a start of the worker', async () => {
  await start({ platform: 'darwin' });
  chmodSync(LAUNCHER, 0o600);
  await start({ platform: 'darwin' });
  assert.equal((statSync(LAUNCHER).mode & 0o777).toString(8), '700');
});

test('launcher: a start in Node writes the script with its own server, also when that of another copy works', async (t) => {
  await (await makeOtherCopy(t)).write();
  await start({ platform: 'darwin' });
  assert.deepEqual(namedIn(LAUNCHER), { program: process.execPath, server: SERVER });
});

for (const engine of ['Node', 'Bun']) {
  /** A worker of this engine whose script is written, with timers that stand still. `program` is what the script has to name. */
  const running = async (t, meanwhile) => {
    const folder = await temporaryFolder(t);
    const node = engine === 'Bun' && writeProgram(join(folder, 'node'), 'node');
    onlyThere(t, { PATH: [folder] });
    if (node) pretendBun(t);
    const clock = stopTimers(t);
    const { unhandled } = await startStill(clock, {
      async meanwhile() {
        await untilOurs(clock, 'the script of the start');
        await meanwhile({ clock, program: node || process.execPath });
      },
    });
    assert.deepEqual(unhandled, []);
  };

  test(`launcher: in ${engine}, a round writes it anew when it is missing or names what is gone`, async (t) => {
    const cases = {
      'no script': () => rmSync(LAUNCHER),
      'its server is gone': async (clock) => {
        const { server, write } = await makeOtherCopy(t);
        await keepGoing(clock, write());
        rmSync(server);
      },
      'its program is gone': async (clock) => {
        const { program, write } = await makeOtherCopy(t);
        await keepGoing(clock, write());
        rmSync(program);
      },
      'a text that names neither': () => writeFileSync(LAUNCHER, '#!/bin/sh\necho "made up"\n'),
    };
    await running(t, async ({ clock, program }) => {
      for (const [what, make] of Object.entries(cases)) {
        await make(clock);
        assert.ok(!isOurs(), what);
        clock.tick(60_000);
        await untilOurs(clock, `the script after: ${what}`);
        assert.deepEqual(namedIn(LAUNCHER), { program, server: SERVER }, what);
      }
    });
  });

  test(`launcher: in ${engine}, the rounds leave that of another copy alone as long as it works`, async (t) => {
    const other = await makeOtherCopy(t);
    await running(t, async ({ clock }) => {
      await keepGoing(clock, other.write());
      const before = scriptText();
      for (let round = 0; round < 2; round += 1) {
        clock.tick(60_000);
        await untilDone(clock);
      }
      assert.equal(scriptText(), before);

      rmSync(other.server);
      clock.tick(60_000);
      await untilStill(clock, isOurs, 'the script, now that the other copy is gone');
    });
  });
}

// ---- The copy of the connection script (issue 65)

// After an update of the plugin, a copy from the older version may let a connection through that the new one refuses.
// With no Codespace there is no check that renews it, so the start of the worker does, once.
const SCRIPT = readFileSync(new URL('../bin/connect.sh', import.meta.url));
const COPY = join(RECORDS, 'connect.sh');
const CONNECTION_LOCK = join(RECORDS, 'connection.lock');
const OLDER = Buffer.from(SCRIPT.toString('utf8').replace('#!/bin/bash\n', '#!/bin/bash\n# An older version of this script.\n'));
const copyIsNew = () => existsSync(COPY) && readFileSync(COPY).equals(SCRIPT);

function writeCopy(content) {
  mkdirSync(RECORDS, { recursive: true, mode: 0o700 });
  writeFileSync(COPY, content, { mode: 0o700 });
}

/**
 * Waits in real time while the timers stand still, with no deadline (helpers/waiting.js). The watch and the
 * news look first after 15 seconds of the timers: while they stand still, what comes can only come from the start.
 */
async function whileStill(condition, what) {
  const done = note(what);
  try {
    while (!(await condition())) await realPause(10);
  } finally {
    done();
  }
}

/** No program can be found, so nothing that the worker does at its start reaches a real gh, ssh or orca. */
const noPrograms = async (t) => onlyThere(t, { PATH: [await temporaryFolder(t)] });

/**
 * After the start, moves the stopped timers on through the first half second, 10 ms at a time, each step followed by
 * the end of the work on files that it began: so a write that the start puts on a timer, also one set only after a
 * read, has come by then. The watch and the news look first after 15 seconds.
 */
async function firstHalfSecond(clock) {
  await untilQuiet('the end of the start');
  for (let ms = 10; ms <= 500; ms += 10) {
    clock.tick(10);
    await untilQuiet(`the end of what came ${ms} ms after the start`);
  }
}

// A few seconds after `activate` resolves count as the start: the renewal may go on beside it, as the launcher's search does.
test('connection script: with no Codespace at all, a start renews a copy from an older version, a few seconds at the most after activate', async (t) => {
  await noPrograms(t);
  writeCopy(OLDER);
  stopTimers(t);
  // No program can be found and the timers stand still: the start has nothing to run. One that it starts all the
  // same, such as a sleeper, would keep this process from being at rest; here it is named, and then ended.
  const children = trackChildren(t);
  atEnd(t, () => children.reap());
  const noChild = () => assert.deepEqual(children.started(), [], 'the start ran no program');
  const { rejectedWith, unhandled } = await start({
    platform: 'darwin',
    async meanwhile() {
      noChild();
      // The timers stand still, so after the start nothing else comes that could renew it: no watch, no news.
      await untilAtRest(noChild);
      assert.ok(copyIsNew(), 'the copy is the same as bin/connect.sh once the start is at rest');
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  assert.deepEqual([children.started(), children.alive()], [[], []], 'nothing was started by the start or its end, and nothing is left');
  assert.ok(readFileSync(COPY).equals(SCRIPT), 'the copy is bin/connect.sh, byte for byte');
  assert.equal((statSync(COPY).mode & 0o777).toString(8), '700');
});

test('connection script: when there is no copy, a start makes none', async (t) => {
  await noPrograms(t);
  const clock = stopTimers(t); // so that no watch and no news can come
  const { rejectedWith, unhandled } = await start({ platform: 'darwin', meanwhile: () => firstHalfSecond(clock) });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  assert.equal(existsSync(COPY), false);
});

test('connection script: a copy that is already the same as bin/connect.sh is not written again', async (t) => {
  await noPrograms(t);
  writeCopy(SCRIPT);
  const before = statSync(COPY);
  await realPause(20); // a write now would give another time of change
  const clock = stopTimers(t); // so that no watch and no news can come
  const { rejectedWith, unhandled } = await start({ platform: 'darwin', meanwhile: () => firstHalfSecond(clock) });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
  const now = statSync(COPY);
  assert.deepEqual([now.ino, now.mtimeMs], [before.ino, before.mtimeMs], 'the same file, not changed');
  assert.ok(readFileSync(COPY).equals(SCRIPT));
});

test('connection script: the start renews the old copy only under the lock of the connection, and waits while somebody else has it', async (t) => {
  await noPrograms(t);
  writeCopy(OLDER);
  const lock = await takeLock(CONNECTION_LOCK, 0);
  atEnd(t, () => { if (lock.isOpen) lock.close(); });
  const asked = lockRefused(t, CONNECTION_LOCK);
  const { ino, mtimeMs } = statSync(COPY);
  const clock = stopTimers(t);
  const { rejectedWith, unhandled } = await start({
    platform: 'darwin',
    // While `activate` may still wait for the lock: it must not wait until the test lets go of it.
    async before() {
      // A renewal that does not ask for the lock ends this wait too, and the next line fails.
      await whileStill(() => asked() || copyIsNew(), 'the worker to ask for the lock of the connection');
      // Refused, the worker waits for its next try on the timers, which stand still. Once nothing is under way,
      // a write that does not wait for the lock is done, and one that waits has not begun.
      await untilAtRest();
      assert.ok(readFileSync(COPY).equals(OLDER), 'the old copy stays while somebody else has the lock');
      const now = statSync(COPY);
      assert.deepEqual([now.ino, now.mtimeMs], [ino, mtimeMs], 'nothing was written to the copy before the lock is free');
      lock.close();
      clock.tick(25); // the longest pause between two tries for a lock (core/store.js)
    },
    async meanwhile() {
      await untilAtRest();
      assert.ok(copyIsNew(), 'the copy is renewed once the lock is free');
    },
  });
  assert.deepEqual([rejectedWith, unhandled], [null, []]);
});
