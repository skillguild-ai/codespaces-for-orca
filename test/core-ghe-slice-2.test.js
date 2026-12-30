// Issue 40, group 2: record ownership and the host seen by an already-running core and its tools.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { openOrca } from '../core/orca.js';
import { openRecords } from '../core/records.js';
import { openTools } from '../core/tools.js';
import { elsewhere, failsWith, makeWorld, WISH } from './helpers/world.js';

const PUBLIC = 'github.com';
const ENTERPRISE = 'example.ghe.com';
const ID = 42;
const NAME = 'hello-public';
const ENTERPRISE_NAME = 'hello-enterprise';
const WANTED = { ...WISH, machine: 'basicLinux32gb' };
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";
const stopped = (name) => elsewhere(1, { id: ID, name, state: 'Shutdown' });

async function twoHosts(t, { publicSpaces = [], enterpriseSpaces = [] } = {}) {
  const publicWorld = await makeWorld(t, { codespaces: publicSpaces });
  const enterpriseWorld = await makeWorld(t, {
    codespaces: enterpriseSpaces,
    repository: { defaultBranch: 'enterprise-main', branches: ['enterprise-main'] },
  });
  const { recordsDir, root } = publicWorld;
  const gh = path.join(root, 'route-gh');
  const journal = path.join(root, 'routing.tsv');
  fs.writeFileSync(journal, '');
  // Both stand-ins model the same gh API. Record the product's real routing before translating
  // the flag to the hostname the existing test helper recognizes.
  fs.writeFileSync(gh, `#!/bin/sh
printf '%s\t%s\t%s\t%s\n' "$GH_HOST" "$1" "$2" "$3" >> ${quote(journal)}
case "$GH_HOST" in
  github.com) target=${quote(publicWorld.gh)} ;;
  example.ghe.com) target=${quote(enterpriseWorld.gh)} ;;
  *) echo 'Unexpected GH_HOST in the test fixture.' >&2; exit 1 ;;
esac
if [ "$1" = api ] && [ "$2" = --hostname ]; then
  shift 3
  exec "$target" api --hostname github.com "$@"
fi
exec "$target" "$@"
`, { mode: 0o755 });

  const core = publicWorld.core({ gh });
  const tools = openTools(core);
  return {
    core, publicWorld, enterpriseWorld, recordsDir,
    switchTo: openHost(recordsDir).write,
    call: (tool, given) => tools.find(({ name }) => name === tool).call(given),
    apiHosts: () => fs.readFileSync(journal, 'utf8').trimEnd().split('\n')
      .map((line) => line.split('\t'))
      .filter(([, command]) => command === 'api')
      .map(([host, , flag, hostname]) => [host, flag, hostname]),
  };
}

function recordFile(dir, host) {
  return path.join(dir, ...(host === PUBLIC ? [] : ['hosts', host]), `${ID}.json`);
}

function seedRecord(dir, host, name) {
  const file = recordFile(dir, host);
  const record = { id: ID, name, power: 'off', ...(host === PUBLIC ? {} : { githubHost: host }) };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return { file, record, bytes: fs.readFileSync(file) };
}

test('a legacy root record and an enterprise record with the same ID can be read and changed independently', async (t) => {
  const { recordsDir } = await makeWorld(t);
  const old = seedRecord(recordsDir, PUBLIC, NAME);
  const enterprise = seedRecord(recordsDir, ENTERPRISE, ENTERPRISE_NAME);
  const publicRecords = openRecords(recordsDir);
  const enterpriseRecords = openRecords(recordsDir, undefined, undefined, ENTERPRISE);

  assert.deepEqual(await publicRecords.read(ID), { status: 'ok', record: old.record });
  assert.deepEqual(await enterpriseRecords.read(ID), { status: 'ok', record: enterprise.record });
  await enterpriseRecords.change(ID, (record) => ({ ...record, power: 'on' }));

  assert.deepEqual(JSON.parse(fs.readFileSync(enterprise.file, 'utf8')), { ...enterprise.record, power: 'on' });
  assert.deepEqual(fs.readFileSync(old.file), old.bytes);
});

