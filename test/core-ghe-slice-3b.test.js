// Issue 40, group 3b. Exercise host-specific text through the public core, tools, and MCP input validation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { openRecords } from '../core/records.js';
import { openTools } from '../core/tools.js';
import { openGit } from './helpers/git-objects.js';
import { lookAnswer, makeServerPlace, planIn } from './helpers/server-place.js';
import { elsewhere, failsWith, HOUR, madeUpToken, makeWorld, ORGANIZATION, RANGER, START, WISH } from './helpers/world.js';

const PUBLIC = 'github.com';
const HOST = 'example.ghe.com';
const REPOSITORY = 'octo-person/hello';
const ENTERPRISE = { login: 'octo-enterprise', id: 4001, type: 'Enterprise' };
const OTHER_ACCOUNT = { login: 'octo-other', id: 4002, type: 'User' };
const SPACE = elsewhere(7, { state: 'Shutdown', billable_owner: ENTERPRISE });
const WANTED = {
  repository: REPOSITORY, kind: 'attached', bot: RANGER.name,
  settings: { cores: 2 }, devcontainerPath: '.devcontainer/devcontainer.json',
};
const COPY = { repository: REPOSITORY, agentTools: ['claude'] };
const WORDS = 'Yes, as shown.';
const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

async function setup(t, { host = HOST, codespaces = [], payer = ENTERPRISE, allows = [], otherAccountReads = false } = {}) {
  const world = await makeWorld(t, { codespaces, repository: { payer }, allows });
  world.stopClock();
  const gh = path.join(world.root, 'gh-for-active-host');
  // The power test repeats these two reads. Answer them without starting a second process each time.
  // All other commands still go to the small GitHub and its checks on permitted actions.
  const reads = otherAccountReads ? `
  if [ "$#" -eq 1 ] && [ "$1" = ${quote(`user/codespaces/${SPACE.name}`)} ]; then
    printf '%s\\n' '{"message":"Not Found","status":"404"}'
    printf '%s\\n' 'gh: Not Found (HTTP 404)' >&2
    exit 1
  fi
  if [ "$#" -eq 2 ] && [ "$1" = -i ] && [ "$2" = user ]; then
    printf 'HTTP/2.0 200 OK\\nContent-Type: application/json; charset=utf-8\\r\\nX-Oauth-Scopes: codespace, repo\\r\\n\\r\\n%s' ${quote(JSON.stringify(OTHER_ACCOUNT))}
    exit 0
  fi
` : '';
  // The small GitHub only accepts github.com. Check both forms of host routing before adapting the flag.
  fs.writeFileSync(gh, `#!/bin/sh
[ "$GH_HOST" = ${quote(host)} ] || exit 64
if [ "$1" = api ]; then
  [ "$2" = --hostname ] && [ "$3" = ${quote(host)} ] || exit 64
  shift 3
  ${reads}
  exec ${quote(world.gh)} api --hostname github.com "$@"
fi
exec ${quote(world.gh)} "$@"
`, { mode: 0o755 });

  const orca = path.join(world.root, 'orca-ranger');
  fs.writeFileSync(orca, `#!/bin/sh
export ORCA_AGENT_SESSION_ID=slice-3b-session
exec ${quote(world.orca)} "$@"
`, { mode: 0o755 });
  world.change(({ orca: state }) => { state.chats['slice-3b-session'] = { bot: RANGER.id, title: 'Codespaces test' }; });
  if (host !== PUBLIC) await openHost(world.recordsDir).write(host);
  const core = world.core({ gh, orca });
  const records = openRecords(world.recordsDir, undefined, undefined, host);
  // Tool and command deadlines do not race the stand-ins. Core retries use the fixture clock.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tools = openTools(core);
  const call = (tool, input = {}) => tools.find(({ name }) => name === tool).call(input);
  return {
    core, world, records, call,
    yes: (plan) => call('codespace_yes', { plan, words: WORDS }),
    keep: (more = {}) => records.change(SPACE.id, () => ({
      id: SPACE.id, name: SPACE.name, githubHost: host, power: 'off', kind: 'attached',
      bot: { id: RANGER.id, name: RANGER.name }, ...more,
    })),
  };
}

