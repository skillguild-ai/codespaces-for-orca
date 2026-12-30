import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { DEFAULT_HOST, ghCommand, isValidHost, openHost, webUrl } from '../core/host.js';
import { failsWith, temporaryFolder } from './helpers/world.js';

const invalidHosts = [
  'https://example.ghe.com', 'example.ghe.com:443', 'example.ghe.com/x', 'github.com/',
  'git@example.ghe.com', 'github.example.com', 'ghe.example.com', 'example.com', 'ghe.com',
  'api.example.ghe.com', 'api.github.com', 'www.github.com', 'example.ghe.com.evil.example',
  'exampleghe.com', 'example-ghe.com', 'githubxcom', '-example.ghe.com', 'example-.ghe.com',
  '.ghe.com', 'example.ghe.com.', ' example.ghe.com', 'example.ghe.com ', '\nexample.ghe.com',
  'example.ghe.com\n', 'my_org.ghe.com', 'é.ghe.com', '', undefined, null, 1, true, {}, ['github.com'],
];

test('1: accepts github.com and one lowercase GHE.com label', () => {
  for (const host of ['github.com', 'example.ghe.com', 'a.ghe.com', '9.ghe.com', 'my-org-1.ghe.com', 'a--b.ghe.com']) {
    assert.equal(isValidHost(host), true, `accepts ${host}`);
  }
});

test('2: rejects anything outside the lowercase host forms', () => {
  for (const value of [...invalidHosts, 'GitHub.com', 'Example.GHE.com']) {
    assert.equal(isValidHost(value), false, `rejects ${inspect(value)}`);
  }
});

async function hostFile(t) {
  const recordsDir = await temporaryFolder(t);
  const settingsDir = path.join(recordsDir, 'settings');
  fs.mkdirSync(settingsDir);
  return { recordsDir, file: path.join(settingsDir, 'host.json') };
}

test('3, 13: a missing file reads as the default and creates nothing', async (t) => {
  const root = await temporaryFolder(t);
  const missingRecords = path.join(root, 'records');
  const withoutRecords = await openHost(missingRecords).read();
  assert.equal(withoutRecords, 'github.com', 'a missing records folder defaults to github.com');
  assert.deepEqual(fs.readdirSync(root), [], 'read did not create the records folder');

  const { recordsDir, file } = await hostFile(t);
  const withoutFile = await openHost(recordsDir).read();
  assert.equal(withoutFile, 'github.com', 'a missing host file defaults to github.com');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [], 'read did not create anything in settings');
  assert.equal(DEFAULT_HOST, withoutFile, 'the exported default agrees with the missing-file result');
});

test('4, 5: reads the stored host in lowercase', async (t) => {
  const { recordsDir, file } = await hostFile(t);
  for (const [stored, expected] of [
    ['example.ghe.com', 'example.ghe.com'],
    ['github.com', 'github.com'],
    ['Example.GHE.com', 'example.ghe.com'],
  ]) {
    fs.writeFileSync(file, JSON.stringify({ githubHost: stored }));
    assert.equal(await openHost(recordsDir).read(), expected, `reads stored ${stored}`);
  }
});

test('6: a reader picks up a file change on its next call', async (t) => {
  const { recordsDir, file } = await hostFile(t);
  const host = openHost(recordsDir);
  fs.writeFileSync(file, '{"githubHost":"github.com"}');
  const first = await host.read();
  fs.writeFileSync(file, '{"githubHost":"example.ghe.com"}');
  assert.deepEqual([first, await host.read()], ['github.com', 'example.ghe.com']);
});

test('7: a damaged existing file fails closed and names its full path', async (t) => {
  const { recordsDir, file } = await hostFile(t);
  const host = openHost(recordsDir);
  for (const contents of [
    'unreadable as JSON', '{"githubHost":', '', '{}', '[]', 'null', '"example.ghe.com"',
    '{"githubHost":5}', '{"githubHost":"https://example.ghe.com"}',
    '{"githubHost":"github.example.com"}', '{"githubHost":"example.ghe.com:443"}',
    '{"githubHost":" example.ghe.com"}', '{"githubHost":"api.example.ghe.com"}',
  ]) {
    fs.writeFileSync(file, contents);
    const error = await failsWith(host.read(), 'host-unreadable');
    assert.ok(error.message.includes(file), `names the full host file path for ${inspect(contents)}`);
  }
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  const error = await failsWith(host.read(), 'host-unreadable');
  assert.ok(error.message.includes(file), 'names the full host file path when that path is a directory');
});

test('8: a write creates missing folders, stores lowercase, and can switch back', async (t) => {
  const recordsDir = path.join(await temporaryFolder(t), 'records');
  const file = path.join(recordsDir, 'settings', 'host.json');
  const host = openHost(recordsDir);

  for (const [given, expected] of [
    ['Example.GHE.com', 'example.ghe.com'],
    ['github.com', 'github.com'],
  ]) {
    assert.equal(await host.write(given), expected, `returns the host after writing ${given}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { githubHost: expected });
    assert.equal(await host.read(), expected, 'the writer can read back the value');
    assert.equal(await openHost(recordsDir).read(), expected, 'a new reader sees the stored value');
  }
});

test('9: a bad write leaves the previous bytes intact or the file missing', async (t) => {
  const { recordsDir, file } = await hostFile(t);
  const host = openHost(recordsDir);
  const before = '{ "githubHost": "example.ghe.com" }\n';

  for (const value of invalidHosts) {
    await failsWith(host.write(value), 'bad-host');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [], `did not write anything for ${inspect(value)}`);
  }
  fs.writeFileSync(file, before);
  for (const value of invalidHosts) {
    await failsWith(host.write(value), 'bad-host');
    assert.equal(fs.readFileSync(file, 'utf8'), before, `keeps the previous bytes for ${inspect(value)}`);
  }
});

test('10: a valid write can replace a damaged file', async (t) => {
  const { recordsDir, file } = await hostFile(t);
  fs.writeFileSync(file, '{"githubHost":');
  const host = openHost(recordsDir);
  assert.equal(await host.write('github.com'), 'github.com', 'returns the replacement host');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { githubHost: 'github.com' });
  assert.equal(await host.read(), 'github.com');
});

test('11: web URLs put the supplied path on the host', () => {
  assert.equal(webUrl('github.com', '/codespaces'), 'https://github.com/codespaces');
  assert.equal(webUrl('example.ghe.com', '/settings/codespaces'), 'https://example.ghe.com/settings/codespaces');
});

test('12: gh suggestions add a GH_HOST prefix only for GHE.com', () => {
  const args = 'codespace rebuild -c my-name';
  assert.equal(ghCommand('github.com', args), 'gh codespace rebuild -c my-name');
  assert.equal(ghCommand('example.ghe.com', args), 'GH_HOST=example.ghe.com gh codespace rebuild -c my-name');
});
