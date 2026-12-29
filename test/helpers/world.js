// What the tests of the core share: a temporary folder with a small GitHub, the stand-in for
// `gh` that works on it, a clock that only the test moves, and child processes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { inspect } from 'node:util';
import { PluginError } from '../../core/errors.js';
import { createCore } from '../../core/index.js';
import { openRecords } from '../../core/records.js';
import { codespaceJson, filesIn, gitHubTime, passTime, stopNow } from './github-files.js';
import { assertTimes } from './texts.js';
import { note, onStop } from './waiting.js';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const START = '2026-12-22T17:00:00.000Z';

export const PERSON = { login: 'octo-person', id: 1001, type: 'User' };
export const ORGANIZATION = { login: 'octo-org', id: 3003, type: 'Organization' };

/** A bot as `orca bot list --json` gives it (Orca 1.4.319). With `server` it lives on that paired server. */
export const botOf = (id, name, more = {}) => ({ id, name, agent: 'claude', paused: false, specialty: 'Looks after hello.', linked: [], ...more });
/** The one bot that Orca has on this computer, unless a test says otherwise. */
export const RANGER = botOf('50000000-0000-4000-8000-000000000001', 'Ranger');
/** What no plan for a creation can do without. */
export const WISH = { repository: 'octo-person/hello', kind: 'attached', bot: RANGER.id };

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
/** Letters and digits in an order that does not repeat soon. */
export const mixed = (length, start = 0) =>
  Array.from({ length }, (_, i) => LETTERS[(start + i * 7 + Math.floor(i / 62) * 5) % 62]).join('');

/**
 * Made up, and put together here, so that no text in the repository looks like a token. The
 * lengths are the real ones. "ghs_ long" is the newer form: the number of an app and a JWT.
 */
const TOKENS = {
  ghp_: () => `ghp_${mixed(36)}`,
  gho_: () => `gho_${mixed(36, 1)}`,
  ghu_: () => `ghu_${mixed(36, 2)}`,
  ghs_: () => `ghs_${mixed(36, 3)}`,
  'ghs_ long': () =>
    `ghs_${'1234567'}_${[mixed(36, 4), `${mixed(170, 5)}-${mixed(60, 6)}_${mixed(58, 7)}`, `${mixed(90, 8)}_${mixed(40, 9)}-${mixed(40, 10)}`].join('.')}`,
  ghr_: () => `ghr_${mixed(76, 11)}`,
  github_pat_: () => `github_pat_${mixed(22, 12)}_${mixed(59, 13)}`,
};
export const TOKEN_KINDS = Object.keys(TOKENS);
export const madeUpToken = (kind) => TOKENS[kind]();

/** All kinds, each with each of these right before it, in one text between "start" and "end". */
export const BEFORE_A_TOKEN = [' ', '\n', '\r\n', '\t', '"', "'", '=', ':', '/', '\\'];
export const textWithTokens = (tokens) =>
  `start ${tokens.flatMap((token) => BEFORE_A_TOKEN.map((before) => `word${before}${token} `)).join('')}end`;

/** No piece of 10 characters or more of a secret is in the text. */
export function assertNothingOf(secrets, text, where) {
  for (const secret of [secrets].flat()) {
    for (let i = 0; i + 10 <= secret.length; i += 1) {
      const piece = secret.slice(i, i + 10);
      if (text.includes(piece)) {
        assert.fail(`a piece of a secret, "${piece}" of "${secret.slice(0, 11)}...", is left in ${where}`);
      }
    }
  }
}
const LOOKS_LIKE_A_TOKEN = /(?:gh[pousr]|github_pat)_[A-Za-z0-9_]{16,}/;

export function machine(name, cores, storageGb = 32) {
  return {
    name,
    display_name: `${cores} cores, ${cores * 4} GB RAM, ${storageGb} GB storage`,
    operating_system: 'linux',
    storage_in_bytes: storageGb * 1024 ** 3,
    memory_in_bytes: cores * 4 * 1024 ** 3,
    cpus: cores,
    prebuild_availability: null,
  };
}

export const TWO_CORES = machine('basicLinux32gb', 2);
export const FOUR_CORES = machine('standardLinux32gb', 4);

