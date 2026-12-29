// Issue 7, task 7.1, second part: a Codespace that somebody deleted elsewhere is cleared up here (interface-7.1b,
// point 1; specs codespaces, "Delete only with a yes that names it"; agent-tools, "Two steps for what costs or
// destroys"). Seam: `createCore(...).planDelete` and `.delete`. The Codespace is made by the core itself, so its
// record and the plan of its creation are real ones. `gh` and `orca` are stand-ins, `ssh` for a look too, and the
// SSH configuration is a real file. The small GitHub lets no DELETE through but where a test allows it. What a
// deletion does while GitHub still has the Codespace has its own tests (core-delete).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertPlan, test, YES } from './helpers/change-place.js';
import { acts, elsewhere, failsWith, HOUR, makeWorld, SECOND, startChild } from './helpers/world.js';

const HOST = 'cs-one';
const PERSONS = 'Host work\n  User me\n\n# the end, without a line break';
const ANSWER = {
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z',
  repositories: [{
    path: '/workspaces/hello', known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [{ path: '/workspaces/hello', branch: 'main', files: { count: 0, names: [] } }],
    branches: [{ name: 'topic/half', commits: 2, checkedOut: false }], tags: [], looseCommits: [], stashes: [],
  }],
  agents: [], bots: [], terminals: [], lastKeyAt: null, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] },
  desktop: { on: false, lastInputAt: null }, notSeen: [],
};
const codes = ({ notices }) => notices.map(({ code }) => code);
const signIn = ({ world }, login) => world.change((state) => { state.account = { ...state.account, login }; });

/**
 * One Codespace that the plugin made and connected, beside a sibling of the plugin and a host of the person, and
 * GitHub has it no longer. With `isThere` it still has it.
 */
async function make(t, { allows = [], isThere = false } = {}) {
  const sibling = elsewhere(9);
  const world = await makeWorld(t, { codespaces: [sibling], allows: ['create', ...allows] });
  const { codespace: { name } } = await world.made(await world.plan());
  const onGitHub = world.onGitHub().find((one) => one.name === name);
  const { id } = onGitHub;
  const { records, sshConfig } = world;
  await records.change(sibling.id, () => ({ id: sibling.id, name: sibling.name, displayName: sibling.display_name, power: 'on' }));
  fs.mkdirSync(path.dirname(sshConfig), { recursive: true });
  fs.writeFileSync(sshConfig, PERSONS);
  const { connection } = world.core();
  await connection.add({ id: sibling.id, name: sibling.name, host: 'cs-sibling' });
  const withoutOwn = fs.readFileSync(sshConfig, 'utf8');
  await connection.add({ id, name, host: HOST });
  world.orcaHas('cs-sibling', []);
  const inOrca = () => world.change(({ orca: { hosts, environments } }) => ({ hosts, environments }));
  const orcaWithoutOwn = inOrca();
  world.orcaHas(HOST, []);
  world.lookSays(ANSWER);

  const plansDir = path.join(world.recordsDir, 'plans');
  const own = {
    world, id, name, sibling,
    look: { connection: [world.childOptions.ssh, HOST, 'bash', '-ls'] },
    record: async (which = id) => (await records.read(which)).record ?? null,
    note: (change) => records.change(id, (record) => JSON.parse(JSON.stringify({ ...record, ...change }))),
    planFile: (planId) => path.join(plansDir, `${planId}.json`),
    kept: (planId) => JSON.parse(fs.readFileSync(own.planFile(planId), 'utf8')),
    plans: () => fs.readdirSync(plansDir).filter((file) => file.endsWith('.json')).sort(),
    ask: (options) => world.core().planDelete(name, options),
    plan: async () => assertPlan(await own.ask()),
    delete: (planId, more = {}) => world.core().delete({ planId, yes: YES, ...more }),
    isGone: () => world.setCodespace(name, { _looksLeft: 0 }),
    isBack: () => world.change((state) => { state.codespaces = [...state.codespaces.filter((one) => one.id !== id), { ...onGitHub, state: 'Available', _course: [] }]; }),
    orca: (more) => world.change((state) => { Object.assign(state.orca, more); }),
    /** All that is here, and what GitHub and the Codespace were asked to do. */
    all: async () => ({
      record: await own.record(), sibling: await own.record(sibling.id), config: fs.readFileSync(sshConfig, 'utf8'), orca: inOrca(),
      orders: world.orders().length + world.starts().length + world.stops().length, connected: [...world.looks(), ...world.connections()],
    }),
    /** Nothing of it is left here, all the rest is as it was, and GitHub got no order. */
    async cleared() {
      const all = await own.all();
      assert.deepEqual(all, { ...own.before, record: null, config: withoutOwn, orca: orcaWithoutOwn });
      assert.deepEqual([all.orders, all.connected], [0, []]);
    },
    /** Refused with this code, and nothing is changed or planned. */
    async refused(code, options) {
      const [before, plans] = [await own.all(), own.plans()];
      const error = await failsWith(own.ask(options), code);
      assert.deepEqual([await own.all(), own.plans()], [before, plans], 'nothing is changed, and there is no plan');
      return error;
    },
  };
  own.before = await own.all();
  assert.ok(own.before.record.planId, 'the record names the plan of its creation');
  if (!isThere) own.isGone();
  return own;
}
const DELETED = ({ name }, notices = []) => ({ status: 'deleted', name, notices });

