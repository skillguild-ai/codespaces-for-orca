// What the tests of `check` share: a temporary computer to look at. It has a home folder with a
// stand-in for `orca`, a folder with real git repositories, and a GitHub that is a folder of bare
// repositories. git gets there through `insteadOf`, so the written address stays
// https://github.com/... and nothing reaches a network.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, promisify } from 'node:util';
import { watchOwnSleep } from './own-sleep.js';
import { createScriptTimeout } from './script-timeout.js';
import { endsWithTheRun, noted } from './waiting.js';
import { atEnd, isAlive, temporaryFolder } from './world.js';

const run = promisify(execFile);
export const SCRIPT = fileURLToPath(new URL('../../core/check.sh', import.meta.url));

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

export async function makePlace(t, { systemDirs = ['/usr/bin', '/bin'] } = {}) {
  // The real path: on macOS the temporary folder is behind a symbolic link.
  const root = fs.realpathSync(await temporaryFolder(t));
  const at = (...names) => path.join(root, ...names);
  const [home, work, bin, tmp, github, settings] =
    [at('home'), at('workspaces'), at('bin'), at('tmp'), at('github'), at('gitconfig')];
  for (const folder of [home, work, bin, tmp, github, at('orca')]) fs.mkdirSync(folder);

  fs.writeFileSync(settings, [
    '[user]', '\tname = Octo Person', '\temail = octo@example.com',
    '[init]', '\tdefaultBranch = main',
    '[commit]', '\tgpgSign = false',
    '[protocol "file"]', '\tallow = always',
    `[url "${github}/"]`, '\tinsteadOf = https://github.com/',
    // No clean-up of git's own after a push, a commit or a fetch: it runs detached (git 2.56.1 on CI),
    // outlives the step of the test, and makes and removes files (objects/maintenance.lock) meanwhile.
    '[maintenance]', '\tauto = false',
    '[gc]', '\tauto = 0',
    '[receive]', '\tautoGc = false',
    '',
  ].join('\n'));

  const timeout = await createScriptTimeout(t);

  const env = {
    PATH: `${bin}:${timeout.dir}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: tmp,
    GIT_CONFIG_GLOBAL: settings,
    GIT_CONFIG_NOSYSTEM: '1',
    CODESPACES_FOR_ORCA_CLOCK: timeout.clock,
    // Whatever would still go out ends here.
    http_proxy: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    no_proxy: '127.0.0.1',
  };

  const git = async (folder, ...args) =>
    (await run('git', ['-C', folder, ...args], { env: { ...env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim();

  /** A program on the PATH, or anywhere else, written for sh. */
  const program = (file, body) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  };
  program(path.join(bin, 'ssh'), 'echo "ssh: connect to host github.com port 22: Network is unreachable" >&2; exit 255');

  // What hangs in a test is ended with it, also when the script left it running.
  const pids = at('pids');
  // A sleep of the script itself is noted, and does not hold it up (own-sleep.js).
  const ownSleep = watchOwnSleep(bin, pids, await temporaryFolder(t));
  const hanging = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []);
  let hung = [];
  t.after(() => hung.filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));

  const place = {
    root, at, home, work, tmp, github, settings, env, git, program, timeout,
    hang: timeout.hang,
    stubborn: timeout.stubborn,
    kept: timeout.kept,
    /** For a stand-in that never answers, and the processes that ran it. */
    HANG: `echo $$ >> ${quoted(pids)}; [ -n "\${CODESPACES_FOR_ORCA_TIMEOUT_PID-}" ] && kill -ALRM "$CODESPACES_FOR_ORCA_TIMEOUT_PID" 2>/dev/null; exec sleep 600`,
    hanging,
    ssh: (body) => program(path.join(bin, 'ssh'), body),

    /** From now on `git <command>` does this instead; all the rest goes on to the real git. */
    insteadOfGit(command, body) {
      const real = process.env.PATH.split(':').map((folder) => path.join(folder, 'git')).find((file) => fs.existsSync(file));
      program(path.join(bin, 'git'), `
value=
for word; do
  if [ -n "$value" ]; then value=; continue; fi
  case "$word" in
    ${command}) ${body} ;;
    -C|-c|--git-dir|--work-tree|--namespace|--config-env|--attr-source) value=next ;;
    -*) ;;
    *) break ;;
  esac
