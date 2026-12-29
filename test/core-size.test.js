// Issue 3, task 3.4: another machine size, in two steps (specs codespaces, "Change"; agent-tools,
// "Two steps for what costs or destroys", "A plan holds once and not for long"). Seam:
// `createCore(...).planSize` and `.changeSize`. The stand-in for `gh` lets nothing through but looks
// and the one PATCH, so a start, a stop or a connection fails each of these tests.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertPlan, makeOwn, test, testGate, YES } from './helpers/change-place.js';
import { elsewhere, failsWith, FOUR_CORES, gitHubTime, HOUR, machine, MINUTE, ORGANIZATION, SECOND, TWO_CORES } from './helpers/world.js';

const EIGHT_CORES = machine('premiumLinux', 8, 64);
const make = (t, options) => makeOwn(t, { allows: ['PATCH'], ...options });
const offer = (own, ...machines) => own.world.change((state) => { state.codespaceMachines = machines; });
const nextOrder = (own, event) => own.world.change((state) => { state.nextOrders.push(event); });
const planOf = async (own, wish = { cores: 4 }) => assertPlan(await own.world.core().planSize(own.name, wish));
const change = (own, planId, yes = YES) => own.world.core().changeSize({ planId, yes });
const size = ({ name, cpus, display_name: label, storage_in_bytes: bytes }) => ({ name, cores: cpus, label, diskGb: bytes / 2 ** 30 });
const running = ({ name, cpus, display_name: label }) => ({ name, cores: cpus, label });

async function assertSize(own, { record, gitHub = record, orders }) {
  assert.equal(own.onGitHub().machine.name, gitHub.name, 'the size on GitHub');
  assert.equal((await own.record()).machine, record.name, 'the size in the record');
  assert.equal(own.world.orders().length, orders, 'the orders that were sent');
}

