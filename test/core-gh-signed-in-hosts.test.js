// Group 5 (task 5.1): signedInHosts() in core/gh.js (spec agent-tools, "A small panel";
// design.md, "How the list of signed-in hosts is read").
// Seam: signedInHosts(command, options) and openGh(command, githubHost).signedInHosts(options),
// with a controlled stand-in executable for `gh` and an injected `now` clock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import * as ghModule from '../core/gh.js';
import { failsWith, temporaryFolder } from './helpers/world.js';

const test = it;
const NOW_ISO = '2026-12-23T12:00:00.000Z';
const NOW = () => new Date(NOW_ISO);
const ms = (delta) => new Date(Date.parse(NOW_ISO) + delta).toISOString();

const HELP_WITH_NO_REFRESH = `Display active account and authentication state on each known GitHub host.

USAGE
  gh auth status [flags]

FLAGS
  -a, --active       Display active account only
      --json fields  Output JSON with the specified fields
      --no-refresh   Do not refresh expired tokens
`;

const HELP_WITHOUT_NO_REFRESH = `Display active account and authentication state on each known GitHub host.

USAGE
  gh auth status [flags]

FLAGS
  -a, --active       Display active account only
      --json fields  Output JSON with the specified fields
`;

const CALLER_ENV = {
  GH_HOST: 'example.invalid',
  GH_DEBUG: 'api',
  DEBUG: '1',
  GH_FORCE_TTY: '1',
  CLICOLOR_FORCE: '1',
  GH_REPO: 'octo-person/wrong',
  GITHUB_API_URL: 'https://api.example.invalid',
  GITHUB_SERVER_URL: 'https://example.invalid',
  VSCS_LOCATION: 'somewhere',
  VSCS_TARGET: 'local',
  VSCS_TARGET_URL: 'https://vscs.example.invalid',
};

const OBSERVED_ENV_KEYS = [
  ...Object.keys(CALLER_ENV),
  'GH_PROMPT_DISABLED',
  'GH_NO_UPDATE_NOTIFIER',
  'NO_COLOR',
];

const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

/**
 * Stand-in `gh` executable that logs every call's argv and observed environment variables,
 * answering `--help` and status calls from the given fixture.
 */
