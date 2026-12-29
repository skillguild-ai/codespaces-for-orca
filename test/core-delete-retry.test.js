// Issue 24, the review of pull request 27: before a deletion goes on, the plugin looks at the work again, and on
// any difference it does not act and shows the difference first (specs agent-tools, "Two steps for what costs or
// destroys"). This holds for a deletion that was begun while GitHub still has the Codespace, for asking for its plan
// again, and for an agent that is at work now and was not in the plan. Seam: `createCore(...).planDelete` and
// `.delete`. The Codespace is made by the core itself; `gh`, `orca` and `ssh` for the look are stand-ins, and the SSH
// configuration is a real file. Other tests of a deletion are in core-delete and core-delete-gone.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertPlan, test, YES } from './helpers/change-place.js';
import { acts, failsWith, HOUR, makeWorld } from './helpers/world.js';

const HOST = 'cs-one';
const PERSONS = 'Host work\n  User me\n\n# the end, without a line break';
const AT_WORK = 'At work there when the plugin looked: claude (busy-one).';
const agent = (state, address = null) => ({ tool: 'claude', name: 'busy-one', state, since: null, confirmed: true, workspace: '/workspaces/hello', address });
/** What the look on the Codespace says: these changed files in its one worktree, and these agents. */
const answer = ({ files = [], agents = [] } = {}) => ({
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z',
  repositories: [{
    path: '/workspaces/hello', known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [{ path: '/workspaces/hello', branch: 'main', files: { count: files.length, names: files } }],
    branches: [{ name: 'topic/half', commits: 2, checkedOut: false }], tags: [], looseCommits: [], stashes: [],
  }],
  agents, bots: [], terminals: [], lastKeyAt: null, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] },
  desktop: { on: false, lastInputAt: null }, notSeen: [],
});
const DELETED = ({ name }) => ({ status: 'deleted', name, notices: [] });

/** One Codespace that the plugin made and connected, on, and the look on it says `says`. */
async function make(t, says = answer()) {
  const world = await makeWorld(t, { allows: ['create', 'DELETE'] });
  const { codespace: { name } } = await world.made(await world.plan());
  world.turnOn(name);
  const { id } = world.onGitHub().find((one) => one.name === name);
  fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
  fs.writeFileSync(world.sshConfig, PERSONS);
  await world.core().connection.add({ id, name, host: HOST });
  world.orcaHas(HOST, []);
  world.lookSays(says);
  const connection = [world.childOptions.ssh, HOST, 'bash', '-ls'];
  const own = {
    world, id, name,
    plan: async () => assertPlan(await world.core().planDelete(name, { connection })),
    /** A look on the Codespace alone, as the plugin keeps it in the record, with no plan. */
    look: () => world.core().check(name, { connection }),
    delete: (planId) => world.core().delete({ planId, yes: YES, connection }),
    status: (planId) => JSON.parse(fs.readFileSync(path.join(world.recordsDir, 'plans', `${planId}.json`), 'utf8')).status,
    orders: () => world.orders().length,
    there: () => world.onGitHub().some((one) => one.id === id && one._looksLeft !== 0),
    record: async () => (await world.records.read(id)).record ?? null,
    /** From now on the look cannot connect: what the real connection does while the word is "off". */
    cannotLook: () => fs.rmSync(path.join(world.root, 'look says')),
    /** A plan whose order went out and did not arrive, which nobody knows: GitHub still has the Codespace. */
    async begun() {
      const plan = await own.plan();
      world.change((state) => { state.nextOrders.push({ network: true, works: false }); });
      await failsWith(own.delete(plan.id), 'delete-not-confirmed');
      assert.equal(own.status(plan.id), 'sent');
      assert.equal(own.orders(), 1);
      assert.ok(own.there(), 'GitHub still has it');
      return plan;
    },
  };
  return own;
}

/** Refused with plan-changed: no order more than `orders`, the Codespace and its record stay, and the old plan is used up. Gives the new plan. */
async function replaced(own, old, orders) {
  const { newPlan } = await failsWith(own.delete(old.id), 'plan-changed');
  assert.equal(own.orders(), orders, 'no DELETE was sent');
  assert.ok(own.there(), 'GitHub still has it');
  assert.ok(await own.record(), 'its record stays');
  assertPlan(newPlan);
  assert.notEqual(newPlan.id, old.id, 'a new plan');
  assert.ok(!newPlan.begun, 'which needs a new yes');
  await failsWith(own.delete(old.id), 'plan-used');
  assert.equal(own.orders(), orders);
  return newPlan;
}