describe('the plan for another size', { concurrency: 8 }, () => {
  test('names both sizes and prices, the payer, and when it takes effect', async (t) => {
    const own = await make(t);
    await own.unchanged();
    const { id, expiresAt, text, price, ...rest } = await planOf(own);

    assert.deepEqual(rest, {
      account: 'octo-person', codespace: { id: own.id, name: own.name }, payer: { login: 'octo-person', type: 'User' },
      from: size(TWO_CORES), to: size(FOUR_CORES), diskGb: 32, running: running(TWO_CORES),
    });
    assert.deepEqual([price.currency, price.perHour, price.storagePerGbMonth, price.readOn], ['USD', 0.36, 0.07, '2026-12-22']);
    assert.ok(text.includes(own.name) || text.includes('made by the plugin'), 'the Codespace');
    for (const fact of [/octo-person/, /\b2 cores/, /\b4 cores/, /0\.18/, /0\.36/, /next start/i, /programs?\b/i]) assert.match(text, fact);
    await own.unchanged();
  });

  test('"Now" is the size that runs, and another one that waits for the next start has a line of its own', async (t) => {
    const now = (one, dollars) => `Now: ${one.display_name}, ${dollars} US dollars per hour while it is on.`;
    const next = `From the next start on: ${FOUR_CORES.display_name}, 0.36 US dollars per hour while it is on.`;
    for (const [what, onGitHub, cores, runs, lines] of [
      ['nothing waits', {}, 4, TWO_CORES, [now(TWO_CORES, '0.18')]],
      ['another one waits', { machine: FOUR_CORES }, 2, TWO_CORES, [now(TWO_CORES, '0.18'), next]],
      ['GitHub names none', { machine: null }, 4, TWO_CORES, [now(TWO_CORES, '0.18')]],
      ['it is off', { machine: FOUR_CORES, state: 'Shutdown' }, 2, FOUR_CORES, [now(FOUR_CORES, '0.36')]],
      ['none is known', { machine: null, state: 'Shutdown' }, 4, null, ['Now: not known.']],
    ]) {
      const own = await make(t);
      await own.world.core().look(own.name);
      own.world.setCodespace(own.name, onGitHub);
      const plan = await planOf(own, { cores });
      const { machine: named } = own.onGitHub();
      assert.deepEqual([plan.running, plan.from], [runs && running(runs), named && size(named)], what);
      const all = plan.text.split('\n');
      assert.deepEqual(all.slice(1, 1 + lines.length), lines, what);
      assert.match(all[1 + lines.length], new RegExp(`^New: ${cores} cores`), `${what}: the new one right after it`);
    }
  });

  test('when an organization pays, it says so', async (t) => {
    const own = await make(t);
    own.world.setCodespace(own.name, { billable_owner: ORGANIZATION });
    const { payer, text } = await planOf(own);
    assert.deepEqual(payer, { login: 'octo-org', type: 'Organization' });
    assert.match(text, /octo-org/);
  });

  test('with cores: the disk of today, else the smallest; with a name: that one; another disk is told', async (t) => {
    const four = [128, 32, 64].map((disk) => machine(`four${disk}`, 4, disk));
    const cases = [
      ['the disk of today', machine('now', 2, 64), { cores: 4 }, 'four64'],
      ['the smallest', machine('now', 2, 16), { cores: 4 }, 'four32'],
      ['by its name', machine('now', 2, 32), { machine: 'four128' }, 'four128'],
      ['the same cores with another disk', machine('now', 4, 16), { machine: 'four64' }, 'four64'],
    ];
    const own = await make(t);
    for (const [what, now, wish, expected] of cases) {
      own.world.setCodespace(own.name, { machine: now });
      offer(own, now, ...four);
      const { from, to, diskGb, text } = await planOf(own, wish);
      assert.deepEqual([from.name, to.name, diskGb], ['now', expected, to.diskGb], what);
      if (from.diskGb === to.diskGb) continue;
      assert.match(text, new RegExp(`\\b${to.diskGb} ?GB`), what);
      assert.match(text, /\bstops?\b/i, 'GitHub stops it for that by itself');
    }
  });

  test('a wish that makes no sense, or the size that it has already', async (t) => {
    const own = await make(t);
    await own.unchanged();
    const wishes = [
      undefined, null, {}, { cores: 4, machine: 'standardLinux32gb' }, { cores: '4' }, { cores: 0 }, { cores: null }, { cores: Number.NaN },
      { machine: '' }, { machine: 7 }, { machine: null }, { cores: 2 }, { machine: 'basicLinux32gb' },
    ];
    for (const wish of wishes) {
      await failsWith(own.world.core().planSize(own.name, wish), 'bad-wish').catch((error) => {
        error.message = `${JSON.stringify(wish)}: ${error.message}`;
        throw error;
      });
    }
    await own.unchanged();
  });

  test('only what GitHub offers for this Codespace, with a known price, and only for one of the plugin', async (t) => {
    const own = await make(t);
    await own.unchanged();
    const planSize = (name, wish) => own.world.core().planSize(name, wish);
    // Its repository has four cores to offer, but not for this Codespace.
    offer(own, TWO_CORES, EIGHT_CORES, machine('huge', 64));
    for (const wish of [{ cores: 4 }, { machine: 'standardLinux32gb' }, { cores: 16 }]) {
      const { message } = await failsWith(planSize(own.name, wish), 'machine-not-offered');
      assert.match(message, /basicLinux32gb/);
      assert.match(message, /premiumLinux/);
    }
    await failsWith(planSize(own.name, { machine: 'huge' }), 'price-unknown');
    await failsWith(planSize(own.stranger.name, { cores: 8 }), 'not-made-here');
    await failsWith(planSize('not-there-x5v7wq9r', { cores: 8 }), 'not-found');
    await own.unchanged();

    fs.writeFileSync(path.join(own.world.recordsDir, `${own.id}.json`), '{"id":');
    await failsWith(planSize(own.name, { cores: 8 }), 'record-unreadable');
  });
});

// Specs codespaces, "A stop never deletes": a new size takes effect only through a stop and a start.
describe('a stop would delete it, or nobody can tell', { concurrency: 8 }, () => {
  const KEPT = 43_200;
  const set = (own, more) => {
    own.world.setCodespace(own.name, more);
    own.before = undefined; // for own.unchanged(): from here on
    return own.unchanged();
  };
  async function refused(own, promise) {
    const { message } = await failsWith(promise, 'stop-would-delete');
    for (const fact of [/\bstop/i, /\bdeletes?\b/i, /nothing (was|is|has been) changed|not changed|unchanged/i]) assert.match(message, fact);
    await own.unchanged();
  }

  for (const [what, minutes] of [['is 0', 0], ['is null', null], ['is missing', undefined], ['is no number', 'soon']]) {
    test(`the time that GitHub keeps it ${what}: no plan, and no change when that is found at the yes`, async (t) => {
      const own = await make(t);
      own.world.change((now) => { now.looksUntilOff = null; }); // it stays on its way off
      for (const state of ['Available', 'ShuttingDown']) {
        await set(own, { state, retention_period_minutes: minutes });
        await refused(own, own.world.core().planSize(own.name, { cores: 4 }));
      }
      await set(own, { state: 'Available', retention_period_minutes: KEPT });
      const { id } = await planOf(own);
      await set(own, { retention_period_minutes: minutes });
      await refused(own, change(own, id));
    });
  }

  test('one that is stopped already gets its new size, but not when it is on again at the yes', async (t) => {
    for (const state of ['Shutdown', 'Archived']) {
      const own = await make(t);
      await set(own, { state, retention_period_minutes: 0 });
      const { id } = await planOf(own);
      assert.equal((await change(own, id)).status, 'changed', state);
      await assertSize(own, { record: FOUR_CORES, orders: 1 });
    }
    const own = await make(t);
    await set(own, { state: 'Shutdown', retention_period_minutes: 0 });
    const { id } = await planOf(own);
    await set(own, { state: 'Available' });
    await refused(own, change(own, id));
  });
});

