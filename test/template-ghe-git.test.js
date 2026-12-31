// Group 4: the template's start command and image credential protocol on an enterprise host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { HERE, MINE, OTHER, OWN, makeSignInPlace, runWith } from './helpers/git-sign-in-place.js';
import { FLOCK } from './helpers/template-place.js';
import { assertNothingOf, temporaryFolder } from './helpers/world.js';

const HOST = 'example.ghe.com';
const SERVER = 'https://example.ghe.com/';
const API = 'https://api.example.ghe.com';
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

async function startPlace(t) {
  const root = await temporaryFolder(t);
  const at = (...parts) => path.join(root, ...parts);
  const entry = at('workspaces', 'hello', '.devcontainer', 'orca', 'start.sh');
  for (const folder of ['bin', 'home', 'image', 'tmp']) fs.mkdirSync(at(folder));
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.copyFileSync(new URL('../template/start.sh', import.meta.url), entry);
  const helper = at('image', 'git-sign-in.sh');
  fs.copyFileSync(new URL('../template/image/git-sign-in.sh', import.meta.url), helper);
  fs.chmodSync(helper, 0o755);
  fs.writeFileSync(at('bin', 'fixture-flock'), FLOCK, { mode: 0o755 });
  // No background program starts. Report that the keeper owns its lock on the first query.
  fs.writeFileSync(at('bin', 'flock'), '#!/bin/sh\ncase "$2" in */keeper.lock) exit 1 ;; esac\nexec ' +
    quote(at('bin', 'fixture-flock')) + ' "$@"\n', { mode: 0o755 });
  fs.writeFileSync(at('bin', 'setsid'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(at('bin', 'sleep'), '#!/bin/sh\nexit 66\n', { mode: 0o755 });
  fs.writeFileSync(at('empty-system-git-config'), '');
  const env = {
    HOME: at('home'), TMPDIR: at('tmp'), XDG_CONFIG_HOME: at('home', '.config'),
    PATH: at('bin') + path.delimiter + process.env.PATH, ORCA_TEMPLATE_IMAGE: at('image'),
    GIT_CONFIG_SYSTEM: at('empty-system-git-config'),
  };
  const site = (host) => 'credential.https://' + host;
  const read = async (key) => {
    const result = await runWith('git', ['config', '-z', '--get-all', key], { cwd: root, env });
    assert.ok(result.code === 0 || result.code === 1, result.err);
    return result.out.split('\0').slice(0, -1);
  };
  return {
    helper,
    settings: (text) => fs.writeFileSync(at('home', '.gitconfig'), text),
    start: async (server) => {
      const result = await runWith('/bin/bash', [entry], {
        cwd: root, env: { ...env, ...(server !== undefined && { GITHUB_SERVER_URL: server }) },
      });
      assert.equal(result.code, 0, result.err);
    },
    helpers: (host) => read(site(host) + '.helper'),
    paths: (host) => read(site(host) + '.useHttpPath'),
  };
}

test('template start scopes git to its selected HTTPS host and steps back for a user helper there', async (t) => {
  const place = await startPlace(t);
  const unrelated = '[credential "https://exampleXgheYcom"]\n  helper = unrelated\n';
  place.settings(unrelated);
  await place.start(SERVER);
  assert.deepEqual(await place.helpers(HOST), ['', place.helper]);
  assert.deepEqual(await place.paths(HOST), ['true']);
  assert.deepEqual(await place.helpers('github.com'), []);
  assert.deepEqual(await place.helpers('exampleXgheYcom'), ['unrelated']);

  place.settings(unrelated + '[credential "https://example.ghe.com"]\n  helper = user-managed\n');
  await place.start(SERVER);
  assert.deepEqual(await place.helpers(HOST), ['user-managed']);
  assert.deepEqual(await place.paths(HOST), []);
});

test('template start declines an unsafe server URL and defaults to github.com when unset', async (t) => {
  const place = await startPlace(t);
  await place.start('https://example.ghe.com@another.ghe.com');
  assert.deepEqual(await place.helpers(HOST), []);
  assert.deepEqual(await place.helpers('another.ghe.com'), []);
  assert.deepEqual(await place.helpers('github.com'), []);
  await place.start();
  assert.deepEqual(await place.helpers('github.com'), ['', place.helper]);
  assert.deepEqual(await place.paths('github.com'), ['true']);
});

async function credentials(t) {
  const place = await makeSignInPlace(t);
  const curl = place.at('bin', 'curl');
  const delegate = place.at('bin', 'fixture-curl');
  const log = place.at('curl origins');
  fs.renameSync(curl, delegate);
  // Record the real request URLs, then adapt the enterprise fixture routes to the
  // existing static curl fixture. Neither route can call the internet.
  const wrapper = place.at('route-curl.cjs');
  fs.writeFileSync(wrapper, [
    "const fs = require('node:fs');",
    "const { spawnSync } = require('node:child_process');",
    'const [delegate, log, ...args] = process.argv.slice(2);',
    'const routes = new Map([',
    "  ['https://api.example.ghe.com/user', 'https://api.github.com/user'],",
    "  ['https://example.ghe.com/octo-org/other.git/info/refs?service=git-receive-pack', 'https://github.com/octo-org/other.git/info/refs?service=git-receive-pack'],",
    "  ['https://example.ghe.com/octo-org/other.git/info/refs?service=git-upload-pack', 'https://github.com/octo-org/other.git/info/refs?service=git-upload-pack'],",
    ']);',
    "for (const arg of args) if (/^https?:/.test(arg)) fs.appendFileSync(log, arg + '\\n');",
    "const result = spawnSync(delegate, args.map((arg) => routes.get(arg) ?? arg), { stdio: 'inherit' });",
    'process.exit(result.status ?? 1);',
    '',
  ].join('\n'));
  fs.writeFileSync(curl, '#!/bin/sh\nexec ' + [process.execPath, wrapper, delegate, log].map(quote).join(' ') + ' "$@"\n', { mode: 0o755 });
  place.gitHub({ ['push ' + OTHER + ' ' + OWN]: 404, ['push ' + OTHER + ' ' + MINE]: 200, ['user ' + MINE]: 200 });
  return {
    place,
    urls: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trimEnd().split('\n') : [],
  };
}

test('the credential helper scopes own and other repositories to the selected host and uses its API for state', async (t) => {
  const { place, urls } = await credentials(t);
  const env = { GITHUB_SERVER_URL: SERVER, GITHUB_API_URL: API };
  const own = await place.get(HERE + '.git', env, { host: HOST });
  assert.deepEqual(own.answer, { username: 'x-access-token', password: OWN });
  assert.deepEqual(urls(), [], 'the own repository needs no API query');

  const other = await place.get(OTHER, env, { host: HOST });
  assert.deepEqual(other.answer, { username: 'x-access-token', password: MINE });
  assert.deepEqual(urls(), [
    'https://example.ghe.com/octo-org/other.git/info/refs?service=git-receive-pack',
    'https://example.ghe.com/octo-org/other.git/info/refs?service=git-receive-pack',
  ]);
  const foreign = await place.get(OTHER, env, { host: 'github.com' });
  assert.deepEqual(foreign.answer, null);
  assert.deepEqual(foreign.asked, []);

  const state = await place.state(env);
  assert.equal(state.word, 'valid');
  assert.equal(urls().at(-1), 'https://api.example.ghe.com/user');
  assert.deepEqual(state.questions.map(({ what, token }) => ({ what, token })), [{ what: 'user', token: MINE }]);
});

test('the credential protocol declines unsafe server URLs', async (t) => {
  const { place, urls } = await credentials(t);
  for (const server of ['http://example.ghe.com', 'https://example.ghe.com@another.ghe.com']) {
    const result = await place.get(HERE, { GITHUB_SERVER_URL: server, GITHUB_API_URL: API }, { host: 'github.com' });
    assert.deepEqual(result.answer, null, server);
    assertNothingOf([OWN, MINE], result.out + result.err, 'credential helper output');
  }
  assert.deepEqual(urls(), [], 'no credential sent to curl');
});

test('token state never submits a credential to an API for a different enterprise', async (t) => {
  const { place, urls } = await credentials(t);
  const state = await place.helper('state', '', { GITHUB_SERVER_URL: SERVER, GITHUB_API_URL: 'https://api.another.ghe.com' });
  assert.notEqual(state.out.trim(), 'valid');
  assertNothingOf([OWN, MINE], state.out + state.err, 'credential state output');
  assert.deepEqual(urls(), [], 'no credential sent to curl');
});

test('with neither variable set, the credential helper retains the github.com hosts', async (t) => {
  const { place, urls } = await credentials(t);
  const own = await place.get(HERE, {});
  assert.deepEqual(own.answer, { username: 'x-access-token', password: OWN });
  const other = await place.get(OTHER, {});
  assert.deepEqual(other.answer, { username: 'x-access-token', password: MINE });
  assert.equal((await place.state({})).word, 'valid');
  assert.deepEqual(urls(), [
    'https://github.com/octo-org/other.git/info/refs?service=git-receive-pack',
    'https://github.com/octo-org/other.git/info/refs?service=git-receive-pack',
    'https://api.github.com/user',
  ]);
});
