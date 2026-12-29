// Issue 3, task 3.1: one place that starts other programs, with arguments as a list, a time
// limit, and errors that a person can act on and that hold no token.
// Seam: `runCommand`. Nothing is stood in for: the programs are real ones, made by the test.
import { describe, it, test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand } from '../core/command.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import {
  assertNothingOf, assertNoToken, atEnd, everythingIn, failsWith, isAlive, madeUpToken, mixed, settledOf, temporaryFolder,
  textWithTokens, TOKEN_KINDS, until,
} from './helpers/world.js';

const test = nodeTest;
// The longest time that setTimeout keeps, about 24 days: a limit for a test that is not about the limit.
const NO_LIMIT = 2 ** 31 - 1;

function program(folder, name, text) {
  const file = path.join(folder, name);
  fs.writeFileSync(file, text, { mode: 0o755 });
  return file;
}

const script = (folder, text) => program(folder, 'script.mjs', text);

test('arguments: each one arrives as it was given, and no shell reads them', async (t) => {
  const folder = await temporaryFolder(t);
  const trap = path.join(folder, 'a-shell-was-here');
  const show = script(folder, 'console.log(JSON.stringify(process.argv.slice(2)));');
  const args = [
    'two words', '', `$(touch '${trap}')`, `; touch '${trap}'`, `\`touch '${trap}'\``, '*', '~',
    '$HOME', `"quoted" 'too'`, 'line one\nline two', '--flag=a b', 'back\\slash', 'é 漢字',
  ];

  const answer = await runCommand(process.execPath, [show, ...args]);

  assert.ok(answer, 'it answers');
  assert.deepEqual(JSON.parse(answer.stdout), args);
  assert.equal(fs.existsSync(trap), false, 'nothing ran the text of an argument');
});

test('arguments: the path of the program is no shell text either', async (t) => {
  const folder = path.join(await temporaryFolder(t), 'a folder; with $signs');
  fs.mkdirSync(folder);
  const hello = program(folder, 'my gh', '#!/bin/sh\necho "hello $1"\n');

  assert.equal((await runCommand(hello, ['you']))?.stdout, 'hello you\n');
});

test('answer: both outputs come back apart and whole, also when they are long', async (t) => {
  const folder = await temporaryFolder(t);
  // 6 MB in characters of three bytes: a list of many Codespaces is long, and arrives in pieces.
  const long = script(folder, `
    process.stderr.write('a note\\n');
    process.stdout.write('漢'.repeat(2_000_000) + 'end');
  `);

  const answer = await runCommand(process.execPath, [long]);

  assert.equal(answer?.stderr, 'a note\n');
  assert.equal(answer.stdout.length, 2_000_003);
  assert.equal(answer.stdout.replaceAll('漢', ''), 'end', 'no character was cut in two');
});

test('standard input: closed, so a program that asks something ends instead of waiting', async (t) => {
  const folder = await temporaryFolder(t);
  // Should its input stay open, it ends by itself after 50 seconds, with another answer.
  const asks = script(folder, `
    setTimeout(() => { console.log('the input stayed open'); process.exit(); }, 50_000).unref();
    let got = 0;
    for await (const piece of process.stdin) got += piece.length;
    console.log('read ' + got);
  `);

  assert.equal((await runCommand(process.execPath, [asks], { timeoutMs: NO_LIMIT }))?.stdout, 'read 0\n');
});

test('error: a program that does not exist', async (t) => {
  const folder = await temporaryFolder(t);
  for (const missing of [path.join(folder, 'gh'), 'no-such-program-of-codespaces-for-orca']) {
    const error = await failsWith(runCommand(missing, ['api', 'user']), 'command-missing');
    assert.ok(error.message.includes(missing), 'it names the program');
  }
});

test('error: a program that fails, with its exit code and what it printed', async (t) => {
  const folder = await temporaryFolder(t);
  const failing = program(folder, 'failing', '#!/bin/sh\necho "half an answer"\necho "it broke" >&2\nexit 7\n');

  const error = await failsWith(runCommand(failing, []), 'command-failed');

  assert.equal(error.exitCode, 7);
  assert.equal(error.stdout, 'half an answer\n');
  assert.equal(error.stderr, 'it broke\n');
});

test('error: a program that was killed did not succeed', async (t) => {
  const folder = await temporaryFolder(t);
  const killed = program(folder, 'killed', '#!/bin/sh\necho "half an answer"\nkill -KILL $$\n');

  await failsWith(runCommand(killed, []), 'command-failed');
});

