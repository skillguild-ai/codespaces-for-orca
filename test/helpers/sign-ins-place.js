// What the tests of the sign-ins share. First a temporary computer for core/sign-ins.sh: a home folder
// and a PATH with stand-ins for `orca`, `claude`, `codex`, `agy` and `copilot`, which write down how
// they were called. What only a sign-in or an agent would call is refused, and the test then fails.
// Then a Codespace of the plugin with a connection that gives a fixed answer, for the core.
// No real one of these programs is ever run.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { everyFile, makePlace } from './check-place.js';
import { makeNoticePlace } from './notice-place.js';
import { watchOwnSleep } from './own-sleep.js';
import { endsWithTheRun, noted } from './waiting.js';
import { allBytesIn, assertNothingOf, atEnd, isAlive, startChild, temporaryFolder, until } from './world.js';

export const SCRIPT = fileURLToPath(new URL('../../core/sign-ins.sh', import.meta.url));
export const LABELS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot' };
export const TOOLS = Object.keys(LABELS);
const FIELDS = ['account', 'how', 'program', 'reason', 'selected', 'signedIn'];
const PROGRAMS = { claude: 'claude', codex: 'codex', antigravity: 'agy', copilot: 'copilot' };

/** Made up, plainly, and put together here: a prefix and one letter again and again. */
export const fakeToken = (kind, letter = 'A') => [kind, letter.repeat(kind === 'ghr_' ? 76 : kind === 'github_pat_' ? 82 : 36)].join('');

/** What the stand-ins print and nobody may see again. The names of accounts are not their ids. */
export const PRIVATE = {
  address: 'somebody@private.example',
  name: 'Somebody Private',
  organization: 'Private Org of Somebody',
  link: 'https://sign-in.example/device/MADE-UP-CODE',
  token: fakeToken('gho_', 'P'),
};
const PIECES = ['private.example', 'somebody', 'private org', 'sign-in.example', 'made-up-code'];
export function assertNothingPrivate(text, where) {
  for (const piece of PIECES) assert.ok(!text.toLowerCase().includes(piece), `"${piece}" is left in ${where}: ${text.slice(0, 2000)}`);
  assertNothingOf(PRIVATE.token, text, where);
}
const CHATTER = `Signed in as ${PRIVATE.name} <${PRIVATE.address}>, ${PRIVATE.organization}. Open ${PRIVATE.link} ${PRIVATE.token}`;

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const print = (text) => `printf '%s\\n' ${quoted(text)}`;

// ---------------------------------------------------------------- the script

