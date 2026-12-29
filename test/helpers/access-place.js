// What the tests of core/access.sh share: a temporary Codespace whose git finds "GitHub" elsewhere.
// `https://github.com/` is replaced by git's own `insteadOf`: with a folder of real bare repositories,
// where git works as always, or with a small server on this computer that refuses as GitHub does. git is
// the real one. In front of it stands a program that notes each command, and that can do something else
// in the place of `ls-remote` or `push`. The helper `git-sign-in.sh` is a stand-in with a fixed word.
// Nothing asks a network, and git reads no settings but those of the test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { everyFile, makePlace } from './check-place.js';
import { watchOwnSleep } from './own-sleep.js';
import { endsWithTheRun, noted } from './waiting.js';
import { atEnd, isAlive, temporaryFolder, until } from './world.js';

export const SCRIPT = fileURLToPath(new URL('../../core/access.sh', import.meta.url));
export const REPOSITORY = 'octo-person/other';
/** Longer than any run needs that does not hang. */
const LONG = 3600;

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

/** The names and contents of all files below a folder, git's objects too. */
const contentOf = (folder) => Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name)).sort()
  .map((file) => [path.relative(folder, file), createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));

export async function makeAccessPlace(t) {
  const place = await makePlace(t);
  const { at, home, tmp, program, hanging } = place;
  const [tools, instead, commands, repos, pushed, system] = [at('tools'), at('instead'), at('git commands'), at('git repositories'), at('git pushes'), at('settings of the system')];
  for (const folder of [tools, instead, at('helpers')]) fs.mkdirSync(folder);
  atEnd(t, () => hanging().filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
  // A sleep of the script itself is noted, and does not hold it up (own-sleep.js).
  const ownSleep = watchOwnSleep(tools, at('pids'), await temporaryFolder(t));

  const real = [...process.env.PATH.split(':'), '/usr/bin'].map((folder) => path.join(folder, 'git')).find((file) => fs.existsSync(file));
  // Like the real git it can read its input to the end: a script that comes on standard input and does
  // not close it for git is then cut off.
  fs.writeFileSync(path.join(tools, 'git'), `#!/bin/bash
before=() command= value=
for word; do
  if [ -n "$value" ]; then before+=("$word"); value=; continue; fi
  case "$word" in
    -C|-c|--git-dir|--work-tree|--namespace|--config-env) before+=("$word"); value=next ;;
    -*) before+=("$word") ;;
    *) command=$word; break ;;
  esac
done
printf '%s\\t%s\\n' "$command" "\${GIT_TERMINAL_PROMPT-unset}" >> ${quoted(commands)}
case "$command" in ls-remote|push)
  cat > /dev/null
  if [ "$command" = push ]; then
    ${quoted(real)} "\${before[@]}" rev-parse --absolute-git-dir >> ${quoted(repos)} 2>/dev/null
    { printf '%s\\t' "$@"; echo; } >> ${quoted(pushed)}
  fi
  if [ -e ${quoted(instead)}/"$command" ]; then . ${quoted(instead)}/"$command"; fi
  exec ${quoted(real)} "$@" < /dev/null ;;
esac
exec ${quoted(real)} "$@"
`, { mode: 0o755 });

  let [forReading, forPushing] = [`${place.github}/`, null];
  function writeSystem() {
    fs.writeFileSync(system, [
      // The empty one takes away the helper that Apple's git brings, which asks the real keychain.
      '[credential]', '\thelper =',
      `[url "${forReading}"]`, '\tinsteadOf = https://github.com/',
      ...(forPushing ? [`[url "${forPushing}"]`, '\tpushInsteadOf = https://github.com/'] : []),
      // As in check-place.js: no detached clean-up of git after a push into "GitHub" outlives the step. Here,
      // not in the person's ~/.gitconfig, which the tests write as the person has it.
      '[maintenance]', '\tauto = false',
      '[gc]', '\tauto = 0',
      '[receive]', '\tautoGc = false',
      '',
    ].join('\n'));
  }
  writeSystem();

  Object.assign(place, {
    /** For a connection of the core: the same computer. */
    env: {
      PATH: `${tools}:${place.timeout.dir}:/usr/bin:/bin`,
      HOME: home,
      TMPDIR: tmp,
      GIT_CONFIG_SYSTEM: system,
      CODESPACES_FOR_ORCA_CLOCK: place.timeout.clock,
    },

    /** Where github.com is from now on: for all, or with a second address for reading alone. */
    gitHubIs(pushing, reading = pushing) {
      const p = String(pushing);
      const r = String(reading);
      [forReading, forPushing] = [r, p === r ? null : p];
      writeSystem();
    },
    folder: `${place.github}/`,

    /** The repository on "GitHub", with two branches and a tag, and with `branches` more, or empty. */
    async repository({ empty = false, branches = [] } = {}) {
      const bare = path.join(place.github, `${REPOSITORY}.git`);
      fs.rmSync(bare, { recursive: true, force: true });
      fs.mkdirSync(bare, { recursive: true });
      await place.git(bare, 'init', '-q', '--bare');
      if (empty) return bare;
      const other = at('another computer');
      fs.rmSync(other, { recursive: true, force: true });
      fs.mkdirSync(other);
      await place.git(other, 'init', '-q');
      await place.commit(other, 'first.txt');
      for (const name of ['topic', ...branches]) await place.git(other, 'branch', name);
      await place.git(other, 'tag', 'v1');
      await place.git(other, 'push', '-q', bare, 'main', 'topic', 'v1', ...branches);
      return bare;
    },

    /** git's settings of the person. `helpers` are those for https://github.com, in their order; `more` are lines. */
    settings: ({ helpers = [], more = [] } = {}) => fs.writeFileSync(path.join(home, '.gitconfig'), [
      '[credential "https://github.com"]', ...helpers.map((helper) => `\thelper = "${helper}"`), ...more, '',
    ].join('\n')),

    /** Our helper as a stand-in: `body` is what it does when it is asked. Gives its path. */
    helper(body, name = 'git-sign-in.sh') {
      fs.writeFileSync(at('helper asked'), '');
      return program(at('helpers', name), `cat > /dev/null\necho "$*" >> ${quoted(at('helper asked'))}\n${body}`);
    },
    helperAsked: () => linesOf(at('helper asked')),

    /** From now on `git <command>` does this instead, for ls-remote or push; null: the real one again. */
    doesInstead(command, body) {
      if (body === null) fs.rmSync(path.join(instead, command), { force: true });
      else fs.writeFileSync(path.join(instead, command), `${body}\n`);
    },

    /**
     * Runs the script as the plugin does: on the standard input of bash, behind its two variables. Gives
     * how it ended. It is waited for with no deadline (waiting.js): what hangs does so for 600 seconds.
     */
    async raw({ seconds = LONG, env = {} } = {}) {
      assert.ok(fs.existsSync(SCRIPT), 'the script core/access.sh is missing');
      place.timeout.reset();
      for (const file of [commands, repos, pushed]) fs.rmSync(file, { force: true });
      const [homeBefore, thereBefore] = [everyFile(home), contentOf(place.github)];
      const { child, ended } = ownSleep.run(() => spawn('/bin/bash', ['-s'], { env: { ...place.env, ...env }, cwd: at(), detached: true }));
      const end = endsWithTheRun(t, child.pid, atEnd); // also when the close never comes
      let [stdout, stderr] = ['', ''];
      child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
      child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
      child.stdin.on('error', () => {});
      child.stdin.end(`ACCESS_SECONDS=${seconds}\nACCESS_REPOSITORY=${quoted(REPOSITORY)}\n${fs.readFileSync(SCRIPT, 'utf8')}`);
      const code = await noted(new Promise((resolve, reject) => child.once('error', reject).once('close', resolve)), 'the end of core/access.sh');
      ended();
      ownSleep.assertNone('core/access.sh');
      await until(() => !hanging().some(isAlive), 'no program to be left running');
      end();

      const asked = linesOf(commands).map((line) => line.split('\t'));
      const used = linesOf(repos);
      assert.deepEqual(everyFile(home), homeBefore, 'nothing in the home folder is changed');
      assert.deepEqual(contentOf(place.github), thereBefore, 'no branch and no object on GitHub is changed');
      assert.deepEqual(asked.filter(([command]) => ['clone', 'fetch', 'pull', ''].includes(command)), [], 'no clone and no fetch');
      // xcrun_db is a note of the program in front of Apple's git.
      assert.deepEqual(fs.readdirSync(tmp).filter((name) => !name.startsWith('xcrun_db')), [], 'no temporary file is left');
      // On macOS a temporary folder can lie elsewhere, so the repository of the push is looked for by its name.
      for (const folder of used) assert.ok(!fs.existsSync(folder), `the repository for the push is gone: ${folder}`);
      return { code, stdout, stderr, asked, used, pushes: linesOf(pushed).map((line) => line.split('\t').slice(0, -1)) };
    },

    /** The same for a script that must give its answer: { read, push, reason, said } and what git was asked, with the words of each push. */
    async run(options) {
      const { code, stdout, stderr, asked, used, pushes } = await place.raw(options);
      const told = `\nexit code: ${code}\nstandard output: ${stdout.slice(-2000)}\nstandard error: ${stderr.slice(-2000)}`;
      assert.equal(code, 0, `the script ends with exit code 0${told}`);
      let answer;
      try {
        answer = JSON.parse(stdout.replace(/\n$/, '').split('\n').at(-1));
      } catch {
        assert.fail(`the last line of the script is one JSON object${told}`);
      }
      assert.deepEqual(Object.keys(answer ?? {}).sort(), ['access', 'push', 'read', 'reason', 'said'], told);
      assert.equal(answer.access, 1, told);
      const { read, push, reason, said } = answer;
      return { read, push, reason, said, asked, used, pushes };
    },
  });
  return place;
}

/**
 * A small server that answers every question of git for reading and for pushing in the same way:
 * { status, body, hangs }. What it says as plain text, git shows in lines with "remote: ". Gives its address.
 */
export async function serverThat(t, { status = 200, body = '', headers = {}, hangs = false }) {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push({ method: request.method, url: request.url });
    if (hangs) return;
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers });
    response.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  atEnd(t, () => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  return Object.assign(new String(url), {
    url,
    requests: () => [...seen],
    async waitForRequest(count = 1, { while: caller } = {}) {
      let settled = false;
      if (caller) {
        Promise.resolve(caller).then(() => { settled = true; }, () => { settled = true; });
      }
      await until(() => {
        if (seen.length >= count) return true;
        assert.ok(!settled, `the script ended before the server received ${count} request(s) (got ${seen.length})`);
        return false;
      }, `the server at ${url} to receive ${count} request(s)`);
      return [...seen];
    },
  });
}
/** Nothing listens here. */
export const NOBODY = 'http://127.0.0.1:1/';
