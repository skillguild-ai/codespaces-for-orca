// Issue 40, group 3a: a yes and the plugin's reads only see plans on the active GitHub host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { openRecords } from '../core/records.js';
import { openTools } from '../core/tools.js';
import { openGit } from './helpers/git-objects.js';
import { elsewhere, failsWith, HOUR, makeWorld, RANGER, SECOND, START, WISH } from './helpers/world.js';

const PUBLIC = 'github.com';
const ENTERPRISE = 'example.ghe.com';
const HOST = 'orca-kept-host';
const ACCOUNT = 'octo-person';
const REPOSITORY = 'octo-person/hello';
const WANTED = { ...WISH, machine: 'basicLinux32gb' };
const COPY = { repository: REPOSITORY, branch: 'main', tools: ['claude'] };
const YES = 'Yes, as shown.';
const SPACE = elsewhere(1, { state: 'Shutdown' });
const { id: ID, name: NAME } = SPACE;
const TARGET = { id: ID, name: NAME };
const EXPIRES = '2026-12-23T17:00:00.000Z';
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

async function twoHosts(t, { publicSpaces = [], enterpriseSpaces = [] } = {}) {
  const options = { allows: ['create', 'PATCH', 'DELETE'] };
  const pub = await makeWorld(t, { ...options, codespaces: publicSpaces });
  const ent = await makeWorld(t, { ...options, codespaces: enterpriseSpaces });
  const { recordsDir, root } = pub;
  const gh = path.join(root, 'route-gh');
  // The small GitHub expects github.com in --hostname. Each host has its own state.
  fs.writeFileSync(gh, `#!/bin/sh
case "$GH_HOST" in
  github.com) target=${quote(pub.gh)} ;;
  example.ghe.com) target=${quote(ent.gh)} ;;
  *) exit 64 ;;
esac
if [ "$1" = api ] && [ "$2" = --hostname ]; then
  shift 3
  exec "$target" api --hostname github.com "$@"
fi
exec "$target" "$@"
`, { mode: 0o755 });
  const orca = path.join(root, 'call-as-ranger');
  fs.writeFileSync(orca, `#!/bin/sh
export ORCA_AGENT_SESSION_ID=group-3a-session
exec ${quote(pub.orca)} "$@"
`, { mode: 0o755 });
  pub.change(({ orca: state }) => { state.chats['group-3a-session'] = { bot: RANGER.id, title: 'Host safety' }; });
  const core = pub.core({ gh, orca });
  // The tool and command deadlines must not decide the result while the stand-ins are running.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call: yes } = openTools(core).find(({ name }) => name === 'codespace_yes');
  return {
    core, pub, ent,
    switchTo: openHost(recordsDir).write,
    pass: (ms) => { pub.pass(ms); ent.pass(ms); },
    yes: (id) => yes({ plan: id, words: YES }),
    remoteCalls: () => [...pub.calls(), ...ent.calls(), ...pub.looks()],
    orcaChanges: () => pub.journal().filter(({ event, command }) =>
      event === 'orca' && ['environment forget', 'host rm'].includes(command)),
    store: (kind, id) => path.join(recordsDir, kind === 'template' ? 'copies' : 'plans', id + '.json'),
    records: (host) => openRecords(recordsDir, undefined, undefined, host),
  };
}

function stored(world, kind, plan) {
  return fs.readFileSync(world.store(kind, plan.id), 'utf8');
}

function writePlan(world, number, plan) {
  const id = number.toString(16).padStart(16, '0');
  const file = world.store(plan.kind, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ id, account: ACCOUNT, expiresAt: EXPIRES, ...plan }));
  return id;
}

async function seedRecord(world, host, more) {
  await world.records(host).change(ID, () => ({
    ...TARGET, githubHost: host, power: 'off', bot: { id: RANGER.id, name: RANGER.name }, ...more,
  }));
}

const direct = {
  create: (core, id) => core.create({ planId: id, yes: YES }),
  size: (core, id) => core.changeSize({ planId: id, yes: YES }),
  delete: (core, id) => core.delete({ planId: id, yes: YES }),
  template: (core, id) => core.writeCopy({ id, yes: YES }),
};

async function refusesOnOtherHost(world, kind, plan) {
  const snapshot = async () => ({
    plan: stored(world, kind, plan),
    remoteCalls: world.remoteCalls(),
    orcaChanges: world.orcaChanges(),
    records: await Promise.all([PUBLIC, ENTERPRISE].map((host) => world.records(host).read(ID))),
    sshConfig: fs.existsSync(world.pub.sshConfig) ? fs.readFileSync(world.pub.sshConfig, 'utf8') : null,
  });
  const before = await snapshot();
  const answer = await world.yes(plan.id);
  assert.equal(answer.isError, true, answer.text);
  assert.match(answer.text, /github\.com/);
  assert.match(answer.text, /example\.ghe\.com/);
  const error = await failsWith(direct[kind](world.core, plan.id), 'other-host');
  assert.match(error.message, /github\.com/);
  assert.match(error.message, /example\.ghe\.com/);
  assert.deepEqual(await snapshot(), before);
}