/** `run()` gives what the script said. The rest says what is there, and holds until it is said anew. */
export async function makeScriptPlace(t) {
  const base = await makePlace(t);
  const { at, home, tmp, program, HANG, hanging } = base;
  const [bin, log, refused, state] = [at('tools'), at('tools.log'), at('tools.refused'), at('state of orca')];
  for (const folder of [bin, state]) fs.mkdirSync(folder);
  atEnd(t, () => hanging().filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
  // A sleep of the script itself is noted, and does not hold it up (own-sleep.js).
  const ownSleep = watchOwnSleep(bin, at('pids'), await temporaryFolder(t));

  const names = [...Object.values(PROGRAMS), 'orca'];
  const isHere = names.some((name) => ['/usr/bin', '/bin'].some((folder) => fs.existsSync(path.join(folder, name))));
  const PATH = `${bin}:${base.timeout.dir}:${isHere ? base.pathWithout(...names) : '/usr/bin:/bin'}`;

  const refuse = (name) => `echo "${name} $*" >> ${quoted(refused)}; exit 64`;
  /** Reads its input to the end: a script that comes on standard input and does not close it is then cut off. */
  const standIn = (file, name, body) => program(file, `
printf '%s\\t%s\\t%s\\t%s\\t%s\\n' ${name} "$*" "\${CLAUDE_CONFIG_DIR-unset}" "\${CODEX_HOME-unset}" "\${CLAUDE_CODE_OAUTH_TOKEN+with a token}" >> ${quoted(log)}
cat > /dev/null
${print(CHATTER)} >&2
${body}`);
  /** On the PATH, in ~/.local/bin, in both (then the second one must not be used), or nowhere; 'folder' is one of its name in each. */
  function install(tool, where, body) {
    const name = PROGRAMS[tool];
    const [onPath, local] = [path.join(bin, name), path.join(home, '.local/bin', name)];
    for (const file of [onPath, local]) fs.rmSync(file, { force: true, recursive: true });
    if (where === 'folder') for (const file of [onPath, local]) fs.mkdirSync(file, { recursive: true });
    if (where === 'path' || where === 'both') standIn(onPath, name, body);
    if (where === 'local') standIn(local, name, body);
    if (where === 'both') standIn(local, name, refuse(`the second ${name}`));
  }

  /** What a tool says to the question whether it is signed in. */
  const SAYS = {
    claude: {
      in: `${print(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: PRIVATE.address, orgName: PRIVATE.organization }, null, 2))}; exit 0`,
      out: `${print(JSON.stringify({ loggedIn: false, authMethod: 'none' }, null, 2))}; exit 1`,
      'no JSON': `${print(CHATTER)}; exit 0`,
      'another JSON': `${print(JSON.stringify({ loggedIn: 'true' }))}; exit 0`,
      nothing: 'exit 134',
      hang: HANG,
    },
    codex: { in: `${print(CHATTER)}; exit 0`, out: 'echo "Not logged in" >&2; exit 1', hang: HANG },
  };
  const QUESTION = { claude: ['auth status', 'CLAUDE_CONFIG_DIR'], codex: ['login status', 'CODEX_HOME'] };
  const ownFolder = { claude: (id) => path.join(home, '.orca/claude-profiles', id, 'home'), codex: (id) => path.join(home, '.orca/codex-accounts', id, 'home') };

  const copilotFiles = [];
  const orcaCases = {};
  function writeOrca() {
    standIn(path.join(home, '.orca/cli/bin/orca'), 'orca', `case "$*" in\n${Object.values(orcaCases).join('\n')}\n*) ${refuse('orca')} ;;\nesac`);
  }

  const bodyOf = (table, value) => (value && typeof value === 'object' && 'sh' in value ? value.sh : table[value]);

  /**
   * Claude Code or Codex. `system` and `is` of each account are words of SAYS (or `{ sh }`); an account that `needs`
   * a sign-in must not be asked. `list` and `select` are for an Orca that does not do what it should.
   */
  function withAccounts(tool, { where = 'path', active = null, system = 'out', accounts = [], list, select } = {}) {
    const [question, variable] = QUESTION[tool];
    const folderOf = ({ id, home: own }) => own ?? ownFolder[tool](id);
    for (const account of accounts) fs.mkdirSync(folderOf(account), { recursive: true });
    const answers = accounts.map((account) => `${quoted(folderOf(account))}) ${account.needs ? refuse(`${tool} for ${account.id}, which needs a sign-in,`) : bodyOf(SAYS[tool], account.is)} ;;`);
    install(tool, where, `[ "$*" = ${quoted(question)} ] || { ${refuse(tool)}; }
case "\${${variable}-unset}" in
unset) ${bodyOf(SAYS[tool], system)} ;;
${answers.join('\n')}
*) ${refuse(`${tool} in a folder that is none, "$${variable}":`)} ;;
esac`);

    const told = (id) => ({
      ok: true,
      result: {
        accounts: accounts.map(({ id: own, createdAt, needs, home: folder }) => ({
          id: own, email: PRIVATE.address, displayName: PRIVATE.name, organizationName: PRIVATE.organization, createdAt,
          ...(folder ? { home: folder } : {}), ...(needs ? { needsSignIn: true } : {}),
        })),
        activeAccountId: id,
      },
    });
    const file = (id) => path.join(state, `${tool}-${id}`);
    const now = file('now');
    fs.writeFileSync(now, JSON.stringify(told(active), null, 2));
    const odd = {
      hang: HANG, fail: `${print(JSON.stringify({ ok: false, error: { message: CHATTER } }))}; exit 1`, 'no JSON': print(CHATTER),
      'no list': print(JSON.stringify({ ok: true, result: {} })), 'nothing changes': `cat ${quoted(now)}`,
    };
    orcaCases[tool] = [`"account list --agent ${tool} --json") ${list ? bodyOf(odd, list) : `cat ${quoted(now)}`} ;;`, ...[null, ...accounts.map(({ id }) => id)].map((id) => {
      const name = id ?? 'system';
      fs.writeFileSync(file(`with-${name}`), JSON.stringify(told(id), null, 2));
      return `"account select --agent ${tool} --account ${name} --json") ${select ? bodyOf(odd, select) : `cp ${quoted(file(`with-${name}`))} ${quoted(now)}; cat ${quoted(now)}`} ;;`;
    })].join('\n');
    writeOrca();
  }

  const place = {
    ...base, state, PATH,
    /** For a connection of the core: the same computer, without `run`. */
    env: { PATH, HOME: home, TMPDIR: tmp, CODESPACES_FOR_ORCA_CLOCK: base.timeout.clock },
    claude: (more) => withAccounts('claude', more),
    codex: (more) => withAccounts('codex', more),
    ownFolder,
    noOrca: () => fs.rmSync(path.join(home, '.orca/cli'), { recursive: true, force: true }),

    /**
     * `status` is an exit code, 'hang', or null for a version whose help does not name it. `help` can be 'hang', or
     * 'half' for one that hangs after its first line. The real one (1.6.2) writes its help to standard error;
     * `helpOn: 1` is for one that writes it to standard output, `helpEnds` its exit code. `files`: name -> content.
     */
    antigravity({ where = 'path', status = null, help, helpOn = 2, helpEnds = 0, files = {} } = {}) {
      const usage = `Usage: agy login [flags]\n  --help    Show this help${status === null ? '' : '\n  --status  Say whether you are signed in, and end'}`;
      const helpBody = help && typeof help === 'object' && 'sh' in help
        ? help.sh
        : help === 'hang' ? HANG : help === 'half' ? `${print(usage.split('\n')[0])} >&${helpOn}; ${HANG}` : `${print(usage)} >&${helpOn}; exit ${helpEnds}`;
      const statusBody = status && typeof status === 'object' && 'sh' in status
        ? status.sh
        : status === null ? refuse('agy') : status === 'hang' ? HANG : `${print(CHATTER)}; exit ${status}`;
      install('antigravity', where, `case "$*" in
"login --help") ${helpBody} ;;
"login --status") ${statusBody} ;;
*) ${refuse('agy')} ;;
esac`);
      const folder = path.join(home, '.gemini/antigravity-cli');
      fs.rmSync(folder, { recursive: true, force: true });
      fs.mkdirSync(folder, { recursive: true });
      for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), content);
    },

    /** It has no question to ask, so it must not be run at all. `config` is the text of its file, `files` are such files elsewhere: path -> content. */
    copilot({ where = 'path', config, files = {} } = {}) {
      install('copilot', where, refuse('copilot'));
      for (const file of copilotFiles.splice(0)) fs.rmSync(file, { force: true });
      for (const [file, content] of Object.entries({ [path.join(home, '.copilot/config.json')]: config, ...files })) {
        if (content === undefined) continue;
        copilotFiles.push(file);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      }
    },

    refused: () => (fs.existsSync(refused) ? fs.readFileSync(refused, 'utf8') : ''),

    /** Runs the script as the plugin does, on the standard input of bash, and gives how it ended. */
    async raw({ env = {}, path: PATHS = PATH } = {}) {
      base.timeout.reset();
      fs.writeFileSync(log, '');
      const { child, ended } = ownSleep.run(() => spawn('/bin/bash', ['-s'], { env: { SIGN_INS_SECONDS: '3600', ...place.env, PATH: PATHS, ...env }, cwd: at(), detached: true }));
      const end = endsWithTheRun(t, child.pid, atEnd); // also when the close never comes
      let [stdout, stderr] = ['', ''];
      child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
      child.stdin.on('error', () => {});
      child.stdin.end(fs.readFileSync(SCRIPT));
      const code = await noted(new Promise((resolve, reject) => child.once('error', reject).once('close', resolve)), 'the end of core/sign-ins.sh');
      ended();
      ownSleep.assertNone('core/sign-ins.sh');
      await until(() => !hanging().some(isAlive), 'no program to be left running');
      end();
      const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => {
        const [name, words, claudeFolder, codexFolder, token] = line.split('\t');
        return { name, words, claudeFolder, codexFolder, token };
      });
      assert.equal(place.refused(), '', 'only questions were asked: no sign-in, no agent, nothing that is not there');
      assertNothingPrivate(stdout + stderr, 'the output');
      assertNothingPrivate(allBytesIn(tmp), 'a temporary file');
      return { code, stdout, stderr, calls, selects: calls.filter(({ words }) => words.startsWith('account select')).map(({ words }) => words) };
    },

    /** The same for a script that must give its answer. */
    async run(options) {
      const before = everyFile(home);
      const ended = await place.raw(options);
      const said = `\nexit code: ${ended.code}\nstandard output: ${ended.stdout.slice(-2000)}\nstandard error: ${ended.stderr.slice(-2000)}`;
      assert.equal(ended.code, 0, `the script ends with exit code 0${said}`);
      let answer;
      try {
        answer = JSON.parse(ended.stdout.replace(/\n$/, '').split('\n').at(-1));
      } catch {
        assert.fail(`the last line of the script is one JSON object${said}`);
      }
      assert.equal(answer?.signIns, 1, `the answer says "signIns": 1${said}`);
      assert.deepEqual(Object.keys(answer.tools ?? {}).sort(), TOOLS.toSorted(), said);
      for (const tool of TOOLS) assert.deepEqual(Object.keys(answer.tools[tool]).sort(), FIELDS, `${tool}${said}`);
      assert.deepEqual(everyFile(home), before, 'nothing in the home folder is changed');
      return { ...ended, tools: answer.tools };
    },
  };
  // A computer with all four and no sign-in.
  for (const tool of TOOLS) place[tool]();
  return place;
}