describe('a begun deletion, while GitHub still has the Codespace', { concurrency: 6 }, () => {
  test('the probe of the review: GitHub was lost after the look, and two hours later a new file is there: no DELETE, and a new plan names the file', async (t) => {
    const own = await make(t);
    const plan = await own.plan();
    // The look at the work is the last thing before the order. Right after it, GitHub cannot be reached.
    own.world.holdLook();
    const call = own.delete(plan.id);
    await own.world.reached('look', call);
    own.world.trouble({ kind: 'network', on: '^GET user/codespaces/' });
    own.world.release('look');
    await assert.rejects(call, { name: 'PluginError' });
    assert.equal(own.status(plan.id), 'sent');
    assert.equal(own.orders(), 0, 'no order went out');
    own.world.trouble();

    own.world.pass(2 * HOUR);
    own.world.lookSays(answer({ files: ['new-idea.txt'] })); // not pushed
    const newPlan = await replaced(own, plan, 0);
    assert.ok(newPlan.text.includes('new-idea.txt'), newPlan.text);
  });

  test('the same yes, with nothing new there and a look that works: it looks again, and goes on', async (t) => {
    const own = await make(t);
    const plan = await own.begun();
    own.world.pass(2 * HOUR);
    const looks = own.world.looks().length;
    assert.deepEqual(await acts(own.delete(plan.id), 'the same yes with nothing new'), DELETED(own));
    assert.ok(own.world.looks().length > looks, 'it looked at the work again');
    assert.equal(own.orders(), 2);
    assert.ok(!own.there(), 'gone');
  });

  test('the same yes, and the look cannot tell: no DELETE, and a new plan says that it is not known what is there', async (t) => {
    const own = await make(t);
    const plan = await own.begun();
    assert.equal((await own.record()).power, 'off');
    own.world.pass(2 * HOUR);
    own.cannotLook();
    const newPlan = await replaced(own, plan, 1);
    assert.equal(newPlan.looked, 'failed');
    assert.match(newPlan.text, /\bnot known\b/i);
  });

  test('asking for the plan again within the 24 hours: a new plan with a new look, and the old one is used up', async (t) => {
    const own = await make(t);
    const plan = await own.begun();
    own.world.pass(HOUR);
    const looks = own.world.looks().length;
    own.world.lookSays(answer({ files: ['since-then.txt'] }));

    const again = await own.plan();

    assert.notEqual(again.id, plan.id, 'a new plan');
    assert.ok(!again.begun, 'which needs a new yes');
    assert.equal(again.looked, 'now');
    assert.ok(own.world.looks().length > looks, 'with a new look at the work');
    assert.ok(again.text.includes('since-then.txt'), again.text);
    assert.doesNotMatch(again.text, /call codespace_yes again with this plan/i, 'the old yes is not pointed to');
    await failsWith(own.delete(plan.id), 'plan-used');
    assert.equal(own.orders(), 1, 'nothing more was sent');
    assert.deepEqual(await own.delete(again.id), DELETED(own));
    assert.equal(own.orders(), 2);
  });

  test('GitHub has it no longer: asking again gives the begun plan back, and the same yes clears up without a new one', async (t) => {
    const own = await make(t);
    const plan = await own.begun();
    own.world.setCodespace(own.name, { _looksLeft: 0 });
    own.world.pass(HOUR);
    const again = await own.plan();
    assert.deepEqual([again.id, again.begun], [plan.id, true]);
    assert.deepEqual(await own.delete(plan.id), DELETED(own));
    assert.equal(own.orders(), 1, 'no second order');
  });
});

// A retry reuses the yes only when its new look can tell what would be lost, and that is what the plan said.
describe('a look that cannot tell what is there', { concurrency: 6 }, () => {
  /** Before the plan: the look fails, or the Codespace is stopped and was never looked at. Gives what the plan says then. */
  const BLIND = [
    ['the look fails', (own) => own.cannotLook(), 'failed'],
    ['it is stopped and was never looked at', (own) => own.world.turnOff(own.name), 'not-known'],
  ];

  for (const [what, blind, looked] of BLIND) {
    test(`${what} before the plan: the first yes to its warning still deletes`, async (t) => {
      const own = await make(t);
      blind(own);
      const plan = await own.plan();
      assert.equal(plan.looked, looked);
      assert.deepEqual(await acts(own.delete(plan.id), 'the first yes to a plan that warned'), DELETED(own));
      assert.equal(own.orders(), 1);
    });

    test(`${what} before the plan, the first DELETE did not arrive, and two hours later the same yes comes again: no second DELETE, and a new plan`, async (t) => {
      const own = await make(t);
      blind(own);
      const plan = await own.begun();
      assert.equal(plan.looked, looked);
      own.world.pass(2 * HOUR); // and the look can still not tell
      const newPlan = await replaced(own, plan, 1);
      assert.equal(newPlan.looked, looked);
    });

    test(`${what} before the plan, the first DELETE did not arrive, and GitHub has it no longer: the same yes clears up`, async (t) => {
      const own = await make(t);
      blind(own);
      const plan = await own.begun();
      own.world.setCodespace(own.name, { _looksLeft: 0 });
      own.world.pass(2 * HOUR);
      assert.deepEqual(await acts(own.delete(plan.id), 'the same yes after GitHub lost it'), DELETED(own));
      assert.equal(own.orders(), 1, 'no second order');
      assert.equal(await own.record(), null, 'its record is cleared up');
    });
  }
});

