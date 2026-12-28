// test/run.js, the command that `npm test` runs. It runs `node --test` with the same arguments, passes its
// output and its exit code on, and when the run is stopped, it tells what the test processes still waited
// for. Each run here is a process group of its own, stopped as the limit around a run stops it, with
// `kill(-pid)`. A stop is sent when the fixtures have marked that they wait, never after a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { noted } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const RUN = fileURLToPath(new URL('./run.js', import.meta.url));
const fixture = (name) => fileURLToPath(new URL(`./fixtures/run/${name}`, import.meta.url));
const NOTES = 'CODESPACES_FOR_ORCA_NOTES';
// Set for the run of an empty project below. Should that run reach this file all the same, it must not
// start these runs again inside it.
const INNER = 'CODESPACES_FOR_ORCA_RUN_TEST_INNER';

const hangLine = (signal) => `The run was stopped (${signal}) while a test still waited. That is a hang, not a failed check.`;
const codeOf = (signal) => 128 + os.constants.signals[signal];
const REPORTERS = [
  `--test-reporter=${fixture('reporter-stdout.js')}`,
  '--test-reporter-destination=stdout',
  `--test-reporter=${fixture('reporter-stderr.js')}`,
  '--test-reporter-destination=stderr',
];

function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // EPERM: only a zombie is left (macOS)
  }
}

/**
 * Starts `node test/run.js <args>` (or, with `direct`, `node --test <args>`) in a process group of its own,
 * with a temporary folder of its own as TMPDIR, and its output in pipes or in files.
 */
async function start(t, { args = [], direct = false, output = 'pipe', cwd = REPO, env = {} } = {}) {
  const tmp = await temporaryFolder(t);
  const marks = await temporaryFolder(t);
  const files = output === 'file' ? { out: path.join(marks, 'stdout.txt'), err: path.join(marks, 'stderr.txt') } : null;
  const fds = files ? [fs.openSync(files.out, 'w'), fs.openSync(files.err, 'w')] : null;
  const environment = { ...process.env, TMPDIR: tmp, FIXTURE_MARKS: marks, ...env };
  delete environment.NODE_TEST_CONTEXT; // else the inner runner takes itself for a test file of ours
  delete environment[NOTES]; // the folder of the run around this one
  const command = direct ? ['--test', ...args] : [RUN, ...args];
  const run = spawn(process.execPath, command, { cwd, env: environment, detached: true, stdio: ['ignore', ...(fds ?? ['pipe', 'pipe'])] });
  if (fds) for (const fd of fds) fs.closeSync(fd);
  atEnd(t, () => killGroup(run.pid));
  const chunks = { out: [], err: [] };
  if (!fds) {
    run.stdout.on('data', (chunk) => chunks.out.push(chunk));
    run.stderr.on('data', (chunk) => chunks.err.push(chunk));
  }
  let exit = null;
  const exited = new Promise((resolve) => run.once('exit', (code, signal) => resolve((exit = { code, signal }))));
  const closed = fds ? exited : once(run, 'close');
  const what = `${direct ? 'node --test' : 'node test/run.js'} ${args.map((arg) => path.basename(arg)).join(' ')}`;

  /** Waits for the end, then kills what is left of the group, and gives the exit and the whole output. */
  async function end() {
    await noted(exited, `the end of ${what}`);
    killGroup(run.pid);
    await noted(closed, `the output of ${what} to close`);
    const stdout = files ? fs.readFileSync(files.out, 'utf8') : Buffer.concat(chunks.out).toString('utf8');
    const stderr = files ? fs.readFileSync(files.err, 'utf8') : Buffer.concat(chunks.err).toString('utf8');
    return { ...exit, stdout, stderr };
  }

  /** Waits until the fixtures have marked that they wait; fails when the run ends first. Gives the marks. */
  async function marked(...names) {
    const markFiles = names.map((name) => path.join(marks, `${name}.json`));
    const all = () => markFiles.every((file) => fs.existsSync(file));
    await until(() => all() || exit !== null, `the marks of ${names.join(', ')} in ${what}, or its end`);
    if (!all()) {
      const ended = await end();
      assert.fail(`${what} ended (${JSON.stringify({ code: ended.code, signal: ended.signal })}) before ${names.join(', ')} marked that it waits\nstdout:\n${ended.stdout}\nstderr:\n${ended.stderr}`);
    }
    return Object.fromEntries(names.map((name, i) => [name, JSON.parse(fs.readFileSync(markFiles[i], 'utf8'))]));
  }

  const markOf = (name) => {
    const file = path.join(marks, `${name}.json`);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  };

  return { run, tmp, end, marked, markOf, stop: (signal) => process.kill(-run.pid, signal) };
}

