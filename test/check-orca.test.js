// Issue 7, task 7.2: `npm run check:orca` runs Orca's own checks, and one of them starts the worker of the
// plugin for real. Seam: `scripts/check-orca.js` as a program, with a made-up `orca` first in the PATH that does
// in a step what a careless plugin would do. The home folder, the temp folder and all of the PATH are the test's.
// Orca loads `panel.check.ts` first, in the process in which the worker then runs: so does the last part here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockingProbe } from './helpers/blocking.js';
import { runToEnd } from './helpers/waiting.js';
import { temporaryFolder } from './helpers/world.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const STEPS = ['validate', 'check', 'test'];
const quoted = (text) => `'${text}'`;

/** Loads `panel.check.ts` of this folder with a stand-in for `orca/testing`, says what a worker in the same process has, and lets one call `gh`. */
const asOrcaLoadsIt = (folder) => {
  const orca = path.join(folder, 'node_modules', 'orca');
  fs.mkdirSync(orca, { recursive: true });
  fs.writeFileSync(path.join(orca, 'package.json'), '{"name":"orca","type":"module","exports":{"./testing":"./testing.js"}}');
  fs.writeFileSync(path.join(orca, 'testing.js'), 'export const defineCheck = (check) => check;\n');
  fs.writeFileSync(path.join(folder, 'load.mjs'), `
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
const before = { home: process.env.HOME, PATH: process.env.PATH };
const { default: check } = await import('./panel.check.ts');
if (Object.keys(check).length === 0) throw new Error('nothing to check');
spawnSync('gh', ['api', 'user/codespaces']);
const { HOME: home, PATH } = process.env;
console.log('LOADED ' + JSON.stringify({ before, after: { home, PATH }, homedir: homedir(), inHome: readdirSync(home) }));
`);
  return [process.execPath, path.join(folder, 'load.mjs')];
};
const loaded = (output) => JSON.parse(/^LOADED (.*)$/m.exec(output)?.[1] ?? assert.fail(`panel.check.ts was loaded: ${output}`));

/** Runs the script. `during` has shell lines for a step: what the plugin does there. */
async function run(t, given = {}) {
  const root = await temporaryFolder(t);
  const during = typeof given === 'function' ? given(root) : given;
  const at = (name) => path.join(root, name);
  for (const name of ['bin', 'home', 'temp']) fs.mkdirSync(at(name));
  fs.writeFileSync(at('home/mine'), 'of the caller');
  const program = (name, text) => fs.writeFileSync(at(`bin/${name}`), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  // The caller's own ones. Nothing in a step may reach them.
  for (const name of ['gh', 'ssh']) program(name, `echo "${name} $*" >> ${quoted(at('reached'))}`);
  program('orca', `
if [ "$1" != plugin ]; then echo "orca $*" >> ${quoted(at('reached'))}; exit 0; fi
echo "$2 $3" >> ${quoted(at('steps'))}
ls -A "$3" > ${quoted(at('files'))}."$2"
case "$2" in
${STEPS.map((step) => `${step}) ${during[step] ?? ':'} ;;`).join('\n')}
*) echo "an unknown step" >&2; exit 9 ;;
esac`);
  // The script runs each step with spawnSync, and blocks while it lasts: the probe tells, from outside it, which
  // step began and which one ended, and refuses any other call that would block it (helpers/blocking.js).
  const probe = blockingProbe(at('probe'), { named: [at('bin/orca')] });
  const { status, stdout, stderr } = await runToEnd(process.execPath, [path.join(repository, 'scripts', 'check-orca.js')], {
    cwd: repository, env: { HOME: at('home'), TMPDIR: at('temp'), PATH: `${at('bin')}:/usr/bin:/bin`, ...probe.env },
  });
  probe.assertNone('scripts/check-orca.js');
  const calls = probe.events().map(({ event, what }) => `${event} ${what}`);
  const began = calls.filter((call) => call.startsWith('start ')).map((call) => call.slice('start '.length));
  assert.deepEqual(calls, began.flatMap((what) => [`start ${what}`, `end ${what}`]), 'each step that began ended before the next one began');
  assert.ok(began.every((what) => what.startsWith(`spawnSync ${at('bin/orca')} plugin `)), `only the steps of orca were run and waited for: ${began.join('; ')}`);
  const lines = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8').split('\n').filter(Boolean) : []);
  // Whatever happened in the steps, these hold.
  assert.deepEqual(fs.readdirSync(at('home'), { recursive: true }), ['mine'], 'the home folder of the caller is as it was');
  assert.equal(fs.readFileSync(at('home/mine'), 'utf8'), 'of the caller');
  assert.deepEqual(lines('reached'), [], 'no program of the caller was reached from a step');
  assert.deepEqual(fs.readdirSync(at('temp')), [], 'nothing stays in the temp folder');
  return { root, status, output: `${stdout}${stderr}`, steps: lines('steps').map((line) => line.split(' ')), files: (step) => lines(`files.${step}`) };
}