// A retry reuses the yes only when the new look is complete: current, and with everything looked at.
describe('a look that did not see everything', { concurrency: 6 }, () => {
  const NOT_EVERYTHING = 'It is not known whether everything there is on GitHub, because not everything could be looked at.';
  /** Its time as the look writes it, without the milliseconds. */
  const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  /** The look says this now, with the time of now: as with a git older than 2.43 (core/check.sh), or everything seen. */
  function says(own, { isWhole }) {
    const at = stamp(own.world.now());
    const seen = isWhole
      ? answer()
      : { ...answer(), repositories: null, notSeen: [{ what: 'repositories', where: null, reason: 'git-too-old' }] };
    own.world.lookSays({ ...seen, startedAt: at, endedAt: at });
  }
  /** Looked on while it runs, and stopped a minute later, before the plan: the plan goes by that look, as "before". */
  async function lookedThenStopped(own, isWhole) {
    says(own, { isWhole });
    await own.look();
    own.world.pass(60_000);
    own.world.turnOff(own.name);
  }

  for (const isWhole of [false, true]) {
    const what = isWhole ? 'everything was looked at' : 'not everything could be looked at (git too old)';
    test(`stopped a minute after a look where ${what}: the first yes to its plan deletes`, async (t) => {
      const own = await make(t);
      await lookedThenStopped(own, isWhole);
      const plan = await own.plan();
      assert.equal(plan.looked, 'before');
      assert.equal(plan.text.includes(NOT_EVERYTHING), !isWhole, plan.text);
      assert.deepEqual(await acts(own.delete(plan.id), 'the first yes'), DELETED(own));
      assert.equal(own.orders(), 1);
    });
  }

  test('the case A of the review: stopped a minute after a look that could not see everything, the first DELETE did not arrive, and two hours later the same yes: no second DELETE, and a new plan', async (t) => {
    const own = await make(t);
    await lookedThenStopped(own, false);
    const plan = await own.begun();
    assert.equal(plan.looked, 'before');
    assert.ok(plan.text.includes(NOT_EVERYTHING), plan.text);
    own.world.pass(2 * HOUR); // still stopped, and the kept look still counts
    const newPlan = await replaced(own, plan, 1);
    assert.ok(newPlan.text.includes(NOT_EVERYTHING), newPlan.text);
  });

  test('the case B of the review: on at the plan and the first yes, with a look that could not see everything, stopped right after the DELETE that did not arrive, and two hours later the same yes: no second DELETE, and a new plan', async (t) => {
    const own = await make(t);
    says(own, { isWhole: false });
    const plan = await own.begun();
    assert.equal(plan.looked, 'now');
    assert.ok(plan.text.includes(NOT_EVERYTHING), plan.text);
    own.world.turnOff(own.name);
    own.world.pass(2 * HOUR);
    const newPlan = await replaced(own, plan, 1);
    assert.ok(newPlan.text.includes(NOT_EVERYTHING), newPlan.text);
  });

  test('the control: stopped a minute after a look that saw everything, the first DELETE did not arrive, and two hours later the same yes deletes, with a second DELETE', async (t) => {
    const own = await make(t);
    await lookedThenStopped(own, true);
    const plan = await own.begun();
    assert.equal(plan.looked, 'before');
    own.world.pass(2 * HOUR);
    assert.deepEqual(await acts(own.delete(plan.id), 'the same yes with a complete look that still counts'), DELETED(own));
    assert.equal(own.orders(), 2);
  });

  test('on, with a look that could not see everything: the first yes deletes; and when its DELETE did not arrive and GitHub has it no longer, the same yes clears up', async (t) => {
    const first = await make(t);
    says(first, { isWhole: false });
    const shown = await first.plan();
    assert.ok(shown.text.includes(NOT_EVERYTHING), shown.text);
    assert.deepEqual(await acts(first.delete(shown.id), 'the first yes'), DELETED(first));
    assert.equal(first.orders(), 1);

    const own = await make(t);
    says(own, { isWhole: false });
    const plan = await own.begun();
    own.world.setCodespace(own.name, { _looksLeft: 0 });
    own.world.pass(2 * HOUR);
    assert.deepEqual(await acts(own.delete(plan.id), 'the same yes after GitHub lost it'), DELETED(own));
    assert.equal(own.orders(), 1, 'no second order');
    assert.equal(await own.record(), null, 'its record is cleared up');
  });
});

