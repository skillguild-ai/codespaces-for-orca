// Issue 3, task 3.2: list and look up all Codespaces of the account, with the state from
// GitHub, and without waking one. Seam: `createCore(...).list` and `.look`. Only `gh` is a
// stand-in: a real program with a small GitHub of its own (helpers/gh-stand-in.js). After each
// test the world checks that nothing was called that connects to a Codespace.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openRecords } from '../core/records.js';
import {
  elsewhere, failsWith, FOUR_CORES, gitHubTime, HOUR, machine, madeUpToken, makeWorld, MINUTE, ORGANIZATION,
  SECOND, START, TWO_CORES,
} from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 60_000 }, work);
const at = (ms) => new Date(Date.parse(START) + ms).toISOString();

function assertSameTime(actual, expected, what) {
  assert.match(String(actual), /^\d{4}-\d\d-\d\dT.*Z$/, `${what} is a time in UTC, got ${actual}`);
  assert.equal(new Date(actual).toISOString(), new Date(expected).toISOString(), what);
}

function assertOn(entry, since, certainty) {
  assert.equal(entry?.on?.certainty, certainty, `how sure it is: ${JSON.stringify(entry?.on)}`);
  if (since === null) {
    assert.deepEqual(entry.on, { since: null, endsAt: null, certainty });
    return;
  }
  assertSameTime(entry.on.since, since, 'since');
  assertSameTime(entry.on.endsAt, Date.parse(since) + 12 * HOUR, 'the end of the 12 hours');
}

/** One Codespace that the plugin made at START, and that is on now. */
async function worldWithOwn(t, options) {
  const world = await makeWorld(t, options);
  const { codespace } = await world.made(await world.plan());
  assert.ok(codespace?.name, 'the creation gives the Codespace');
  world.turnOn(codespace.name);
  // Each look comes from a new core: what one saw has to be in the record.
  const look = () => world.core().look(codespace.name);
  const list = async () =>
    (await world.core().list()).find((entry) => entry.name === codespace.name);
  return { world, name: codespace.name, id: codespace.id, look, list };
}

function assertOnlyLooked(world) {
  assert.ok(world.calls().length > 0, 'GitHub was asked');
  for (const call of world.calls()) {
    assert.equal(`${call.kind} ${call.method}`, 'api GET', `only looked: gh ${call.argv.join(' ')}`);
  }
}

