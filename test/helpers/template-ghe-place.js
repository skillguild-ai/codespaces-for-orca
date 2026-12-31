import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { answerIn, HERE, runWith, secretsText } from './git-sign-in-place.js';
import { FLOCK } from './template-place.js';
import { temporaryFolder } from './world.js';

const quote = (word) => "'" + word.replaceAll("'", "'\\''") + "'";

export async function startPlace(t) {
  const root = await temporaryFolder(t);
  const at = (...parts) => path.join(root, ...parts);
  const entry = at('workspaces', 'hello', '.devcontainer', 'orca', 'start.sh');
  for (const folder of ['bin', 'home', 'image', 'tmp']) fs.mkdirSync(at(folder));
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.copyFileSync(new URL('../../template/start.sh', import.meta.url), entry);
  const helper = at('image', 'git-sign-in.sh');
  fs.copyFileSync(new URL('../../template/image/git-sign-in.sh', import.meta.url), helper);
  fs.chmodSync(helper, 0o755);
  fs.writeFileSync(at('bin', 'fixture-flock'), FLOCK, { mode: 0o755 });
  // No background program starts. Report that the keeper owns its lock on the first query.
  fs.writeFileSync(at('bin', 'flock'), '#!/bin/sh\ncase "$2" in */keeper.lock) exit 1 ;; esac\nexec ' +
    quote(at('bin', 'fixture-flock')) + ' "$@"\n', { mode: 0o755 });
  fs.writeFileSync(at('bin', 'setsid'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(at('bin', 'sleep'), '#!/bin/sh\nexit 66\n', { mode: 0o755 });
  fs.writeFileSync(at('empty-system-git-config'), '');
  const secrets = at('env-secrets');
  const requests = at('curl requests');
  const program = (file, body) => fs.writeFileSync(at('bin', file), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // Only record destinations. Consume the authorization config without storing any of it.
  program('curl', [
    'cat >/dev/null',
    'for word; do',
    '  case "$word" in http://*|https://*) printf "%s\\n" "$word" >> ' + quote(requests) + ' ;; esac',
    'done',
    'printf 200',
  ].join('\n'));
  const env = {
    HOME: at('home'), TMPDIR: at('tmp'), XDG_CONFIG_HOME: at('home', '.config'),
    PATH: at('bin') + path.delimiter + process.env.PATH, ORCA_TEMPLATE_IMAGE: at('image'),
    GIT_CONFIG_SYSTEM: at('empty-system-git-config'), GIT_TERMINAL_PROMPT: '0',
    XDG_CACHE_HOME: at('home', '.cache'), ORCA_TEMPLATE_SECRETS: secrets,
    GIT_CEILING_DIRECTORIES: path.dirname(root),
  };
  const site = (host) => 'credential.https://' + host;
  const read = async (key) => {
    const result = await runWith('git', ['config', '-z', '--get-all', key], { cwd: root, env });
    assert.ok(result.code === 0 || result.code === 1, result.err);
    return result.out.split('\0').slice(0, -1);
  };
  return {
    root, at, helper, env, program,
    urls: () => fs.existsSync(requests) ? fs.readFileSync(requests, 'utf8').trimEnd().split('\n') : [],
    secrets: (values) => fs.writeFileSync(secrets, secretsText(values), { mode: 0o600 }),
    fill: async (host, more) => {
      const result = await runWith('git', ['credential', 'fill'], {
        cwd: root, env: { ...env, ...more }, input: `url=https://${host}/${HERE}.git\n\n`,
      });
      return { ...result, answer: answerIn(result.out) };
    },
    settings: (text) => fs.writeFileSync(at('home', '.gitconfig'), text),
    start: async (server, more) => {
      const result = await runWith('/bin/bash', [entry], {
        cwd: root, env: { ...env, ...(server !== undefined && { GITHUB_SERVER_URL: server }), ...more },
      });
      assert.equal(result.code, 0, result.err);
    },
    helpers: (host) => read(site(host) + '.helper'),
    paths: (host) => read(site(host) + '.useHttpPath'),
  };
}