/** Waits for a condition, never for a fixed time, and with no deadline: see waiting.js. */
export async function until(condition, what) {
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

/** Whether the promise has settled by now, either way: for a wait that also ends when the call ended. */
export function settledOf(promise) {
  let settled = false;
  Promise.resolve(promise).then(
    () => (settled = true),
    () => (settled = true),
  );
  return () => settled;
}

/**
 * A clock for the locks of the core (`lockClock` of `takeLock`, `openRecords` and `createCore`): it stands until
 * the test moves it with `tick`. Its `wait` lets one turn go by, with no timer, so that a lock that comes free in
 * this process is taken at once, and it counts how often a lock waited. At the end of the test its time is over,
 * so that no lock waits on after a test that failed.
 */
export function makeLockClock(t) {
  let ms = 0;
  let waits = 0;
  atEnd(t, () => {
    ms = Infinity;
  });
  return {
    now: () => ms,
    wait: () => {
      waits += 1;
      return new Promise((resolve) => setImmediate(resolve));
    },
    tick: (by) => {
      ms += by;
    },
    waits: () => waits,
    /**
     * Waits until a lock that waits has looked at this clock again since now, or `orElse` holds, such as "the
     * call ended". Twice: the wait that is under way now may have read the clock before.
     */
    triedAgain(orElse = () => false) {
      const from = waits;
      return until(() => waits >= from + 2 || orElse(), 'a lock to be tried again on the clock of the test');
    },
  };
}

const lockRefusalWatchers = new Set();
let originalDatabaseExec = null;

/** Says whether this process, from now on, asked for the lock while somebody else had it. */
export function lockRefused(t, file) {
  const wanted = fs.realpathSync(file);
  let refused = false;
  const watch = (where) => {
    refused ||= where === wanted;
  };
  if (lockRefusalWatchers.size === 0) {
    const baseExec = DatabaseSync.prototype.exec;
    originalDatabaseExec = baseExec;
    DatabaseSync.prototype.exec = function exec(...args) {
      try {
        return baseExec.apply(this, args);
      } catch (error) {
        let where = null;
        try {
          where = this.location();
        } catch {
          // Ignore if the database is already closed; rethrow the original error untouched.
        }
        if (where !== null) {
          for (const notify of lockRefusalWatchers) notify(where);
        }
        throw error;
      }
    };
  }
  lockRefusalWatchers.add(watch);
  atEnd(t, () => {
    lockRefusalWatchers.delete(watch);
    if (lockRefusalWatchers.size === 0 && originalDatabaseExec) {
      DatabaseSync.prototype.exec = originalDatabaseExec;
      originalDatabaseExec = null;
    }
  });
  return () => refused;
}

const endings = new WeakMap();
/** Runs `work` when the test is over, the last one first: a folder goes after what uses it. */
export function atEnd(t, work) {
  if (!endings.has(t)) {
    endings.set(t, []);
    t.after(async () => {
      const errors = [];
      for (const each of endings.get(t).reverse()) {
        try {
          await each();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw errors[0];
    });
  }
  endings.get(t).push(work);
}

export async function temporaryFolder(t) {
  // The real path: on a Mac the usual one lies behind a link, and the plugin works on the real one.
  const folder = await fs.promises.mkdtemp(path.join(await fs.promises.realpath(os.tmpdir()), 'codespaces-for-orca-'));
  atEnd(t, () => fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5 }));
  return folder;
}

export function assertNoToken(text, where) {
  assert.doesNotMatch(text, LOOKS_LIKE_A_TOKEN, `no token in ${where}`);
}

/** Every part of an error as text: hidden fields, the cause and the stack too. */
export function everythingIn(error) {
  const all = { depth: null, showHidden: true, maxStringLength: null, maxArrayLength: null };
  return `${inspect(error, all)}\n${error.stack}\n${JSON.stringify(error)}`;
}

/**
 * The promise rejects with a PluginError of this code: three sentences that say what failed,
 * what state things are in and what to do, and no token in any part of it. Gives the error.
 */
export async function failsWith(promise, code) {
  let error;
  try {
    const value = await promise;
    assert.fail(`expected the error ${code}, got the answer ${inspect(value)}`);
  } catch (caught) {
    error = caught;
  }
  if (error instanceof assert.AssertionError) throw error;
  assert.ok(error instanceof PluginError, `expected a PluginError ${code}, got ${inspect(error)}`);
  assert.equal(error.code, code, error.message);
  for (const part of ['what', 'state', 'next']) {
    assert.match(String(error[part] ?? ''), /\w+ \w+/, `the error says "${part}"`);
    assert.ok(error.message.includes(error[part]), `the message holds "${part}"`);
  }
  assertNoToken(everythingIn(error), 'the error');
  assertTimes(error.message, 'the error', { example: error.setting === 'stayOnUntil' });
  return error;
}

/** The call acts: a refusal, such as of a plan that ended too early, fails the test with its code. Gives the answer. */
export async function acts(promise, what = 'the call') {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    return assert.fail(`${what} acts, but it was refused: ${error?.code ?? inspect(error)}: ${error?.message}`);
  }
}