describe('gone at GitHub: the plan', { concurrency: 6 }, () => {
  test('it has the usual form and says what goes on this computer; nothing is changed, and nothing connects', async (t) => {
    const own = await make(t);
    const asked = () => own.world.journal().filter(({ event }) => event === 'orca').length;
    const before = asked();
    const plan = await own.plan(); // without a connection
    const { displayName } = own.before.record;
    assert.deepEqual(plan.codespace, { id: own.id, name: own.name, displayName, repository: 'octo-person/hello', branch: 'main', state: null });
    assert.deepEqual([plan.account, plan.looked, plan.look, plan.lost], ['octo-person', 'gone', null, null]);
    assert.equal(plan.expiresAt, new Date(own.world.now() + 24 * HOUR).toISOString());
    assert.ok(!plan.begun);
    assert.deepEqual(await own.all(), own.before);
    assert.equal(asked(), before, 'Orca was not asked');
  });

  test('its text: GitHub has it no longer, nothing is deleted there, what goes here, and the question', async (t) => {
    const own = await make(t);
    const { text } = await own.plan();
    for (const fact of [
      own.name, /\bGitHub\b[^.]*\b(?:no longer|not\b[^.]*\bany ?more)\b/i,
      /\bnothing\b[^.]*\bdelet|\bdelet[^.]*\bnothing\b|\bno\b[^.]*\bdelet|\bdelet[^.]*\bnot?\b/i,
      /\brecord\b/i, /\bSSH\b/, /\bhost\b[^.]*\bOrca\b|\bOrca\b[^.]*\bhost\b/i, /\byes\b/i,
    ]) assert.ok(typeof fact === 'string' ? text.includes(fact) : fact.test(text), `${fact} in:\n${text}`);
    assert.doesNotMatch(text, /undefined|\bnull\b|\[object|topic\/half/);
  });

  test('no record has the name: not found, as before', async (t) => {
    const own = await make(t);
    const { planDelete } = own.world.core();
    own.world.setCodespace(own.sibling.name, { _looksLeft: 0 });
    await own.world.records.remove(own.sibling.id); // now it is one that the plugin did not make
    const before = [await own.all(), own.plans()];
    for (const name of [own.sibling.name, 'never-there-x5v7wq9r', own.before.record.displayName]) await failsWith(planDelete(name), 'not-found');
    assert.deepEqual([await own.all(), own.plans()], before);
  });
});

// For another account GitHub says "not found" of a Codespace that is still there.
describe('gone, or only not to be seen', { concurrency: 6 }, () => {
  for (const isThere of [true, false]) {
    test(`another account is signed in, and it is ${isThere ? 'still there' : 'gone'}: refused, with both accounts and how to change`, async (t) => {
      const own = await make(t, { isThere });
      signIn(own, 'octo-other');
      const { message } = await own.refused('other-account');
      for (const fact of [/\bocto-other\b/, /\bocto-person\b/, /\bgh auth (?:switch|login)\b/]) assert.match(message, fact);
      signIn(own, 'octo-person');
      if (!isThere) assert.equal((await own.plan()).looked, 'gone', 'with the right one there is a plan');
    });
  }

  const change = (what) => (own) => {
    const file = own.planFile(own.before.record.planId);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...what }));
  };
  for (const [what, lose] of [
    ['the record names no plan', (own) => own.note({ planId: undefined })],
    ['its file is gone', (own) => fs.rmSync(own.planFile(own.before.record.planId))],
    ['its file is damaged', (own) => fs.writeFileSync(own.planFile(own.before.record.planId), '{"account":"octo-per')],
    ['it names no account', change({ account: undefined })],
    ['its account is empty', change({ account: '' })],
  ]) {
    test(`with which account it was made is not known, ${what}: refused, because "not found" proves nothing then`, async (t) => {
      const own = await make(t, { isThere: true });
      signIn(own, 'octo-other');
      await lose(own);
      const { message } = await own.refused('account-not-known');
      assert.match(message, /\baccount\b/i);
      assert.match(message, /\bprov(?:es?|en)\b|\bproof\b|\b(?:cannot|can not) (?:tell|say|know)\b|\bnot (?:known|clear|certain)\b/i, 'that this proves nothing');
      signIn(own, 'octo-person');
      own.isGone();
      await own.refused('account-not-known');
    });
  }

  for (const [what, trouble] of [
    ['nobody is signed in', { kind: 'signed-out' }],
    ['GitHub does not say who is signed in', { kind: 'http', status: 503, message: 'Made up trouble', on: '^GET user$' }],
    ['GitHub does not say whether it is there', { kind: 'network', on: '^GET user/codespaces/' }],
  ]) {
    test(`${what}: the error of gh, the same as for one that is there, and no plan`, async (t) => {
      const [gone, there] = [await make(t), await make(t, { isThere: true })];
      const errors = await Promise.all([gone, there].map(async (own) => {
        own.world.trouble(trouble);
        const [before, plans] = [await own.all(), own.plans()];
        const error = await own.ask(own.look).then(() => assert.fail('there is a plan'), (caught) => caught);
        assert.deepEqual([await own.all(), own.plans()], [before, plans]);
        return error;
      }));
      assert.equal(errors[0].name, 'PluginError', String(errors[0]));
      assert.equal(errors[0].code, errors[1].code);
      assert.ok(!['not-found', 'other-account', 'account-not-known'].includes(errors[0].code), errors[0].code);
    });
  }
});