const flows = {
  create: {
    show: ({ core }) => core.plan(WANTED),
    finished: 'made',
    acted: ({ pub, ent }) => [pub.creations().length, ent.creations().length],
  },
  size: {
    async show(world) {
      for (const host of [PUBLIC, ENTERPRISE]) await seedRecord(world, host);
      return world.core.planSize(NAME, { cores: 4 });
    },
    finished: 'changed',
    acted: ({ pub, ent }) => [pub.orders().length, ent.orders().length],
  },
  delete: {
    show: ({ core }) => core.planDelete(NAME),
    finished: 'deleted',
    acted: ({ pub, ent }) => [pub.orders().length, ent.orders().length],
  },
  template: {
    show: ({ core }) => core.showCopy(COPY),
    finished: 'written',
    acted: ({ pub, ent }) => [pub, ent].map((world) =>
      world.calls().filter(({ method, path }) => method === 'PATCH' && path.endsWith('/git/refs/heads/main')).length),
  },
};

for (const [kind, flow] of Object.entries(flows)) {
  test(`${kind} plan on github.com is refused on another host and still holds at hour 23`, async (t) => {
    const world = await twoHosts(t, { publicSpaces: [SPACE], enterpriseSpaces: [SPACE] });
    if (kind === 'template') {
      for (const remote of [world.pub, world.ent]) openGit(remote).push('main', { 'README.md': '# Hello\n' });
    }
    const plan = await flow.show(world);
    world.pass(23 * HOUR);

    await world.switchTo(ENTERPRISE);
    await refusesOnOtherHost(world, kind, plan);
    assert.equal(JSON.parse(stored(world, kind, plan)).githubHost, PUBLIC);
    assert.deepEqual(flow.acted(world), [0, 0]);

    await world.switchTo(PUBLIC);
    const answer = await direct[kind](world.core, plan.id);
    assert.equal(answer.status, flow.finished);
    assert.deepEqual(flow.acted(world), [1, 0]);
  });
}

test('an identical template shown on each host keeps both copies and the original public output', async (t) => {
  const world = await twoHosts(t);
  const pubGit = openGit(world.pub);
  const entGit = openGit(world.ent);
  const seed = { 'README.md': '# Same repository on both hosts\n' };
  const base = pubGit.push('main', seed);
  assert.equal(entGit.push('main', seed), base);
  const publicPlan = await world.core.showCopy(COPY);
  const publicBytes = stored(world, 'template', publicPlan);

  await world.switchTo(ENTERPRISE);
  const enterprisePlan = await world.core.showCopy(COPY);
  assert.deepEqual(
    [enterprisePlan.repository, enterprisePlan.branch, enterprisePlan.head, enterprisePlan.files],
    [publicPlan.repository, publicPlan.branch, publicPlan.head, publicPlan.files],
  );
  assert.notEqual(enterprisePlan.id, publicPlan.id);
  assert.equal(stored(world, 'template', publicPlan), publicBytes);
  assert.equal(JSON.parse(stored(world, 'template', enterprisePlan)).githubHost, ENTERPRISE);
  await refusesOnOtherHost(world, 'template', publicPlan);

  const written = await direct.template(world.core, enterprisePlan.id);
  assert.deepEqual([written.status, pubGit.branch('main').head, entGit.branch('main').head], ['written', base, written.commit]);
  await world.switchTo(PUBLIC);
  await refusesOnOtherHost(world, 'template', enterprisePlan);
  assert.deepEqual(await world.core.showCopy(COPY), publicPlan);
  assert.equal((await direct.template(world.core, publicPlan.id)).status, 'written');
  assert.notEqual(pubGit.branch('main').head, base);
});

test('a legacy plan belongs to github.com and an attempted yes elsewhere does not extend its lifetime', async (t) => {
  const world = await twoHosts(t);
  async function legacyPlan() {
    const plan = await world.core.plan(WANTED);
    const kept = JSON.parse(stored(world, 'create', plan));
    delete kept.githubHost;
    fs.writeFileSync(world.store('create', plan.id), JSON.stringify(kept));
    return plan;
  }
  const plan = await legacyPlan();
  const expired = await legacyPlan();
  world.pass(23 * HOUR);
  await world.switchTo(ENTERPRISE);
  await refusesOnOtherHost(world, 'create', plan);
  await refusesOnOtherHost(world, 'create', expired);

  await world.switchTo(PUBLIC);
  assert.equal((await direct.create(world.core, plan.id)).status, 'made');
  world.pass(HOUR + SECOND);
  const before = world.remoteCalls();
  await failsWith(direct.create(world.core, expired.id), 'plan-expired');
  assert.deepEqual(world.remoteCalls(), before);
  assert.equal(JSON.parse(stored(world, 'create', expired)).status, 'shown');
});