async function standIn(t, { help = { stdout: HELP_WITH_NO_REFRESH }, status = [], name = 'gh' } = {}) {
  const root = await temporaryFolder(t);
  const command = path.join(root, name);
  const script = path.join(root, `${name}.cjs`);
  const journal = path.join(root, 'calls.jsonl');
  const statusList = Array.isArray(status) ? status : [status];
  fs.writeFileSync(journal, '');
  fs.writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(script, String.raw`
const fs = require('node:fs');
const journal = ${JSON.stringify(journal)};
const argv = process.argv.slice(2);
const names = ${JSON.stringify(OBSERVED_ENV_KEYS)};
const environment = Object.fromEntries(names.filter((key) => key in process.env).map((key) => [key, process.env[key]]));
const previous = fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
fs.appendFileSync(journal, JSON.stringify({ argv, environment }) + '\n');

const isHelp = argv.includes('--help');
const statusCalls = previous.filter((entry) => !entry.argv.includes('--help')).length;
const reply = isHelp ? ${JSON.stringify(help)} : ${JSON.stringify(statusList)}[statusCalls];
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

function assertStatusFlags(argv, { expectNoRefresh }) {
  assert.equal(argv[0], 'auth', `starts with auth: ${JSON.stringify(argv)}`);
  assert.equal(argv[1], 'status', `runs auth status: ${JSON.stringify(argv)}`);
  assert.ok(argv.includes('--active'), `passes --active: ${JSON.stringify(argv)}`);
  const jsonAt = argv.indexOf('--json');
  assert.ok(jsonAt >= 2 && argv[jsonAt + 1] === 'hosts', `passes --json hosts: ${JSON.stringify(argv)}`);
  assert.equal(argv.includes('--no-refresh'), expectNoRefresh, `--no-refresh=${expectNoRefresh}: ${JSON.stringify(argv)}`);
  assert.equal(argv.length, expectNoRefresh ? 6 : 5, `exact flag count: ${JSON.stringify(argv)}`);
}

const jsonHosts = (hosts) => ({ stdout: JSON.stringify({ hosts }) });

describe('signedInHosts', () => {
  test('unsets GH_HOST and caller routing/debug env, sets non-interactive env, and caches --help per command path', async (t) => {
    const previous = Object.fromEntries(Object.keys(CALLER_ENV).map((key) => [key, process.env[key]]));
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, CALLER_ENV);

    const withRefresh = await standIn(t, {
      help: { stdout: HELP_WITH_NO_REFRESH },
      status: [
        jsonHosts({ 'github.com': [{ active: true, state: 'success' }] }),
        jsonHosts({ 'github.com': [{ active: true, state: 'success' }] }),
      ],
    });
    const withoutRefresh = await standIn(t, {
      help: { stdout: HELP_WITHOUT_NO_REFRESH },
      status: [
        jsonHosts({ 'example.ghe.com': [{ active: true, state: 'success' }] }),
        jsonHosts({ 'example.ghe.com': [{ active: true, state: 'success' }] }),
      ],
    });

    const expectedEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };

    assert.deepEqual(await ghModule.signedInHosts(withRefresh.command, { now: NOW }), [
      { host: 'github.com', signedIn: true, state: 'success' },
    ]);
    assert.deepEqual(await ghModule.openGh(withRefresh.command, 'example.ghe.com').signedInHosts({ now: NOW }), [
      { host: 'github.com', signedIn: true, state: 'success' },
    ]);

    const callsA = withRefresh.calls();
    assert.equal(callsA.length, 3, 'help checked once, then two status calls');
    assert.deepEqual(callsA[0].argv, ['auth', 'status', '--help']);
    assertStatusFlags(callsA[1].argv, { expectNoRefresh: true });
    assertStatusFlags(callsA[2].argv, { expectNoRefresh: true });
    for (const call of callsA) {
      assert.deepEqual(call.environment, expectedEnv, `GH_HOST unset and clean env on ${JSON.stringify(call.argv)}`);
      assert.equal(Object.hasOwn(call.environment, 'GH_HOST'), false, 'GH_HOST is absent');
    }

    // A distinct command path whose --help omits --no-refresh is probed separately and cached.
    assert.deepEqual(await ghModule.signedInHosts(withoutRefresh.command, { now: NOW }), [
      { host: 'example.ghe.com', signedIn: true, state: 'success' },
    ]);
    assert.deepEqual(await ghModule.signedInHosts(withoutRefresh.command, { now: NOW }), [
      { host: 'example.ghe.com', signedIn: true, state: 'success' },
    ]);

    const callsB = withoutRefresh.calls();
    assert.equal(callsB.length, 3, 'second command path checks --help once and caches it');
    assert.deepEqual(callsB[0].argv, ['auth', 'status', '--help']);
    assertStatusFlags(callsB[1].argv, { expectNoRefresh: false });
    assertStatusFlags(callsB[2].argv, { expectNoRefresh: false });
    for (const call of callsB) assert.deepEqual(call.environment, expectedEnv);
  });

  test('filters to supported hosts, normalizes case, sorts github.com first then *.ghe.com alphabetically', async (t) => {
    const fake = await standIn(t, {
      status: [
        jsonHosts({
          'Zebra.GHE.COM': [{ active: true, state: 'success' }],
          'git.corp.example': [{ active: true, state: 'success' }],
          'a.b.ghe.com': [{ active: true, state: 'success' }],
          'ghe.com': [{ active: true, state: 'success' }],
          '-bad.ghe.com': [{ active: true, state: 'success' }],
          'bad-.ghe.com': [{ active: true, state: 'success' }],
          'example.ghe.com:443': [{ active: true, state: 'success' }],
          'Beta.ghe.com': [{ active: true, state: 'success' }],
          'GitHub.COM': [{ active: true, state: 'success' }],
          'alpha.ghe.com': [{ active: true, state: 'error' }],
          'empty.ghe.com': [],
        }),
        jsonHosts({
          'zeta.ghe.com': [{ active: true, state: 'success' }],
          'alpha.ghe.com': [{ active: true, state: 'success' }],
        }),
        jsonHosts({}),
      ],
    });

    assert.deepEqual(await ghModule.signedInHosts(fake.command, { now: NOW }), [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'alpha.ghe.com', signedIn: false, state: 'error' },
      { host: 'beta.ghe.com', signedIn: true, state: 'success' },
      { host: 'zebra.ghe.com', signedIn: true, state: 'success' },
    ]);
    assert.deepEqual(await ghModule.signedInHosts(fake.command, { now: NOW }), [
      { host: 'alpha.ghe.com', signedIn: true, state: 'success' },
      { host: 'zeta.ghe.com', signedIn: true, state: 'success' },
    ]);
    assert.deepEqual(await ghModule.signedInHosts(fake.command, { now: NOW }), []);
  });

  test('inspects the active entry when marked active, or falls back to the first entry', async (t) => {
    const fake = await standIn(t, {
      status: [
        jsonHosts({
          'github.com': [
            { active: false, state: 'error' },
            { active: true, state: 'success' },
          ],
          'active-error.ghe.com': [
            { active: false, state: 'success' },
            { active: true, state: 'timeout' },
          ],
          'no-active-flag.ghe.com': [
            { active: false, state: 'success' },
            { active: false, state: 'error' },
          ],
          'omitted-active.ghe.com': [
            { state: 'refresh_expired' },
            { state: 'success' },
          ],
        }),
      ],
    });

    assert.deepEqual(await ghModule.signedInHosts(fake.command, { now: NOW }), [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'active-error.ghe.com', signedIn: false, state: 'timeout' },
      { host: 'no-active-flag.ghe.com', signedIn: true, state: 'success' },
      { host: 'omitted-active.ghe.com', signedIn: false, state: 'refresh_expired' },
    ]);
  });

  test('counts success and expired refreshable tokens with valid refresh window as signedIn, and all other states as not signedIn', async (t) => {
    const fake = await standIn(t, {
      status: [
        jsonHosts({
          'github.com': [{ active: true, state: 'success' }],
          // Signed in: error + refreshable + expired token (<= now) + no / null / empty / future (> now) refresh expiry
          'ok-absent-refresh.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-1),
          }],
          'ok-at-now-null-refresh.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(0), refreshTokenExpiresAt: null,
          }],
          'ok-empty-refresh.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: '',
          }],
          'ok-future-refresh.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(1),
          }],
          // Not signed in: non-refreshable error
          'no-not-refreshable.ghe.com': [{
            active: true, state: 'error', refreshable: false, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(60_000),
          }],
          // Not signed in: tokenExpiresAt is in the future (> now) or missing
          'no-future-token.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(1), refreshTokenExpiresAt: ms(60_000),
          }],
          'no-missing-token-exp.ghe.com': [{
            active: true, state: 'error', refreshable: true, refreshTokenExpiresAt: ms(60_000),
          }],
          'no-bad-token-exp.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: 'not-a-date', refreshTokenExpiresAt: ms(60_000),
          }],
          // Not signed in: refreshTokenExpiresAt has expired (<= now) or is invalid
          'no-refresh-at-now.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(0),
          }],
          'no-refresh-past.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(-1),
          }],
          'no-bad-refresh-exp.ghe.com': [{
            active: true, state: 'error', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: 'not-a-date',
          }],
          // Not signed in: refresh_expired and timeout even if refreshable: true with valid dates
          'no-refresh-expired.ghe.com': [{
            active: true, state: 'refresh_expired', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(60_000),
          }],
          'no-timeout.ghe.com': [{
            active: true, state: 'timeout', refreshable: true, tokenExpiresAt: ms(-60_000), refreshTokenExpiresAt: ms(60_000),
          }],
        }),
      ],
    });

    assert.deepEqual(await ghModule.signedInHosts(fake.command, { now: NOW }), [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'no-bad-refresh-exp.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-bad-token-exp.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-future-token.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-missing-token-exp.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-not-refreshable.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-refresh-at-now.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-refresh-expired.ghe.com', signedIn: false, state: 'refresh_expired' },
      { host: 'no-refresh-past.ghe.com', signedIn: false, state: 'error' },
      { host: 'no-timeout.ghe.com', signedIn: false, state: 'timeout' },
      { host: 'ok-absent-refresh.ghe.com', signedIn: true, state: 'error' },
      { host: 'ok-at-now-null-refresh.ghe.com', signedIn: true, state: 'error' },
      { host: 'ok-empty-refresh.ghe.com', signedIn: true, state: 'error' },
      { host: 'ok-future-refresh.ghe.com', signedIn: true, state: 'error' },
    ]);
  });

  test('reports gh-too-old naming 2.81 and https://cli.github.com when gh rejects --json', async (t) => {
    const fake = await standIn(t, {
      help: { stdout: HELP_WITHOUT_NO_REFRESH },
      status: [{ exitCode: 1, stderr: 'unknown flag: --json\n' }],
    });

    const error = await failsWith(ghModule.signedInHosts(fake.command, { now: NOW }), 'gh-too-old');
    assert.match(error.message, /2\.81/);
    assert.match(error.next, /https:\/\/cli\.github\.com/);
  });

  test('reports gh-missing when gh is not installed and names the active host', async (t) => {
    const missing = path.join(await temporaryFolder(t), 'missing-gh');
    const error = await failsWith(
      ghModule.signedInHosts(missing, { now: NOW, githubHost: 'example.ghe.com' }),
      'gh-missing',
    );
    assert.match(error.next, /https:\/\/cli\.github\.com/);
    assert.match(error.next, /gh auth login -h example\.ghe\.com -s codespace/);
  });

  test('reports bad-answer on invalid JSON or missing/non-object hosts', async (t) => {
    const fake = await standIn(t, {
      status: [
        { stdout: 'not json at all' },
        { stdout: '{}' },
        { stdout: '{"hosts": null}' },
        { stdout: '{"hosts": []}' },
        { stdout: '[]' },
      ],
    });
    for (let i = 0; i < 5; i += 1) {
      await failsWith(ghModule.signedInHosts(fake.command, { now: NOW }), 'bad-answer');
    }
  });
});
