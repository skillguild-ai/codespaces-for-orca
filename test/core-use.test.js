// Issue 7, task 7.2: the hours of this month and what they cost (spec time-and-cost, "Cost is told"; interface
// 7.2, A). Seam: the looks of `createCore(...)`: list, look, round, start, stop and the creation, by the clock
// of the test, and `use` in the record that they leave. Each expected number is worked out by hand here, from
// GitHub's list prices: 2 cores 0.18 and 4 cores 0.36 US dollars an hour.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { elsewhere, FOUR_CORES, gitHubTime, HOUR, machine, makeWorld, MINUTE, SECOND, START, TWO_CORES } from './helpers/world.js';

// Here a month begins 13 hours earlier than in UTC, so that a month by the time of the computer shows.
process.env.TZ = 'Pacific/Auckland';

const test = (name, work) => it(name, { timeout: 120_000 }, work);

/** One Codespace of the plugin, on GitHub in this state, at this time. Its record is from before there was `use`. */
async function make(t, { state = 'Available', at = START, record = {}, ...options } = {}) {
  const mine = elsewhere(7);
  const world = await makeWorld(t, { codespaces: [mine], allows: [], ...options });
  const own = {
    world, id: mine.id, name: mine.name,
    record: async () => (await world.records.read(mine.id)).record,
    /** GitHub says this state from now on. */
    is: (next) => (next === 'Shutdown' ? world.turnOff(mine.name) : world.setCodespace(mine.name, { state: next, retention_expires_at: null })),
    hasSize: (size) => world.setCodespace(mine.name, { machine: size }),
    /** Stopped and started again just now, and nobody saw it off. With a size: GitHub names this one from now on. */
    restarts: (...size) => world.setCodespace(mine.name, { state: 'Available', retention_expires_at: null, last_used_at: gitHubTime(world.now()), ...(size.length > 0 && { machine: size[0] }) }),
    clock: (time) => world.pass(Date.parse(time) - world.now()),
    /** So long later one look, from another process each time. Gives the record. */
    async look(later = 0) {
      world.pass(later);
      await world.core().look(mine.name);
      return own.record();
    },
  };
  own.clock(at);
  own.is(state);
  await world.records.change(mine.id, () => ({ id: mine.id, name: mine.name, displayName: mine.display_name, power: state === 'Shutdown' ? 'off' : 'on', ...record }));
  return own;
}

function assertUse(record, { month = '2026-12', onMs = 0, unseenMs = 0, dollars = 0 }, what = '') {
  const { dollars: cost, ...rest } = record.use ?? {};
  assert.deepEqual(rest, { month, onMs, unseenMs }, what);
  if (dollars === null) assert.equal(cost, null, `the price is not known ${what}`);
  else assert.ok(typeof cost === 'number' && Math.abs(cost - dollars) < 1e-9, `${dollars} dollars, got ${inspect(cost)} ${what}`);
}
const assertNone = (record, what) => assert.ok(!('use' in record), `no use before there is a time to add ${what}: ${inspect(record.use)}`);