describe('gone at GitHub: the yes', { concurrency: 6 }, () => {
  test('without a yes, or 24 hours later, nothing happens; a new plan holds, up to its last second', async (t) => {
    const own = await make(t);
    const old = await own.plan();
    for (const yes of [undefined, null, '', ' \n ', true]) await failsWith(own.delete(old.id, { yes }), 'yes-missing');
    own.world.pass(24 * HOUR + SECOND);
    const expired = await failsWith(own.delete(old.id), 'plan-expired');
    assert.match(expired.message, /\bolder than 24 hours\b/);
    assert.deepEqual(await own.all(), own.before);

    const { id } = await own.plan();
    own.world.pass(24 * HOUR - SECOND);
    assert.deepEqual(await acts(own.delete(id), 'a yes a second before the 24 hours end'), DELETED(own));
    await own.cleared();
  });

  test('it clears up the record, the entry for SSH and the host in Orca, and GitHub gets no order; the words are kept', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    const at = new Date(own.world.now()).toISOString();
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.cleared();
    assert.deepEqual(own.kept(id).yes, { words: YES, at });

    own.world.pass(25 * HOUR);
    assert.deepEqual(await own.delete(id), DELETED(own), 'the same yes once more does nothing, also after the 24 hours');
    await own.cleared();
    await failsWith(own.ask(), 'not-found');
  });

  for (const [name, breaks, mends, code] of [
    ['Orca does not run', (own) => own.orca({ running: false }), (own) => own.orca({ running: true }), 'orca-not-cleaned'],
    ['the host cannot be removed', (own) => own.orca({ fails: 'host rm' }), (own) => own.orca({ fails: null }), 'orca-not-cleaned'],
    ['the entry for SSH cannot be read', (own) => {
      const { sshConfig } = own.world;
      own.whole = fs.readFileSync(sshConfig, 'utf8');
      fs.writeFileSync(sshConfig, own.whole.replace(`# <<< codespaces-for-orca ${own.id}\n`, ''));
    }, (own) => fs.writeFileSync(own.world.sshConfig, own.whole), 'ssh-not-cleaned'],
  ]) {
    test(`${name}: a notice says what is left, the plan is given again, and the same yes goes on after the 24 hours`, async (t) => {
      const own = await make(t);
      const { id } = await own.plan();
      breaks(own);
      const answer = await own.delete(id);
      assert.deepEqual([answer.status, codes(answer)], ['deleted', [code]]);
      assert.match(answer.notices[0].text, /\w+ \w+/);
      assert.ok(await own.record(), 'the record goes last');

      own.world.pass(25 * HOUR);
      const again = await own.plan();
      assert.deepEqual([again.id, again.begun], [id, true]);
      mends(own);
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.cleared();
    });
  }

  test('the person changed the entry for SSH: it stays until the person agrees to that difference', async (t) => {
    const own = await make(t);
    const { sshConfig } = own.world;
    const edited = fs.readFileSync(sshConfig, 'utf8').replace(new RegExp(`(codespaces-for-orca ${own.id} [^]*?)(\\n {2}User vscode)`), '$1$2\n  Port 2222');
    assert.match(edited, /Port 2222/);
    fs.writeFileSync(sshConfig, edited);
    const { id } = await own.plan();
    const answer = await own.delete(id);
    assert.deepEqual([answer.status, codes(answer)], ['deleted', ['ssh-not-cleaned']]);
    const [{ difference }] = answer.notices;
    assert.match(difference, /^\+ .*Port 2222$/m);
    assert.equal(fs.readFileSync(sshConfig, 'utf8'), edited);
    assert.deepEqual(await own.delete(id, { agreedTo: difference }), DELETED(own));
    await own.cleared();
  });

  test('killed while it clears up: the same yes goes on from there', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.world.change((state) => { state.holdAt = 'orca host rm'; });
    const child = await startChild(t, 'call', { ...own.world.childOptions, method: 'delete', args: [{ planId: id, yes: YES }] });
    child.go();
    await own.world.reached('orca host rm', child.done().catch(() => {}));
    await child.kill();
    assert.ok(await own.record());
    own.world.change((state) => { state.holdAt = null; });
    own.world.pass(25 * HOUR);
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.cleared();
  });
});

