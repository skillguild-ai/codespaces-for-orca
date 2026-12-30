import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openGh } from '../core/gh.js';
import { failsWith, temporaryFolder } from './helpers/world.js';

const enterprise = 'example.ghe.com';
const plan = {
  repository: 'octo-person/hello',
  branch: 'main',
  machine: { name: 'basicLinux32gb' },
  displayName: 'my-name',
  idleMinutes: 30,
  retentionDays: 7,
};
const createArgs = [
  'codespace', 'create', '--repo=octo-person/hello', '--branch=main', '--machine=basicLinux32gb',
  '--display-name=my-name', '--idle-timeout=30m', '--retention-period=168h',
];
const callerRouting = {
  GH_HOST: 'example.invalid',
  GITHUB_API_URL: 'https://api.example.invalid',
  GITHUB_SERVER_URL: 'https://example.invalid',
  VSCS_LOCATION: 'somewhere',
  VSCS_TARGET: 'local',
  VSCS_TARGET_URL: 'https://vscs.example.invalid',
};

const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

// Each test checks the actual calls. The replies come from the fixture so that a wrong host
// can be seen in the arguments without changing the simulated GitHub response.
async function standIn(t, replies) {
  const root = await temporaryFolder(t);
  const command = path.join(root, 'gh');
  const script = path.join(root, 'gh.cjs');
  const journal = path.join(root, 'calls.jsonl');
  fs.writeFileSync(journal, '');
  fs.writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(script, String.raw`
const fs = require('node:fs');
const journal = ${JSON.stringify(journal)};
const index = fs.readFileSync(journal, 'utf8').split('\n').length - 1;
const argv = process.argv.slice(2);
const names = ${JSON.stringify(Object.keys(callerRouting))};
const environment = Object.fromEntries(names.filter((name) => name in process.env).map((name) => [name, process.env[name]]));
fs.appendFileSync(journal, JSON.stringify({ argv, environment }) + '\n');
const reply = ${JSON.stringify(replies)}[index];
if (reply) {
  process.stdout.write(reply.stdout ?? '');
  process.stderr.write(reply.stderr ?? '');
  process.exitCode = reply.exitCode ?? 0;
} else {
  process.stderr.write('Unexpected call of the test stand-in.\n');
  process.exitCode = 2;
}
`);
  return {
    command,
    calls: () => fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(JSON.parse),
  };
}

const account = (scopes) => ({
  stdout: `HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\nX-Oauth-Scopes: ${scopes}\r\n\r\n{"login":"octo-person","id":1001,"type":"User"}`,
});