/** Everything that is in the files of a folder, whatever they are called. */
export function allBytesIn(folder) {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'latin1'))
    .join('\n');
}

/** Starts helpers/child.js, with `env` added to its environment. It works after `go()`, at the moment given. `said(key)` waits for a line with that key. */
export async function startChild(t, job, options, env = {}) {
  const child = spawn(process.execPath, [here('child.js'), job, JSON.stringify(options), String(process.pid)], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...env },
  });
  const lines = [];
  let exited = false;
  const gone = new Promise((resolve) => child.once('close', resolve)).then(() => {
    exited = true;
  });
  readline.createInterface({ input: child.stdout }).on('line', (line) => lines.push(JSON.parse(line)));
  child.stdin.on('error', () => {}); // it may be dead already
  // What this child waits for by itself, beside the "done" that the test may wait for.
  if (job === 'watch') {
    const done = note(`the watching child, which reads ${options.file} until the test marks "watched-enough"`);
    gone.then(done);
  }
  const kill = async () => {
    child.kill('SIGKILL');
    await gone;
  };
  atEnd(t, kill);
  const said = (key) =>
    until(() => {
      const line = lines.find((each) => key in each);
      if (!line && exited) assert.fail(`the child ended and never said "${key}"`);
      const done = lines.find((each) => 'done' in each);
      if (!line && done) assert.fail(`the child never said "${key}" but ended with ${inspect(done)}`);
      return line;
    }, `the child says "${key}"`);
  await said('ready');
  const go = (moment = 0) => child.stdin.write(`${moment}\n`);
  // With LOCK_REFUSED, the path of a lock file, in `env`: whether the child asked for that lock while somebody else had it.
  const lockRefused = () => lines.some((line) => 'lockRefused' in line);
  return { go, letGo: go, kill, lines, said, lockRefused, done: async () => (await said('done')).done };
}

/**
 * One test's world. `repository` changes the repository octo-person/hello on the small GitHub.
 * When the test ends, it checks that `gh` was never asked for anything that is not allowed,
 * connecting commands above all, nor for a change that is not in `allows`. With `inHome` the records
 * lie where a program finds them by itself, in the home folder of the test. `recordsDir` puts them elsewhere: the
 * path of a socket in it must be a short one (see forward-place.js).
 */