const shown = (ended) => `exit ${JSON.stringify({ code: ended.code, signal: ended.signal })}\nstdout:\n${ended.stdout}\nstderr:\n${ended.stderr}`;

function assertExit(ended, code) {
  assert.deepEqual({ code: ended.code, signal: ended.signal }, { code, signal: null }, shown(ended));
}

/** The test process had the notes folder in its environment, inside the run's temp folder, and it was there. */
function assertNotesFolder(mark, tmp) {
  assert.ok(mark, 'the fixture marked what it saw');
  assert.equal(typeof mark.notes, 'string', `the test process got ${NOTES}`);
  assert.ok(mark.notes.startsWith(tmp + path.sep), `the notes folder ${mark.notes} is in the temp folder of the run, ${tmp}`);
  assert.equal(mark.notesExist, true, 'the notes folder was there while the test ran');
}

function assertNothingLeft(tmp, ended) {
  assert.deepEqual(fs.readdirSync(tmp), [], `test/run.js removed its notes folder and left nothing in the temp folder\n${shown(ended)}`);
}

/** The error output ends with the hang line, and after it one line for each wait that was still open. */
function assertHangTold(ended, signal, waits) {
  const lines = ended.stderr.split('\n').filter((line) => line !== '');
  const at = lines.lastIndexOf(hangLine(signal));
  assert.notEqual(at, -1, `the hang line for ${signal} is on stderr\n${shown(ended)}`);
  assert.deepEqual(
    lines.slice(at + 1).sort(),
    waits.map((wait) => `still waiting for: ${wait}`).sort(),
    `after the hang line, one line for each open wait and nothing else\n${shown(ended)}`,
  );
}

function assertNoHangTold(ended) {
  assert.ok(!ended.stderr.includes('while a test still waited'), `no hang line\n${shown(ended)}`);
  assert.ok(!ended.stdout.includes('while a test still waited'), `no hang line on stdout either\n${shown(ended)}`);
  assert.doesNotMatch(ended.stderr, /still waiting for:/, `no "still waiting for" line\n${shown(ended)}`);
}