function success(answer) {
  assert.ok(!answer.isError, answer.text);
  assert.match(answer.text, /\w/);
  return answer.text;
}

function failure(answer) {
  assert.equal(answer.isError, true, answer.text);
  return answer.text;
}

function hostShown(text) {
  assert.match(text, /\bHost:\s*example\.ghe\.com\b/i);
}

function enterprisePrices(text) {
  assert.match(text, /\blist prices\b[^\n]*2026-12-22/i);
  assert.match(text, /\borganizations?\b[^\n]*\benterprises?\b[^\n]*\bno free (?:hours|quota)\b/i);
  assert.doesNotMatch(text, /before (?:any )?free hours|personal (?:free |codespaces )?quota/i);
}

function recoveryLink(text) {
  assert.match(text, /https:\/\/example\.ghe\.com\/codespaces\b/);
  assert.doesNotMatch(text, /https:\/\/github\.com\/codespaces\b/);
}

test('a creation plan names the enterprise host, with the hourly and storage list prices for that host', async (t) => {
  const { call, world } = await setup(t);
  const text = success(await call('codespace_new', WANTED));

  planIn(text);
  assert.deepEqual(world.creations(), []);
  assert.match(text, /0\.18 US dollars per hour/);
  assert.match(text, /0\.07 US dollars per GB and month/);
  await t.test('host', () => hostShown(text));
  await t.test('billing', () => enterprisePrices(text));
});

for (const [payer, label] of [[ENTERPRISE, 'Enterprise'], [ORGANIZATION, 'Organization']]) {
  test(`a creation plan clearly names an ${label} payer`, async (t) => {
    const { call } = await setup(t, { payer });
    const text = success(await call('codespace_new', WANTED));
    const payerLine = text.split('\n').find((line) => line.includes(payer.login));
    assert.match(payerLine ?? '', new RegExp(`\\b${label}\\b[^.]*\\b${payer.login}\\b[^.]*\\bpays\\b`, 'i'));
  });
}

test('a resize plan names the enterprise host and prices the new size without a personal quota', async (t) => {
  const { call, keep, world } = await setup(t, { codespaces: [SPACE] });
  await keep();
  const text = success(await call('codespace_change', { codespace: SPACE.name, cores: 4 }));

  planIn(text);
  assert.deepEqual(world.orders(), []);
  assert.match(text, /0\.36 US dollars per hour/);
  await t.test('host', () => hostShown(text));
  await t.test('billing', () => enterprisePrices(text));
});

test('a delete plan identifies the enterprise host before it takes any action', async (t) => {
  const { call, world } = await setup(t, { codespaces: [SPACE] });
  const text = success(await call('codespace_delete', { codespace: SPACE.name }));

  planIn(text);
  assert.deepEqual(world.orders(), []);
  assert.ok(text.includes(SPACE.name));
  hostShown(text);
});

test('a plan to copy the template names the enterprise host before it writes the branch', async (t) => {
  const { call, world } = await setup(t);
  const git = openGit(world);
  const head = git.push('main', { 'README.md': '# Hello\n' });
  const text = success(await call('codespace_template', COPY));

  planIn(text);
  assert.equal(git.branch('main').head, head);
  assert.ok(text.includes(REPOSITORY));
  hostShown(text);
});

test('an enterprise look names the host for empty, list, and named results', async (t) => {
  const { call, keep, world } = await setup(t);
  await t.test('empty result', async () => {
    const text = success(await call('codespaces_look'));
    assert.match(text, /there is no codespace/i);
    hostShown(text);
  });

  world.change((state) => { state.codespaces.push(SPACE); });
  await keep({ use: { month: '2026-12', onMs: 2 * HOUR, unseenMs: 0, dollars: 0.36 } });
  for (const [label, args] of [['list', {}], ['named result', { codespace: SPACE.name }]]) {
    const text = success(await call('codespaces_look', args));
    assert.ok(text.includes(SPACE.name));
    assert.match(text, /0\.18 US dollars per hour/);
    assert.match(text, /0\.36 US dollars/);
    await t.test(`${label} host`, () => hostShown(text));
    await t.test(`${label} billing`, () => enterprisePrices(text));
  }
});

