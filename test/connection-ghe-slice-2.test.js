// Issue 40, group 2: SSH configuration as written by the plugin and the real ProxyCommand script.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openConnection } from '../core/connection.js';
import { temporaryFolder } from './helpers/world.js';

const PUBLIC = 'github.com';
const ENTERPRISE = 'example.ghe.com';
const ID = 42;
const NAME = 'hello-public';
const ENTERPRISE_NAME = 'hello-enterprise';
const HOST = 'cs-public';
const ENTERPRISE_SSH_HOST = 'cs-enterprise';
const SCRIPT = fileURLToPath(new URL('../bin/connect.sh', import.meta.url));
const SSH_BYTES = Buffer.from('SSH-2.0-fixture\r\n');

// The legacy block layout, including its checksum, before adding host-qualified keys.
function publicBlock(dir, gh) {
  const inside = `# The plugin Codespaces for Orca wrote this, and takes it out again with the Codespace.
Host cs-public
  User vscode
  ProxyCommand /bin/bash ${dir}/connect.sh ${dir}/42.json hello-public ${gh} ${dir}/ssh-key
  ProxyUseFdpass no
  ConnectTimeout 120
  UserKnownHostsFile /dev/null
  StrictHostKeyChecking no
  IdentityFile "${dir}/ssh-key"
  IdentitiesOnly yes
  IdentityAgent none
  PKCS11Provider none
  PreferredAuthentications publickey
  ForwardAgent no
  ForwardX11 no
  ClearAllForwardings no
  GatewayPorts no
  PermitLocalCommand no
  RemoteCommand none
  RequestTTY auto
  ControlMaster no
  ControlPath none
Host *
`;
  const mark = createHash('sha256').update(`hello-public cs-public\n${inside}`).digest('hex').slice(0, 16);
  return `# >>> codespaces-for-orca 42 hello-public cs-public ${mark}\n${inside}# <<< codespaces-for-orca 42\n`;
}