// ---------------------------------------------------------------- the core

/** One tool in the answer of the script, by a word for its state. */
const STATES = {
  in: (tool) => ({
    signedIn: true, how: tool === 'copilot' ? 'file' : 'asked', reason: null,
    ...(tool === 'claude' || tool === 'codex' ? { account: `id-of-${tool}`, selected: true } : { account: null, selected: null }),
  }),
  out: (tool) => ({ signedIn: false, how: tool === 'copilot' ? 'file' : 'asked', account: null, selected: null, reason: null }),
  unknown: () => ({ signedIn: null, how: null, account: null, selected: null, reason: 'timed-out' }),
  absent: () => ({ program: null, signedIn: false, how: null, account: null, selected: null, reason: null }),
};
/** What a terminal is known by: its handle is another one after a restart of Orca's server. */
export const idOf = ({ ptyId, handle }) => ptyId ?? handle;
export const programOf = (tool) => `/home/codespace/.local/bin/${PROGRAMS[tool]}`;
/** What the script could say. Each tool is a word of STATES, or [word, changes]; not named, it is signed in. */
export function answerWith(states = {}) {
  const tools = Object.fromEntries(TOOLS.map((tool) => {
    const [word, more] = [states[tool] ?? 'in'].flat();
    return [tool, { program: programOf(tool), ...STATES[word](tool), ...more }];
  }));
  return { signIns: 1, tools };
}