test('an ambiguous creation uses the enterprise recovery link and remains with its original account', async (t) => {
  const { call, world, yes } = await setup(t, { allows: ['create'] });
  const plan = planIn(success(await call('codespace_new', WANTED)));
  world.nextCreation({ error: 'HTTP 502: Server Error', hidden: true });
  const first = failure(await yes(plan));
  assert.equal(world.creations().length, 1);
  await t.test('where to look for the Codespace', () => recoveryLink(first));

  world.change((state) => { state.account = OTHER_ACCOUNT; });
  const text = failure(await call('codespace_yes', { plan, words: 'Yes, check the creation again.' }));
  assert.equal(world.creations().length, 1, 'the other account sent no new order');
  await t.test('how to switch back to the account that sent it', () => {
    assert.match(text, /gh auth switch -h example\.ghe\.com -u octo-person\b/);
    assert.doesNotMatch(text, /gh auth switch -h github\.com/);
  });
});

test('resuming a power order under the wrong account gives the enterprise auth switch hint', async (t) => {
  const { core, keep, world } = await setup(t, { codespaces: [SPACE], otherAccountReads: true });
  // A pending start and its creation plan are records that a previous process may have left.
  const planId = '0123456789abcdef';
  const plans = path.join(world.recordsDir, 'plans');
  fs.mkdirSync(plans, { recursive: true });
  fs.writeFileSync(path.join(plans, `${planId}.json`), JSON.stringify({
    id: planId, status: 'made', name: SPACE.name, account: 'octo-person', githubHost: HOST,
  }));
  await keep({
    planId,
    order: { id: '1234567890abcdef', want: 'start', at: START, by: 'person', code: 'asked', lastUsedAt: SPACE.last_used_at },
  });
  world.change((state) => { state.account = OTHER_ACCOUNT; });
  const error = await failsWith(core.goOn(SPACE.name), 'start-not-confirmed');

  assert.deepEqual(world.starts(), []);
  assert.match(error.message, /octo-other/);
  assert.match(error.message, /gh auth switch -h example\.ghe\.com -u octo-person\b/);
  assert.doesNotMatch(error.message, /gh auth switch -h github\.com/);
});