export async function makeWorld(t, { repository = {}, codespaces = [], scopes, allows = ['create', 'POST'], inHome = false, recordsDir: given } = {}) {
  const root = await temporaryFolder(t);
  const folder = path.join(root, 'small github');
  const recordsDir = given ?? (inHome ? path.join(root, 'home', '.codespaces-for-orca') : path.join(root, 'records'));
  const workspaces = path.join(root, 'workspaces');
  const home = path.join(root, 'home of the codespace');
  for (const each of [workspaces, home]) fs.mkdirSync(each);
  const files = filesIn(folder);
  files.create(
    {
      account: PERSON,
      scopes: scopes === undefined ? ['admin:public_key', 'codespace', 'gist', 'read:org', 'repo'] : scopes,
      repositories: {
        'octo-person/hello': {
          defaultBranch: 'main',
          branches: ['main', 'topic/one'],
          devcontainerPath: '.devcontainer/devcontainer.json',
          payer: PERSON,
          machines: [TWO_CORES, FOUR_CORES],
          approvalUrl: null,
          ...repository,
        },
      },
      codespaces,
      nextId: 70_000_001,
      nextCreations: [], // what happens at the next creations; without an entry all goes well
      trouble: [], // what goes wrong with every call that fits; with `times`, only so often
      takes: [], // the milliseconds that the next calls of gh take, by the clock of the test
      knownOn: [], // the names whose last call was a question that gave `Available`
      looksUntilOff: 2, // null: a stop never comes to its end
      looksUntilOn: null, // null: a new Codespace stays "Provisioning"
      holdStop: false,
      stopRefusedIn: [], // states in which a stop is refused; for one that is set up nobody knows what GitHub does
      offAtRefusal: false, // the Codespace goes off by itself just when the stop is refused
      allows, // the changes that this test may ask for: create, POST (a stop), start, PATCH, DELETE, port (a port made private)
      courses: { stop: null, start: [[6, 'Queued'], [8, 'Starting'], [14, 'Available']] }, // [seconds after the order, state]
      nextPowerOrders: [], // what happens at the next starts, and stops when they have a course
      holdCall: null, // { number, when: 'before' | 'after' }: the call of gh that stands still
      keeper: { key: path.join(recordsDir, 'ssh-key'), workspaces, home }, // where the settings file goes
      otherReposSecret: null, // the repositories that get the secret OTHER_REPOS_TOKEN; null: there is no such secret
      otherReposTotal: null, // so many GitHub counts, when others than it names
      codespaceMachines: null, // the sizes for a Codespace, when others than those of its repository
      nextOrders: [], // what happens at the next PATCH and DELETE
      portLists: [], // what happens at the next lists of ports; null: nothing
      portChanges: {}, // what happens at the change of a port, by its number
      looksUntilGone: 2, // so many looks still find a deleted one; null: all of them
      goneAs: null, // a state, for a GitHub that goes on showing what is gone
      holdAt: null, // PATCH, DELETE, the same with " done", ssh, or "orca <command>"
      watch: null, // files whose content is noted with each call
      // `fails` is a command, or "repo add" or "repo list" with the id of the environment, or an object
      // with a text for each of these; `says` the raw answer to a command.
      // `chats`: { [id of its session]: { bot: id of its bot, title, worker: true for one of a worker } }.
      orca: { running: true, bots: [RANGER], chats: {}, hosts: [], environments: [], worktrees: {}, agents: {}, repos: [], fails: null, says: {} },
    },
    Date.parse(START),
  );
  files.own(); // a held stand-in leaves once this process is gone, also when it was killed alone

  const gh = path.join(root, 'gh');
  const quoted = [process.execPath, here('gh-stand-in.js'), folder].map((word) => `'${word}'`);
  fs.writeFileSync(gh, `#!/bin/sh\nexec ${quoted.join(' ')} "$@"\n`, { mode: 0o755 });

  const orca = path.join(root, 'orca');
  fs.writeFileSync(orca, `#!/bin/sh\nexec ${[process.execPath, here('orca-stand-in.js'), folder].map((word) => `'${word}'`).join(' ')} "$@"\n`, { mode: 0o755 });
  const sshConfig = path.join(root, 'home', '.ssh', 'config');

  // For the look on a Codespace: says what lies in `look says`, and without it cannot connect. It stands
  // in the list of the calls too, and a test can hold one look (`holdLook`).
  const ssh = path.join(root, 'ssh');
  const forLook = (part) => path.join(root, `look ${part}`);
  const inGitHub = (name) => `'${path.join(folder, name)}'`;
  fs.writeFileSync(ssh, `#!/bin/sh
echo "$*" >> '${forLook('arguments')}'
printf '{"event":"look","pid":%s,"at":%s}\\n' $$ "$(cat ${inGitHub('clock')})" >> ${inGitHub('calls.jsonl')}
cat > '${forLook('input')}'
if mv ${inGitHub('hold-look')} ${inGitHub('held-look')} 2>/dev/null; then
  # Its note for a stop of the run, as noteHeld of github-files.js writes it for gh and orca.
  held=
  if [ -n "$CODESPACES_FOR_ORCA_NOTES" ] && [ -d "$CODESPACES_FOR_ORCA_NOTES" ]; then
    held="$CODESPACES_FOR_ORCA_NOTES/held-$$.json"
    echo "$held" >> ${inGitHub('held notes')}
    printf '%s\n' '["a call of ssh held at \\"look\\" until the test lets it go"]' > "$held.new" && mv "$held.new" "$held"
  fi
  : > ${inGitHub('reached-look')}
  # Also let go once the test process that made the small GitHub is gone: nobody is left to let it go.
  owner=$(cat ${inGitHub('owner')} 2>/dev/null)
  letgo() { [ -e ${inGitHub('release-look')} ] || [ -e ${inGitHub('over')} ] || { [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; }; }
  until letgo; do
    # A test asks whether it still stands here. Only while it is not let go: one that is let go never says yes.
    if [ -e ${inGitHub('ping-look')} ] && ! letgo; then : > ${inGitHub('pong-look')}; fi
    sleep 0.02
  done
  if [ -n "$held" ]; then
    if [ -e ${inGitHub('stopped')} ]; then mv "$held" "$CODESPACES_FOR_ORCA_NOTES/kept-$$.json" 2>/dev/null; else rm -f "$held"; fi
  fi
fi
cat '${forLook('says')}' || exit 255
`, { mode: 0o755 });

  const calls = () => files.lines().filter((line) => line.event === 'call');

  // What the test holds: a call that stands at a point until the test lets it go. Under test/run.js the
  // held program notes that itself (noteHeld), whoever waits for it. Without it, as in a plain
  // `node --test` of one file, `reached` notes it here, in the test process, which tells its own notes.
  const held = new Map();
  const selfNoted = Boolean(process.env.CODESPACES_FOR_ORCA_NOTES);
  const letGo = (point) => {
    held.get(point)?.();
    held.delete(point);
  };

  // A stop of the run never reaches the end of the test: a held call, which runs apart from this process
  // group, is let go then too. `stopped` first: so its note stays, to be told.
  const disarmStop = onStop(() => {
    files.mark('stopped');
    files.mark('over');
  });

  atEnd(t, async () => {
    disarmStop();
    files.mark('over');
    for (const point of [...held.keys()]) letGo(point);
    files.forgetHeld();
    // A call whose caller was killed may still run. One that was killed itself says no "end".
    await until(() => {
      const lines = files.lines();
      const ended = new Set(lines.filter((line) => line.event === 'end').map((line) => line.pid));
      return lines.every((line) => ended.has(line.pid) || !isAlive(line.pid));
    }, 'every call of gh to end');
    const refused = files.lines().filter((line) => line.event === 'violation');
    assert.deepEqual(
      refused.map((line) => `${line.why}: ${line.program ?? 'gh'} ${line.argv.join(' ')}`),
      [],
      'gh was asked only for what the core may ask: nothing that connects to a Codespace',
    );
  });

  const world = {
    root,
    gh,
    orca,
    recordsDir,
    records: openRecords(recordsDir),
    /** A new core each time, as in another process: nothing may hang on the memory of one. */
    core: (options = {}) =>
      createCore({
        recordsDir,
        gh,
        sshConfig,
        orca,
        ssh,
        now: files.now,
        wait: async (ms) => {
          files.advance(ms); // the time passes, but nobody waits for it
          await new Promise((resolve) => setImmediate(resolve));
        },
        ...options,
      }),
    childOptions: { recordsDir, gh, sshConfig, orca, ssh, github: folder },
    sshConfig,
    /** Every call of `gh` and `orca`, in one order. */
    journal: () => files.lines().filter((line) => ['call', 'orca'].includes(line.event)),

    now: () => files.now().getTime(),
    pass: files.advance,

    calls,
    creations: () => calls().filter((call) => call.kind === 'create'),
    stops: () => calls().filter((call) => call.kind === 'api' && call.method === 'POST' && !call.path.endsWith('/start')),
    starts: () => calls().filter((call) => call.method === 'POST' && call.path.endsWith('/start')),
    connections: () => calls().filter((call) => call.kind === 'ssh'),
    /** The looks on a Codespace: the arguments of each, and what the last one got as its input. */
    looks: () => (fs.existsSync(forLook('arguments')) ? fs.readFileSync(forLook('arguments'), 'utf8').split('\n').slice(0, -1) : []),
    lookInput: () => fs.readFileSync(forLook('input'), 'utf8'),
    lookSays: (answer) => fs.writeFileSync(forLook('says'), `${JSON.stringify(answer)}\n`),
    /** The next look stands still at the point "look", and answers when it is let go. */
    holdLook: () => files.mark('hold-look'),
    /** Calls and looks in one order. */
    everyCall: () => files.lines().filter((line) => ['call', 'orca', 'look'].includes(line.event)),
    workspaces,
    homeThere: home,
    /** What is under way at GitHub comes to its end. */
    settle() {
      files.advance(5 * MINUTE);
      files.update((state) => passTime(state, files.now().getTime()));
    },
    /**
     * Orca knows this host, with its server and these agents. As the real one: `worktree ps` leaves out
     * those in workspaces that the sidebar hides (`hidden`), and `agent list` has all, in another form.
     */
    orcaHas: (host, shown, hidden = []) =>
      files.update(({ orca: known }) => {
        const agents = shown.map((one, i) => ({ paneKey: `pane-${i + 1}`, ...one }));
        const again = agents.map(({ paneKey, agentType, state }) => ({ kind: 'terminal', paneKey, agent: agentType, title: 'the title of its terminal', state }));
        known.agents[`e-${host}`] = { agents: [...again, ...hidden], truncated: false };
        known.hosts.push({ id: `t-${host}`, kind: 'ssh', name: host });
        known.environments.push({ id: `e-${host}`, name: `server of ${host}`, orcadDeployment: { sshTargetId: `t-${host}` } });
        known.worktrees[`e-${host}`] = { worktrees: [{ path: '/workspaces/hello', agents }], totalCount: 1, truncated: false };
      }),
    /** What was sent to change the size, or to delete. */
    orders: () => calls().filter((call) => ['PATCH', 'DELETE'].includes(call.method)),
    onGitHub: () => files.state().codespaces,
    change: files.update,
    changeRepository: (change) =>
      files.update((state) => {
        Object.assign(state.repositories['octo-person/hello'], change);
      }),
    nextCreation: (event) =>
      files.update((state) => {
        state.nextCreations.push(event);
      }),
    trouble: (...trouble) =>
      files.update((state) => {
        state.trouble = trouble;
      }),
    setCodespace: (name, change) =>
      files.update((state) => {
        const found = state.codespaces.find((codespace) => codespace.name === name);
        assert.ok(found, `the small GitHub has ${name}`);
        Object.assign(found, change);
      }),
    turnOff: (name) =>
      files.update((state) => {
        stopNow(
          state.codespaces.find((codespace) => codespace.name === name),
          files.now().getTime(),
        );
      }),
    turnOn: (name) =>
      world.setCodespace(name, { state: 'Available', retention_expires_at: null }),

    /** Waits until a call of gh stands at this point. `caller` is what leads to that call. */
    async reached(point, caller) {
      let settled = false;
      Promise.resolve(caller).then(
        () => (settled = true),
        () => (settled = true),
      );
      await until(() => {
        if (files.marked(`reached-${point}`)) return true;
        assert.ok(!settled, `it ended before gh was asked to ${point}`);
        return false;
      }, `gh to be asked to ${point}`);
      if (!selfNoted && !held.has(point) && !files.marked(`release-${point}`)) {
        held.set(point, note(point.startsWith('orca ') ? `a call of orca held at "${point.slice(5)}" until the test lets it go` : `a call of gh held at "${point}" until the test lets it go`));
      }
    },
    /**
     * After `reached`: waits until the call of gh that stands at this point has looked for its release and waits for
     * it. A call that ends first, though it should stand still there, fails the test. The gh and orca stand-ins say it.
     */
    async holding(point, caller) {
      let settled = false;
      Promise.resolve(caller).then(
        () => (settled = true),
        () => (settled = true),
      );
      await until(() => {
        if (files.marked(`holding-${point}`)) return true;
        assert.ok(!settled, `the call ended while ${point.startsWith('orca ') ? 'orca' : 'gh'} was to stand still at ${point.replace(/^orca /, '')}`);
        return false;
      }, `gh to stand still at ${point} until the test lets it go`);
    },
    mark: files.mark,
    unmark: files.unmark,
    letClockRun: files.letClockRun,
    stopClock: files.stopClock,
    release: (point) => {
      files.mark(`release-${point}`);
      letGo(point);
    },

    async plan(wish = {}) {
      const plan = await world
        .core()
        .plan({ ...WISH, machine: 'basicLinux32gb', ...wish });
      assert.ok(typeof plan?.id === 'string' && plan.id, `plan() gives a plan, got ${inspect(plan)}`);
      return plan;
    },
    create: (plan, yes = 'yes, make it') => world.core().create({ planId: plan.id, yes }),
    /** Creates, expects that it worked, and gives { codespace, notices }. */
    async made(plan, yes) {
      const answer = await world.create(plan, yes);
      assert.equal(answer?.status, 'made', `create() makes it, got ${inspect(answer)}`);
      return answer;
    },
  };
  return world;
}

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/** A Codespace that somebody made elsewhere, as GitHub gives it. */
export function elsewhere(number, more = {}) {
  return codespaceJson({
    id: 50_000_000 + number,
    name: `elsewhere-${number}-x5v7wq9r`,
    displayName: `elsewhere ${number}`,
    owner: PERSON,
    repository: 'octo-person/hello',
    machine: TWO_CORES,
    ms: Date.parse('2026-12-20T08:00:00Z'),
    ...more,
  });
}

export { gitHubTime };