test('all is well: the three steps get a copy without the unit tests, and the script ends with 0', async (t) => {
  const { status, output, steps, files } = await run(t);
  assert.equal(status, 0, output);
  assert.deepEqual(steps.map(([step]) => step), STEPS);
  for (const [step, folder] of steps) {
    assert.ok(path.relative(repository, folder).startsWith('..'), `${step} works on a copy, not on ${folder}`);
    const there = files(step);
    for (const name of ['test-orca', 'core', 'orca-plugin.json', 'worker.mjs']) assert.ok(there.includes(name), `${step}: ${name} is there`);
    for (const name of ['test', '.git', 'node_modules']) assert.ok(!there.includes(name), `${step}: ${name} is not there`);
  }
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8'));
  assert.equal(scripts['check:orca'], 'node scripts/check-orca.js');
});

test('a plugin that writes into the home folder does not reach that of the caller', async (t) => {
  const writes = 'mkdir -p "$HOME/.codespaces-for-orca" && echo made > "$HOME/.codespaces-for-orca/tools.sh" && echo made > "$HOME/mine" || exit 7';
  const { status, output } = await run(t, { check: writes, test: writes });
  assert.equal(status, 0, output);
});

test('a plugin that calls gh, ssh or orca by name fails the check, also when it does not mind, and the call is named', async (t) => {
  for (const [step, call] of [['check', 'gh api user/codespaces'], ['check', 'ssh cs-one true'], ['test', 'orca bot list']]) {
    const { status, output } = await run(t, { [step]: `${call} >/dev/null 2>&1 || true` });
    assert.notEqual(status, 0, call);
    assert.ok(output.includes(call), `"${call}" in: ${output}`);
  }
});

test('a step that fails, or is killed, fails the script', async (t) => {
  for (const during of [...STEPS.map((step) => ({ [step]: 'echo "made up: not good"; exit 3' })), { check: 'kill -9 $$' }]) {
    const { status, output } = await run(t, during);
    assert.ok(status > 0, `${JSON.stringify(during)}: ${status}, ${output}`);
    if (!during.check?.startsWith('kill')) assert.match(output, /made up: not good/, 'what the step said can be read');
  }
});

test('the temp folder of the steps is one of the script, and what a step leaves there goes with it', async (t) => {
  // `run` looks after each script that nothing stays in the temp folder of the caller.
  const { root, status, output } = await run(t, Object.fromEntries(STEPS.map((step) => [step, `echo "TEMP $TMPDIR HOME $HOME"; echo left > "$TMPDIR/left-by-${step}" || exit 7`])));
  assert.equal(status, 0, output);
  const folders = [...output.matchAll(/^TEMP (.*) HOME (.*)$/gm)].map(([, ...both]) => both);
  assert.equal(folders.length, 3, output);
  for (const [temp, home] of folders) {
    assert.ok(temp.startsWith(`${path.join(root, 'temp')}/`), temp);
    assert.ok(!path.relative(temp, home) || path.relative(temp, home).startsWith('..'), 'the home folder is not in it');
  }
});

test('panel.check.ts, loaded by the script before the worker, hides no call of the worker: it reaches the stand-ins and fails the check', async (t) => {
  // The step gets a copy of the plugin, so the stand-in for `orca/testing` can lie in it.
  const { status, output } = await run(t, (root) => {
    const files = path.join(root, 'to load');
    const [node] = asOrcaLoadsIt(files);
    return { check: `cp -R ${quoted(`${files}/`)}. "$3" && ${quoted(node)} "$3/load.mjs" || exit 7` };
  });
  const { before, after, homedir } = loaded(output);
  assert.deepEqual(after, before, 'HOME and PATH are those of the script');
  assert.equal(homedir, before.home);
  assert.notEqual(status, 0, output);
  assert.match(output.replace(/^LOADED .*$/m, ''), /gh api user\/codespaces/, 'the call is named');
});

test('panel.check.ts, loaded by hand without the script: the worker gets an empty home folder and no program, and the folder goes', async (t) => {
  const root = await temporaryFolder(t);
  const at = (name) => path.join(root, name);
  for (const name of ['bin', 'home', 'temp', 'plugin']) fs.mkdirSync(at(name));
  fs.writeFileSync(at('home/mine'), 'of the caller');
  fs.writeFileSync(at('bin/gh'), `#!/bin/sh\necho "gh $*" >> ${quoted(at('reached'))}\n`, { mode: 0o755 });
  fs.copyFileSync(path.join(repository, 'panel.check.ts'), at('plugin/panel.check.ts'));
  const [node, script] = asOrcaLoadsIt(at('plugin'));
  const { status, stdout, stderr } = await runToEnd(node, [script], {
    cwd: at('plugin'), env: { HOME: at('home'), TMPDIR: at('temp'), PATH: `${at('bin')}:/usr/bin:/bin` },
  });
  assert.equal(status, 0, stderr);
  const { after, homedir, inHome } = loaded(stdout);
  assert.ok(after.home.startsWith(`${at('temp')}/`), after.home);
  assert.deepEqual([after.PATH, homedir, inHome], [after.home, after.home, []]);
  assert.ok(!fs.existsSync(at('reached')), 'gh of the caller was not reached');
  assert.deepEqual([fs.readdirSync(at('home')), fs.readdirSync(at('temp'))], [['mine'], []]);
});
