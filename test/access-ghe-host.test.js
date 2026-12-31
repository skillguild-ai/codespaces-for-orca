// Group 4: public access APIs, the MCP tool and the actual remote bash probe.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { openRecords } from '../core/records.js';
import { makePlace } from './helpers/check-place.js';
import { runWith } from './helpers/git-sign-in-place.js';
import { makeServerPlace, refuses, tells } from './helpers/server-place.js';
import { elsewhere, failsWith, makeWorld } from './helpers/world.js';

const HOST = 'example.ghe.com';
const REPOSITORY = 'octo-org/tools';
const REPOSITORY_URL = 'https://example.ghe.com/octo-org/tools';
const PUBLIC_URL = 'https://github.com/octo-org/tools';
const SPACE = elsewhere(11, { state: 'Available' });
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

function hostGate(file, delegate, host = HOST) {
  fs.writeFileSync(file, [
    '#!/bin/sh',
    '[ "$GH_HOST" = ' + quote(host) + ' ] || exit 64',
    'if [ "$1" = api ]; then',
    '  [ "$2" = --hostname ] && [ "$3" = ' + quote(host) + ' ] || exit 64',
    '  shift 3',
    '  exec ' + quote(delegate) + ' api --hostname github.com "$@"',
    'fi',
    'exec ' + quote(delegate) + ' "$@"',
    '',
  ].join('\n'), { mode: 0o755 });
  return file;
}

function addRepository(world) {
  world.change((state) => {
    state.repositories[REPOSITORY] = { ...state.repositories['octo-person/hello'], id: 2003, ownerType: 'Organization' };
    // An incomplete list of existing repositories makes the reply link to the secret settings.
    state.otherReposSecret = ['octo-person/hello'];
    state.otherReposTotal = 2;
  });
}

async function setup(t, host = HOST) {
  const world = await makeWorld(t, { codespaces: [SPACE], allows: [] });
  world.stopClock();
  addRepository(world);
  if (host === HOST) await openHost(world.recordsDir).write(host);
  const records = openRecords(world.recordsDir, undefined, undefined, host);
  await records.change(SPACE.id, () => ({
    id: SPACE.id, name: SPACE.name, repository: 'octo-person/hello',
    kind: 'attached', power: 'on', ...(host !== 'github.com' && { githubHost: host }),
  }));
  const gh = hostGate(path.join(world.root, 'selected-gh'), world.gh, host);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return { core: world.core({ gh }), world };
}

function settingsIn(text) {
  return (text.match(/https:\/\/[^\s?]+\/settings\/[^\s?]+/g) ?? []).map((link) => link.replace(/[.,]+$/, ''));
}

test('the core access steps route fine-grained tokens, classic tokens and Codespaces secrets to the selected host', async (t) => {
  const { core, world } = await setup(t);
  const { text } = await core.waysToAccess(REPOSITORY_URL);
  assert.deepEqual(settingsIn(text), [
    'https://example.ghe.com/settings/personal-access-tokens/new',
    'https://example.ghe.com/settings/tokens/new',
    'https://example.ghe.com/settings/codespaces',
  ]);
  assert.match(text, /GH_HOST=example\.ghe\.com gh secret set OTHER_REPOS_TOKEN --user --repos /);
  assert.match(text, /target_name=octo-org/);
  assert.deepEqual(await core.waysToAccess(REPOSITORY), { id: null, text });
  const before = world.calls().length;
  await failsWith(core.waysToAccess(PUBLIC_URL), 'bad-repository');
  assert.equal(world.calls().length, before);
});

test('the public GitHub steps agree for owner/name and HTTPS and use the public URLs and command', async (t) => {
  const { core } = await setup(t, 'github.com');
  const answer = await core.waysToAccess(REPOSITORY);
  assert.deepEqual(await core.waysToAccess(PUBLIC_URL), answer);
  assert.deepEqual(settingsIn(answer.text), [
    'https://github.com/settings/personal-access-tokens/new',
    'https://github.com/settings/tokens/new',
    'https://github.com/settings/codespaces',
  ]);
  assert.match(answer.text, /type: gh secret set OTHER_REPOS_TOKEN --user --repos /);
  assert.doesNotMatch(answer.text, /GH_HOST=/);
});

test('the MCP access tool accepts an HTTPS repository on its selected host and refuses one on another host', async (t) => {
  const place = await makeServerPlace(t, { connected: false, config: null, clockRuns: false });
  addRepository(place.world);
  await openHost(place.world.recordsDir).write(HOST);
  hostGate(path.join(place.world.root, 'bin', 'gh'), place.world.gh);
  const ask = (repository) => place.ranger('codespace_access', { repository });
  tells(await ask(REPOSITORY_URL), 'https://example.ghe.com/settings/personal-access-tokens/new?', 'GH_HOST=example.ghe.com gh secret set');
  const before = place.world.calls().length;
  refuses(await ask('https://another.ghe.com/octo-org/tools'), /repository|host/i);
  assert.equal(place.world.calls().length, before);
});