/** A Codespace of the plugin that is on, connected, and with its repository added. */
export async function makeSignInsWorld(t, { connected = true } = {}) {
  const { world, all: [one], orca } = await makeNoticePlace(t);
  /** The repository is added on Orca's server there, as the look for new connections notes it. */
  const connect = (more = {}) => world.records.change(one.id, (record) => ({
    ...record, connected: { at: '2026-12-22T16:00:00.000Z', path: one.path, server: one.environment, ...more },
  }));
  if (connected) await connect();

  let count = 0;
  /** A connection that prints a text or an answer, and can be told to say another one. `sh` runs before it, `end` after it. */
  function connection(said, { sh = '', end = '' } = {}) {
    count += 1;
    const at = (part) => path.join(world.root, `connection-${count}-${part}`);
    const says = (what) => {
      fs.writeFileSync(at('new'), typeof what === 'string' ? what : `${JSON.stringify(what)}\n`);
      fs.renameSync(at('new'), at('says'));
    };
    says(said);
    fs.writeFileSync(at('program'), `#!/bin/sh
echo ran >> ${quoted(at('ran'))}
printf '%s\\0' "$@" > ${quoted(at('arguments'))}
cat > ${quoted(at('input'))}
${sh}
cat ${quoted(at('says'))}
${end}
`, { mode: 0o755 });
    return Object.assign([at('program')], {
      says,
      ran: () => fs.existsSync(at('ran')),
      input: () => fs.readFileSync(at('input'), 'utf8'),
      arguments: () => fs.readFileSync(at('arguments'), 'utf8').split('\0').slice(0, -1),
    });
  }

  const usual = connection(answerWith());
  const asked = (command) => world.journal().filter((line) => line.event === 'orca' && line.command === command).map(({ argv }) => argv);
  let restarts = 0;
  const changeTerminals = (change) => world.change((state) => { state.orca.terminals = change(state.orca.terminals ?? []); });
  const call = (method, tool, options) => world.core()[method](one.name, { tool, connection: usual, ...options });
  return {
    world, one, orca, connect, connection, usual,
    /** The states of the tools from now on, for each call that does not bring its own connection. */
    tools: (states) => usual.says(answerWith(states)),
    signIns: (options) => call('signIns', undefined, options),
    open: (tool, options) => call('openSignIn', tool, options),
    tryAgent: (tool, options) => call('tryAgent', tool, options),
    /** The same call from another process. */
    child: async (method, tool, env) => {
      const child = await startChild(t, 'call', { ...world.childOptions, method, args: [one.name, { tool, connection: usual }] }, env);
      child.go();
      return child;
    },
    record: async () => (await world.records.read(one.id)).record ?? null,
    creates: () => asked('terminal create'),
    launches: () => asked('agent launch'),
    lists: () => asked('terminal list'),
    terminals: () => world.change((state) => state.orca.terminals ?? []),
    changeTerminals,
    /** Orca's server there starts anew: the terminals live on, each with a new handle. */
    restartServer() {
      restarts += 1;
      changeTerminals((list) => list.map((one, i) => ({ ...one, handle: `term_restart-${restarts}-${i}` })));
    },
    holdAt: (point) => world.change((state) => { state.holdAt = point; }),
  };
}
