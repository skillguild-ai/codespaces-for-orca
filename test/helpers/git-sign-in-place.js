// What the tests of the template's sign-in helper for git share: temporary folders, the file with the
// secrets of a Codespace, and a stand-in for curl that answers as GitHub from a table. It reads the
// address from its words and the token from its config on standard input, as the real curl does, and
// writes down what it was asked. Nothing reaches a network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchOwnSleep } from './own-sleep.js';
import { noted } from './waiting.js';
import { temporaryFolder } from './world.js';

const HELPER = fileURLToPath(new URL('../../template/image/git-sign-in.sh', import.meta.url));
const SYSTEM = '/usr/bin:/bin:/usr/sbin:/sbin';

/** Made up. Together with a name, a real one is longer than a line of base64, and has only letters, digits and "_". */
export const OWN = 'made-up-own';
export const MINE = `made_up_mine_${'x'.repeat(100)}`;
/** The repository of the Codespace, and another one. */
export const HERE = 'Octo-Person/Hello';
export const OTHER = 'octo-org/other';
/** What a terminal of the Codespace has in its environment. A program that Orca's server starts has none of it. */
export const TERMINAL = { GITHUB_TOKEN: OWN, GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: HERE };

const base64 = (text) => Buffer.from(text).toString('base64');
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').slice(0, -1) : []);

const CURL = `const fs = require('node:fs'), path = require('node:path');
const said = process.argv[2], words = process.argv.slice(3);
const VALUES = ['output', 'write-out', 'max-time', 'config', 'header', 'request', 'data', 'user-agent', 'user', 'url',
  'connect-timeout', 'proto', 'proto-redir', 'retry', 'retry-delay', 'retry-max-time', 'speed-time', 'speed-limit'];
const SHORT = { o: 'output', w: 'write-out', m: 'max-time', K: 'config', H: 'header', X: 'request', d: 'data', A: 'user-agent', u: 'user', I: 'head', f: 'fail', y: 'speed-time', Y: 'speed-limit' };
const given = {}, urls = [];
const set = (name, value) => (name === 'header' ? (given.header = [...(given.header ?? []), value]) : name === 'url' ? urls.push(value) : (given[name] = value));
for (let i = 0; i < words.length; i += 1) {
  const word = words[i];
  if (word.startsWith('--')) set(word.slice(2), VALUES.includes(word.slice(2)) ? words[(i += 1)] : true);
  else if (word.startsWith('-') && word !== '-') {
    for (let at = 1; at < word.length; at += 1) {
      const name = SHORT[word[at]] ?? word[at];
      if (!VALUES.includes(name)) { set(name, true); continue; }
      set(name, word.slice(at + 1) || words[(i += 1)]);
      break;
    }
  } else urls.push(word);
}
const words64 = [];
if (given.config === '-') {
  for (const line of fs.readFileSync(0, 'utf8').split('\\n')) {
    const [, name, text] = /^\\s*-{0,2}([\\w-]+)\\s*[=:\\s]\\s*(.*?)\\s*$/.exec(line) ?? [];
    if (name && !name.startsWith('#')) set(name, /^".*"$/.test(text) ? text.slice(1, -1).replace(/\\\\(.)/g, '$1') : text === '' ? true : text);
  }
}
let token = null, name = null, scheme = null;
for (const header of given.header ?? []) {
  const [, kind, value] = /^authorization:\\s*(basic|bearer|token)\\s+(\\S+)\\s*$/i.exec(header) ?? [];
  if (!kind) continue;
  words64.push(value);
  scheme = kind.toLowerCase();
  if (scheme === 'basic') [, name, token] = /^([^:]*):([^]*)$/.exec(Buffer.from(value, 'base64').toString()) ?? [];
  else token = value;
}
const url = urls.join(' ');
const [, repo, service] = /^https:\\/\\/github\\.com\\/([^/?#]+\\/[^/?#]+)\\.git\\/info\\/refs\\?service=git-(receive|upload)-pack$/i.exec(url) ?? [];
const what = repo ? (service.toLowerCase() === 'receive' ? 'push ' : 'read ') + repo.toLowerCase() : url === 'https://api.github.com/user' ? 'user' : 'strange ' + url;
const get = !given.request && !given.data && !given.head || given.request === 'GET';
const { table, tokens } = JSON.parse(fs.readFileSync(path.join(said, 'github'), 'utf8'));
// Files that are there only while it asks would be gone at the end.
const open = [process.env.HOME, process.env.TMPDIR].flatMap((folder) => fs.readdirSync(folder, { recursive: true }).map((each) => path.join(folder, each)))
  .filter((file) => { try { const text = fs.readFileSync(file, 'latin1'); return [...tokens, ...words64].some((each) => text.includes(each)); } catch { return false; } });
fs.appendFileSync(path.join(said, 'asked'), JSON.stringify({ what: get ? what : 'not a GET: ' + what, token, name, ends: Number(given['max-time']) > 0, words, words64, open }) + '\\n');
// GitHub's interface takes a token as Bearer, and its addresses for git take it as Basic.
const answer = !get ? 405 : scheme && scheme !== (what === 'user' ? 'bearer' : 'basic') ? 401 : table[what + ' ' + token] ?? table[what] ?? 404;
const down = answer === 'down';
if (!down && given.output !== '/dev/null' && !(given.fail && answer >= 400)) {
  const body = '200 is not in the body of ' + answer + '\\n';
  if (given.output && given.output !== '-') fs.writeFileSync(given.output, body); else fs.writeSync(1, body);
}
if (typeof given['write-out'] === 'string') fs.writeSync(1, given['write-out'].replace(/%\\{(http_code|response_code)\\}/g, down ? '000' : answer).replaceAll('\\\\n', '\\n'));
if (down) { fs.writeSync(2, 'curl: (6) Could not resolve host\\n'); process.exit(6); }
process.exit(given.fail && answer >= 400 ? 22 : 0);
`;