async function makeProbe(t, { refused = false } = {}) {
  const place = await makePlace(t);
  const log = place.at('git probes');
  const settings = place.at('global git settings');
  const real = process.env.PATH.split(path.delimiter).map((dir) => path.join(dir, 'git'))
    .find((file) => fs.existsSync(file));
  assert.ok(real, 'git is available for read-only credential config queries');
  // Git remains real for config queries. The stand-in handles the isolated object's
  // creation and all transport operations, so no Git command can contact a service.
  place.program(place.at('bin', 'git'), [
    'case "$1" in',
    '  ls-remote|push)',
    '    printf "%s\\t" "$GIT_TERMINAL_PROMPT" "$@" >> ' + quote(log),
    '    printf "\\n" >> ' + quote(log),
    refused ? '    printf "fatal: Repository not found.\\n" >&2; exit 128 ;;' : '    exit 0 ;;',
    '  config) exec ' + quote(real) + ' "$@" ;;',
    '  init) mkdir -p "$3" ;;',
    '  hash-object|-c) printf "%040d\\n" 1 ;;',
    '  *) exit 65 ;;',
    'esac',
  ].join('\n'));
  return {
    place,
    env: { ...place.env, GIT_CONFIG_GLOBAL: settings },
    config: (text) => fs.writeFileSync(settings, text),
    calls: () => fs.readFileSync(log, 'utf8').trimEnd().split('\n').map((line) => line.trimEnd().split('\t')),
  };
}

test('the core check passes the selected host to bash for a read and an unforced dry push', async (t) => {
  const { core, world } = await setup(t);
  const probe = await makeProbe(t);
  const options = { connection: ['/usr/bin/env', '-i', ...Object.entries(probe.env).map(([name, value]) => name + '=' + value), '/bin/bash', '-s'] };
  const answer = await core.checkAccess(SPACE.name, REPOSITORY_URL + '.git', options);
  const { repository, read, push, reason, text } = answer;
  assert.deepEqual({ repository, read, push, reason }, { repository: REPOSITORY, read: true, push: true, reason: null });
  assert.match(text, /(?:GH_HOST=example\.ghe\.com GH_TOKEN="\$OTHER_REPOS_TOKEN"|GH_TOKEN="\$OTHER_REPOS_TOKEN" GH_HOST=example\.ghe\.com) gh\b/);
  const [readCall, pushCall] = probe.calls();
  assert.deepEqual(readCall, ['0', 'ls-remote', REPOSITORY_URL]);
  assert.deepEqual(pushCall.slice(0, 2), ['0', 'push']);
  assert.ok(pushCall.includes('--dry-run') && pushCall.includes('--no-verify'));
  assert.doesNotMatch(pushCall.join(' '), /(?:^| )--force|(?:^| )-f(?: |$)|(?:^| )\+/);
  assert.equal(pushCall.at(-2), REPOSITORY_URL);
  assert.match(pushCall.at(-1), /^[0-9a-f]+:refs\/heads\/codespaces-for-orca-check-[0-9a-f]+$/);
  const before = world.calls().length;
  await failsWith(core.checkAccess(SPACE.name, PUBLIC_URL, options), 'bad-repository');
  assert.equal(world.calls().length, before);
});

test('the bash probe matches literal host dots and reports a selected-host user helper before the plugin helper', async (t) => {
  const { core } = await setup(t);
  const probe = await makeProbe(t, { refused: true });
  const pluginHelper = probe.place.program(probe.place.at('bin', 'git-sign-in.sh'), 'echo valid');
  const settings = [
    '[credential "https://exampleXgheYcom"]',
    '  helper = unrelated',
    '[credential "https://example.ghe.com"]',
    '  helper = ' + pluginHelper,
    '',
  ].join('\n');
  const options = { connection: ['/usr/bin/env', '-i', ...Object.entries(probe.env).map(([name, value]) => name + '=' + value), '/bin/bash', '-s'] };
  probe.config(settings);
  const first = await core.checkAccess(SPACE.name, REPOSITORY, options);
  assert.equal(first.reason, 'not-allowed', 'a helper on a similar host does not take precedence');
  probe.config(settings + '[credential "https://example.ghe.com/octo-org/tools"]\n  helper = user-managed\n');
  const second = await core.checkAccess(SPACE.name, REPOSITORY, options);
  assert.equal(second.reason, 'other-helper');
  assert.match(second.text, /\bexample\.ghe\.com\b/);
  probe.config(settings.slice(0, settings.indexOf('[credential "https://example.ghe.com"]')));
  const third = await core.checkAccess(SPACE.name, REPOSITORY, options);
  assert.equal(third.reason, 'no-helper');
  assert.match(third.text, /GH_HOST=example\.ghe\.com gh codespace rebuild\b/);
});

test('the bash probe refuses an unsafe ACCESS_HOST before asking git to transport anything', async (t) => {
  const probe = await makeProbe(t);
  const script = fs.readFileSync(new URL('../core/access.sh', import.meta.url), 'utf8');
  const result = await runWith('/bin/bash', ['-s'], {
    cwd: probe.place.root, env: { ...probe.env, ACCESS_HOST: 'example.ghe.com@another.ghe.com', ACCESS_REPOSITORY: REPOSITORY },
    input: script,
  });
  assert.ok(result.code !== 0 || JSON.parse(result.out).read === false, 'the unsafe host does not work');
  assert.equal(fs.existsSync(probe.place.at('git probes')), false);
});