test('time limit: a program that takes too long is dead when the error comes, also one that will not go', async (t) => {
  const folder = await temporaryFolder(t);
  const [pidFile, alone] = [path.join(folder, 'pid'), path.join(folder, 'ended by itself')];
  // After 50 seconds it ends by itself, and says so.
  const stubborn = program(folder, 'stubborn',
    `#!/bin/sh\ntrap '' TERM INT HUP\necho $$ > '${pidFile}.new'\nmv '${pidFile}.new' '${pidFile}'\nsleep 50\n: > '${alone}'\n`);
  const clock = stopTimers(t);

  const running = runCommand(stubborn, [], { timeoutMs: 1500 });
  const ended = settledOf(running);
  await untilInRealTime(() => fs.existsSync(pidFile) || ended(), 'the program to start');
  clock.tick(1500);
  await failsWith(running, 'command-timed-out');

  assert.equal(fs.existsSync(alone), false, 'the limit ended it, not the program itself');
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  assert.ok(pid > 0, 'the program had started');
  assert.equal(isAlive(pid), false, 'and it is dead');
});

// Issue 38, point 3. The programs print a set amount, so that a test which fails fills no memory. Then they
// stay for the seconds given, unless something ends them. They note when they have printed all, and when they have
// stayed so long.
const MB = 1_000_000;
const SAID = 'made-up-output ';
// It hears no friendly word, and writes the next piece only when the last one is gone. With `parent` it begins
// when that one, which started it, has ended.
const PRINTER = `
  import fs from 'node:fs';
  process.on('SIGTERM', () => {});
  const [, , pids, out, err, seconds, parent] = process.argv;
  fs.appendFileSync(pids, process.pid + ' ');
  while (process.ppid === Number(parent)) await new Promise((resolve) => setTimeout(resolve, 5));
  const piece = '${SAID}'.repeat(10_000);
  const print = (stream) => new Promise((resolve) => stream.write(piece, resolve));
  let [toOut, toErr] = [Number(out), Number(err)];
  while (toOut > 0 || toErr > 0) {
    if (toOut > 0) await print(process.stdout);
    if (toErr > 0) await print(process.stderr);
    toOut -= piece.length;
    toErr -= piece.length;
  }
  fs.writeFileSync(pids + '.printed', '');
  setTimeout(() => fs.writeFileSync(pids + '.stayed', ''), Number(seconds) * 1000);
`;
// Starts a program in a session of its own, which has the same outputs, and ends well at once.
const APART = `
  import { spawn } from 'node:child_process';
  const [program, ...args] = process.argv.slice(2);
  spawn(program, [...args, process.pid], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
`;

/**
 * A program that starts the printer and ends well before that prints: in its own process group, or `apart`, in a
 * session of its own. `pids()` are the printers that began, `printed()` and `stayed()` whether the printer has printed
 * all and stayed its two minutes. They are ended with the test, whatever became of it.
 */