test('a sent enterprise creation refuses another host and then finishes on its own without another order', async (t) => {
  const world = await twoHosts(t);
  await world.switchTo(ENTERPRISE);
  const plan = await world.core.plan(WANTED);
  world.ent.nextCreation({ error: 'HTTP 502: Server Error', hidden: true });
  await failsWith(direct.create(world.core, plan.id), 'creation-unknown');
  assert.equal(JSON.parse(stored(world, 'create', plan)).status, 'sent');

  await world.switchTo(PUBLIC);
  await refusesOnOtherHost(world, 'create', plan);
  assert.equal(JSON.parse(stored(world, 'create', plan)).githubHost, ENTERPRISE);

  world.ent.change(({ codespaces }) => { delete codespaces[0]._hidden; });
  await world.switchTo(ENTERPRISE);
  assert.equal((await direct.create(world.core, plan.id)).status, 'made');
  assert.deepEqual([world.ent.creations().length, world.pub.creations().length], [1, 0]);
});

test('approval-pending plans refuse another host and keep the 24 hours given by GitHub approval', async (t) => {
  const world = await twoHosts(t);
  const plan = await world.core.plan(WANTED);
  world.pub.changeRepository({ approvalUrl: 'https://github.com/octo-person/hello/codespaces/allow_permissions?ref=main' });
  world.pass(23 * HOUR);
  assert.equal((await direct.create(world.core, plan.id)).status, 'approval-needed');
  assert.equal(JSON.parse(stored(world, 'create', plan)).status, 'approval');
  world.pass(23 * HOUR);

  await world.switchTo(ENTERPRISE);
  await refusesOnOtherHost(world, 'create', plan);

  world.pub.changeRepository({ approvalUrl: null });
  await world.switchTo(PUBLIC);
  assert.equal((await direct.create(world.core, plan.id)).status, 'made');
  assert.deepEqual([world.pub.onGitHub().length, world.ent.creations().length], [1, 0]);
});


test('a gone enterprise deletion with an already-read Orca host refuses elsewhere and resumes cleanup at home', async (t) => {
  const world = await twoHosts(t);
  await world.switchTo(ENTERPRISE);
  const planId = writePlan(world, 1, { githubHost: ENTERPRISE, status: 'made' });
  await seedRecord(world, ENTERPRISE, { planId, githubHost: ENTERPRISE });
  await world.core.connection.add({ ...TARGET, host: HOST });
  world.pub.orcaHas(HOST, []);
  world.pub.change(({ orca }) => { orca.fails = 'host rm'; });

  const plan = await world.core.planDelete(NAME);
  const first = await direct.delete(world.core, plan.id);
  assert.deepEqual(first.notices.map(({ code }) => code), ['orca-not-cleaned']);
  const kept = JSON.parse(stored(world, 'delete', plan));
  assert.deepEqual([kept.status, kept.host], ['gone', HOST]);
  assert.equal(await world.core.connection.host(ID), null, 'the SSH entry is gone but the Orca host is still known');

  await world.switchTo(PUBLIC);
  await refusesOnOtherHost(world, 'delete', plan);
  assert.equal(kept.githubHost, ENTERPRISE);
  assert.equal((await world.records(ENTERPRISE).read(ID)).status, 'ok');

  world.pub.change(({ orca }) => { orca.fails = null; });
  await world.switchTo(ENTERPRISE);
  assert.deepEqual(await world.yes(plan.id), { text: `The Codespace ${NAME} is deleted.` });
  assert.equal(world.pub.change(({ orca }) => orca.hosts.length), 0);
  assert.equal((await world.core.recordOf(ID)).status, 'missing');
  assert.deepEqual([world.pub.orders(), world.ent.orders()], [[], []]);
});

