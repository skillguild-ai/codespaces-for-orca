// What the tests of the tool server share: a home folder of the test, a PATH where `gh`, `orca` and `ssh`
// are the stand-ins, a small GitHub with Codespaces, and the real program, bin/server.js, one process for
// each chat that calls. A test speaks to it only over its standard input and output. The time of the server
// is that of the small GitHub (server-clock.js), so nobody waits for minutes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { it } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { MARK, markFor, templateFiles } from '../../core/template.js';
import { openGit } from './git-objects.js';
import { assertNoToken, atEnd, botOf, elsewhere, makeWorld, RANGER, START } from './world.js';
import { assertTimes } from './texts.js';
import { note } from './waiting.js';

const SERVER = fileURLToPath(new URL('../../bin/server.js', import.meta.url));
const CLOCK = new URL('./server-clock.js', import.meta.url);

export const test = it;

/**
 * Waits for the server, as `until` of world.js, and with no deadline either (waiting.js). The time of the server
 * goes faster, but each round of it starts a real program: 36 of them take half a minute on a busy machine.
 */
export async function patiently(condition, what) {
  const done = note(what);
  try {
    for (;;) {
      const value = await condition();
      if (value) return value;
      await pause(5);
    }
  } finally {
    done();
  }
}

export const SCOUT = botOf('0a000000-0000-4000-8000-0000000000b2', 'Scout');
/** The sessions, as Orca puts them into ORCA_AGENT_SESSION_ID. "stranger" is one that Orca knows nothing of, "nobody" has none. */
const SESSIONS = {
  ranger: '80000000-0000-4000-8000-000000000003',
  second: '20000000-0000-4000-8000-000000000004',
  worker: '5f7c9b52-0a34-49b7-9a0f-c1d2e3f4a5b6',
  scout: '9e4d3c2b-1a09-4f8e-b7c6-d5e4f3a2b1c0',
  scoutWorker: 'c0ffee00-1b2c-4d3e-8f90-a1b2c3d4e5f6',
  stranger: 'deadbeef-0000-4000-8000-000000000001',
  nobody: undefined,
};
export const CALLERS = Object.keys(SESSIONS);
const PRIVATE_TITLE = 'a talk with somebody@private.example';
const CHATS = {
  [SESSIONS.ranger]: { bot: RANGER.id, title: PRIVATE_TITLE },
  [SESSIONS.second]: { bot: RANGER.id, title: 'another talk' },
  [SESSIONS.worker]: { bot: RANGER.id, title: 'a task', worker: true },
  [SESSIONS.scout]: { bot: SCOUT.id, title: PRIVATE_TITLE },
  [SESSIONS.scoutWorker]: { bot: SCOUT.id, title: 'a task', worker: true },
};

export const HOST = 'cs-one';
export const REPOSITORY = 'octo-person/hello';
export const COPY_PATH = '.devcontainer/orca/devcontainer.json';
/** What the person said once, at the creation. No look may show it. */
export const OLD_WORDS = 'make it so, dear plugin';
export const WORDS = 'yes, go on with "that" one';
export const PERSONS_CONFIG = 'Host work\n  User me\n  IdentityFile /tmp/mine\n\n# the end, without a line break';

/** The answer of a look on the Codespace. */
export const lookAnswer = (more = {}, repository = {}) => ({
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z',
  repositories: [{
    path: '/workspaces/hello', known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [{ path: '/workspaces/hello', branch: 'main', files: { count: 0, names: [] } }],
    branches: [], tags: [], looseCommits: [], stashes: [], ...repository,
  }],
  agents: [], bots: [], terminals: [], lastKeyAt: null, desktop: { on: false, lastInputAt: null },
  template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] }, notSeen: [], ...more,
});
export const branch = (name) => ({ name, commits: 2, checkedOut: false });
export const BUSY = {
  tool: 'claude', name: 'busy-one', state: 'working', since: '2026-12-22T16:59:00Z', confirmed: true,
  workspace: '/workspaces/hello', address: 'orca_session_id:11111111-2222-4333-8444-555555555555',
};

// ---- The answers