async function makeLeaver(t, { out = 0, err = 0, apart }) {
  const folder = await temporaryFolder(t);
  const pidFile = path.join(folder, 'pids');
  const pids = () => (fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim().split(' ').map(Number) : []);
  atEnd(t, () => pids().filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
  const node = `'${process.execPath}'`;
  // Its two minutes are longer than any wait of a test.
  const printer = `${node} '${script(folder, PRINTER)}' '${pidFile}' ${out} ${err} 120`;
  const leaver = program(folder, 'leaver', apart
    ? `#!/bin/sh\nexec ${node} '${program(folder, 'apart.mjs', APART)}' ${printer}\n`
    : `#!/bin/sh\n${printer} $$ &\nexit 0\n`);
  const noted = (what) => () => fs.existsSync(`${pidFile}.${what}`);
  return { leaver, pids, printed: noted('printed'), stayed: noted('stayed') };
}

/** What the call gives, but of an answer only its length. */
const onlyLength = (running) => running.then(({ stdout, stderr }) => `${stdout.length + stderr.length} characters`);

describe('too much output', { concurrency: 5 }, () => {
  for (const [what, { out = 0, err = 0, stays = 60, start }] of [
    ['on standard output', { out: 40 * MB }],
    ['on standard error', { err: 40 * MB }],
    ['on both together, and on neither alone as much', { out: 11 * MB, err: 11 * MB }],
    ['from a program that then ends well by itself', { out: 25 * MB, stays: 0 }],
    ['from what a program started that itself ended well', { out: 40 * MB, start: (printer) => `${printer} &\nexit 0` }],
  ]) {
    it(`${what}: an error that holds none of it, and the program is dead with its group`, async (t) => {
      const folder = await temporaryFolder(t);
      const pidFile = path.join(folder, 'pids');
      const pids = () => (fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').trim().split(' ').map(Number) : []);
      atEnd(t, () => pids().filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
      const printer = `'${process.execPath}' '${script(folder, PRINTER)}' '${pidFile}' ${out} ${err} ${stays}`;
      // One more in the group, which prints nothing.
      const talker = program(folder, 'talker', `#!/bin/sh\nsleep 60 >/dev/null 2>&1 &\nprintf '%s ' $! $$ >> '${pidFile}'\n${start?.(printer) ?? `exec ${printer}`}\n`);

      // Only its length, so that a test that fails does not print the answer.
      const error = await failsWith(onlyLength(runCommand(talker, [], { timeoutMs: NO_LIMIT })), 'command-too-much-output');

      assert.match(error.message, /talker/, 'it names the command');
      assert.match(error.message, /too much/i);
      assert.ok(!everythingIn(error).includes(SAID.trim()), 'nothing that was printed is in the error');
      assert.equal(pids().length, 3, 'all of them had started');
      // One that was killed can still be in the list of the system for a moment.
      await until(() => !pids().some(isAlive), 'the end of the program and of all in its group');
    });
  }

  it('from a session of its own, after the program itself ended well: the same error, and at once', async (t) => {
    const { leaver, pids, stayed } = await makeLeaver(t, { out: 40 * MB, apart: true });
    const error = await failsWith(onlyLength(runCommand(leaver, [], { timeoutMs: NO_LIMIT })), 'command-too-much-output');
    assert.ok(!everythingIn(error).includes(SAID.trim()), 'nothing that was printed is in the error');
    assert.equal(pids().length, 1, 'it had started');
    assert.equal(stayed(), false, 'the call did not wait until the printer ended');
  });

  // design.md: at most 4 million characters are kept, of both outputs together.
  it('3 million characters on both outputs together come back whole, and a little over 4 million are too many', async (t) => {
    const folder = await temporaryFolder(t);
    const printer = script(folder, PRINTER);
    const print = (each) => runCommand(process.execPath, [printer, path.join(folder, 'pids'), each, each, 0], { timeoutMs: NO_LIMIT });

    const { stdout, stderr } = await print(1.5 * MB);
    for (const output of [stdout, stderr]) assert.ok(output === SAID.repeat(100_000), `${output.length} characters came back`);
    await failsWith(onlyLength(print(2.1 * MB)), 'command-too-much-output');
  });
});

// One after the other: while one runs, the timers stand still for the whole process.
describe('time limit: a program ended well, and what it started holds its outputs', () => {
  for (const [what, apart] of [['in its process group', false], ['in a session of its own', true]]) {
    it(`${what}: the call fails at the limit, and what came until then is no answer`, async (t) => {
      const { leaver, pids, printed, stayed } = await makeLeaver(t, { out: 1, apart });
      const clock = stopTimers(t);
      const running = runCommand(leaver, [], { timeoutMs: 5_000 });
      const ended = settledOf(running);
      // The printer prints once the program has ended.
      await untilInRealTime(() => printed() || ended(), 'the program to end, and its printer to print');
      clock.tick(5_000);
      await failsWith(onlyLength(running), 'command-timed-out');
      assert.equal(pids().length, 1, 'it had started');
      // What left the group is out of reach.
      if (!apart) await untilInRealTime(() => !pids().some(isAlive), 'the end of all in its group');
      assert.equal(stayed(), false, apart ? 'the call did not wait until the printer ended' : 'the limit ended the printer too');
    });
  }
});

// On the clock of the test, so that only the case that takes too long meets its limit.
for (const [name, text, limit, code] of [
  ['that fails', 'exit 1', null, 'command-failed'],
  ['that takes too long', 'exec sleep 50', 1500, 'command-timed-out'],
  ['that does not exist', null, null, 'command-missing'],
]) {
  test(`no token: none in the error of a program ${name}, printed or given`, async (t) => {
    const folder = await temporaryFolder(t);
    const tokens = TOKEN_KINDS.map(madeUpToken);
    const file = path.join(folder, 'leaky');
    const printed = path.join(folder, 'printed');
    if (text) {
      program(folder, 'leaky', `#!/bin/sh\nfor each in "$@"; do echo "out $each."; echo "problem with $each." >&2; done\n: > '${printed}'\n${text}\n`);
    }
    const clock = stopTimers(t);

    const running = runCommand(file, tokens, limit ? { timeoutMs: limit } : {});
    if (limit) {
      const ended = settledOf(running);
      await untilInRealTime(() => fs.existsSync(printed) || ended(), 'the program to print');
      clock.tick(limit);
    }
    // `failsWith` looks for a token in every part of the error, its cause and its stack too.
    const error = await failsWith(running, code);

    for (const token of tokens) assert.ok(!error.message.includes(token));
    if (code === 'command-failed') {
      assert.equal(error.stderr.match(/problem with /g)?.length, tokens.length, 'the rest of the text is still there');
      assertNoToken(error.stdout + error.stderr, 'the outputs');
    }
  });
}

test('no token: each kind is removed whole, whatever stands right before it', async (t) => {
  const folder = await temporaryFolder(t);
  const tokens = TOKEN_KINDS.map(madeUpToken);
  const text = textWithTokens(tokens);
  const says = script(folder, `
    process.stdout.write(process.argv[2]);
    process.stderr.write(process.argv[2]);
    process.exitCode = 1;
  `);

  const failed = await failsWith(runCommand(process.execPath, [says, text]), 'command-failed');
  for (const output of [failed.stdout, failed.stderr]) {
    assert.match(output, /^start word/, 'the text before it is still there');
    assert.match(output, /end$/, 'and the text after it');
  }
  const missing = await failsWith(runCommand(path.join(folder, 'no-gh'), [text]), 'command-missing');
  for (const error of [failed, missing]) assertNothingOf(tokens, everythingIn(error), 'the error');
});

test('no token: names that only look a little like one stay in the error', async (t) => {
  const folder = await temporaryFolder(t);
  const names = [
    'octo-person/gha_workflow_tools', 'octo-person/ghc_compiler_tests', 'octo-person/highs_and_lows_2026',
    `ghp_${mixed(35)}`, `gha_${mixed(40)}`, `hi${madeUpToken('ghs_')}`,
  ];
  const says = script(folder, 'process.stderr.write(process.argv.slice(2).join(" ")); process.exitCode = 1;');
  // Not with `failsWith`: the last name has a token's shape in it, and is none.
  await assert.rejects(runCommand(process.execPath, [says, ...names]), (error) => {
    assert.equal(error.code, 'command-failed');
    assert.equal(error.stderr, names.join(' '));
    return true;
  });
});

// Looks like nothing that anybody could know by its shape.
const SECRET = `made-up-${mixed(24)}`;

async function secretInError(t, name, value, options) {
  const folder = await temporaryFolder(t);
  const leaky = program(folder, 'leaky', `#!/bin/sh\necho "out $${name}."\necho "sent <$${name}> away" >&2\nexit 1\n`);
  const error = await failsWith(runCommand(leaky, [`--with=${value}`], options), 'command-failed');
  assert.match(error.stderr, /^sent <.+> away\n$/, 'the rest of the text is still there');
  return error;
}

for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
  test(`no token: the value of ${name} is in no error, whatever it looks like`, async (t) => {
    const before = process.env[name];
    process.env[name] = SECRET;
    try {
      assertNothingOf(SECRET, everythingIn(await secretInError(t, name, SECRET)), 'the error');
    } finally {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
  });

  test(`no token: nor is the value of ${name} in the environment given to the program`, async (t) => {
    const options = { env: { PATH: process.env.PATH, [name]: SECRET } };
    assertNothingOf(SECRET, everythingIn(await secretInError(t, name, SECRET, options)), 'the error');
  });
}

test('no token: a value of 10 characters counts as one, a shorter one is only a word', async (t) => {
  const given = (value) => ({ env: { PATH: process.env.PATH, GH_TOKEN: value } });
  const removed = await secretInError(t, 'GH_TOKEN', 'q7Wm2Zx9Lk', given('q7Wm2Zx9Lk'));
  assertNothingOf('q7Wm2Zx9Lk', everythingIn(removed), 'the error');
  const kept = await secretInError(t, 'GH_TOKEN', 'q7Wm2Zx9L', given('q7Wm2Zx9L'));
  assert.equal(kept.stderr, 'sent <q7Wm2Zx9L> away\n');
});

test('environment: the program gets the one it was given, and the one of this process when none was', async (t) => {
  const folder = await temporaryFolder(t);
  const shows = program(folder, 'shows', '#!/bin/sh\necho "$ONLY_GIVEN|$ONLY_HERE"\n');
  process.env.ONLY_HERE = 'here';
  try {
    assert.equal((await runCommand(shows, [], { env: { ONLY_GIVEN: 'given' } }))?.stdout, 'given|\n');
    assert.equal((await runCommand(shows, []))?.stdout, '|here\n');
  } finally {
    delete process.env.ONLY_HERE;
  }
});