const approval = (url) => ({
  exitCode: 1,
  stderr: ' ✓ Codespaces usage for this repository is paid for by octo-person\n' +
    'You must authorize or deny additional permissions requested by this codespace before continuing.\n' +
    `Open this URL in your browser to review and authorize additional permissions: ${url}\n` +
    'Alternatively, you can run "create" with the "--default-permissions" option to continue without authorizing additional permissions.\n',
});
const signedOut = [
  { exitCode: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login\n' },
  { exitCode: 1, stderr: 'gh: Bad credentials (HTTP 401)\n' },
];
const scopeRefusal = {
  exitCode: 1,
  stderr: 'gh: Must have admin rights to Repository. (HTTP 403)\n' +
    'gh: This API operation needs the "codespace" scope. To request it, run:  gh auth refresh -h example.ghe.com -s codespace\n',
};

test('14: every enterprise API read and order names the enterprise hostname', async (t) => {
  const fake = await standIn(t, [
    account('repo, codespace'), { stdout: '[{"codespaces":[]}]' }, { stdout: '{"id":42}' }, {}, {}, {}, {},
  ]);
  const gh = openGh(fake.command, enterprise);
  await gh.account();
  await gh.codespaces();
  await gh.codespace('my-name');
  await gh.start('my-name');
  await gh.stop('my-name');
  await gh.remove('my-name');
  await gh.setMachine('my-name', 'standardLinux32gb');

  assert.deepEqual(fake.calls().map(({ argv }) => argv), [
    ['api', '--hostname', 'example.ghe.com', '-i', 'user'],
    ['api', '--hostname', 'example.ghe.com', '--paginate', '--slurp', 'user/codespaces?per_page=100'],
    ['api', '--hostname', 'example.ghe.com', 'user/codespaces/my-name'],
    ['api', '--hostname', 'example.ghe.com', '-X', 'POST', 'user/codespaces/my-name/start'],
    ['api', '--hostname', 'example.ghe.com', '-X', 'POST', 'user/codespaces/my-name/stop'],
    ['api', '--hostname', 'example.ghe.com', '-X', 'DELETE', 'user/codespaces/my-name'],
    ['api', '--hostname', 'example.ghe.com', '-X', 'PATCH', 'user/codespaces/my-name', '-f', 'machine=standardLinux32gb'],
  ]);
});

test('15: API and create get only the enterprise routing environment', async (t) => {
  const fake = await standIn(t, [account('repo, codespace'), { stdout: 'my-name\n' }]);
  const previous = Object.fromEntries(Object.keys(callerRouting).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, callerRouting);
  const gh = openGh(fake.command, enterprise);
  await gh.account();
  await gh.create(plan);

  const calls = fake.calls();
  assert.deepEqual(calls.map(({ environment }) => environment), [
    { GH_HOST: 'example.ghe.com' }, { GH_HOST: 'example.ghe.com' },
  ]);
  assert.deepEqual(calls.map(({ argv }) => argv), [
    ['api', '--hostname', 'example.ghe.com', '-i', 'user'], createArgs,
  ]);
});

test('16: create gives the approval URL on the active enterprise host', async (t) => {
  const url = 'https://example.ghe.com/octo-person/hello/codespaces/allow_permissions?ref=main';
  const fake = await standIn(t, [approval(url)]);
  assert.deepEqual(await openGh(fake.command, enterprise).create(plan), { outcome: 'approval', url });
  assert.deepEqual(fake.calls(), [{ argv: createArgs, environment: { GH_HOST: 'example.ghe.com' } }]);
});

test('16: create excludes approval URLs on other hosts and look-alikes', async (t) => {
  const urls = [
    'https://github.com/octo-person/hello/codespaces/allow_permissions?ref=main',
    'https://example.ghe.com.evil.example/octo-person/hello/codespaces/allow_permissions?ref=main',
    'https://example-ghe-com/octo-person/hello/codespaces/allow_permissions?ref=main',
  ];
  const fake = await standIn(t, urls.map(approval));
  const gh = openGh(fake.command, enterprise);
  for (const url of urls) {
    const answer = await gh.create(plan);
    assert.notEqual(answer.outcome, 'approval', `refuses approval at ${url}`);
    assert.equal(Object.hasOwn(answer, 'url'), false, `no approval URL from ${url}`);
  }
  assert.deepEqual(fake.calls(), urls.map(() => ({
    argv: createArgs, environment: { GH_HOST: 'example.ghe.com' },
  })));
});

test('17: missing gh tells the person to install it and sign in to the enterprise host', async (t) => {
  const command = path.join(await temporaryFolder(t), 'missing-gh');
  const error = await failsWith(openGh(command, enterprise).account(), 'gh-missing');
  assert.equal(error.next, 'Install the GitHub command line tool gh (https://cli.github.com), then run: gh auth login -h example.ghe.com -s codespace');
});

test('17: signed-out replies give the enterprise login command without running it', async (t) => {
  const fake = await standIn(t, signedOut);
  const gh = openGh(fake.command, enterprise);
  for (const { exitCode } of signedOut) {
    const error = await failsWith(gh.account(), 'signed-out');
    assert.equal(error.next, 'Sign in on this computer with: gh auth login -h example.ghe.com -s codespace', `gh exited ${exitCode}`);
  }
  assert.deepEqual(fake.calls(), signedOut.map(() => ({
    argv: ['api', '--hostname', 'example.ghe.com', '-i', 'user'], environment: { GH_HOST: 'example.ghe.com' },
  })));
});

const scopeExplanation = 'The sign-in of gh lacks the right "codespace", which lets gh list, create, start, stop, connect to, change, and delete your Codespaces.';

test('17: a missing scope explains the right and gives the enterprise refresh command without running it', async (t) => {
  const fake = await standIn(t, [account('repo, read:org'), scopeRefusal]);
  const gh = openGh(fake.command, enterprise);
  for (const [reply, call] of [
    ['OAuth headers', () => gh.account()],
    ['API error', () => gh.codespaces()],
  ]) {
    const error = await failsWith(call(), 'scope-missing');
    assert.ok(error.what.endsWith(scopeExplanation), `explains the right for ${reply}`);
    assert.equal(error.next, 'Run this on your computer: gh auth refresh -h example.ghe.com -s codespace', reply);
  }
  assert.deepEqual(fake.calls(), [
    { argv: ['api', '--hostname', 'example.ghe.com', '-i', 'user'], environment: { GH_HOST: 'example.ghe.com' } },
    {
      argv: ['api', '--hostname', 'example.ghe.com', '--paginate', '--slurp', 'user/codespaces?per_page=100'],
      environment: { GH_HOST: 'example.ghe.com' },
    },
  ]);
});

const publicClients = [
  ['default', (command) => openGh(command)],
  ['explicit', (command) => openGh(command, 'github.com')],
];

test('18: default and explicit github.com keep the existing command arguments and environment', async (t) => {
  for (const [label, client] of publicClients) {
    const fake = await standIn(t, [account('repo, codespace'), {}, { stdout: 'my-name\n' }]);
    const gh = client(fake.command);
    await gh.account();
    await gh.start('my-name');
    await gh.create(plan);

    assert.deepEqual(fake.calls(), [
      { argv: ['api', '--hostname', 'github.com', '-i', 'user'], environment: { GH_HOST: 'github.com' } },
      {
        argv: ['api', '--hostname', 'github.com', '-X', 'POST', 'user/codespaces/my-name/start'],
        environment: { GH_HOST: 'github.com' },
      },
      { argv: createArgs, environment: { GH_HOST: 'github.com' } },
    ], label);
  }
});

test('18: default and explicit github.com accept only github.com approval URLs', async (t) => {
  const url = 'https://github.com/octo-person/hello/codespaces/allow_permissions?ref=main';
  const other = 'https://example.ghe.com/octo-person/hello/codespaces/allow_permissions?ref=main';
  for (const [label, client] of publicClients) {
    const fake = await standIn(t, [approval(url), approval(other)]);
    const gh = client(fake.command);
    assert.deepEqual(await gh.create(plan), { outcome: 'approval', url }, label);
    const answer = await gh.create(plan);
    assert.notEqual(answer.outcome, 'approval', label);
    assert.equal(Object.hasOwn(answer, 'url'), false, label);
    assert.deepEqual(fake.calls(), [
      { argv: createArgs, environment: { GH_HOST: 'github.com' } },
      { argv: createArgs, environment: { GH_HOST: 'github.com' } },
    ], label);
  }
});

test('18: default and explicit github.com keep the exact install, login and refresh hints', async (t) => {
  const missing = path.join(await temporaryFolder(t), 'missing-gh');
  for (const [label, client] of publicClients) {
    const error = await failsWith(client(missing).account(), 'gh-missing');
    assert.equal(error.next, 'Install the GitHub command line tool gh (https://cli.github.com), then run: gh auth login -h github.com -s codespace', label);

    const fake = await standIn(t, [signedOut[0], account('repo, read:org')]);
    const gh = client(fake.command);
    const login = await failsWith(gh.account(), 'signed-out');
    assert.equal(login.next, 'Sign in on this computer with: gh auth login -h github.com -s codespace', label);
    const refresh = await failsWith(gh.account(), 'scope-missing');
    assert.equal(refresh.next, 'Run this on your computer: gh auth refresh -h github.com -s codespace', label);
    assert.deepEqual(fake.calls(), [login, refresh].map(() => ({
      argv: ['api', '--hostname', 'github.com', '-i', 'user'], environment: { GH_HOST: 'github.com' },
    })), label);
  }
});