if (process.env[INNER]) {
  test('run.test.js is not run by a run of an empty project', () => {
    assert.fail('test/run.js with no arguments ran the test files of the repository, not those of the folder it was run in');
  });
} else {
  for (const output of ['pipe', 'file']) {
    test(`a passing run exits with 0, and gives the output of node --test unchanged, with stdout and stderr as a ${output}`, async (t) => {
      const args = [...REPORTERS, fixture('passes.js')];
      const direct = await (await start(t, { args, direct: true, output })).end();
      assertExit(direct, 0);
      const wrapped = await start(t, { args, output });
      const ended = await wrapped.end();

      assertExit(ended, 0);
      assert.ok(ended.stdout.includes('stdout test:pass: the passing fixture ran: größe ✓ 中文'), `the runner's own stdout came through\n${shown(ended)}`);
      assert.ok(ended.stderr.includes('stderr test:pass: the passing fixture ran: größe ✓ 中文'), `the runner's own stderr came through\n${shown(ended)}`);
      assert.equal(ended.stdout, direct.stdout, 'stdout is that of node --test, byte for byte');
      assert.equal(ended.stderr, direct.stderr, 'stderr is that of node --test, byte for byte');
      assertNotesFolder(wrapped.markOf('passes'), wrapped.tmp);
      assertNothingLeft(wrapped.tmp, ended);
    });
  }

  test('a failing run exits with the non-zero code of node --test, never with 0', async (t) => {
    const args = [...REPORTERS, fixture('fails.js')];
    const direct = await (await start(t, { args, direct: true })).end();
    assert.notEqual(direct.code, 0, `node --test fails the fixture\n${shown(direct)}`);
    const wrapped = await start(t, { args });
    const ended = await wrapped.end();

    assertExit(ended, direct.code);
    assert.ok(ended.stdout.includes('stdout test:fail: the failing fixture ran'), `the failure was reported\n${shown(ended)}`);
    assert.equal(ended.stdout, direct.stdout, 'stdout is that of node --test');
    assertNotesFolder(wrapped.markOf('fails'), wrapped.tmp);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('an option that node refuses gives the exit code of node, never 0', async (t) => {
    const args = ['--an-option-that-node-does-not-know', fixture('passes.js')];
    const direct = await (await start(t, { args, direct: true })).end();
    assert.notEqual(direct.code, 0, `node refuses the option\n${shown(direct)}`);
    assert.notEqual(direct.code, null, `node ends with a code\n${shown(direct)}`);
    const wrapped = await start(t, { args });
    const ended = await wrapped.end();

    assertExit(ended, direct.code);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('with no arguments it runs node --test on test/**/*.test.js of the folder it is run in', async (t) => {
    const project = await temporaryFolder(t);
    const markingTest = (name) =>
      [
        "import fs from 'node:fs';",
        "import path from 'node:path';",
        "import { test } from 'node:test';",
        `test('${name} ran', () => fs.writeFileSync(path.join(process.env.FIXTURE_MARKS, '${name}.json'), '{}'));`,
      ].join('\n');
    fs.mkdirSync(path.join(project, 'test', 'deeper'), { recursive: true });
    fs.writeFileSync(path.join(project, 'package.json'), '{ "type": "module" }\n');
    fs.writeFileSync(path.join(project, 'test', 'one.test.js'), markingTest('one'));
    fs.writeFileSync(path.join(project, 'test', 'deeper', 'two.test.js'), markingTest('two'));
    // Not a name that the pattern takes: as a test it would mark too.
    fs.writeFileSync(path.join(project, 'test', 'three.js'), markingTest('three'));
    const wrapped = await start(t, { cwd: project, env: { [INNER]: '1' } });
    const ended = await wrapped.end();

    assertExit(ended, 0);
    assert.ok(wrapped.markOf('one'), `test/one.test.js ran\n${shown(ended)}`);
    assert.ok(wrapped.markOf('two'), `test/deeper/two.test.js ran\n${shown(ended)}`);
    assert.equal(wrapped.markOf('three'), null, 'test/three.js, which the pattern does not take, did not run');
    assertNothingLeft(wrapped.tmp, ended);
  });

  for (const output of ['pipe', 'file']) {
    test(`a run stopped by SIGTERM while a test waits exits with 143 and tells what it waits for, with stdout and stderr as a ${output}`, async (t) => {
      const wrapped = await start(t, { args: [fixture('waits.js')], output });
      const { waits } = await wrapped.marked('waits');
      assertNotesFolder(waits, wrapped.tmp);
      wrapped.stop('SIGTERM');
      const ended = await wrapped.end();

      assertExit(ended, codeOf('SIGTERM'));
      assertHangTold(ended, 'SIGTERM', ['the open wait of waits.js']);
      assertNothingLeft(wrapped.tmp, ended);
    });
  }

  test('a run stopped by SIGINT while a test waits exits with 130 and tells what it waits for', async (t) => {
    const wrapped = await start(t, { args: [fixture('waits.js')] });
    await wrapped.marked('waits');
    wrapped.stop('SIGINT');
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGINT'));
    assertHangTold(ended, 'SIGINT', ['the open wait of waits.js']);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('the wait is told also when the test process blocks in a synchronous call after it began the wait', async (t) => {
    const wrapped = await start(t, { args: [fixture('blocks.js')] });
    const { blocks } = await wrapped.marked('blocks');
    assertNotesFolder(blocks, wrapped.tmp);
    wrapped.stop('SIGTERM');
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGTERM'));
    assertHangTold(ended, 'SIGTERM', ['blocks.js blocked in a synchronous call']);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('the wait is told also when the test process waits for a child process that is blocked', async (t) => {
    const wrapped = await start(t, { args: [fixture('waits-for-child.js')] });
    await wrapped.marked('waits-for-child');
    wrapped.stop('SIGTERM');
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGTERM'));
    assertHangTold(ended, 'SIGTERM', ['the end of the blocked child of waits-for-child.js']);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('the open waits of every test process are told, each once', async (t) => {
    const wrapped = await start(t, { args: [fixture('waits.js'), fixture('blocks.js')] });
    await wrapped.marked('waits', 'blocks');
    wrapped.stop('SIGTERM');
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGTERM'));
    assertHangTold(ended, 'SIGTERM', ['the open wait of waits.js', 'blocks.js blocked in a synchronous call']);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('a run stopped while no wait is open tells no hang, and still exits with 143', async (t) => {
    const wrapped = await start(t, { args: [fixture('idle.js')] });
    const { idle } = await wrapped.marked('idle');
    assertNotesFolder(idle, wrapped.tmp);
    wrapped.stop('SIGTERM');
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGTERM'));
    assertNoHangTold(ended);
    assertNothingLeft(wrapped.tmp, ended);
  });

  test('when a signal ends node --test, test/run.js exits with 128 and the number of that signal', async (t) => {
    const wrapped = await start(t, { args: [fixture('waits.js')] });
    const { waits } = await wrapped.marked('waits');
    assert.notEqual(waits.ppid, wrapped.run.pid, 'the test file runs under a runner of its own, not in test/run.js itself');
    process.kill(waits.ppid, 'SIGKILL'); // the runner, the parent of the test file
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGKILL'));
    assertNothingLeft(wrapped.tmp, ended);
  });
}
