// `npm test` runs the line `scripts.test` of package.json in a shell, with what follows `npm test --` put after
// it. That line must select the same files as the old command, `node --test "test/**/*.test.js"`, also when an
// option is forwarded: the test files, and never a helper beside them. Both run here in a small project, as
// npm runs them, with `/bin/sh -c`, and the project's test/run.js is that of this repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { temporaryFolder } from './helpers/world.js';
import { REPO, fixture, start } from './fixtures/run/runs.js';

const LINE = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).scripts.test;
const OLD = 'node --test "test/**/*.test.js"';
const NAMES = ['one', 'two', 'helper'];
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

/** A project with two test files and a helper that is no test: run as one, it marks and fails. */
async function project(t) {
  const folder = await temporaryFolder(t);
  const marking = (name, body) =>
    [
      "import fs from 'node:fs';",
      "import path from 'node:path';",
      "import { test } from 'node:test';",
      `const mark = () => fs.writeFileSync(path.join(process.env.FIXTURE_MARKS, '${name}.json'), '{}');`,
      body,
    ].join('\n');
  fs.mkdirSync(path.join(folder, 'test', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'package.json'), '{ "type": "module" }\n');
  fs.copyFileSync(path.join(REPO, 'test', 'run.js'), path.join(folder, 'test', 'run.js'));
  fs.writeFileSync(path.join(folder, 'test', 'one.test.js'), marking('one', "test('one ran', mark);"));
  fs.writeFileSync(path.join(folder, 'test', 'deeper', 'two.test.js'), marking('two', "test('two ran', mark);"));
  fs.writeFileSync(path.join(folder, 'test', 'helper.js'), marking('helper', "mark();\nthrow new Error('helper.js is no test file');"));
  return folder;
}

/** Runs `line` with `forwarded` after it, as npm does, in a fresh project. Gives the exit, the output and which files ran. */
async function runLine(t, line, forwarded) {
  const folder = await project(t);
  const PATH = `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`; // the same node
  const run = await start(t, { shell: [line, ...forwarded.map(quoted)].join(' '), cwd: folder, env: { PATH } });
  const ended = await run.end();
  return { ...ended, ran: NAMES.filter((name) => run.markOf(name) !== null) };
}

const shown = (ended) => `exit ${JSON.stringify({ code: ended.code, signal: ended.signal })}, ran ${JSON.stringify(ended.ran)}\nstdout:\n${ended.stdout}\nstderr:\n${ended.stderr}`;

for (const [what, forwarded] of [
  ['with no option', []],
  ['with a forwarded reporter option', [`--test-reporter=${fixture('reporter-stdout.js')}`]],
]) {
  test(`npm test ${what} runs the same files as the old command: the test files, and not a helper`, async (t) => {
    const old = await runLine(t, OLD, forwarded);
    assert.deepEqual({ code: old.code, ran: old.ran }, { code: 0, ran: ['one', 'two'] }, `the old command\n${shown(old)}`);
    const now = await runLine(t, LINE, forwarded);

    assert.deepEqual({ code: now.code, signal: now.signal, ran: now.ran }, { code: 0, signal: null, ran: old.ran }, `the line of package.json, ${LINE}\n${shown(now)}`);
    // node takes no option after a file pattern (node 26.11.1): the old command did not use the forwarded
    // reporter either. What counts is that the option has the same effect as with the old command.
    const reported = (ended) => ended.stdout.includes('stdout test:pass: one ran');
    assert.equal(reported(now), reported(old), `the forwarded option does what it did with the old command\n${shown(old)}\n${shown(now)}`);
  });
}