describe('an agent at work', { concurrency: 6 }, () => {
  for (const [what, before] of [['idle', [agent('waiting')]], ['not there', []]]) {
    test(`the first yes 23 hours after the plan: an agent that was ${what} is at work now, so no DELETE, and the new plan says so`, async (t) => {
      const own = await make(t, answer({ agents: before }));
      const plan = await own.plan();
      assert.ok(!plan.text.includes(AT_WORK), plan.text);
      own.world.pass(23 * HOUR);
      own.world.lookSays(answer({ agents: [agent('working')] }));
      const newPlan = await replaced(own, plan, 0);
      assert.ok(newPlan.text.includes(AT_WORK), newPlan.text);
    });
  }

  test('a begun deletion, retried: an agent that was idle is at work now, so no DELETE, and the new plan says so', async (t) => {
    const own = await make(t, answer({ agents: [agent('waiting')] }));
    const plan = await own.begun();
    own.world.pass(2 * HOUR);
    own.world.lookSays(answer({ agents: [agent('working')] }));
    const newPlan = await replaced(own, plan, 1);
    assert.ok(newPlan.text.includes(AT_WORK), newPlan.text);
  });

  // Agents are told apart by their address where they have one, else by their name; each of the plan counts once.
  for (const [what, other] of [['idle', [agent('waiting', 'tab-2:pane-1')]], ['not there', []]]) {
    test(`the probe of the review: one of two agents of the same name was at work, the other ${what}, and 23 hours later both are: no DELETE`, async (t) => {
      const own = await make(t, answer({ agents: [agent('working', 'tab-1:pane-1'), ...other] }));
      const plan = await own.plan();
      own.world.pass(23 * HOUR);
      own.world.lookSays(answer({ agents: [agent('working', 'tab-1:pane-1'), agent('working', 'tab-2:pane-1')] }));
      const newPlan = await replaced(own, plan, 0);
      const line = newPlan.text.split('\n').find((each) => each.startsWith('At work there when the plugin looked:')) ?? '';
      assert.ok(line.split('busy-one').length - 1 >= 2, `both agents at work in:\n${newPlan.text}`);
    });
  }

  // Without an address only the name tells them apart: then each agent of the plan stands for one at work, not more.
  for (const [what, other] of [['idle', [agent('waiting')]], ['not there', []]]) {
    test(`two agents of the same name and no address, one at work in the plan, the other ${what}, and 23 hours later both are: no DELETE`, async (t) => {
      const own = await make(t, answer({ agents: [agent('working'), ...other] }));
      const plan = await own.plan();
      own.world.pass(23 * HOUR);
      own.world.lookSays(answer({ agents: [agent('working'), agent('working')] }));
      const newPlan = await replaced(own, plan, 0);
      const line = newPlan.text.split('\n').find((each) => each.startsWith('At work there when the plugin looked:')) ?? '';
      assert.ok(line.split('busy-one').length - 1 >= 2, `both agents at work in:\n${newPlan.text}`);
    });
  }

  test('the agent at work now has the name of the one at work in the plan, but another address: no DELETE', async (t) => {
    const own = await make(t, answer({ agents: [agent('working', 'tab-1:pane-1')] }));
    const plan = await own.plan();
    own.world.pass(23 * HOUR);
    own.world.lookSays(answer({ agents: [agent('working', 'tab-3:pane-1')] }));
    const newPlan = await replaced(own, plan, 0);
    assert.match(newPlan.text, /^At work there when the plugin looked: .*busy-one/m);
  });

  test('of two agents of the same name at work in the plan, one stopped: no reason to refuse, it is deleted', async (t) => {
    const own = await make(t, answer({ agents: [agent('working', 'tab-1:pane-1'), agent('working', 'tab-2:pane-1')] }));
    const plan = await own.plan();
    own.world.pass(23 * HOUR);
    own.world.lookSays(answer({ agents: [agent('working', 'tab-1:pane-1'), agent('done', 'tab-2:pane-1')] }));
    assert.deepEqual(await acts(own.delete(plan.id), 'the yes after one agent stopped'), DELETED(own));
    assert.equal(own.orders(), 1);
  });

  test('an agent that was at work in the plan and is idle now is no reason to refuse: it is deleted', async (t) => {
    const own = await make(t, answer({ agents: [agent('working')] }));
    const plan = await own.plan();
    assert.ok(plan.text.includes(AT_WORK), plan.text);
    own.world.pass(HOUR);
    own.world.lookSays(answer({ agents: [agent('waiting')] }));
    assert.deepEqual(await acts(own.delete(plan.id), 'the yes after the agent stopped working'), DELETED(own));
    assert.equal(own.orders(), 1);
  });
});