describe('gone when the plan was made, and at the yes it is another way', { concurrency: 6 }, () => {
  test('GitHub has it after all: nothing goes, and there is a new, ordinary plan, which needs its own yes', async (t) => {
    const own = await make(t, { allows: ['DELETE'] });
    const { id } = await own.plan();
    own.isBack();
    const { newPlan } = await failsWith(own.delete(id, own.look), 'plan-changed');
    assert.notEqual(assertPlan(newPlan).id, id);
    assert.deepEqual([newPlan.looked, newPlan.codespace.id, newPlan.codespace.state], ['now', own.id, 'Available']);
    assert.deepEqual(newPlan.look.answer, ANSWER);
    assert.match(newPlan.text, /topic\/half/, 'what would be lost');
    const stays = async () => {
      const { record: { lastLook, ...record }, connected, ...rest } = await own.all();
      const { record: before, connected: _, ...others } = own.before;
      assert.deepEqual([record, rest], [before, others]);
    };
    await stays();
    await failsWith(own.delete(id, own.look), 'plan-used');
    await stays();

    assert.deepEqual(await own.delete(newPlan.id, own.look), DELETED(own));
    assert.equal(own.world.orders().length, 1, 'now it is deleted at GitHub');
    assert.equal(await own.record(), null);
  });

  test('GitHub has it after all, 23 hours after the plan: nothing goes, and there is a new plan, which needs its own yes', async (t) => {
    const own = await make(t, { allows: ['DELETE'] });
    const { id } = await own.plan();
    own.world.pass(23 * HOUR);
    own.isBack();
    const { newPlan } = await failsWith(own.delete(id, own.look), 'plan-changed');
    assert.notEqual(assertPlan(newPlan).id, id);
    assert.deepEqual([newPlan.looked, newPlan.codespace.id], ['now', own.id]);
    assert.ok(Date.parse(newPlan.expiresAt) > own.world.now(), 'the new plan holds from now on');
    assert.equal(own.world.orders().length, 0, 'nothing was deleted');
    assert.ok(await own.record(), 'its record stays');
    await failsWith(own.delete(id, own.look), 'plan-used');
    assert.equal(own.world.orders().length, 0);
  });

  test('another one has the name: that one stays, and ours is cleared up', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    const other = elsewhere(77, { name: own.name, displayName: 'came later' });
    own.world.change((state) => { state.codespaces = [...state.codespaces.filter((one) => one.id !== own.id), other]; });
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.cleared();
    assert.equal(own.world.onGitHub().find(({ name }) => name === own.name)?.id, other.id);
  });

  test('another account is signed in: nothing goes, and with the right one the same plan still holds', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    signIn(own, 'octo-other');
    await failsWith(own.delete(id), 'other-account');
    assert.deepEqual(await own.all(), own.before);
    signIn(own, 'octo-person');
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.cleared();
  });

  test('GitHub does not say whether it is there: nothing goes, and the plan still holds', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.world.trouble({ kind: 'network', on: '^GET user/codespaces/' });
    await assert.rejects(own.delete(id), { name: 'PluginError' });
    assert.deepEqual(await own.all(), own.before);
    own.world.trouble();
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.cleared();
  });
});