test('creating a Codespace on each host with the same GitHub ID writes two records that identify their owners', async (t) => {
  const { core, publicWorld, enterpriseWorld, recordsDir, switchTo } = await twoHosts(t);
  for (const world of [publicWorld, enterpriseWorld]) world.change((state) => { state.nextId = ID; });

  const publicPlan = await core.plan(WANTED);
  const first = await core.create({ planId: publicPlan.id, yes: 'Yes, make it.' });
  assert.equal(first.status, 'made');
  assert.equal(first.codespace.id, ID);
  const before = fs.readFileSync(recordFile(recordsDir, PUBLIC));

  await switchTo(ENTERPRISE);
  const enterprisePlan = await core.plan(WANTED);
  const second = await core.create({ planId: enterprisePlan.id, yes: 'Yes, make it.' });
  assert.equal(second.status, 'made');
  assert.equal(second.codespace.id, ID);
  assert.equal(enterpriseWorld.creations().length, 1, 'one creation went to the enterprise host');
  assert.equal(publicWorld.creations().length, 1, 'one creation went to github.com');

  const enterpriseFile = recordFile(recordsDir, ENTERPRISE);
  assert.ok(fs.existsSync(enterpriseFile), 'creation writes to the enterprise record directory');
  const publicRecord = JSON.parse(before);
  const enterpriseRecord = JSON.parse(fs.readFileSync(enterpriseFile, 'utf8'));
  assert.equal(publicRecord.githubHost, PUBLIC);
  assert.equal(enterpriseRecord.githubHost, ENTERPRISE);
  assert.equal(publicRecord.name, first.codespace.name);
  assert.equal(enterpriseRecord.name, second.codespace.name);
  assert.deepEqual(await core.recordOf(ID), { status: 'ok', record: enterpriseRecord });
  assert.deepEqual(fs.readFileSync(recordFile(recordsDir, PUBLIC)), before);
});

test('Orca finds the project for the requested GitHub host when both remotes have the same repository', async (t) => {
  const world = await makeWorld(t);
  const server = 'env-one';
  world.change(({ orca }) => {
    orca.environments = [{ id: server, name: 'A test environment', orcadDeployment: { sshTargetId: 'ssh-one' } }];
    orca.repos = [
      { environment: server, path: '/workspaces/public', gitRemoteIdentity: { canonicalKey: 'github.com/Octo-Person/Hello' } },
      { environment: server, path: '/workspaces/enterprise', gitRemoteIdentity: { canonicalKey: 'example.ghe.com/Octo-Person/Hello' } },
    ];
  });
  const orca = openOrca(world.orca);
  assert.equal(await orca.projectPath(server, 'octo-person/hello'), '/workspaces/public');
  assert.equal(await orca.projectPath(server, 'octo-person/hello', PUBLIC), '/workspaces/public');
  assert.equal(await orca.projectPath(server, 'octo-person/hello', ENTERPRISE), '/workspaces/enterprise');
  assert.equal(await orca.projectPath(server, 'octo-person/hello', 'another.ghe.com'), undefined);
});

test('a long-lived tool starts using the new host while an in-flight plan keeps the host it began with', async (t) => {
  const { core, publicWorld, call, switchTo, apiHosts } = await twoHosts(t, {
    publicSpaces: [stopped(NAME)], enterpriseSpaces: [stopped(ENTERPRISE_NAME)],
  });
  // Freeze the command and tool deadlines. The fixture still polls its events in real time.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const before = await call('codespaces_look', {});
  assert.match(before.text, /hello-public/);

  publicWorld.change((state) => { state.holdCall = { number: 1, when: 'before' }; });
  const pending = core.plan(WANTED);
  let after;
  let plan;
  try {
    await publicWorld.reached('call', pending);
    await switchTo(ENTERPRISE);
    after = await call('codespaces_look', {});
  } finally {
    publicWorld.release('call');
    plan = await pending;
  }

  assert.equal(after.isError, undefined);
  assert.match(after.text, /hello-enterprise/);
  assert.doesNotMatch(after.text, /hello-public/);
  assert.equal(plan.branch, 'main', 'the resumed plan used the public repository');
  assert.deepEqual(apiHosts(), [PUBLIC, PUBLIC, ENTERPRISE, PUBLIC, PUBLIC, PUBLIC]
    .map((host) => [host, '--hostname', host]));
  await switchTo(PUBLIC);
  assert.deepEqual(await call('codespaces_look', {}), before);
});