describe('the yes to another size', { concurrency: 8 }, () => {
  testGate({
    make,
    plan: planOf,
    act: (own, order) => own.world.core().changeSize(order),
    method: 'changeSize',
    args: (own, planId) => [{ planId, yes: YES }],
    order: 'PATCH',
    done: (own) => {
      assert.equal(own.world.orders().length, 1, 'one order was sent');
      assert.equal(own.onGitHub().machine.name, 'standardLinux32gb');
    },
    change: [
      ['another one pays', (own) => own.world.setCodespace(own.name, { billable_owner: ORGANIZATION }), /octo-org/],
      ['it has another size now', (own) => own.world.setCodespace(own.name, { machine: EIGHT_CORES }), /\b8 cores/],
      ['the new size has another disk', (own) => offer(own, TWO_CORES, machine(FOUR_CORES.name, 4, 48)), /\b48 ?GB/],
      ['the plugin knows another price now', (own, plan) => {
        const file = own.planFile(plan.id);
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('0.36', '0.30'));
      }, /0\.36/],
    ],
  });

  test('the size is offered no more, is another one under the same name, or another account is signed in: nothing is sent', async (t) => {
    for (const happen of [
      (state) => { state.codespaceMachines = [TWO_CORES]; },
      (state) => { state.codespaceMachines = [TWO_CORES, machine(FOUR_CORES.name, 8)]; },
      (state) => { state.account = { login: 'octo-other', id: 1002, type: 'User' }; },
    ]) {
      const own = await make(t);
      await own.unchanged();
      const { id } = await planOf(own);
      own.world.change(happen);
      await assert.rejects(change(own, id), { name: 'PluginError' });
      await own.unchanged();
    }
  });

  for (const state of ['Available', 'Shutdown']) {
    test(`${state}: one order in the exact form, the record follows, and it is neither started nor stopped`, async (t) => {
      const own = await make(t);
      own.world.setCodespace(own.name, { state });
      const before = await own.record();
      const { id } = await planOf(own);

      const answer = await change(own, id);

      assert.deepEqual([answer.status, answer.codespace.name], ['changed', own.name]);
      assert.match(answer.text, /\b4 cores|standardLinux32gb/);
      assert.deepEqual(own.world.orders().map(({ argv }) => argv), [
        ['api', '--hostname', 'github.com', '-X', 'PATCH', `user/codespaces/${own.name}`, '-f', 'machine=standardLinux32gb'],
      ]);
      await assertSize(own, { record: FOUR_CORES, orders: 1 });
      assert.equal(own.onGitHub().state, state);
      const { power, kept } = await own.record();
      assert.deepEqual([power, kept], [before.power, before.kept]);
      for (const other of [own.sibling, own.stranger]) assert.equal(own.onGitHub(other.name).machine.name, 'basicLinux32gb');

      own.world.pass(25 * HOUR); // after the 24 hours of the plan
      assert.equal((await change(own, id, 'again')).status, 'changed');
      assert.equal(own.world.orders().length, 1, 'a second yes sends nothing');
    });
  }

  test('until the next start the look has the size that runs and names the new one; one that is off has the new one at once', async (t) => {
    for (const [state, expected] of [['Available', [2, 0.18, 4]], ['Shutdown', [4, 0.36, null]]]) {
      const own = await make(t);
      own.world.setCodespace(own.name, { state });
      const facts = ({ machine: size, price, nextMachine }) => [size?.cores, price?.perHour, nextMachine === null ? null : nextMachine?.cores];
      assert.deepEqual(facts(await own.world.core().look(own.name)), [2, 0.18, null], `${state}, before the yes`);
      const { id } = await planOf(own);
      const answer = await change(own, id);
      assert.deepEqual(facts(answer.codespace), expected, `${state}, in the answer to the yes`);
      assert.deepEqual(facts(await own.world.core().look(own.name)), expected, `${state}, after it`);
      assert.match(answer.text, /^GitHub names 4 cores.* now\. It holds from the next start on\.$/, 'the text stays');
    }
  });

  test('started again between the plan and the yes: another size runs, so there is a new plan; a look alone changes nothing', async (t) => {
    const own = await make(t);
    await own.world.core().look(own.name);
    own.world.setCodespace(own.name, { machine: FOUR_CORES });
    const { id } = await planOf(own, { cores: 2 });
    own.world.pass(MINUTE);
    own.world.setCodespace(own.name, { last_used_at: gitHubTime(own.world.now()) });
    const { newPlan } = await failsWith(change(own, id), 'plan-changed');
    assert.deepEqual(own.world.orders(), []);
    assert.deepEqual(assertPlan(newPlan).running, running(FOUR_CORES));
    assert.doesNotMatch(newPlan.text, /From the next start on/);
    await own.world.core().look(own.name);
    assert.equal((await change(own, newPlan.id)).status, 'changed');
  });

  test('GitHub took it and still names the old size: accepted, not confirmed, until a fresh look shows it', async (t) => {
    const own = await make(t);
    const { id } = await planOf(own);
    nextOrder(own, { old: true });

    const texts = [];
    for (let i = 0; i < 2; i += 1) {
      const { status, text } = await change(own, id);
      assert.equal(status, 'accepted');
      texts.push(text);
      await assertSize(own, { record: FOUR_CORES, gitHub: TWO_CORES, orders: 1 });
    }
    own.world.setCodespace(own.name, { machine: FOUR_CORES });
    const { status, text } = await change(own, id);
    assert.equal(status, 'changed');
    assert.ok(!texts.includes(text), 'the text of the other two says that it is not confirmed');
    assert.equal(own.world.orders().length, 1);
  });

  test('refused: said with the words of GitHub, nothing is changed, and the plan is used up', async (t) => {
    const own = await make(t);
    await own.unchanged();
    for (const status of [400, 403, 409, 422]) {
      const { id } = await planOf(own);
      nextOrder(own, { status, message: `made up ${status}`, works: false });
      const sent = own.world.orders().length;
      assert.match((await failsWith(change(own, id), 'change-refused')).message, new RegExp(`made up ${status}`));
      await failsWith(change(own, id), 'plan-used');
      await assertSize(own, { record: TWO_CORES, orders: sent + 1 });
    }
  });

  for (const [what, event] of [['HTTP 502', { status: 502 }], ['HTTP 408', { status: 408 }], ['a cut connection', { network: true }]]) {
    test(`no clear answer, ${what}: it looks, and sends again only when the new size is not there`, async (t) => {
      const own = await make(t);
      const { id } = await planOf(own);
      nextOrder(own, { ...event, works: false });
      await failsWith(change(own, id), 'change-unknown');
      await assertSize(own, { record: TWO_CORES, orders: 1 });
      const [entry] = (await own.world.core().list()).filter((one) => one.name === own.name);
      assert.equal(entry.unfinishedPlan, null, 'this is no plan of a creation');
      assert.equal((await own.world.core().look(own.name)).unfinishedPlan, null);

      nextOrder(own, event); // this time it worked, with the same answer
      assert.equal((await change(own, id)).status, 'changed');
      await assertSize(own, { record: FOUR_CORES, orders: 2 });
    });
  }

  test('no clear answer, and a later call: the new size, the 24 hours and the facts count', async (t) => {
    const lost = async () => {
      const own = await make(t);
      const { id } = await planOf(own);
      nextOrder(own, { network: true, works: false, thenTrouble: [{ kind: 'network' }] });
      await failsWith(change(own, id), 'change-unknown');
      own.world.trouble();
      return { own, id };
    };
    const [there, late, other] = [await lost(), await lost(), await lost()];
    for (const { own } of [there, late]) own.world.pass(24 * HOUR + SECOND);
    there.own.world.setCodespace(there.own.name, { machine: FOUR_CORES });
    assert.equal((await change(there.own, there.id)).status, 'changed', 'it is there, whatever the time');
    assert.equal((await there.own.record()).machine, FOUR_CORES.name);

    await failsWith(change(late.own, late.id), 'plan-expired');
    other.own.world.setCodespace(other.own.name, { billable_owner: ORGANIZATION });
    const { newPlan } = await failsWith(change(other.own, other.id), 'plan-changed');
    assert.equal(newPlan.payer.login, 'octo-org');
    for (const { own } of [there, late, other]) assert.equal(own.world.orders().length, 1, 'it was not sent again');
  });

  for (const [point, orders] of [['PATCH', 2], ['PATCH done', 1]]) {
    test(`killed at "${point}": the next call looks first and goes on`, async (t) => {
      const own = await make(t);
      const { id } = await planOf(own);
      own.world.change((state) => { state.holdAt = point; });
      const child = await own.child('changeSize', [{ planId: id, yes: YES }]);
      child.go();
      await own.world.reached(point, child.done().catch(() => {}));
      await child.kill();

      assert.equal((await change(own, id)).status, 'changed');
      await assertSize(own, { record: FOUR_CORES, orders });
    });
  }
});