/**
 * Puts the stand-in into this folder of programs. `said` is a folder for what it writes.
 *   gitHub({ 'push octo-org/other made-up-own': 200, user: 500 })   what GitHub answers: a status, or
 *       'down'. The words are the question (push, read or user), the repository in small letters and
 *       the token; without the token it is for every one. Everything else is 404. A token that comes
 *       as Basic to the interface, or as Bearer to an address for git, gets 401.
 *   asked()   all questions so far
 */
export function putCurl(bin, said) {
  const write = (file, text, mode) => fs.writeFileSync(path.join(said, file), text, { mode });
  fs.mkdirSync(said, { recursive: true });
  write('curl.cjs', CURL);
  fs.rmSync(path.join(bin, 'curl'), { force: true });
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/sh\nexec '${process.execPath}' '${said}/curl.cjs' '${said}' "$@"\n`, { mode: 0o755 });
  const gitHub = (table = {}) => write('github', JSON.stringify({ table, tokens: [OWN, MINE, base64(OWN), base64(MINE)] }));
  gitHub();
  return { gitHub, asked: () => lines(path.join(said, 'asked')).map((line) => JSON.parse(line)) };
}

/** Runs a program with this input to its end. Gives { code, out, err }. `run(spawn)` starts it, if given (own-sleep.js). */
export async function runWith(command, args, { input = '', run = (start) => ({ child: start(), ended() {} }), ...options }) {
  const { child, ended } = run(() => spawn(command, args, { ...options, stdio: 'pipe' }));
  const said = { out: '', err: '' };
  child.stdout.setEncoding('utf8').on('data', (text) => (said.out += text));
  child.stderr.setEncoding('utf8').on('data', (text) => (said.err += text));
  child.stdin.on('error', () => {}); // nobody has to read it
  child.stdin.end(input);
  const [code] = await noted(once(child, 'close'), `the end of ${[command, ...args].join(' ')}`);
  ended();
  return { code, ...said };
}

/** The attributes as git writes them: { protocol: 'https', … } gives "protocol=https" and so on. */
export const attributes = (values) => Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join('');
/** What a helper or git answers, or null when it says nothing. */
export const answerIn = (out) => (out === '' ? null : Object.fromEntries(out.trimEnd().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2))));

/** The text of the file with the secrets: { NAME: value } or, for a name that stands twice, [[NAME, value], …]. */
export const secretsText = (values) => (Array.isArray(values) ? values : Object.entries(values)).map(([name, value]) => `${name}=${base64(value)}\n`).join('');

export async function makeSignInPlace(t) {
  const root = await temporaryFolder(t);
  const at = (...names) => path.join(root, ...names);
  for (const folder of ['home', 'tmp', 'bin']) fs.mkdirSync(at(folder));
  const { gitHub, asked } = putCurl(at('bin'), at('said'));
  const file = at('env-secrets');
  const base = { PATH: `${at('bin')}:${SYSTEM}`, HOME: at('home'), TMPDIR: at('tmp'), ORCA_TEMPLATE_SECRETS: file };
  // A sleep of the helper itself is noted, and does not hold it up (own-sleep.js). No stand-in here hangs on purpose.
  const ownSleep = watchOwnSleep(at('bin'), at('pids'), await temporaryFolder(t));

  /** Runs the helper with this word, or these. Gives { code, out, err, answer, questions, tokens }: the last two are what GitHub was asked, and with which token. */
  const helper = async (word, input, env) => {
    assert.ok(fs.existsSync(HELPER), 'template/image/git-sign-in.sh is there');
    const before = asked().length;
    const ended = await runWith('bash', [HELPER, ...[word].flat()], { cwd: root, env: { ...base, ...env }, input, run: ownSleep.run });
    ownSleep.assertNone('template/image/git-sign-in.sh');
    const now = asked().slice(before);
    return { ...ended, answer: answerIn(ended.out), questions: now.map((each) => each.what), tokens: now.map((each) => each.token), asked: now };
  };
  const place = {
    root, at, gitHub, file, helper,
    /** The secrets of the Codespace: values as for `secretsText`, a text as it is, or null for no file. */
    secrets(values) {
      if (values === null) return fs.rmSync(file, { force: true });
      fs.writeFileSync(file, typeof values === 'string' ? values : secretsText(values), { mode: 0o600 });
    },
    /** Asks for a repository, as git does. The exit code must be 0. */
    async get(repository, env, more) {
      const got = await helper('get', attributes({ protocol: 'https', host: 'github.com', ...(repository !== undefined && { path: repository }), ...more }), env);
      assert.equal(got.code, 0, `the exit code; it said: ${got.err}`);
      return got;
    },
    async state(env) {
      const { out, asked: questions } = await helper('state', '', env);
      return { word: out.trim(), questions };
    },
    /** Files that hold one of these texts, in the home folder and the one for temporary files. */
    filesWith: (texts) => ['home', 'tmp'].flatMap((folder) => fs.readdirSync(at(folder), { recursive: true }).map((name) => at(folder, name)))
      .filter((each) => fs.statSync(each, { throwIfNoEntry: false })?.isFile() && texts.some((text) => fs.readFileSync(each, 'latin1').includes(text))),
    /** As GNU's base64, which writes the good part of a text before it ends with an error. That of macOS writes nothing then. */
    saysTheFirstPart: () => fs.writeFileSync(at('bin', 'base64'), `#!/bin/bash
case "$*" in -d | -D | --decode) ;; *) exec /usr/bin/base64 "$@" ;; esac
text=$(cat)
printf %s "\${text%%'!'*}" | /usr/bin/base64 -d || exit
case $text in *'!'*) echo 'base64: invalid input' >&2; exit 1 ;; esac
`, { mode: 0o755 }),
    /** From now on these programs write down their words. Gives a function that reads them. */
    listens(names) {
      for (const name of names) {
        const real = SYSTEM.split(':').map((folder) => path.join(folder, name)).find((each) => fs.existsSync(each));
        if (real) fs.writeFileSync(at('bin', name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${at('said', 'words')}'\nexec ${real} "$@"\n`, { mode: 0o755 });
      }
      return () => lines(at('said', 'words')).join('\n');
    },
  };
  place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE, OTHER_REPOS_TOKEN: MINE });
  return place;
}