test('a new background round can handle the same ID on the new host while the old round is in flight', async (t) => {
  const { core, recordsDir, publicWorld, switchTo, apiHosts } = await twoHosts(t, {
    publicSpaces: [stopped(NAME)], enterpriseSpaces: [stopped(ENTERPRISE_NAME)],
  });
  const oldRecord = seedRecord(recordsDir, PUBLIC, NAME);
  const newRecord = seedRecord(recordsDir, ENTERPRISE, ENTERPRISE_NAME);
  // The paused command must wait for the fixture release, even if the new round is slow.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  publicWorld.change((state) => { state.holdCall = { number: 1, when: 'before' }; });
  const pending = core.round();
  let second;
  let first;
  try {
    await publicWorld.reached('call', pending);
    await switchTo(ENTERPRISE);
    second = await core.round();
    assert.deepEqual(fs.readFileSync(oldRecord.file), oldRecord.bytes, 'the public round is still paused');
  } finally {
    publicWorld.release('call');
    first = await pending;
  }

  assert.deepEqual(second, [{ id: '42', name: ENTERPRISE_NAME, status: 'off' }]);
  assert.deepEqual(first, [{ id: '42', name: NAME, status: 'off' }]);
  assert.equal(JSON.parse(fs.readFileSync(newRecord.file, 'utf8')).lastSeen.state, 'Shutdown');
  assert.equal(JSON.parse(fs.readFileSync(oldRecord.file, 'utf8')).lastSeen.state, 'Shutdown');
  assert.deepEqual(apiHosts(), [[PUBLIC, '--hostname', PUBLIC], [ENTERPRISE, '--hostname', ENTERPRISE]]);
});

for (const [active, owner, name, existsOnActive] of [
  [PUBLIC, ENTERPRISE, ENTERPRISE_NAME, false],
  [ENTERPRISE, PUBLIC, NAME, true],
]) {
  test(`a named tool refuses the record on ${owner} while using ${active}`, async (t) => {
    const { core, recordsDir, publicWorld, enterpriseWorld, switchTo, call } = await twoHosts(t, {
      enterpriseSpaces: existsOnActive ? [stopped(name)] : [],
    });
    const inactive = seedRecord(recordsDir, owner, name);
    if (active !== PUBLIC) await switchTo(active);

    for (const tool of ['codespaces_look', 'codespace_start', 'codespace_delete']) {
      const answer = await call(tool, { codespace: name });
      assert.equal(answer.isError, true, tool);
      assert.ok(answer.text.includes(owner), `${tool}: ${answer.text}`);
      assert.match(answer.text, /\b(?:switch|change|select)\b[^\n]*\bpanel\b/i, tool);
    }
    await failsWith(core.facts(name), 'other-host');
    assert.deepEqual(fs.readFileSync(inactive.file), inactive.bytes);
    assert.equal(fs.existsSync(recordFile(recordsDir, active)), false);
    for (const world of [publicWorld, enterpriseWorld]) {
      assert.ok(world.calls().every(({ kind, method }) => kind === 'api' && method === 'GET'));
      assert.deepEqual(world.looks(), []);
      assert.equal(fs.existsSync(world.sshConfig), false);
    }
    const offHost = owner === PUBLIC ? publicWorld : enterpriseWorld;
    assert.deepEqual(offHost.journal(), [], 'even the lookup stayed on the active host');
  });
}

test('the github.com tool response for an empty list retains its exact bytes', async (t) => {
  const { call, switchTo } = await twoHosts(t);
  const expected = { text: 'There is no Codespace. codespace_template and codespace_new make one.' };
  assert.deepEqual(await call('codespaces_look', {}), expected);
  await switchTo(PUBLIC);
  assert.deepEqual(await call('codespaces_look', {}), expected);
});