done
exec ${quoted(real)} "$@"`);
    },
    /** From now on `git <command>` ends with exit code 1 and says nothing. */
    breakGit: (command) => place.insteadOfGit(command, 'exit 1'),
    /** The same for another program. For grep 1 is an answer ("not there"), so it says 126. */
    breakTool: (name) => program(path.join(bin, name), `exit ${name === 'grep' ? 126 : 1}`),

    /**
     * Many new commits on GitHub, quickly: each on top of `parent`, or in a row. Gives their names,
     * the first one first. Nothing on GitHub points to them yet.
     */
    async newCommits(bare, count, { inARow = false } = {}) {
      const marks = at('marks');
      // Not older than their parent: with such dates git itself miscounts.
      const time = Math.floor(Date.now() / 1000);
      const parent = await git(bare, 'rev-parse', 'refs/heads/main');
      const input = Array.from({ length: count }, (_, i) =>
        `commit refs/tmp/new\nmark :${i + 1}\ncommitter Octo Person <octo@example.com> ${time + i} +0000\n` +
        `data 4\nmany\nfrom ${inARow && i > 0 ? `:${i}` : parent}\n`).join('');
      const importing = run('git', ['-C', bare, 'fast-import', '--quiet', '--force', `--export-marks=${marks}`], { env });
      importing.child.stdin.end(input);
      await importing;
      await git(bare, 'update-ref', '-d', 'refs/tmp/new');
      return fs.readFileSync(marks, 'utf8').trim().split('\n').map((line) => line.split(' '))
        .sort(([one], [other]) => one.slice(1) - other.slice(1)).map(([, commit]) => commit);
    },

    /** A PATH with all programs of the system but these. */
    pathWithout(...missing) {
      const folder = at(`without ${missing.join(' ')}`);
      fs.mkdirSync(folder);
      for (const from of new Set(systemDirs.map((each) => fs.realpathSync(each)))) {
        for (const name of fs.readdirSync(from)) {
          const to = path.join(folder, name);
          if (!missing.includes(name) && !fs.existsSync(to)) fs.symlinkSync(path.join(from, name), to);
        }
      }
      if (!missing.includes('timeout') && !fs.existsSync(path.join(folder, 'timeout'))) {
        fs.symlinkSync(path.join(timeout.dir, 'timeout'), path.join(folder, 'timeout'));
      }
      return folder;
    },

    /** Writes a file, makes a commit of it, and gives the commit. */
    async commit(folder, name = 'more.txt') {
      fs.appendFileSync(path.join(folder, name), `${name}\n`);
      await git(folder, 'add', '--', name);
      await git(folder, 'commit', '-q', '-m', `add ${name}`);
      return git(folder, 'rev-parse', 'HEAD');
    },

    /** The repository o/<name> on GitHub with two commits on main. `other` is a checkout of it on another computer. */
    async onGitHub(name = 'r') {
      const bare = path.join(github, 'o', `${name}.git`);
      const other = at('another computer', name);
      const address = `https://github.com/o/${name}.git`;
      fs.mkdirSync(other, { recursive: true });
      await run('git', ['init', '-q', '--bare', bare], { env });
      await git(other, 'init', '-q');
      await git(other, 'remote', 'add', 'origin', address);
      await place.commit(other, 'first.txt');
      await place.commit(other, 'second.txt');
      await git(other, 'push', '-q', '-u', 'origin', 'main');
      return { bare, other, address };
    },

    async clone(address, folder, ...options) {
      await run('git', ['clone', '-q', ...options, address, folder], { env });
      return folder;
    },

    /** o/r on GitHub and a clean clone of it, by default <workspaces>/r. */
    async cloned(folder = path.join(work, 'r'), ...options) {
      const remote = await place.onGitHub();
      return { ...remote, repo: await place.clone(remote.address, folder, ...options) };
    },

    /** A branch with new commits, and the checkout goes back to where it was. */
    async branch(folder, name, commits = 1) {
      await git(folder, 'switch', '-q', '-c', name);
      for (let i = 1; i <= commits; i += 1) await place.commit(folder, `${name.replaceAll('/', '-')}-${i}.txt`);
      await git(folder, 'switch', '-q', '-');
    },

    /**
     * The stand-in for `orca`. Each part is an object that it answers with, a text that it prints
     * as it is, or { sh } to do something else. `list` is Orca's second list of the agents; without
     * it, that one agrees with the first.
     */
    orca({ agents = answerOfOrca({ worktrees: [], totalCount: 0, truncated: false }), list, bots = answerOfOrca({ bots: [], clients: [] }) } = {}) {
      const [first, second] = bothLists(agents, list);
      const body = (part, answer) => {
        if (answer.sh !== undefined) return answer.sh;
        const file = at('orca', part);
        fs.writeFileSync(file, typeof answer === 'string' ? answer : JSON.stringify(answer, null, 2));
        return `cat ${quoted(file)}`;
      };
      return program(path.join(home, '.orca/cli/bin/orca'), `
case " $* " in *" --json "*) ;; *) echo "no --json: $*" >&2; exit 64;; esac
case "$1 $2" in
  "worktree ps") ${body('agents', first)} ;;
  "bot list") ${body('bots', bots)} ;;
  "agent list") [ "$*" = "agent list --json" ] || { echo "$*" >> ${quoted(at('orca', 'refused'))}; exit 64; }
    ${body('list', second)} ;;
  *) echo "a command that the look must not use: $*" >&2; echo "$*" >> ${quoted(at('orca', 'refused'))}; exit 64 ;;
esac`);
    },

    /** Runs core/check.sh as the plugin does: on the standard input of bash. */
    async look({ folders = [work], seconds = 3600, env: more = {} } = {}) {
      timeout.reset();
      const startedAt = Date.now();
      // A session of its own: no terminal to ask in, and the group can be ended as a whole.
      const { child, ended } = ownSleep.run(() => spawn('bash', ['-s', ...(folders.length > 0 ? ['--', ...folders] : [])], {
        env: { ...env, CHECK_SECONDS: String(seconds), ...more },
        cwd: root,
        detached: true,
      }));
      // Its group ends with the test, or with a stop of the run, even when the close never comes.
      const end = endsWithTheRun(t, child.pid, atEnd);
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
      child.stdin.on('error', () => {}); // it may end before it has read all
      child.stdin.end(fs.readFileSync(SCRIPT));
      const code = await noted(new Promise((resolve, reject) => child.once('error', reject).once('close', resolve)), 'the end of core/check.sh');
      end();
      ended();
      hung = hanging();
      ownSleep.assertNone('core/check.sh');
      assert.ok(!fs.existsSync(at('orca', 'refused')), 'orca was asked only for its agents and its bots');

      const said = `\nstandard output: ${stdout.slice(-2000)}\nstandard error: ${stderr.slice(-2000)}`;
      assert.equal(code, 0, `the script ends with exit code 0${said}`);
      const last = stdout.replace(/\n$/, '').split('\n').at(-1);
      let answer;
      try {
        answer = JSON.parse(last);
      } catch {
        assert.fail(`the last line of the script is one JSON object${said}`);
      }
      assert.equal(answer?.check, 1, `the answer says "check": 1${said}`);
      return { answer, output: stdout + stderr, ms: Date.now() - startedAt };
    },
  };
  return place;
}