async function connectionPlace(t) {
  const root = await temporaryFolder(t);
  const dir = path.join(root, 'records');
  const gh = path.join(root, 'fixture-gh');
  const sshConfig = path.join(root, 'ssh-config');
  const original = '# Personal SSH settings\r\nHost work\r\n  User me\r\n';
  fs.writeFileSync(sshConfig, original);
  fs.writeFileSync(gh, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  return {
    dir, gh, sshConfig, original,
    publicConnection: openConnection({ dir, gh, sshConfig }),
    enterpriseConnection: openConnection({ dir, gh, sshConfig, githubHost: ENTERPRISE }),
    text: () => fs.readFileSync(sshConfig, 'utf8'),
  };
}

test('the github.com SSH block and surrounding config stay unchanged to the byte', async (t) => {
  const place = await connectionPlace(t);
  await place.publicConnection.add({ id: ID, name: NAME, host: HOST });

  const expected = publicBlock(place.dir, place.gh).replaceAll('\n', '\r\n') + place.original;
  assert.deepEqual(fs.readFileSync(place.sshConfig), Buffer.from(expected));
  assert.deepEqual(await place.publicConnection.check(ID), { host: HOST });
  assert.equal(await place.publicConnection.host(ID), HOST);
});

test('two SSH entries with the same Codespace ID coexist, have separate check marks, and can be removed individually', async (t) => {
  const place = await connectionPlace(t);
  const { dir, publicConnection, enterpriseConnection } = place;
  await publicConnection.add({ id: ID, name: NAME, host: HOST });
  const established = place.text();
  await enterpriseConnection.add({ id: ID, name: ENTERPRISE_NAME, host: ENTERPRISE_SSH_HOST });

  const both = place.text();
  assert.match(both, /^# >>> codespaces-for-orca example\.ghe\.com\/42 hello-enterprise cs-enterprise [0-9a-f]{16}\r?$/m);
  assert.match(both, /^# <<< codespaces-for-orca example\.ghe\.com\/42\r?$/m);
  assert.ok(both.includes(established), 'adding the enterprise entry preserves every public config byte');
  const proxy = both.split(/\r?\n/).find((line) => line.includes('ProxyCommand') && line.includes(ENTERPRISE_NAME));
  assert.ok(proxy.includes(`${dir}/hosts/example.ghe.com/42.json`), proxy);
  assert.deepEqual(await publicConnection.check(ID), { host: HOST });
  assert.deepEqual(await enterpriseConnection.check(ID), { host: ENTERPRISE_SSH_HOST });
  assert.ok(fs.existsSync(path.join(dir, '42.checked')));
  assert.ok(fs.existsSync(path.join(dir, 'hosts', ENTERPRISE, '42.checked')));

  assert.deepEqual(await publicConnection.remove(ID), { removed: true });
  assert.equal(await publicConnection.host(ID), null);
  assert.equal(await enterpriseConnection.host(ID), ENTERPRISE_SSH_HOST);
  assert.equal(fs.existsSync(path.join(dir, '42.checked')), false);
  assert.deepEqual(await enterpriseConnection.check(ID), { host: ENTERPRISE_SSH_HOST });
  assert.deepEqual(await enterpriseConnection.remove(ID), { removed: true });
  assert.equal(place.text(), place.original);
});

async function runConnect(t, record) {
  const root = await temporaryFolder(t);
  const recordFile = path.join(root, '42.json');
  const sshConfig = path.join(root, 'ssh-config');
  const key = path.join(root, 'ssh-key');
  const gh = path.join(root, 'fixture-gh');
  const journal = path.join(root, 'gh.tsv');
  fs.writeFileSync(recordFile, `${JSON.stringify({ id: ID, name: NAME, power: 'on', ...record }, null, 2)}\n`);
  fs.writeFileSync(sshConfig, '# fixture ssh config\n');
  fs.writeFileSync(key, 'fixture key path only\n');
  const sum = execFileSync('/usr/bin/cksum', { input: fs.readFileSync(sshConfig), encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(root, '42.checked'), `${sshConfig}\n${sum}\n`);
  fs.writeFileSync(journal, '');
  fs.writeFileSync(gh, `#!/bin/sh
{
  printf '%s' "$GH_HOST"
  printf '\t%s' "$@"
  printf '\n'
} >> "$FIXTURE_JOURNAL"
case "$1 $2" in
  'api --hostname') printf 'Available\n' ;;
  'codespace ssh') printf 'SSH-2.0-fixture\r\n' ;;
  *) echo 'Unexpected test command' >&2; exit 99 ;;
esac
`, { mode: 0o755 });

  const child = spawn('/bin/bash', [SCRIPT, recordFile, NAME, gh, key], {
    cwd: root,
    env: {
      PATH: '/usr/bin:/bin', HOME: root, TMPDIR: root, FIXTURE_JOURNAL: journal,
      GH_HOST: 'caller.invalid', GITHUB_API_URL: 'https://caller.invalid',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (data) => stdout.push(data));
  child.stderr.on('data', (data) => stderr.push(data));
  // Leave the input open until the script has exited, so a closed SSH relay cannot race the fake reply.
  const [code, signal] = await once(child, 'close');
  child.stdin.destroy();
  assert.equal(signal, null);
  return {
    code, key, out: Buffer.concat(stdout), err: Buffer.concat(stderr).toString('utf8'),
    calls: fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((line) => line.split('\t')),
  };
}

for (const [description, record, host] of [
  ['a legacy record without a host', { note: { githubHost: ENTERPRISE } }, PUBLIC],
  ['an explicit github.com record', { githubHost: PUBLIC }, PUBLIC],
  ['an enterprise record', { githubHost: ENTERPRISE }, ENTERPRISE],
]) {
  test(`connect.sh routes ${description} to its owner and preserves SSH output`, async (t) => {
    const result = await runConnect(t, record);
    assert.equal(result.code, 0, result.err);
    assert.equal(result.err, '');
    assert.deepEqual(result.out, SSH_BYTES);
    assert.deepEqual(result.calls, [
      [host, 'api', '--hostname', host, 'user/codespaces/hello-public', '--jq', '.state'],
      [host, 'codespace', 'ssh', '-c', NAME, '--stdio', '--', '-i', result.key],
    ]);
  });
}

for (const [description, githubHost] of [
  ['null', null],
  ['a number', 42],
  ['an array', [PUBLIC]],
  ['an object', { githubHost: PUBLIC }],
  ['an empty string', ''],
  ['a URL', 'https://example.ghe.com'],
  ['a hostname with a suffix', 'example.ghe.com.invalid'],
  ['a hostname with a port', 'example.ghe.com:443'],
]) {
  test(`connect.sh refuses ${description} in githubHost before asking gh`, async (t) => {
    const result = await runConnect(t, { githubHost });
    assert.deepEqual(result.calls, [], 'there must be no GitHub query or SSH connection');
    assert.equal(result.code, 1);
    assert.deepEqual(result.out, Buffer.alloc(0));
    assert.match(result.err, /\bhost\b|githubHost/i);
  });
}