test('an approved template copy links to the new commit on the enterprise host', async (t) => {
  const { call, world, yes } = await setup(t, { allows: ['POST', 'PATCH'] });
  const git = openGit(world);
  const before = git.push('main', { 'README.md': '# Hello\n' });
  const plan = planIn(success(await call('codespace_template', COPY)));
  const text = success(await yes(plan));
  const after = git.branch('main').head;

  assert.notEqual(after, before);
  assert.ok(text.includes(`https://example.ghe.com/octo-person/hello/commit/${after}`), text);
  assert.doesNotMatch(text, /https:\/\/github\.com\/octo-person\/hello\/commit\//);
});

test('a refused template push gives the enterprise auth refresh command without moving the branch', async (t) => {
  const { call, world, yes } = await setup(t, { allows: ['POST', 'PATCH'] });
  const git = openGit(world);
  const head = git.push('main', { 'README.md': '# Hello\n' });
  const plan = planIn(success(await call('codespace_template', COPY)));
  world.trouble({
    on: '^POST repos/.*/git/trees$', kind: 'http', status: 403, message: 'Resource not accessible by personal access token',
  });
  const text = failure(await yes(plan));

  assert.equal(git.branch('main').head, head);
  assert.match(text, /Resource not accessible by personal access token/);
  assert.match(text, /gh auth refresh -h example\.ghe\.com -s repo\b/);
  assert.doesNotMatch(text, /gh auth refresh -h github\.com/);
});

test('a changed payer with an unconfirmed stop links to the enterprise Codespaces page', async (t) => {
  const { core, world } = await setup(t, { allows: ['create', 'POST'] });
  const plan = await core.plan({ ...WISH, machine: 'basicLinux32gb' });
  world.nextCreation({ set: { billable_owner: ORGANIZATION } });
  world.change((state) => { state.looksUntilOff = null; });
  const made = await core.create({ planId: plan.id, yes: WORDS });

  assert.equal(made.status, 'made');
  assert.ok(world.stops().length > 0, 'a stop was attempted');
  assert.equal(made.codespace.stopped, false);
  const notice = made.notices.find(({ code }) => code === 'other-payer');
  assert.ok(notice, 'the creation returns a warning that its payer changed');
  assert.match(notice.text, /octo-org/);
  recoveryLink(notice.text);
});

test('a deletion lookup with no creation account points to the enterprise Codespaces page', async (t) => {
  const { call, keep, world } = await setup(t);
  await keep();
  const text = failure(await call('codespace_delete', { codespace: SPACE.name }));

  assert.deepEqual(world.orders(), []);
  assert.match(text, /\baccount\b/i);
  recoveryLink(text);
});

test('an image-build failure gives a rebuild command for the enterprise host and the named Codespace', async (t) => {
  const failed = { ...SPACE, state: 'Available' };
  const { call, keep } = await setup(t, { codespaces: [failed] });
  const answer = lookAnswer({ template: { notes: [{
    what: 'desktop', state: 'failed', since: START,
    text: 'It could not be installed when the image was built. A rebuild tries it again.',
  }] } });
  await keep({ power: 'on', lastLook: { at: START, lastUsedAt: null, answer } });
  const text = success(await call('codespaces_look', { codespace: SPACE.name }));

  assert.match(text, /image was built/);
  assert.ok(text.includes(`GH_HOST=example.ghe.com gh codespace rebuild -c ${SPACE.name}`), text);
});

function tokenLinks(text, token) {
  const leaked = Array.from({ length: token.length - 9 }, (_, i) => token.slice(i, i + 10))
    .some((piece) => text.includes(piece));
  assert.equal(leaked, false, 'the refusal must keep the dummy token redacted');
  return (text.match(/https:\/\/[^\s<>"'`()[\]]+/g) ?? [])
    .map((link) => link.replace(/[.,;:]+$/, ''))
    .filter((link) => /\/settings\/(?:personal-access-tokens|tokens)$/.test(link));
}

test('a tool refuses a dummy token with enterprise links for taking it back', async (t) => {
  const { call, world } = await setup(t);
  const token = madeUpToken('ghp_');
  const text = failure(await call('codespaces_look', { codespace: token }));

  assert.deepEqual(world.everyCall(), []);
  assert.deepEqual(tokenLinks(text, token), [
    'https://example.ghe.com/settings/personal-access-tokens',
    'https://example.ghe.com/settings/tokens',
  ]);
});

test('a malformed MCP call with a dummy token still gives the enterprise revocation links', async (t) => {
  const place = await makeServerPlace(t, { connected: false, config: null, clockRuns: false });
  await openHost(place.world.recordsDir).write(HOST);
  const token = madeUpToken('github_pat_');
  const answer = await place.ranger('codespaces_look', { codespace: [token] }, { fly: false });

  assert.equal(answer.error?.code, -32602);
  assert.deepEqual(place.world.everyCall(), []);
  assert.deepEqual(tokenLinks(answer.error.message, token), [
    'https://example.ghe.com/settings/personal-access-tokens',
    'https://example.ghe.com/settings/tokens',
  ]);
});

test('the default host retains the literal empty look, personal list-price line, and token links', async (t) => {
  const { call } = await setup(t, { host: PUBLIC, payer: ORGANIZATION });
  assert.deepEqual(await call('codespaces_look'), {
    text: 'There is no Codespace. codespace_template and codespace_new make one.',
  });

  const plan = success(await call('codespace_new', WANTED));
  assert.equal(plan.split('\n').find((line) => line.includes('list prices')),
    "These are GitHub's list prices, read on 2026-12-22, before any free hours.");
  const token = madeUpToken('ghp_');
  const text = failure(await call('codespaces_look', { codespace: token }));
  assert.deepEqual(tokenLinks(text, token), [
    'https://github.com/settings/personal-access-tokens',
    'https://github.com/settings/tokens',
  ]);
});