describe('the hours of a month', { concurrency: 6 }, () => {
  test('looks at most 5 minutes apart: the time between them counts, at the price of the size; nothing before there is a time', async (t) => {
    const own = await make(t);
    assertNone(await own.look(), 'at the first look');
    assertNone(await own.look(), 'at the same moment');
    // 4 minutes at 0.18 an hour are 0.012, and 5 more minutes 0.015.
    assertUse(await own.look(4 * MINUTE), { onMs: 4 * MINUTE, dollars: 0.012 });
    assertUse(await own.look(5 * MINUTE), { onMs: 9 * MINUTE, dollars: 0.027 });
    assertUse(await own.look(), { onMs: 9 * MINUTE, dollars: 0.027 }, 'and nothing counts twice');
  });

  test('a longer gap counts apart, without a price, and the watched time goes on after it', async (t) => {
    const own = await make(t);
    await own.look();
    await own.look(2 * MINUTE);
    assertUse(await own.look(5 * MINUTE + SECOND), { onMs: 2 * MINUTE, unseenMs: 301_000, dollars: 0.006 });
    await own.look(3 * HOUR);
    // 301 seconds and 3 hours; 2 and 3 watched minutes at 0.003 a minute.
    assertUse(await own.look(3 * MINUTE), { onMs: 5 * MINUTE, unseenMs: 11_101_000, dollars: 0.015 });
  });

  for (const [first, second, near, far] of [
    ['Available', 'Shutdown', 'on', 'unseen'],
    ['Queued', 'Available', 'on', 'unseen'],
    ['Shutdown', 'Available', null, 'unseen'],
    ['Shutdown', 'Shutdown', null, null],
  ]) {
    test(`first ${first}, then ${second}: ${near ?? 'nothing'} for 3 minutes, ${far ?? 'nothing'} for 3 hours`, async (t) => {
      for (const [gap, counts] of [[3 * MINUTE, near], [3 * HOUR, far]]) {
        const own = await make(t, { state: first });
        await own.look();
        own.world.pass(gap);
        own.is(second);
        const record = await own.look();
        if (counts === 'on') assertUse(record, { onMs: gap, dollars: 0.009 });
        else if (counts === 'unseen') assertUse(record, { unseenMs: gap });
        else assertNone(record, `after ${gap / MINUTE} minutes`);
      }
    });
  }

  test('"Unknown" and "Unavailable" are no looks: the next one counts from the last that told something', async (t) => {
    for (const unclear of ['Unknown', 'Unavailable']) {
      const own = await make(t);
      await own.look();
      const before = await own.look(MINUTE);
      assertUse(before, { onMs: MINUTE, dollars: 0.003 }, unclear);
      own.is(unclear);
      assert.deepEqual((await own.look(2 * MINUTE)).use, before.use, unclear);
      own.is('Available');
      assertUse(await own.look(2 * MINUTE), { onMs: 5 * MINUTE, dollars: 0.015 }, unclear);
      own.is(unclear);
      await own.look(3 * MINUTE);
      own.is('Available');
      assertUse(await own.look(3 * MINUTE), { onMs: 5 * MINUTE, unseenMs: 6 * MINUTE, dollars: 0.015 }, unclear);
    }
  });

  test('a new month, by UTC: only the time since its first moment counts, watched or not, and the old month is gone', async (t) => {
    const watched = await make(t, { at: '2026-12-31T23:54:00.000Z' });
    assert.equal(new Date(watched.world.now()).getMonth(), 0, 'on this computer it is January already');
    await watched.look();
    assertUse(await watched.look(4 * MINUTE), { onMs: 4 * MINUTE, dollars: 0.012 });
    // From 23:58 to 00:01: one minute of January.
    assertUse(await watched.look(3 * MINUTE), { month: '2027-01', onMs: MINUTE, dollars: 0.003 });
    assertUse(await watched.look(5 * MINUTE), { month: '2027-01', onMs: 6 * MINUTE, dollars: 0.018 });

    const away = await make(t, { at: '2026-12-31T20:00:00.000Z', record: { use: { month: '2026-12', onMs: 9 * HOUR, unseenMs: HOUR, dollars: 1.62 } } });
    await away.look();
    away.clock('2027-01-01T02:30:00.000Z');
    assertUse(await away.look(), { month: '2027-01', unseenMs: 2.5 * HOUR });
  });

  test('the first moment of a month: a look right then has nothing of the new month, and the next one all since', async (t) => {
    const own = await make(t, { at: '2026-12-31T23:57:00.000Z' });
    await own.look();
    own.clock('2027-01-01T00:00:00.000Z');
    await own.look();
    assertUse(await own.look(2 * MINUTE), { month: '2027-01', onMs: 2 * MINUTE, dollars: 0.006 });
  });

  test('another size: the price of the one that runs until the restart, and the time between two looks at that of the first', async (t) => {
    const own = await make(t);
    await own.look();
    own.hasSize(FOUR_CORES);
    // Two cores cost 0.003 a minute, four 0.006.
    assertUse(await own.look(5 * MINUTE), { onMs: 5 * MINUTE, dollars: 0.015 }, 'GitHub names the new one');
    assertUse(await own.look(5 * MINUTE), { onMs: 10 * MINUTE, dollars: 0.03 }, 'and goes on to name it');
    own.world.pass(MINUTE);
    own.restarts();
    assertUse(await own.look(MINUTE), { onMs: 12 * MINUTE, dollars: 0.036 }, 'a restart that nobody saw');
    assertUse(await own.look(5 * MINUTE), { onMs: 17 * MINUTE, dollars: 0.066 }, 'the new one runs');
    own.restarts(TWO_CORES);
    assertUse(await own.look(MINUTE), { onMs: 18 * MINUTE, dollars: 0.072 }, 'also to a smaller one');
    assertUse(await own.look(5 * MINUTE), { onMs: 23 * MINUTE, dollars: 0.087 });
  });

  test('another size, and the second look finds it off: still the price of the one that ran', async (t) => {
    const own = await make(t);
    await own.look();
    own.hasSize(FOUR_CORES);
    own.is('Shutdown');
    assertUse(await own.look(3 * MINUTE), { onMs: 3 * MINUTE, dollars: 0.009 });
    own.world.pass(3 * MINUTE);
    own.restarts();
    assertUse(await own.look(), { onMs: 3 * MINUTE, dollars: 0.009 }, 'it was off');
    assertUse(await own.look(5 * MINUTE), { onMs: 8 * MINUTE, dollars: 0.039 });
  });

  test('another size, and GitHub leaves it out for a moment: the one that runs is not forgotten, and a new run has its own', async (t) => {
    const own = await make(t);
    await own.look();
    own.hasSize(FOUR_CORES);
    await own.look(MINUTE);
    own.hasSize(null);
    assertUse(await own.look(MINUTE), { onMs: MINUTE, unseenMs: MINUTE, dollars: 0.003 });
    own.hasSize(FOUR_CORES);
    assertUse(await own.look(MINUTE), { onMs: 2 * MINUTE, unseenMs: MINUTE, dollars: 0.006 });
    own.restarts(null);
    await own.look();
    own.hasSize(FOUR_CORES);
    await own.look();
    assertUse(await own.look(5 * MINUTE), { onMs: 7 * MINUTE, unseenMs: MINUTE, dollars: 0.036 }, 'after a restart');
  });

  test('a size without a price: the hours count, what they cost is not known for the rest of the month, and is a number again in the next', async (t) => {
    const own = await make(t, { at: '2026-12-31T23:48:00.000Z' });
    await own.look();
    await own.look(2 * MINUTE);
    own.hasSize(machine('hugeLinux', 64));
    assertUse(await own.look(2 * MINUTE), { onMs: 4 * MINUTE, dollars: 0.012 }, 'it does not run yet');
    own.restarts();
    await own.look();
    assertUse(await own.look(2 * MINUTE), { onMs: 6 * MINUTE, dollars: null });
    own.restarts(TWO_CORES);
    await own.look();
    assertUse(await own.look(3 * MINUTE), { onMs: 9 * MINUTE, dollars: null });
    // From 23:57 to 00:02: two minutes of January.
    assertUse(await own.look(5 * MINUTE), { month: '2027-01', onMs: 2 * MINUTE, dollars: 0.006 });
  });

  test('GitHub does not say the size: that time is not watched, and the hours and the dollars from before stay', async (t) => {
    for (const nothing of [null, undefined]) {
      const own = await make(t);
      await own.look();
      await own.look(2 * MINUTE);
      own.hasSize(nothing);
      assertUse(await own.look(MINUTE), { onMs: 2 * MINUTE, unseenMs: MINUTE, dollars: 0.006 }, `with ${nothing}`);
      own.hasSize(TWO_CORES);
      // 2 minutes and 3 minutes, at 0.003 each.
      assertUse(await own.look(3 * MINUTE), { onMs: 5 * MINUTE, unseenMs: MINUTE, dollars: 0.015 }, 'and it goes on when the size is there again');
      own.hasSize(nothing);
      own.is('Shutdown');
      assertUse(await own.look(MINUTE), { onMs: 5 * MINUTE, unseenMs: 2 * MINUTE, dollars: 0.015 }, 'also when it went off');
      own.is('Available');
      assertUse(await own.look(MINUTE), { onMs: 5 * MINUTE, unseenMs: 2 * MINUTE, dollars: 0.015 }, 'but not while it was off');
    }
  });

  test('no size at the very first time that counts, and none after a price that is not known', async (t) => {
    const first = await make(t);
    await first.look();
    first.hasSize(null);
    assertUse(await first.look(4 * MINUTE), { unseenMs: 4 * MINUTE });
    const unknown = await make(t, { record: { use: { month: '2026-12', onMs: HOUR, unseenMs: 0, dollars: null } } });
    await unknown.look();
    unknown.hasSize(null);
    assertUse(await unknown.look(4 * MINUTE), { onMs: HOUR, unseenMs: 4 * MINUTE, dollars: null });
  });

  test('a clock that was set back takes no time away', async (t) => {
    const own = await make(t);
    await own.look();
    assertUse(await own.look(4 * MINUTE), { onMs: 4 * MINUTE, dollars: 0.012 });
    const { use } = await own.look(-3 * MINUTE);
    assert.ok(use.onMs >= 4 * MINUTE && use.unseenMs >= 0 && use.dollars > 0.0119, inspect(use));
  });
});

