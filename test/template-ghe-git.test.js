// Group 4: the template's start command and image credential protocol on an enterprise host.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { everyFile } from './helpers/check-place.js';
import { HERE, MINE, OTHER, OWN, makeSignInPlace, runWith } from './helpers/git-sign-in-place.js';
import { startPlace } from './helpers/template-ghe-place.js';
import { assertNothingOf } from './helpers/world.js';

const HOST = 'example.ghe.com';
const SERVER = 'https://example.ghe.com/';
const API = 'https://api.example.ghe.com';
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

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

for (const host of [HOST, 'github.com']) {
  test(`Git fills the own repository on ${host} in a fresh process after template startup`, async (t) => {
    const place = await startPlace(t);
    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE });
    await place.start(host === HOST ? SERVER : undefined);

    const fill = await place.fill(host);
    assert.equal(fill.code, 0, fill.err);
    const { username, password } = fill.answer;
    assert.deepEqual({ username, password }, { username: 'x-access-token', password: OWN });
    assert.deepEqual(place.urls(), [], 'the own repository needs no API query');
    assertNothingOf([OWN, Buffer.from(OWN).toString('base64')], Object.values(everyFile(place.env.HOME)).join('\n'),
      'the home folder');
  });

  test(`Git declines conflicting server or API URLs after template startup on ${host}`, async (t) => {
    const place = await startPlace(t);
    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE });
    await place.start(host === HOST ? SERVER : undefined);
    const foreign = host === HOST ? 'github.com' : HOST;

    for (const env of [
      { GITHUB_SERVER_URL: `https://${foreign}` },
      { GITHUB_API_URL: `https://api.${foreign}` },
      { GITHUB_SERVER_URL: `https://${host}`, GITHUB_API_URL: `https://api.${foreign}` },
      { GITHUB_SERVER_URL: `https://${foreign}`, GITHUB_API_URL: `https://api.${host}` },
    ]) {
      for (const target of [host, foreign]) {
        const fill = await place.fill(target, env);
        assert.equal(fill.answer, null, `no credential for ${target} with ${JSON.stringify(env)}`);
        assertNothingOf(OWN, fill.out + fill.err, 'the refused Git credential fill');
      }
    }
    assert.deepEqual(place.urls(), [], 'no credential sent to curl');
  });
}

for (const url of ['https://EXAMPLE.Ghe.Com', 'https://example.ghe.com:443', 'HTTPS://example.ghe.com']) {
  test(`template startup preserves the HTTPS helper for ${url} that Git uses for ${HOST}`, async (t) => {
    const place = await startPlace(t);
    const helper = place.at('bin', 'user-managed');
    const settings = `[credential "${url}"]\n  helper = ${helper}\n`;
    place.program('user-managed', '[ "$1" = get ] || exit 65\nprintf "username=fixture-user\\npassword=made-up-user\\n"');
    place.settings(settings);
    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE });

    const before = await place.fill(HOST);
    assert.equal(before.answer?.username, 'fixture-user', 'Git recognizes the original helper');
    await place.start(SERVER);
    const after = await place.fill(HOST, { GITHUB_SERVER_URL: SERVER, GITHUB_API_URL: API });
    assert.equal(after.code, 0, after.err);
    assert.deepEqual(after.answer, before.answer, 'Git still uses the original helper');
    assert.equal(fs.readFileSync(place.at('home', '.gitconfig'), 'utf8'), settings);
  });
}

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

test('token state rejects GITHUB_SERVER_URL=https://github.com after enterprise startup', async (t) => {
  const place = await startPlace(t);
  place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE, OTHER_REPOS_TOKEN: MINE });
  await place.start(SERVER);

  const conflict = await runWith('bash', [place.helper, 'state'], {
    cwd: place.root,
    env: { ...place.env, GITHUB_SERVER_URL: 'https://github.com' },
  });
  assert.equal(conflict.code, 0, conflict.err);
  assert.equal(conflict.out.trim(), 'not-known');
  assertNothingOf([OWN, MINE], conflict.out + conflict.err, 'conflicting state output');
  assert.deepEqual(place.urls(), [], 'no request sent to api.github.com');

  const matching = await runWith('bash', [place.helper, 'state'], {
    cwd: place.root,
    env: { ...place.env, GITHUB_SERVER_URL: SERVER },
  });
  assert.equal(matching.code, 0, matching.err);
  assert.equal(matching.out.trim(), 'valid');
  assertNothingOf([OWN, MINE], matching.out + matching.err, 'matching state output');
  assert.deepEqual(place.urls(), [`${API}/user`]);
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