test('list and individual reads only infer plugin ownership from creations on their own host', async (t) => {
  const other = elsewhere(2, { state: 'Shutdown' });
  const world = await twoHosts(t, { publicSpaces: [SPACE, other], enterpriseSpaces: [SPACE, other] });
  const enterprisePlan = writePlan(world, 1, { githubHost: ENTERPRISE, status: 'sent', displayName: SPACE.display_name });
  writePlan(world, 2, { status: 'made', name: other.name });

  async function check(name, made, plan) {
    const read = [await world.core.look(name), (await world.core.facts(name)).entry, (await world.core.list()).find((entry) => entry.name === name)];
    for (const entry of read) assert.deepEqual([entry.madeByPlugin, entry.unfinishedPlan], [made, plan], name);
  }
  await check(other.name, true, null);
  await check(NAME, false, null);
  await world.switchTo(ENTERPRISE);
  await check(NAME, true, enterprisePlan);
  await check(other.name, false, null);
});

test('a pending deletion of the same name is reused only on its own host', async (t) => {
  const world = await twoHosts(t);
  const legacy = writePlan(world, 1, {
    kind: 'delete', status: 'gone', codespace: TARGET, yes: { words: YES, at: START },
  });
  const made = writePlan(world, 2, { githubHost: ENTERPRISE, status: 'made' });
  await seedRecord(world, ENTERPRISE, { planId: made, githubHost: ENTERPRISE });
  const resumed = await world.core.planDelete(NAME);
  assert.deepEqual([resumed.id, resumed.begun], [legacy, true]);

  await world.switchTo(ENTERPRISE);
  const local = await world.core.planDelete(NAME);
  assert.notEqual(local.id, legacy);
  assert.equal(local.looked, 'gone');
  assert.ok(!local.begun);
  assert.equal(JSON.parse(stored(world, 'delete', local)).githubHost, ENTERPRISE);
});

test('a sent deletion on github.com does not stop the other host tracking power for the same ID', async (t) => {
  const starting = { ...SPACE, state: 'Starting' };
  const world = await twoHosts(t, { publicSpaces: [starting], enterpriseSpaces: [starting] });
  writePlan(world, 1, { kind: 'delete', status: 'sent', githubHost: PUBLIC, codespace: TARGET });
  await seedRecord(world, PUBLIC);
  await seedRecord(world, ENTERPRISE, { githubHost: ENTERPRISE });

  assert.deepEqual(await world.core.round(), [{ id: String(ID), name: NAME, status: 'off' }]);
  await world.switchTo(ENTERPRISE);
  assert.deepEqual(await world.core.round(), [{ id: String(ID), name: NAME, status: 'on-not-connected' }]);
  assert.deepEqual([world.pub.orders(), world.ent.orders()], [[], []]);
});

test('approval history shows only the active host, including legacy github.com yeses', async (t) => {
  const world = await twoHosts(t);
  writePlan(world, 1, { status: 'made', name: 'made-public', yes: { words: YES, at: START } });
  writePlan(world, 2, { kind: 'delete', status: 'gone', githubHost: ENTERPRISE, codespace: TARGET, yes: { words: YES, at: START } });
  assert.deepEqual(await world.core.yeses(), [{ what: 'made', name: 'made-public', words: YES, at: START }]);
  await world.switchTo(ENTERPRISE);
  assert.deepEqual(await world.core.yeses(), [{ what: 'deleted', name: NAME, words: YES, at: START }]);
  assert.deepEqual(world.remoteCalls(), []);
});

test('the github.com creation plan preserves its exact public text and exposed fields', async (t) => {
  const world = await twoHosts(t);
  const plan = await world.core.plan(WANTED);
  assert.equal(plan.text, [
    'Your account octo-person pays for this Codespace.',
    'Repository: octo-person/hello, branch main.',
    'Kind: attached. The workers of your bot "Ranger" run there; it is the paired bot. It gets the news of the Codespace, and is the one bot that can start, stop, change and delete it.',
    'Size: 2 cores, 8 GB RAM, 32 GB storage.',
    'Price while it is on: 0.18 US dollars per hour.',
    'Price of storage, also while it is stopped: 0.07 US dollars per GB and month for what is stored, so at most about 2.24 US dollars a month when its disk of 32 GB is full.',
    "These are GitHub's list prices, read on 2026-12-22, before any free hours.",
    'GitHub is asked to stop it after 30 minutes without use, and to delete it 30 days after a stop. These two are fixed at the creation; the settings below can be changed at any time.',
    'The plugin stops it after 30 minutes without work, also while Orca is connected.',
    'A program that runs in a terminal does not count as work.',
    'GitHub stops every Codespace after 12 hours, also while it is in use: programs end then, files stay. Its bot is told 30 minutes before.',
    'After the creation the plugin writes one marked entry into ~/.ssh/config on this computer, so that Orca can connect. Nothing else in that file changes, and the entry goes with the Codespace.',
    'Orca starts agents there with all permissions open: they run commands and change files without asking first.',
  ].join('\n'));
  assert.equal(Object.hasOwn(plan, 'githubHost'), false);
  assert.equal(plan.expiresAt, EXPIRES);
});