export const answerOfOrca = (result) => ({ ok: true, result });

/** One agent as `orca worktree ps --json` gives it. */
export const agentOfOrca = (more = {}) => ({
  agentType: 'claude',
  address: 'orca_session_id:80000000-0000-4000-8000-000000000003',
  state: 'working',
  stateStartedAt: 1797967822000,
  toolName: null,
  ...more,
});

export const agentsOfOrca = (agents, more = {}) =>
  answerOfOrca({
    worktrees: [{ workspaceKind: 'git', path: '/workspaces/x', branch: 'refs/heads/main', status: 'permission', agents }],
    totalCount: 1,
    truncated: false,
    ...more,
  });

/** One agent as `orca agent list --json` gives it. */
export const listedAgent = (more = {}) => ({
  orcaSessionId: null,
  kind: 'terminal',
  agent: 'claude',
  state: 'working',
  worktreeId: 'r::/workspaces/hidden',
  workspace: 'hidden',
  paneKey: 'hidden-tab:hidden-pane',
  title: null,
  lastAssistantMessage: null,
  updatedAt: 1797967822000,
  ...more,
});

export const agentList = (agents, more = {}) => answerOfOrca({ agents, truncated: false, ...more });

/**
 * What Orca says to `worktree ps` and to `agent list`. Without a second answer, that one has the
 * same agents in its own form; when the first is no list of agents, both say the same. Orca names
 * the pane of every agent, so one without `paneKey` gets one here. With `paneKey: null` an agent
 * has none, and is only in the first list.
 */