describe('who counts them', { concurrency: 6 }, () => {
  test('list, look and round count one time together, also when several look at once', async (t) => {
    const own = await make(t);
    const { world, name } = own;
    const worker = world.core();
    await worker.round();
    const ways = [() => world.core().list(), () => worker.round(), () => world.core().look(name)];
    for (const [i, way] of ways.entries()) {
      world.pass(MINUTE);
      await way();
      assertUse(await own.record(), { onMs: (i + 1) * MINUTE, dollars: (i + 1) * 0.003 }, `each of the three writes it, also number ${i + 1}`);
    }
    world.pass(4 * MINUTE);
    await Promise.all([...ways, ...ways].map((way) => way()));
    assertUse(await own.record(), { onMs: 7 * MINUTE, dollars: 0.021 }, 'all at the same moment');
  });

  test('the worker: a round each minute, and the time when the computer slept', async (t) => {
    const own = await make(t);
    const worker = own.world.core();
    await worker.round();
    for (let i = 0; i < 6; i += 1) {
      own.world.pass(MINUTE);
      await worker.round();
    }
    assertUse(await own.record(), { onMs: 6 * MINUTE, dollars: 0.018 });
    own.world.pass(2 * HOUR);
    await worker.round();
    assertUse(await own.record(), { onMs: 6 * MINUTE, unseenMs: 2 * HOUR, dollars: 0.018 });
  });

  test('a stop counts up to the look that finds it off, and a start nothing from before it was on', async (t) => {
    const own = await make(t, { allows: ['POST', 'start'] });
    const { world, name } = own;
    world.change((state) => { state.courses = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] }; });
    await own.look();
    const begun = world.now();
    world.pass(4 * MINUTE);
    await world.core().stop(name);
    const onMs = world.now() - begun;
    assert.ok(onMs > 4 * MINUTE && onMs < 5 * MINUTE, 'the stop took some seconds');
    const dollars = (onMs / HOUR) * 0.18;
    assertUse(await own.record(), { onMs, dollars });

    world.pass(HOUR);
    await world.core().start(name);
    assertUse(await own.record(), { onMs, dollars }, 'after the start');
    assertUse(await own.look(3 * MINUTE), { onMs: onMs + 3 * MINUTE, dollars: dollars + 0.009 });
  });

  test('another size, then a stop and a start by the plugin: the old price up to the stop, the new one from the start', async (t) => {
    const own = await make(t, { allows: ['POST', 'start'] });
    const { world, name } = own;
    world.change((state) => { state.courses = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] }; });
    await own.look();
    const begun = world.now();
    own.hasSize(FOUR_CORES);
    await own.look(2 * MINUTE);
    world.pass(2 * MINUTE);
    await world.core().stop(name);
    const onMs = world.now() - begun;
    const dollars = (onMs / HOUR) * 0.18;
    assertUse(await own.record(), { onMs, dollars });

    world.pass(HOUR);
    await world.core().start(name);
    // 3 minutes at 0.36 an hour.
    assertUse(await own.look(3 * MINUTE), { onMs: onMs + 3 * MINUTE, dollars: dollars + 0.018 });
  });

  test('a creation counts from the time that GitHub gives for it, also when it is found only later', async (t) => {
    for (const [ago, use] of [[2 * MINUTE, { onMs: 2 * MINUTE, dollars: 0.006 }], [20 * MINUTE, { unseenMs: 20 * MINUTE }]]) {
      const world = await makeWorld(t);
      world.nextCreation({ set: { created_at: gitHubTime(world.now() - ago) } });
      const { codespace } = await world.made(await world.plan());
      assertUse((await world.records.read(codespace.id)).record, use, `made ${ago / MINUTE} minutes ago`);
    }
  });
});