const said = (answer) => (answer.error ? `the error ${answer.error.code}: ${answer.error.message}` : `${answer.isError ? 'a failure' : 'an answer'}:\n${answer.text}`);
function facts(answer, wanted) {
  for (const fact of wanted) {
    const isThere = typeof fact === 'string' ? answer.text.includes(fact) : fact.test(answer.text);
    assert.ok(isThere, `${answer.tool} says ${inspect(fact)}. It gave ${said(answer)}`);
  }
}
/** The call worked, and its text has these facts. Gives the text. */
export function tells(answer, ...wanted) {
  assert.ok(!answer.error && !answer.isError, `${answer.tool} works. It gave ${said(answer)}`);
  assert.match(answer.text, /\w/, 'a text');
  facts(answer, wanted);
  return answer.text;
}
/** The call failed as a tool does, with what, state and next, and its text has these facts. Gives the text. */
export function refuses(answer, ...wanted) {
  assert.ok(!answer.error && answer.isError === true, `${answer.tool} refuses it. It gave ${said(answer)}`);
  assert.ok(answer.text.split('\n').filter((line) => /\w/.test(line)).length >= 3, `three parts, each on a line. It gave ${said(answer)}`);
  facts(answer, wanted);
  return answer.text;
}
/** The call was turned away: by the tool, or before it because of its arguments. */
export function turnedAway(answer) {
  if (answer.error?.code !== -32602) refuses(answer);
}
/** The one plan that an answer names, beside one that is known. */
export function planIn(text, known) {
  const plans = new Set(text.match(/(?<![\w-])[0-9a-f]{16}(?![\w-])/g));
  plans.delete(known);
  assert.equal(plans.size, 1, `the answer names one plan:\n${text}`);
  return [...plans][0];
}
/** The code that a refusal gives for a difference in the SSH configuration, to be passed on as `agreedTo`. */
export function codeIn(text) {
  const [, code] = /agreedTo[^A-Za-z0-9\n]{1,5}([A-Za-z0-9]{8})\b/.exec(text) ?? /\b(?=[a-z]*\d)([A-Za-z0-9]{8})\b(?![^]*\b(?=[a-z]*\d)[A-Za-z0-9]{8}\b)/.exec(text) ?? [];
  assert.ok(code, `a code of 8 characters for agreedTo:\n${text}`);
  return code;
}
/** The line that has this word. */
export function lineWith(text, word) {
  const line = text.split('\n').find((each) => each.includes(word));
  assert.ok(line, `a line with ${word}:\n${text}`);
  return line;
}

