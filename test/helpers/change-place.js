// What the tests of the two calls that change a Codespace share (its size, its deletion): one
// Codespace of the plugin beside others that must stay as they are, and the gate of the yes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { it } from 'node:test';
import { inspect } from 'node:util';
import { acts, elsewhere, failsWith, HOUR, makeWorld, SECOND, startChild } from './world.js';
import { assertTimes } from './texts.js';

export const test = it;
export const YES = 'yes, "do" it';

/**
 * `own.id` is made by the plugin, and so is `own.sibling`; `own.stranger` is not. `allows` is the
 * one change that this test may ask GitHub for: a start, a stop or a creation fails it.
 */
export async function makeOwn(t, { allows, ...options }) {
  const [mine, sibling, stranger] = [
    elsewhere(7, { displayName: 'made by the plugin' }), elsewhere(9, { displayName: 'its sibling' }), elsewhere(8),
  ];
  const world = await makeWorld(t, { codespaces: [stranger, mine, sibling], allows, ...options });
  const { id, name } = mine;
  for (const one of [mine, sibling]) {
    await world.records.change(one.id, () => ({
      id: one.id, name: one.name, displayName: one.display_name, machine: one.machine.name, power: 'on', kept: ['as it is'],
    }));
  }
  const own = {
    world, id, name, sibling, stranger,
    record: async (which = id) => (await world.records.read(which)).record ?? null,
    planFile: (planId) => path.join(world.recordsDir, 'plans', `${planId}.json`),
    onGitHub: (which = name) => world.onGitHub().find((one) => one.name === which && one._looksLeft !== 0) ?? null,
    /** Another process, as after a restart. `go()` starts the call, `done()` gives { result } or { error }. */
    child: (method, args, env) => startChild(t, 'call', { ...world.childOptions, method, args }, env),
    /** Nothing was ordered: GitHub and the record are as they were when this was called first. */
    async unchanged() {
      const now = structuredClone({ record: await own.record(), codespace: own.onGitHub() });
      if (now.record) delete now.record.lastLook;
      own.before ??= now;
      assert.deepEqual(world.orders(), [], 'nothing was ordered');
      assert.deepEqual(now, own.before);
    },
  };
  return own;
}

/** The plan is one, and is shown to the person. */
export function assertPlan(plan) {
  assert.match(String(plan?.id), /^[0-9a-f]{16}$/, `a plan, got ${inspect(plan)}`);
  assert.equal(typeof plan.text, 'string');
  assertTimes(plan.text, 'the plan');
  return plan;
}

/**
 * The gate, the same for both. `make(t)` gives an own; `plan(own)` and `act(own, { planId, yes })`
 * are the two calls; `args(own, planId)` the arguments of the second for another process; `done(own)`
 * asserts that it was done once. `change` is a list of [name, what happens, what the new plan shows],
 * one after the other in one world, each with the plan that the one before led to.
 */
export function testGate({ make, plan, act, method, args, order, change, done }) {
  const ready = async (t) => {
    const own = await make(t);
    await own.unchanged();
    return { own, one: assertPlan(await plan(own)) };
  };

  test('gate: the first call changes nothing; without words nothing is done, and the plan still holds', async (t) => {
    const { own, one } = await ready(t);
    assert.equal(one.expiresAt, new Date(own.world.now() + 24 * HOUR).toISOString());
    for (const yes of [undefined, null, '', '  \n', true, 1, {}]) {
      await failsWith(act(own, { planId: one.id, yes }), 'yes-missing');
    }
    await own.unchanged();

    own.world.pass(24 * HOUR - SECOND);
    const at = new Date(own.world.now()).toISOString();
    await acts(act(own, { planId: one.id, yes: YES }), 'a yes a second before the 24 hours end');
    await done(own);
    const { yes } = JSON.parse(fs.readFileSync(own.planFile(one.id), 'utf8'));
    assert.equal(yes?.words, YES);
    assert.ok(yes.at >= at && yes.at <= new Date(own.world.now()).toISOString(), `the time of the yes: ${yes.at}`);
  });

  test('gate: a plan that is not there, is damaged, or is older than 24 hours', async (t) => {
    const { own, one } = await ready(t);
    for (const planId of [`${one.id}0`, 'no-such-plan', `../plans/${one.id}`, 'f'.repeat(16), '', undefined, null, 7]) {
      await failsWith(act(own, { planId, yes: YES }), 'plan-not-found');
    }
    own.world.pass(24 * HOUR + SECOND);
    const expired = await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-expired');
    assert.match(expired.message, /\bolder than 24 hours\b/);

    const damaged = assertPlan(await plan(own));
    fs.writeFileSync(own.planFile(damaged.id), fs.readFileSync(own.planFile(damaged.id), 'utf8').slice(0, 40));
    await failsWith(act(own, { planId: damaged.id, yes: YES }), 'plan-not-found');
    await own.unchanged();
  });

  test('gate: two calls at once from two processes: only one acts', async (t) => {
    const { own, one } = await ready(t);
    own.world.change((state) => { state.holdAt = order; });
    const child = await own.child(method, args(own, one.id));
    child.go();
    await own.world.reached(order, child.done().catch(() => {}));
    await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-in-use');
    own.world.release(order);
    const { result, error } = await child.done();
    assert.equal(error, undefined);
    assert.ok(result.status);
    await done(own);
  });

  test('plan changed, late: 23 hours after the showing a fact changes, so nothing is done, and there is a new plan for a new yes', async (t) => {
    const { own, one } = await ready(t);
    const [[name, happen, shows]] = change;
    own.world.pass(23 * HOUR);
    await happen(own, one);
    own.before = undefined;
    await own.unchanged();
    const { newPlan } = await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-changed');
    await own.unchanged();
    assert.notEqual(assertPlan(newPlan).id, one.id, name);
    if (shows) assert.match(newPlan.text, shows, name);
    assert.ok(Date.parse(newPlan.expiresAt) > own.world.now(), 'the new plan holds from now on');
    await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-used');
    await act(own, { planId: newPlan.id, yes: YES });
    await done(own);
  });

  test('plan changed: each time a fact changes nothing is done, and there is a new plan for a new yes', async (t) => {
    let { own, one } = await ready(t);
    for (const [name, happen, shows] of change) {
      await happen(own, one);
      own.before = undefined;
      await own.unchanged();
      try {
        const { newPlan } = await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-changed');
        await own.unchanged();
        assert.notEqual(assertPlan(newPlan).id, one.id);
        if (shows) assert.match(newPlan.text, shows);
        await failsWith(act(own, { planId: one.id, yes: YES }), 'plan-used');
        one = newPlan;
      } catch (error) {
        error.message = `${name}: ${error.message}`;
        throw error;
      }
    }
    await act(own, { planId: one.id, yes: YES });
    await done(own);
  });
}