export function bothLists(first, second) {
  const worktrees = first?.result?.worktrees;
  if (!Array.isArray(worktrees) || !worktrees.every((each) => Array.isArray(each?.agents))) return [first, second ?? first];
  const named = worktrees.map((worktree, i) => ({
    ...worktree,
    agents: worktree.agents.map((agent, j) => ({ ...agent, paneKey: agent.paneKey === undefined ? `tab-${i}:pane-${j}` : agent.paneKey })),
  }));
  const listed = named.flatMap(({ path: folder, agents }) => agents.filter((agent) => agent.paneKey !== null).map((agent) => listedAgent({
    agent: agent.agentType ?? null,
    state: agent.state,
    worktreeId: `r::${folder}`,
    workspace: path.basename(folder),
    paneKey: agent.paneKey,
    title: agent.conversationName ?? agent.displayName ?? null,
  })));
  return [
    { ...first, result: { ...first.result, worktrees: named } },
    second ?? { ok: first.ok, result: { agents: listed, truncated: first.result.truncated } },
  ];
}

/** Both lists when the sidebar hides the workspaces of these agents: only the second one has them. */
export function withHidden(first, ...hidden) {
  const [seen, all] = bothLists(first);
  all.result.agents.push(...hidden);
  return [seen, all];
}

/** What is no usable answer, each with a word for it, made from a good one of either list. */
export function notUsable(good) {
  const text = JSON.stringify(good);
  const list = Object.keys(good.result).find((name) => Array.isArray(good.result[name]));
  return {
    'an error': { sh: 'echo "the server does not run" >&2; exit 1' },
    'a whole answer, and then an error': { sh: `echo ${quoted(text)}; exit 3` },
    'nothing': { sh: 'exit 0' },
    'a text': 'Welcome to Orca!',
    'half an answer': text.slice(0, -10),
    'not ok': { ...good, ok: false },
    'an empty object': {},
    'no result': { ok: true },
    'a result without the list': { ok: true, result: { truncated: false } },
    'a list that is a word': { ok: true, result: { ...good.result, [list]: 'none' } },
    'the form of the other list': { ok: true, result: { [list === 'agents' ? 'worktrees' : 'agents']: good.result[list], truncated: false } },
  };
}

/** The repository at this path in the answer. */
export function repositoryAt(answer, folder) {
  assert.ok(Array.isArray(answer.repositories), `the repositories were looked at: ${inspect(answer, { depth: 6 })}`);
  const found = answer.repositories.filter((each) => each.path === folder);
  assert.equal(found.length, 1, `${folder} is told once: ${inspect(answer, { depth: 6 })}`);
  return found[0];
}

export const reasons = (answer, what, where = null) =>
  answer.notSeen.filter((each) => each.what === what && each.where === where).map((each) => each.reason);

export const byName = (list) => [...list].sort((a, b) => (a.name < b.name ? -1 : 1));
export const byPath = (list) => [...list].sort((a, b) => (a.path < b.path ? -1 : 1));

/** Every file below a folder with its content, mode and time, but not git's objects. */
export function everyFile(folder) {
  const files = {};
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory()) {
        if (!(entry.name === 'objects' && fs.existsSync(path.join(at, 'HEAD')))) walk(file);
        continue;
      }
      const { mode, mtimeMs } = fs.lstatSync(file);
      const content = entry.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file);
      files[path.relative(folder, file)] =
        `${mode.toString(8)} ${mtimeMs} ${createHash('sha256').update(content).digest('hex')}`;
    }
  };
  walk(folder);
  return files;
}
