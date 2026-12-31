import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { openGh } from '../core/gh.js';
import { createCore } from '../core/index.js';
import { onStop } from './helpers/waiting.js';
import { assertNothingOf, everythingIn, failsWith, madeUpToken, TOKEN_KINDS } from './helpers/world.js';

const REPOSITORY = 'octo-person/hello';
const BRANCH = 'main';
const COMMIT_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ROOT_TREE_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const ORCA_TREE_SHA = 'cccccccccccccccccccccccccccccccccccccccc';
const MARK_SHA = 'dddddddddddddddddddddddddddddddddddddddd';
const BLOB_SHA = '1111111111111111111111111111111111111111';

const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

function ownedTempDir(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'codespaces-for-orca-'));
  let removed = false;
  let disarmStop = () => {};
  const cleanup = () => {
    if (removed) return;
    removed = true;
    disarmStop();
    process.removeListener('exit', cleanup);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  disarmStop = onStop(cleanup);
  process.once('exit', cleanup);
  t.after(cleanup);
  return dir;
}

function writeStandIn(dir, name, body) {
  const command = path.join(dir, name);
  fs.writeFileSync(command, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return command;
}

function withTokenEnv(tokens, work) {
  const previous = Object.fromEntries(Object.keys(tokens).map((key) => [key, process.env[key]]));
  Object.assign(process.env, tokens);
  const restore = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  return Promise.resolve().then(work).finally(restore);
}

function writeCopyStandIn(dir, blobFailure) {
  const command = path.join(dir, 'gh');
  const script = path.join(dir, 'gh.cjs');
  const journal = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(journal, '');
  fs.writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(script, String.raw`
const fs = require('node:fs');
const journal = ${JSON.stringify(journal)};
const blobFailure = ${JSON.stringify(blobFailure)};
const REPOSITORY = ${JSON.stringify(REPOSITORY)};
const BRANCH = ${JSON.stringify(BRANCH)};
const COMMIT_SHA = ${JSON.stringify(COMMIT_SHA)};
const ROOT_TREE_SHA = ${JSON.stringify(ROOT_TREE_SHA)};
const ORCA_TREE_SHA = ${JSON.stringify(ORCA_TREE_SHA)};
const MARK_SHA = ${JSON.stringify(MARK_SHA)};

const args = process.argv.slice(2);
let include = false;
const words = [];
const valueFlags = new Set(['-X', '--method', '-f', '--raw-field', '--hostname', '--input']);
for (let i = 1; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '-i' || arg === '--include') {
    include = true;
  } else if (arg.startsWith('-')) {
    if (!arg.includes('=') && valueFlags.has(arg)) i += 1;
  } else {
    words.push(arg);
  }
}

const raw = (words[0] ?? '').replace(/^\//, '');
const [apiPath] = raw.split('?');
fs.appendFileSync(journal, JSON.stringify({ args, apiPath }) + '\n');

const head = include ? 'HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\n\r\n' : '';
const reply = (body) => {
  process.stdout.write(head + JSON.stringify(body));
  process.exit(0);
};

if (apiPath === 'repos/' + REPOSITORY) {
  reply({
    id: 2002,
    name: 'hello',
    full_name: REPOSITORY,
    owner: { login: 'octo-person', type: 'User' },
    private: true,
    default_branch: BRANCH,
    permissions: { admin: false, maintain: false, pull: true, push: true, triage: true },
  });
}

if (apiPath === 'repos/' + REPOSITORY + '/branches/' + BRANCH) {
  reply({
    name: BRANCH,
    commit: { sha: COMMIT_SHA, commit: { message: 'first', tree: { sha: ROOT_TREE_SHA } }, parents: [] },
    protected: false,
  });
}

if (apiPath === 'repos/' + REPOSITORY + '/contents/.devcontainer') {
  reply([
    { name: 'orca', path: '.devcontainer/orca', sha: ORCA_TREE_SHA, size: 0, type: 'dir' },
  ]);
}

if (apiPath === 'repos/' + REPOSITORY + '/git/trees/' + ORCA_TREE_SHA) {
  reply({
    sha: ORCA_TREE_SHA,
    tree: [
      { path: 'template.json', mode: '100644', type: 'blob', sha: MARK_SHA, size: 20 },
    ],
    truncated: false,
  });
}

if (apiPath === 'repos/' + REPOSITORY + '/git/blobs/' + MARK_SHA) {
  if (blobFailure.signal) process.kill(process.pid, blobFailure.signal);
  process.exit(blobFailure.exitCode);
}

process.stderr.write('Unexpected API path: ' + raw + '\n');
process.exit(2);
`);
  return {
    command,
    calls: () => fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map(JSON.parse),
  };
}

test('blob: signal termination with empty stderr keeps the signal name in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const gh = writeStandIn(dir, 'gh', 'kill -TERM $$');

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
  assert.match(error.what, /SIGTERM/);
  assert.match(error.message, /SIGTERM/);
});

test('blob: non-zero exit with empty stderr keeps the exit code in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const gh = writeStandIn(dir, 'gh', 'exit 7');

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
  assert.match(error.what, /\b7\b/);
  assert.match(error.message, /\b7\b/);
});

test('blob: non-zero exit with whitespace-only stderr keeps the exit code in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const gh = writeStandIn(dir, 'gh', "printf '  \\n\\t ' >&2\nexit 7");

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
  assert.match(error.what, /\b7\b/);
  assert.match(error.message, /\b7\b/);
});