/** What holds for each answer, whatever was asked. */
function assertFit(answer) {
  const text = answer.error ? answer.error.message : answer.text;
  assertNoToken(text, `the answer of ${answer.tool}`);
  assert.ok(!text.includes('private.example'), `no mail address and no title of a chat in the answer of ${answer.tool}:\n${text}`);
  // The files of the template have tabs, and words of all kinds.
  const hasFiles = answer.tool === 'codespace_template';
  if (!hasFiles) assert.doesNotMatch(text, /undefined|NaN|\[object/, `the answer of ${answer.tool}`);
  if (!hasFiles) assertTimes(text, `the answer of ${answer.tool}`, { example: Boolean(answer.isError) && text.includes('stayOnUntil') });
  // Control characters, and those that turn a text around or end a line in some programs.
  const bad = [...text].filter((letter) => /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u.test(letter) && letter !== '\n' && !(hasFiles && letter === '\t'));
  assert.deepEqual(bad.map((letter) => `U+${letter.codePointAt(0).toString(16)}`), [], `characters in the answer of ${answer.tool}:\n${inspect(text)}`);
}

// ---- Who may

/** The calls that only the bot of a Codespace may make. */
export const FOR_ITS_BOT = (name) => [
  ['codespace_start', { codespace: name }], ['codespace_stop', { codespace: name }], ['codespace_sign_in', { codespace: name }],
  ['codespace_sign_in', { codespace: name, tool: 'codex' }], ['codespace_change', { codespace: name, settings: { stopAfterMinutes: 60 } }],
  ['codespace_change', { codespace: name, cores: 4 }], ['codespace_change', { codespace: name, bot: 'Scout' }], ['codespace_delete', { codespace: name }],
];
/** Each call is refused with these facts, and nothing is changed, opened or planned. */
export async function allRefused(place, who, calls, ...facts) {
  const before = await place.all();
  for (const call of calls) refuses(await place.call(who, ...call), ...facts);
  assert.deepEqual(await place.all(), before, `${who} changed something`);
  assert.deepEqual(place.world.looks(), [], 'nothing connected to the Codespace');
  assert.ok(!fs.existsSync(path.join(place.world.recordsDir, 'plans')), 'no plan was made');
}
export const THE_BOT_ITSELF = /\bbot itself\b/i;

// ---- The server

function startServer(t, place, session) {
  const { world } = place;
  const clock = new URL(CLOCK);
  clock.searchParams.set('folder', path.join(world.root, 'small github'));
  const child = spawn(process.execPath, ['--import', clock.href, SERVER], {
    cwd: world.root,
    // The notes folder of test/run.js too: a held stand-in of a call of the server notes its hold there.
    env: {
      HOME: place.home, PATH: place.PATH, TMPDIR: os.tmpdir(), ...(session && { ORCA_AGENT_SESSION_ID: session }),
      ...(process.env.CODESPACES_FOR_ORCA_NOTES && { CODESPACES_FOR_ORCA_NOTES: process.env.CODESPACES_FOR_ORCA_NOTES }),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let errors = '';
  let exit = null;
  const answers = new Map();
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  child.stdin.on('error', () => {}); // it may be dead
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    if (message.id !== undefined && message.id !== null) answers.set(message.id, message);
  });
  const gone = new Promise((resolve) => child.once('close', (code, signal) => resolve((exit = { code, signal }))));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  let last = 0;
  async function request(method, params) {
    const id = (last += 1);
    send({ id, method, params });
    return patiently(() => {
      if (answers.has(id)) return answers.get(id);
      assert.ok(!exit, `the server ended (${inspect(exit)}) and did not answer ${params?.name ?? method}. It said: ${errors}`);
      return null;
    }, () => `the answer to ${params?.name ?? method}. The server said: ${errors}`);
  }
  const kill = async () => {
    child.kill('SIGKILL');
    await gone;
  };
  atEnd(t, kill);
  const ready = request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a test', version: '1' } })
    .then(() => send({ method: 'notifications/initialized' }));
  ready.catch(() => {}); // the first call says it

  return {
    kill,
    /** No more requests come. */
    closeInput: () => child.stdin.end(),
    exited: () => exit,
    /**
     * One call of a tool: { tool, text, isError } or { tool, error }. With `fly: false` nothing skips a wait. With
     * `fly: 'until the answer'` the waits are skipped only until the server writes its answer (helpers/server-clock.js):
     * then the time stops flying, also for other calls.
     */
    async call(name, args = {}, { fly = true } = {}) {
      const work = async () => {
        await ready;
        const untilTheAnswer = fly === 'until the answer';
        if (untilTheAnswer) place.world.mark('time flies until an answer');
        let given;
        try {
          given = await request('tools/call', { name, arguments: args });
        } finally {
          if (untilTheAnswer) place.world.unmark('time flies until an answer');
        }
        const { result, error } = given;
        if (error) return { tool: name, error };
        assert.deepEqual(result.content?.map(({ type }) => type), ['text'], `an answer is one text: ${inspect(result)}`);
        return { tool: name, text: result.content[0].text, isError: result.isError ?? false };
      };
      const answer = await (fly ? place.fly(work) : work());
      assertFit(answer);
      return answer;
    },
  };
}

// ---- The place

/**
 * Ours is a Codespace of the plugin that is on, paired with Ranger and connected; `elsewhere` one that somebody
 * made on GitHub. `record` changes the record of ours, and `ours` what GitHub says of it. `config` is the
 * person's SSH configuration (null: none, and no folder for it). `copy`: the branches that have the template's copy.
 */
export async function makeServerPlace(t, { record = {}, ours: more = {}, config = PERSONS_CONFIG, connected = true, copy = [], repository = {}, clockRuns = false, ...options } = {}) {
  const ours = elsewhere(7, { name: 'hello-x5v7wq9r', displayName: 'hello one', ...more });
  const other = elsewhere(8, { repository: 'octo-person/other', name: 'old-thing-9z' });
  const world = await makeWorld(t, {
    codespaces: [ours, other], inHome: true, allows: ['create', 'POST', 'start', 'PATCH', 'DELETE', 'port'],
    repository: { devcontainerPath: copy.length > 0 ? COPY_PATH : null, ...repository }, ...options,
  });
  const { root, records, recordsDir } = world;
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });

  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  const program = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  for (const name of ['gh', 'orca']) program(name, `exec '${path.join(root, name)}' "$@"`);
  // What holds for a host only the real ssh can say, and for that it connects to nothing.
  program('ssh', `for word; do if [ "$word" = -G ]; then exec /usr/bin/ssh "$@"; fi; done\nexec '${path.join(root, 'ssh')}' "$@"`);

  if (config !== null) {
    fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true, mode: 0o700 });
    fs.writeFileSync(world.sshConfig, config);
  }
  await records.change(ours.id, () => {
    const made = {
      id: ours.id, name: ours.name, displayName: ours.display_name, repository: REPOSITORY, branch: 'main', kind: 'attached',
      bot: { id: RANGER.id, name: RANGER.name }, payer: 'octo-person', machine: ours.machine.name,
      yes: { words: OLD_WORDS, at: '2026-12-22T17:00:00.000Z' }, power: 'on',
      lastSeen: { state: 'Available', at: START }, lastSeenOnAt: START, on: { since: START, certainty: 'seen' }, ...record,
    };
    return JSON.parse(JSON.stringify(made)); // `undefined` in `record` takes a part away
  });
  world.change((state) => {
    Object.assign(state.orca, { bots: [RANGER, SCOUT], chats: CHATS });
    state.looksUntilOn = 1;
    state.repositories[other.repository.full_name] = { ...state.repositories[REPOSITORY], approvalUrl: null };
  });
  const git = openGit(world);
  const files = await templateFiles(['claude'], []);
  files[MARK] = await markFor(files, ['claude'], []);
  const copied = Object.fromEntries(Object.entries(files).map(([name, content]) => [`.devcontainer/orca/${name}`, name.endsWith('.sh') ? { mode: '100755', content } : content]));
  git.push('main', { 'README.md': '# Hello\n' }, 'first');
  git.fork('topic/one', 'main');
  for (const name of copy) git.push(name, copied, 'the copy');

  let flying = 0;
  const servers = {};
  const place = {
    world, ours, other, home, git, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    core: () => world.core({ gh: path.join(bin, 'gh') }),
    record: async (id = ours.id) => (await records.read(id)).record ?? null,
    config: () => (fs.existsSync(world.sshConfig) ? fs.readFileSync(world.sshConfig, 'utf8') : null),
    writeConfig: (text) => fs.writeFileSync(world.sshConfig, text),
    /** The hosts in the plugin's own blocks. */
    hosts: () => [...(place.config() ?? '').matchAll(/^# >>> codespaces-for-orca [^\n]*\n[^]*?^Host (\S+)$/gm)].map(([, host]) => host),
    /** A file that the core keeps, such as a plan. */
    kept: (...names) => JSON.parse(fs.readFileSync(path.join(recordsDir, ...names), 'utf8')),
    /** Each yes with these words in the files that the plugin keeps: [{ words, at }]. */
    yeses(words) {
      const found = [];
      const walk = (value) => {
        if (value === null || typeof value !== 'object') return;
        if (value.words === words) found.push(value);
        Object.values(value).forEach(walk);
      };
      for (const file of fs.readdirSync(recordsDir, { recursive: true })) {
        if (file.endsWith('.json')) walk(place.kept(file));
      }
      return found;
    },
    orca: (change) => world.change((state) => { Object.assign(state.orca, change); }),
    asked: (command) => world.journal().filter((line) => line.event === 'orca' && line.command === command).map(({ argv }) => argv),
    onGitHub: (name = ours.name) => world.onGitHub().find((one) => one.name === name && one._looksLeft !== 0) ?? null,
    /** The names of the Codespaces that were made in this test. */
    made: () => world.onGitHub().map(({ name }) => name).filter((name) => ![ours.name, other.name].includes(name)),
    /** What went to GitHub to change something, in words. For the copy of the template it is the move of the branch. */
    orders: () => world.calls().flatMap(({ kind, method, path: where }) => {
      if (kind === 'create') return ['create'];
      if (method === 'POST') return /^user\/codespaces\/[^/]+\/(start|stop)$/.exec(where)?.slice(1) ?? [];
      return ['PATCH', 'DELETE'].includes(method) ? [method] : [];
    }),
    /** All that a refused call must leave as it was. */
    async all() {
      const { lastLook, lastSeen, lastSeenOnAt, on, use, running, ...rest } = (await place.record()) ?? {};
      const defaults = path.join(recordsDir, 'settings', 'defaults.json');
      return {
        orders: place.orders(), record: rest, config: place.config(), heads: git.heads(),
        terminals: [...place.asked('terminal create'), ...place.asked('agent launch')],
        defaults: fs.existsSync(defaults) ? fs.readFileSync(defaults, 'utf8') : null,
      };
    },

    /** Lets the server skip its waits as long as `work` runs. */
    async fly(work) {
      flying += 1;
      world.mark('time flies');
      try {
        return await work();
      } finally {
        flying -= 1;
        if (flying === 0) world.unmark('time flies');
      }
    },
    flyUntil: (condition, what) => place.fly(() => patiently(condition, what)),
    /** The server of this chat; `anew` starts another one, as after a crash. */
    server(who, { anew = false } = {}) {
      assert.ok(CALLERS.includes(who), `there is a caller ${who}`);
      if (anew || !servers[who]) servers[who] = startServer(t, place, SESSIONS[who]);
      return servers[who];
    },
    call: (who, ...given) => place.server(who).call(...given),
  };
  for (const who of CALLERS) place[who] = (...given) => place.call(who, ...given);

  if (connected) {
    await place.core().connection.add({ id: ours.id, name: ours.name, host: HOST });
    world.orcaHas(HOST, []);
    world.lookSays(lookAnswer());
  }
  // By default the clock of the small GitHub stands: only the test moves it, and the server while time flies.
  // Pass `clockRuns: true` to let real wall-clock time advance it.
  if (clockRuns) world.letClockRun();
  return place;
}
