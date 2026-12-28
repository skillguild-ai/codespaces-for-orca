// test/run.js, the command that `npm test` runs. It runs `node --test` with the same arguments, passes its
// output and its exit code on, and when the run is stopped, it tells what the test processes still waited
// for. Each run here is a process group of its own (fixtures/run/runs.js), stopped as the limit around a run
// stops it, with `kill(-pid)`. A stop is sent when the fixtures have marked that they wait, never after a time.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { endsWithTheRun, groupEnds, noted, runToEnd, stillWaitingFor } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';
import { holdsRelease } from './fixtures/run/hold-stop.js';
import { fixture, killGroup, readFifo, start } from './fixtures/run/runs.js';

const NOTES = 'CODESPACES_FOR_ORCA_NOTES';
const STAYS = fileURLToPath(new URL('./fixtures/children/stays.js', import.meta.url));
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
    // Both files must run at once, also where node would give the run one slot on a small computer.
    const wrapped = await start(t, { args: ['--test-concurrency=2', fixture('waits.js'), fixture('blocks.js')] });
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

  test('a stop report larger than a pipe holds reaches a reader that begins late, the last line too, and the exit stays 143', async (t) => {
    const wrapped = await start(t, { args: [fixture('big-notes.js')], holdStderr: true });
    const marks = await wrapped.marked('big-notes');
    wrapped.stop('SIGTERM');
    // run.js removes its notes folder right before it writes its report: from then on it writes into a pipe
    // that nobody reads, until here the reading begins.
    await until(() => !fs.existsSync(marks['big-notes'].notes) || wrapped.exited() !== null, 'test/run.js to remove its notes folder, before its report');
    wrapped.readStderr();
    const ended = await wrapped.end();

    assertExit(ended, codeOf('SIGTERM'));
    const waits = [
      `a large note of big-notes.js: ${'a'.repeat(300_000)} the end of the first`,
      `a second large note of big-notes.js: ${'b'.repeat(300_000)} the end of the second`,
      'the last note of big-notes.js',
    ];
    assert.ok(ended.stderr.endsWith('still waiting for: the last note of big-notes.js\n'), `the last line arrived, and is the last (stderr has ${ended.stderr.length} characters, ends with ${JSON.stringify(ended.stderr.slice(-80))})`);
    assertHangTold(ended, 'SIGTERM', waits);
  });

  const isGone = (pid) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      if (error.code === 'ESRCH' || error.code === 'EPERM') return true; // EPERM: only a zombie is left (macOS)
      throw error;
    }
  };
  const signalGroup = (group, signal) => {
    try {
      process.kill(-group, signal);
    } catch (error) {
      if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // EPERM: only a zombie is left (macOS)
    }
  };
  async function namedPipes(t, ...names) {
    const folder = await temporaryFolder(t);
    const made = [];
    for (const name of names) {
      const each = path.join(folder, name);
      const done = await runToEnd('mkfifo', [each]);
      assert.equal(done.status, 0, done.stderr);
      made.push(each);
    }
    return made;
  }
  /** The mark of the guard of the inner run of nests.js: the one for a group other than the outer run's. */
  function innerGuard(outer) {
    const name = fs.readdirSync(outer.marks).find((each) => /^guard-\d+\.json$/.test(each) && each !== `guard-${outer.run.pid}.json`);
    return name ? JSON.parse(fs.readFileSync(path.join(outer.marks, name), 'utf8')) : null;
  }
  /** Asks the members of the inner group to answer, and waits for an answer or for the end of the member's pipe. */
  async function innerAnswers(member, group) {
    signalGroup(group, 'SIGUSR2');
    await until(() => member.ended || member.text.includes('alive\n'), 'the member of the inner group to answer, or its pipe to end');
    return member.text.includes('alive\n');
  }

  // nests.js cleans its inner group up in its stop work. That work can still run after the wrapper has
  // exited: the test waits for the outer group to be gone before it asks. "held" holds that work until the
  // wrapper has exited, and only then lets it go.
  for (const held of [false, true]) {
    test(`an interrupt of the outer run, while an inner run of its test is blocked, leaves no member of the inner group alive${held ? ', also when the stop work of the outer test is held until the wrapper has exited' : ''}`, async (t) => {
      const [fifo, hold] = await namedPipes(t, 'member.fifo', 'hold.fifo');
      const member = readFifo(t, fifo);
      const release = held ? holdsRelease(t, hold, atEnd) : null;
      const outer = await start(t, { args: [fixture('nests.js')], env: { FIXTURE_FIFO: fifo, ...(held ? { FIXTURE_HOLD_STOP: hold } : {}) } });
      const { nests } = await outer.marked('nests');
      const endInner = endsWithTheRun(t, nests.inner, atEnd); // in case this test is stopped itself
      await until(() => member.text.includes('ready\n') || member.ended, 'the member of the inner group to say that it is ready');
      assert.ok(member.text.includes('ready\n'), 'the member of the inner group was ready');
      outer.stop('SIGTERM');
      // Held: the release comes only once end() waits for the outer group, which it does after afterExit. So
      // the order is fixed by events: an end() that kills without that wait kills nests.js before any release,
      // its stop work never ends, and the release is never given. It is begun here and not awaited.
      let releasing = Promise.resolve(false);
      const groupWait = 'still waiting for: the group of node test/run.js nests.js to be gone, after its stop work';
      const afterExit = held
        ? () => {
            releasing = (async () => {
              await until(
                () => isGone(nests.pid) || (outer.markOf('stop-held') !== null && stillWaitingFor().includes(groupWait)),
                'the stop work of nests.js to be held and the end to wait for the outer group, or nests.js to be gone',
              );
              if (isGone(nests.pid)) return false;
              release.release();
              return true;
            })();
          }
        : null;
      const ended = await outer.end({ afterExit, responsive: true });
      const released = await releasing;

      assertExit(ended, codeOf('SIGTERM'));
      assertHangTold(ended, 'SIGTERM', ['the end of node test/run.js blocks-with-member.js']);
      // The outer group is gone, so its stop work is done: a member that it killed cannot answer, and its
      // pipe ends.
      const answered = await innerAnswers(member, nests.inner);
      endInner();
      assert.ok(!answered, 'no member of the inner group answered: it was killed at the stop');
      assert.ok(member.ended, 'the pipe of the member ended');
      if (held) {
        assert.equal(released, true, 'the release came while the end waited for the outer group');
        assert.ok(outer.markOf('stop-released'), 'the held stop work went on once it was let go');
      }
    });
  }

  // The stop work of nests.js can lose the one that would let it go: then it goes on all the same. The one
  // that lets go is a child here, so that this test can end it: it holds the named pipe for writing until its
  // input ends. The hold is asked only once that child is gone, and looks before it answers.
  test('an interrupt of the outer run whose held stop work loses the one that would let it go: that work goes on, and no member of the inner group is left', async (t) => {
    const [fifo, hold] = await namedPipes(t, 'member.fifo', 'hold.fifo');
    const member = readFifo(t, fifo);
    const writer = fs.openSync(hold, 'r+');
    const holder = spawn(process.execPath, [STAYS], { stdio: ['pipe', 'ignore', 'ignore', writer] });
    fs.closeSync(writer);
    const holderEnded = once(holder, 'exit');
    atEnd(t, () => holder.stdin.destroy());
    const outer = await start(t, { args: [fixture('nests.js')], env: { FIXTURE_FIFO: fifo, FIXTURE_HOLD_STOP: hold } });
    const { nests } = await outer.marked('nests');
    const endInner = endsWithTheRun(t, nests.inner, atEnd); // in case this test is stopped itself
    await until(() => member.text.includes('ready\n') || member.ended, 'the member of the inner group to say that it is ready');
    assert.ok(member.text.includes('ready\n'), 'the member of the inner group was ready');
    outer.stop('SIGTERM');
    await until(() => outer.markOf('stop-holding') !== null || isGone(nests.pid), 'the stop work of nests.js to be held, or nests.js to be gone');
    const holding = outer.markOf('stop-holding');
    assert.ok(holding, 'the stop work of nests.js was held');
    holder.stdin.end();
    await noted(holderEnded, 'the one that would let the stop work go to end');
    try {
      process.kill(holding.pid, 'SIGUSR2');
    } catch (error) {
      if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error; // the hold has ended
    }
    await until(() => outer.markOf('stop-released') !== null || outer.markOf('stop-still-held') !== null, 'the held stop work to go on, or the hold to answer that it still holds');
    assert.equal(outer.markOf('stop-still-held'), null, 'the hold did not hold on once no one was left to let it go');
    assert.ok(outer.markOf('stop-released'), 'the held stop work went on');
    const ended = await outer.end({ responsive: true });

    assertExit(ended, codeOf('SIGTERM'));
    assertHangTold(ended, 'SIGTERM', ['the end of node test/run.js blocks-with-member.js']);
    const answered = await innerAnswers(member, nests.inner);
    endInner();
    assert.ok(!answered, 'no member of the inner group answered: the stop work that went on killed it');
    assert.ok(member.ended, 'the pipe of the member ended');
  });

  // A kill of the outer group, as a stop of this test sends it (endsWithTheRun), leaves nests.js no stop work at
  // all. The guard of the inner run then ends the inner group: also before nests.js has told this test that
  // group ("before" holds nests.js before its mark, and never lets it go), and after.
  for (const when of ['before', 'after']) {
    test(`a kill of the outer run's group ${when} nests.js tells the group of its inner run leaves no member of the inner group alive`, async (t) => {
      const [fifo, markHold] = await namedPipes(t, 'member.fifo', 'mark-hold.fifo');
      const member = readFifo(t, fifo);
      if (when === 'before') holdsRelease(t, markHold, atEnd);
      const outer = await start(t, { args: [fixture('nests.js')], env: { FIXTURE_FIFO: fifo, ...(when === 'before' ? { FIXTURE_HOLD_MARK: markHold } : {}) } });
      await outer.marked(when === 'before' ? 'blocks-with-member' : 'nests');
      await until(() => member.text.includes('ready\n') || member.ended, 'the member of the inner group to say that it is ready');
      assert.ok(member.text.includes('ready\n'), 'the member of the inner group was ready');
      if (when === 'before') assert.equal(outer.markOf('nests'), null, 'nests.js has not told the group of its inner run');
      const guard = innerGuard(outer);
      if (!guard) {
        // Nothing would end the inner run, and the read of the member's pipe would keep this test: both blocked
        // processes of it are killed now, which ends it, and the test fails.
        const blocked = outer.markOf('blocks-with-member');
        for (const pid of [blocked.member, blocked.pid]) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {} // gone
        }
      }
      assert.ok(guard, 'the inner run has a guard, marked before the inner run began');
      if (when === 'after') assert.equal(guard.group, outer.markOf('nests').inner, 'the guard is that of the inner run');
      const endInner = endsWithTheRun(t, guard.group, atEnd); // in case this test is stopped itself
      killGroup(outer.run.pid);
      const ended = await outer.end();
      assert.deepEqual({ code: ended.code, signal: ended.signal }, { code: null, signal: 'SIGKILL' }, shown(ended));
      await groupEnds(outer.run.pid, 'the outer group to be gone after its kill');
      // nests.js is gone, and with it the input of the inner run's guard. Asked once that guard has ended.
      await until(() => isGone(guard.pid), 'the guard of the inner run to end');
      const answered = await innerAnswers(member, guard.group);
      endInner();
      assert.ok(!answered, 'no member of the inner group answered: its guard killed it once nests.js was gone');
      assert.ok(member.ended, 'the pipe of the member ended');
    });
  }
}