// Several at a time, since most of the time goes into starting programs. Each has its own world.
describe('list and look', { concurrency: 6 }, () => {
  test('list: all Codespaces of the account, over all pages', async (t) => {
    const world = await makeWorld(t);
    for (const count of [0, 1, 100, 101, 250]) {
      const codespaces = Array.from({ length: count }, (_, i) => elsewhere(i + 1));
      world.change((state) => {
        state.codespaces = codespaces;
      });

      const entries = await world.core().list();

      assert.ok(Array.isArray(entries), 'list() gives a list');
      assert.deepEqual(
        entries.map((entry) => entry.name).sort(),
        codespaces.map((codespace) => codespace.name).sort(),
        `${count} Codespaces`,
      );
    }
    assertOnlyLooked(world);
  });

  test('look and list: a stopped Codespace made elsewhere, with all that is shown of it, stays stopped', async (t) => {
    const codespace = elsewhere(1, {
      displayName: 'hello from the web',
      repository: 'octo-org/tools',
      billable_owner: ORGANIZATION,
      state: 'Shutdown',
      retention_period_minutes: 1440,
      retention_expires_at: '2026-12-23T12:22:47-05:00',
    });
    codespace.git_status.ref = 'topic/one';
    const world = await makeWorld(t, { codespaces: [codespace, elsewhere(2)] });

    const looked = await world.core().look(codespace.name);
    const listed = (await world.core().list())?.find((entry) => entry.name === codespace.name);

    for (const entry of [looked, listed]) {
      assert.ok(entry, 'it is there');
      const { price, deletesAt, ...rest } = entry;
      assert.deepEqual(rest, {
        id: 50_000_001,
        name: 'elsewhere-1-x5v7wq9r',
        displayName: 'hello from the web',
        repository: 'octo-org/tools',
        branch: 'topic/one',
        payer: 'octo-org',
        state: 'Shutdown',
        stopped: true,
        machine: { name: 'basicLinux32gb', cores: 2, label: '2 cores, 8 GB RAM, 32 GB storage' },
        nextMachine: null,
        madeByPlugin: false,
        record: 'missing',
        unfinishedPlan: null,
        on: null,
        lastSeenOnAt: null,
        lastUsedAt: '2026-12-20T08:00:00.000Z',
        kind: null,
        bot: null,
      });
      assert.equal(price.currency, 'USD');
      assert.equal(price.perHour, 0.18);
      assert.equal(price.storagePerGbMonth, 0.07);
      assert.equal(price.readOn, '2026-12-22');
      assert.match(price.source, /docs\.github\.com/);
      assertSameTime(deletesAt, '2026-12-23T17:22:47Z', 'when GitHub deletes it');
    }
    assertOnlyLooked(world);
    assert.equal(world.onGitHub()[0].state, 'Shutdown');
    assert.deepEqual(await openRecords(world.recordsDir).read(codespace.id), { status: 'missing' },
      'looking makes no record of a Codespace that is not its own');
  });

  test('look: a Codespace that is not there', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    await failsWith(world.core().look('elsewhere-2-x5v7wq9r'), 'not-found');
    assert.equal((await world.core().look('elsewhere-1-x5v7wq9r')).id, 50_000_001);
  });

  test('look: what cannot be a name finds nothing, and leads to no other place on GitHub', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    const bad = ['', '.', '..', '../../user', 'elsewhere-1-x5v7wq9r/stop', 'elsewhere-1-x5v7wq9r?x=1', '../codespaces'];
    for (const name of bad) await failsWith(world.core().look(name), 'not-found');
    for (const call of world.calls()) assert.match(call.path, /^user(\/codespaces(\/[^/]+)?)?$/);
  });

  test('list: "stopped" and the date of deletion only for a Codespace that GitHub calls stopped', async (t) => {
    const stopped = ['Shutdown', 'Archived'];
    const others = [
      'Unknown', 'Created', 'Queued', 'Provisioning', 'Available', 'Awaiting', 'Unavailable', 'Deleted',
      'Moved', 'Starting', 'ShuttingDown', 'Failed', 'Exporting', 'Updating', 'Rebuilding',
    ];
    const codespaces = [...stopped, ...others].map((state, i) =>
      elsewhere(i + 1, { state, retention_expires_at: '2027-01-21T12:00:00-05:00' }));
    const world = await makeWorld(t, { codespaces });
    world.change((state) => {
      state.looksUntilOff = null;
    });

    const entries = await world.core().list();

    assert.equal(entries?.length, 17);
    for (const entry of entries) {
      assert.equal(entry.stopped, stopped.includes(entry.state), entry.state);
      if (entry.stopped) assertSameTime(entry.deletesAt, '2027-01-21T17:00:00Z', entry.state);
      else assert.equal(entry.deletesAt, null, entry.state);
    }
    assert.deepEqual(entries.map((entry) => entry.state).sort(), [...stopped, ...others].sort());
  });

  test('list: the price of each size, and what GitHub does not say is null, not a guess', async (t) => {
    const codespaces = [2, 4, 8, 16, 32, 64].map((cores, i) =>
      elsewhere(i + 1, { machine: machine(`size${cores}`, cores) }));
    codespaces.push(elsewhere(7, { machine: null, billable_owner: null }));
    const world = await makeWorld(t, { codespaces });

    const entries = (await world.core().list())?.sort((a, b) => a.id - b.id);

    assert.deepEqual(
      entries?.map((entry) => [entry.machine?.cores ?? null, entry.price?.perHour ?? null]),
      [[2, 0.18], [4, 0.36], [8, 0.72], [16, 1.44], [32, 2.88], [64, null], [null, null]],
    );
    assert.equal(entries[5].price, null, 'a size that is not in the price table');
    assert.equal(entries[6].machine, null);
    assert.equal(entries[6].payer, null);
  });

  // GitHub names a new size at once. The machine that runs is the old one until the next start (issue 34).
  test('size: the one that runs, with its price, and the next one beside it until the restart', async (t) => {
    const { world, name, look, list } = await worldWithOwn(t);
    const names = (size) => world.setCodespace(name, { machine: size });
    const restarts = (more) => world.setCodespace(name, { state: 'Available', retention_expires_at: null, last_used_at: gitHubTime(world.now()), ...more });
    const HUGE = machine('hugeLinux', 64);
    const OTHER_DISK = machine('standardLinux64gb', 4, 64);
    for (const [what, happen, size, perHour, next, later = MINUTE] of [
      ['as it was made', () => {}, TWO_CORES, 0.18, null],
      ['GitHub names another one', () => names(FOUR_CORES), TWO_CORES, 0.18, FOUR_CORES],
      ['nobody looked for an hour', () => {}, TWO_CORES, 0.18, FOUR_CORES, HOUR],
      ['GitHub leaves it out', () => names(null), TWO_CORES, 0.18, null],
      ['it was changed back', () => names(TWO_CORES), TWO_CORES, 0.18, null],
      ['it was changed again', () => names(FOUR_CORES), TWO_CORES, 0.18, FOUR_CORES],
      ['off', () => world.turnOff(name), FOUR_CORES, 0.36, null],
      ['on again', () => restarts(), FOUR_CORES, 0.36, null],
      ['the same cores with another disk', () => names(OTHER_DISK), FOUR_CORES, 0.36, OTHER_DISK],
      ['one without a price', () => names(HUGE), FOUR_CORES, 0.36, HUGE],
      ['a restart that nobody saw', () => restarts(), HUGE, null, null],
    ]) {
      world.pass(later);
      happen();
      const facts = (one) => one && { name: one.name, cores: one.cpus, label: one.display_name };
      for (const entry of [await look(), await list()]) {
        assert.deepEqual([entry.machine, entry.price?.perHour ?? null, entry.nextMachine], [facts(size), perHour, facts(next)], what);
      }
    }
  });

  test('size: a look at which GitHub does not know the state changes nothing, and a new run never has the size of the old one', async (t) => {
    const { world, name, look } = await worldWithOwn(t);
    await look();
    for (const state of ['Unknown', 'Unavailable']) {
      world.setCodespace(name, { state, machine: FOUR_CORES });
      await look();
      world.setCodespace(name, { state: 'Available' });
      const { machine: size, nextMachine } = await look();
      assert.deepEqual([size?.cores, nextMachine?.cores], [2, 4], state);
    }
    world.pass(MINUTE);
    world.setCodespace(name, { machine: null, last_used_at: gitHubTime(world.now()) });
    assert.notEqual((await look()).machine?.cores, 2, 'started again, and GitHub does not name the size');
    world.setCodespace(name, { machine: FOUR_CORES });
    const { machine: size, nextMachine } = await look();
    assert.deepEqual([size?.cores, nextMachine], [4, null], 'and names it at the next look');
  });

  test('size: a look at which GitHub leaves out when it was started last changes nothing', async (t) => {
    const { world, name, look, list } = await worldWithOwn(t);
    const { last_used_at: started } = world.onGitHub().find((one) => one.name === name);
    await look();
    world.setCodespace(name, { machine: FOUR_CORES });
    for (const usedAt of [null, undefined, started]) {
      world.setCodespace(name, { last_used_at: usedAt });
      for (const entry of [await look(), await list()]) {
        assert.deepEqual([entry.machine?.cores, entry.price?.perHour, entry.nextMachine?.cores], [2, 0.18, 4], `last used: ${usedAt}`);
        assert.equal(entry.lastUsedAt, usedAt ? START : null);
      }
    }
  });

  test('size: a run whose first look had none keeps the first that GitHub names', async (t) => {
    const { world, name, look } = await worldWithOwn(t);
    world.pass(MINUTE);
    world.setCodespace(name, { machine: null, last_used_at: gitHubTime(world.now()) });
    await look();
    for (const [named, next] of [[TWO_CORES, null], [FOUR_CORES, 4]]) {
      world.setCodespace(name, { machine: named });
      const { machine: size, nextMachine } = await look();
      assert.deepEqual([size?.cores, nextMachine?.cores ?? null], [2, next]);
    }
  });

  test('size: seen off and on again, it is the new one, also when GitHub does not name the new start yet', async (t) => {
    const { world, name, look } = await worldWithOwn(t);
    await look();
    world.setCodespace(name, { machine: FOUR_CORES });
    world.turnOff(name);
    await look();
    world.turnOn(name); // with the time of the start before
    const { machine: size, nextMachine } = await look();
    assert.deepEqual([size?.cores, nextMachine], [4, null]);
  });

  test('list: says which ones the plugin made, and takes the state from GitHub, not from the record', async (t) => {
    const { world, name, id } = await worldWithOwn(t, { codespaces: [elsewhere(1), elsewhere(2)] });
    world.turnOff(name);
    assert.equal((await world.records.read(id)).record.power, 'on', 'the record still says on');

    const entries = await world.core().list();

    assert.deepEqual(
      Object.fromEntries(entries.map((entry) => [entry.name, [entry.madeByPlugin, entry.record]])),
      {
        'elsewhere-1-x5v7wq9r': [false, 'missing'],
        'elsewhere-2-x5v7wq9r': [false, 'missing'],
        [name]: [true, 'ok'],
      },
    );
    const own = entries.find((entry) => entry.name === name);
    assert.equal(own.state, 'Shutdown');
    assert.equal(own.stopped, true);
    assert.equal(own.on, null);
    assert.equal(world.onGitHub().find((one) => one.name === name).state, 'Shutdown', 'it stays stopped');
  });

  test('list: a record that cannot be read is told, hides nothing and is not touched', async (t) => {
    const { world, name, id, look } = await worldWithOwn(t, { codespaces: [elsewhere(1)] });
    const file = path.join(world.recordsDir, `${id}.json`);
    fs.writeFileSync(file, '{"id":700');

    const entries = await world.core().list();

    assert.equal(entries.length, 2);
    for (const own of [entries.find((entry) => entry.name === name), await look()]) {
      assert.equal(own.madeByPlugin, true);
      assert.equal(own.record, 'unreadable');
      assert.equal(own.state, 'Available');
      assertOn(own, null, 'unknown');
    }
    assert.equal(entries.find((entry) => entry.name !== name).record, 'missing');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"id":700');
  });

  test('time on: after the creation it counts from when GitHub made it, for 12 hours', async (t) => {
    const { world, id, look, list } = await worldWithOwn(t);
    // GitHub's own time, not the time of the look.
    const own = world.onGitHub().find((one) => one.id === id);
    assert.equal(own.created_at, gitHubTime(Date.parse(START)));

    world.pass(3 * MINUTE);
    assertOn(await look(), START, 'seen');
    world.pass(5 * MINUTE);
    assertOn(await list(), START, 'seen');
  });

  test('time on: a gap of more than 5 minutes between two looks makes it an estimate, for good', async (t) => {
    const { world, look, list } = await worldWithOwn(t);
    assertOn(await look(), START, 'seen');

    world.pass(5 * MINUTE);
    assertOn(await list(), START, 'seen'); // a gap of 5 minutes is still watching
    world.pass(5 * MINUTE + SECOND);
    assertOn(await look(), START, 'estimate');
    world.pass(MINUTE);
    assertOn(await list(), START, 'estimate'); // it may have been off in between, unseen
  });

  test('time on: started again, it counts from the last look that saw it off, if that was not long before', async (t) => {
    const { world, name, look, list } = await worldWithOwn(t);
    await look();

    for (const [gap, certainty] of [
      [4 * MINUTE + 59 * SECOND, 'seen'],
      [5 * MINUTE + SECOND, 'unknown'],
      [5 * MINUTE, 'seen'], // also after an unknown one
    ]) {
      world.pass(2 * MINUTE);
      world.turnOff(name);
      const off = await list();
      assert.equal(off.stopped, true);
      assert.equal(off.on, null);
      const sawItOffAt = new Date(world.now()).toISOString();

      world.pass(gap);
      world.turnOn(name);
      const since = certainty === 'seen' ? sawItOffAt : null;
      assertOn(await look(), since, certainty);
      world.pass(MINUTE);
      assertOn(await list(), since, certainty);
    }
  });

  test('time on: 12 hours after "since" it cannot be true any more, so it is not known', async (t) => {
    const { world, look, list } = await worldWithOwn(t);
    await look();

    world.pass(11 * HOUR + 59 * MINUTE);
    assertOn(await look(), START, 'estimate');
    world.pass(2 * MINUTE);
    assertOn(await list(), null, 'unknown');
  });

  test('last seen: a stopped one tells when the plugin last saw it on, from list and look alike', async (t) => {
    const { world, name, look, list } = await worldWithOwn(t, { codespaces: [elsewhere(1)] });

    world.pass(2 * MINUTE);
    assertSameTime((await list()).lastSeenOnAt, at(2 * MINUTE), 'seen on by the list');
    world.pass(2 * MINUTE);
    assertSameTime((await look()).lastSeenOnAt, at(4 * MINUTE), 'seen on by the look');

    world.pass(MINUTE);
    world.turnOff(name);
    for (const see of [list, look, list]) {
      world.pass(HOUR);
      assertSameTime((await see()).lastSeenOnAt, at(4 * MINUTE), 'off since then');
    }
    assert.equal((await world.core().look('elsewhere-1-x5v7wq9r')).lastSeenOnAt, null, 'only for its own');
  });

  const badScope = ['gist', 'read:org', 'repo'];
  const ghErrors = [
    ['gh is not installed', 'gh-missing', { gh: true }],
    ['nobody is signed in', 'signed-out', { trouble: { kind: 'signed-out' } }],
    ['GitHub does not take the sign-in', 'signed-out', { trouble: { kind: 'http', status: 401, message: 'Bad credentials' } }],
    ['the sign-in lacks the right for Codespaces', 'scope-missing', { scopes: badScope }],
    ['there is no network', 'gh-failed', { trouble: { kind: 'network' } }],
    ['GitHub has a failure', 'gh-failed', { trouble: { kind: 'http', status: 503, message: 'Service Unavailable' } }],
    ['a rule forbids it', 'gh-failed', { trouble: { kind: 'http', status: 403, message: 'Resource protected by organization SAML enforcement.' } }],
    ['gh prints a token with its error', 'gh-failed', { trouble: { kind: 'http', status: 500, message: `Broken ${madeUpToken('gho_')}` } }],
    ['the answer is no JSON', 'bad-answer', { trouble: { kind: 'answer', stdout: '<html>Unicorn!</html>' } }],
    ['the answer is empty', 'bad-answer', { trouble: { kind: 'answer', stdout: '' } }],
    ['the answer is other JSON', 'bad-answer', { trouble: { kind: 'answer', stdout: '{"hello":"world"}' } }],
  ];

  for (const [name, code, { gh, scopes, trouble }] of ghErrors) {
    test(`error: list and look say so when ${name}`, async (t) => {
      const world = await makeWorld(t, { codespaces: [elsewhere(1)], scopes });
      if (trouble) world.trouble(trouble);
      const core = world.core(gh ? { gh: path.join(world.root, 'no-gh-here') } : {});

      for (const ask of [() => core.list(), () => core.look('elsewhere-1-x5v7wq9r')]) {
        const error = await failsWith(ask(), code);
        if (code === 'scope-missing') {
          assert.ok(error.message.includes('gh auth refresh -h github.com -s codespace'), 'the way out');
        }
      }
    });
  }

  test('error: list and look say so when gh prints too much, and do not say that nothing was done', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    world.trouble({ kind: 'much' });
    for (const ask of [() => world.core().list(), () => world.core().look('elsewhere-1-x5v7wq9r')]) {
      const error = await failsWith(ask(), 'gh-too-much-output');
      assert.match(error.what, /\bgh\b.* too much/i);
      assert.match(error.state, /not known/i);
      assert.doesNotMatch(error.message, /Nothing was changed|Check the network|made-up-output/);
    }
  });

  test('sign-in: one that does not name its rights still lists', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)], scopes: null });
    assert.equal((await world.core().list())?.length, 1);
  });
});