test('blob: non-ENOENT/non-EACCES spawn error keeps ENOTDIR in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const notADir = path.join(dir, 'not-a-dir');
  fs.writeFileSync(notADir, 'not a directory');
  const gh = path.join(notADir, 'gh');

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
  assert.match(error.what, /\bENOTDIR\b/);
  assert.match(error.message, /\bENOTDIR\b/);
});

test('showCopy: blob read ended by SIGTERM with empty stderr keeps SIGTERM in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const fake = writeCopyStandIn(dir, { signal: 'SIGTERM' });
  const core = createCore({ recordsDir: path.join(dir, 'records'), gh: fake.command });

  const error = await failsWith(core.showCopy({ repository: REPOSITORY, branch: BRANCH }), 'gh-failed');
  assert.ok(
    fake.calls().some((call) => call.apiPath === `repos/${REPOSITORY}/git/blobs/${MARK_SHA}`),
    `expected blob read in ${JSON.stringify(fake.calls().map((call) => call.apiPath))}`,
  );
  assert.match(error.what, /SIGTERM/);
  assert.match(error.message, /SIGTERM/);
});

test('showCopy: blob read exiting 7 with empty stderr keeps exit code 7 in gh-failed', async (t) => {
  const dir = ownedTempDir(t);
  const fake = writeCopyStandIn(dir, { exitCode: 7 });
  const core = createCore({ recordsDir: path.join(dir, 'records'), gh: fake.command });

  const error = await failsWith(core.showCopy({ repository: REPOSITORY, branch: BRANCH }), 'gh-failed');
  assert.ok(
    fake.calls().some((call) => call.apiPath === `repos/${REPOSITORY}/git/blobs/${MARK_SHA}`),
    `expected blob read in ${JSON.stringify(fake.calls().map((call) => call.apiPath))}`,
  );
  assert.match(error.what, /\b7\b/);
  assert.match(error.message, /\b7\b/);
});

test('blob: signal termination with empty stderr keeps SIGTERM and redacts stdout/env tokens', async (t) => {
  const dir = ownedTempDir(t);
  const stdoutToken = madeUpToken('ghp_');
  const ghToken = madeUpToken('gho_');
  const githubToken = madeUpToken('github_pat_');
  const gh = writeStandIn(
    dir,
    'gh',
    `printf '%s %s %s\\n' ${quote(stdoutToken)} ${quote(ghToken)} ${quote(githubToken)}\nkill -TERM $$`,
  );

  await withTokenEnv({ GH_TOKEN: ghToken, GITHUB_TOKEN: githubToken }, async () => {
    const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
    assert.match(error.what, /SIGTERM/);
    assert.match(error.message, /SIGTERM/);
    assertNothingOf([stdoutToken, ghToken, githubToken], everythingIn(error), 'the error');
  });
});

test('blob: non-zero exit with empty stderr keeps exit code and redacts stdout/env tokens', async (t) => {
  const dir = ownedTempDir(t);
  const stdoutToken = madeUpToken('ghp_');
  const ghToken = madeUpToken('gho_');
  const githubToken = madeUpToken('github_pat_');
  const gh = writeStandIn(
    dir,
    'gh',
    `printf '%s %s %s\\n' ${quote(stdoutToken)} ${quote(ghToken)} ${quote(githubToken)}\nexit 7`,
  );

  await withTokenEnv({ GH_TOKEN: ghToken, GITHUB_TOKEN: githubToken }, async () => {
    const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
    assert.match(error.what, /\b7\b/);
    assert.match(error.message, /\b7\b/);
    assertNothingOf([stdoutToken, ghToken, githubToken], everythingIn(error), 'the error');
  });
});

test('blob: made-up tokens in stderr remain redacted while keeping surrounding stderr text', async (t) => {
  const dir = ownedTempDir(t);
  for (const kind of TOKEN_KINDS) {
    const token = madeUpToken(kind);
    const gh = writeStandIn(dir, `gh-${kind.replaceAll(/[^a-z0-9]/gi, '_')}`, `printf 'gh: failed with %s on blob read\\n' ${quote(token)} >&2\nexit 1`);

    const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
    assert.match(error.what, /gh said:/, kind);
    assert.match(error.what, /failed with \[token removed\] on blob read/, kind);
    assert.match(error.message, /gh said:/, kind);
    assert.match(error.message, /failed with \[token removed\] on blob read/, kind);
    assertNothingOf(token, everythingIn(error), `the error (${kind})`);
  }
});

test('blob: normal non-empty stderr keeps gh said: and the stderr message', async (t) => {
  const dir = ownedTempDir(t);
  const gh = writeStandIn(dir, 'gh', "printf 'gh: Service Unavailable (HTTP 503)\\n' >&2\nexit 1");

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'gh-failed');
  assert.match(error.what, /gh said:/);
  assert.match(error.what, /Service Unavailable \(HTTP 503\)/);
  assert.match(error.message, /gh said:/);
  assert.match(error.message, /Service Unavailable \(HTTP 503\)/);
});

test('blob: exit code 4 with empty stderr keeps signed-out, login hint, and exit code 4', async (t) => {
  const dir = ownedTempDir(t);
  const gh = writeStandIn(dir, 'gh', 'exit 4');

  const error = await failsWith(openGh(gh).blob(REPOSITORY, BLOB_SHA), 'signed-out');
  assert.match(error.next, /gh auth login/);
  assert.match(error.what, /\b4\b/);
  assert.match(error.message, /\b4\b/);
});