describe('the plan is for one Codespace, not for its name', { concurrency: 8 }, () => {
  /** A plan in this status. When it is sent, GitHub did nothing. */
  async function planIn(own, status) {
    const { id } = await planOf(own);
    if (status === 'sent') {
      nextOrder(own, { network: true, works: false });
      await failsWith(change(own, id), 'change-unknown');
    }
    if (status === 'done') assert.equal((await change(own, id)).status, 'changed');
    return id;
  }
  /** Everything on this computer and on GitHub that a call could change. */
  const all = async (own, planId, others) => {
    const records = await Promise.all([own.id, ...others].map((id) => own.record(id)));
    for (const record of records) delete record?.lastLook;
    return structuredClone({ records, plan: fs.readFileSync(own.planFile(planId), 'utf8'), codespaces: own.world.onGitHub(), orders: own.world.orders().length });
  };
  async function refusedAsIs(own, planId, code, others = []) {
    const before = await all(own, planId, others);
    await failsWith(change(own, planId), code);
    assert.deepEqual(await all(own, planId, others), before, 'nothing is written or sent');
  }
  /** Another one of the plugin has the name now, and the size that ours was to get. */
  async function replace(own, machineNow = FOUR_CORES) {
    const next = elsewhere(77, { name: own.name, displayName: 'came later', machine: machineNow });
    await own.world.records.change(next.id, () => ({ id: next.id, name: own.name, displayName: 'came later', machine: machineNow.name, power: 'on' }));
    own.world.change((state) => { state.codespaces = [...state.codespaces.filter(({ id }) => id !== own.id), next]; });
    return next.id;
  }

  for (const status of ['sent', 'done']) {
    test(`${status}: when it is gone, or another one has its name, it is not found`, async (t) => {
      const own = await make(t);
      const id = await planIn(own, status);
      own.world.change((state) => { state.codespaces = state.codespaces.filter((one) => one.id !== own.id); });
      await refusedAsIs(own, id, 'not-found');
      for (const size of [FOUR_CORES, TWO_CORES]) await refusedAsIs(own, id, 'not-found', [await replace(own, size)]);
    });

    test(`${status}: another account is signed in, without and with a Codespace of that name`, async (t) => {
      const own = await make(t);
      const id = await planIn(own, status);
      own.world.change((state) => { state.account = { login: 'octo-other', id: 1002, type: 'User' }; });
      await refusedAsIs(own, id, 'other-account');
      own.world.change((state) => {
        state.codespaces.push(elsewhere(88, { name: own.name, machine: FOUR_CORES, owner: state.account }));
      });
      await refusedAsIs(own, id, 'other-account');
      own.world.change((state) => { state.account = { login: 'octo-person', id: 1001, type: 'User' }; });
      assert.equal((await change(own, id)).status, 'changed', 'the plan still holds for its own account');
    });
  }

  test('shown, and another one has the name: that one keeps its size', async (t) => {
    const own = await make(t);
    const id = await planIn(own, 'shown');
    const other = await replace(own, TWO_CORES);
    await assert.rejects(change(own, id), ({ code }) => ['not-found', 'plan-changed'].includes(code));
    assert.equal(own.world.orders().length, 0);
    assert.equal(own.onGitHub().machine.name, TWO_CORES.name);
    assert.equal((await own.record(other)).machine, TWO_CORES.name);
  });

  test('the first yes stays in the plan when the size is ordered a second time', async (t) => {
    const own = await make(t);
    const { id } = await planOf(own);
    const yes = () => JSON.parse(fs.readFileSync(own.planFile(id), 'utf8')).yes;
    nextOrder(own, { network: true, works: false });
    await failsWith(change(own, id, 'the first yes'), 'change-unknown');
    const first = yes();
    assert.equal(first.words, 'the first yes');
    own.world.pass(MINUTE);
    assert.equal((await change(own, id, 'the second yes')).status, 'changed');
    assert.equal(own.world.orders().length, 2);
    assert.deepEqual(yes(), first);
  });
});
