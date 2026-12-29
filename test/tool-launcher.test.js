// Issue 7, task 7.1: the script through which Orca starts the tool server, and the two commands that
// give a bot the tools and take them back.
// Seam: `writeLauncher` and `toolCommands`. The script is run as Orca does it, without a shell; what a
// command means is found out by a real shell, in which `orca` is a program of the test.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { toolCommands, writeLauncher } from '../core/tool-launcher.js';
import { realPause } from './helpers/clock.js';
import { endsWithTheRun, note, noted } from './helpers/waiting.js';
import { atEnd, startChild, temporaryFolder, until } from './helpers/world.js';

const test = nodeTest;

// A folder can be called this, and a shell would make something else of nearly each part.
const ODD = 'it\'s "my" $HOME $(exit 3) `exit 4` \\ * folder';

/** Commands that the trace of the first test showed the script run before its exec, besides its own: null for none. */
let ownCommands = null;

/** Starts a program without a shell. `ended` gives its exit code, its signal and what it wrote. */
function start(t, file, args = [], env = {}) {
  if (path.basename(file) === 'tools.sh') {
    assert.equal(ownCommands, null, `the trace in the first test showed the script run commands of its own before its exec: ${JSON.stringify(ownCommands)}`);
  }
  const child = spawn(file, args, { env: { PATH: '/usr/bin:/bin', ...env } });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => (said[name] += text));
  child.stdin.on('error', () => {}); // it may end without reading
  child.on('exit', () => child.stdin.end()); // for a program that outlived the script: it ends with its input
  const ended = noted(new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, ...said }));
  }), `the end of ${[file, ...args].join(' ')}`);
  ended.catch(() => {}); // whoever waits for it gets the error
  atEnd(t, async () => {
    child.kill('SIGKILL');
    await ended.catch(() => {});
  });
  return { child, ended };
}

/** The processes whose parent is `pid`, as ps lists them at this moment: [{ pid, command }]. */
async function childrenOf(pid) {
  const { stdout } = await promisify(execFile)('ps', ['-A', '-o', 'pid=,ppid=,command=']);
  return stdout.split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .filter(([, , parent]) => Number(parent) === pid).map(([, own, , command]) => ({ pid: Number(own), command }));
}

function run(t, file, { args, env, input = '' } = {}) {
  const { child, ended } = start(t, file, args, env);
  child.stdin.end(input);
  return ended;
}

/** A folder with a program that writes down how it was started, passes its input on and ends with code 7. */
async function makePlace(t, name = 'plain') {
  const root = await temporaryFolder(t);
  const folder = path.join(root, name);
  fs.mkdirSync(folder);
  const report = path.join(root, 'report');
  const program = path.join(folder, 'program');
  fs.writeFileSync(program, `#!/bin/sh
printf '%s\\n' "$ELECTRON_RUN_AS_NODE" "$ORCA_AGENT_SESSION_ID" "$#" "$@" > '${report}'
cat
echo 'a note' >&2
exit 7
`, { mode: 0o755 });
  const serverCalled = (file) => {
    fs.writeFileSync(path.join(folder, file), '');
    return path.join(folder, file);
  };
  return {
    dir: path.join(folder, 'records'),
    program,
    server: serverCalled('server.js'),
    serverCalled,
    report: () => (fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : null),
  };
}

/** Writes the launcher and gives its path, which is always the same. */
async function write({ dir, program, server }) {
  const file = await writeLauncher({ dir, program, server });
  assert.equal(file, path.join(dir, 'bin', 'tools.sh'), 'the path that it gives');
  return file;
}

/** What `sh -x` writes for a command that the launcher may run: its variables, its test, the export and the exec. */
const ALLOWED = /^(program=|server=|ELECTRON_RUN_AS_NODE=|\[ |'\[' |export ELECTRON_RUN_AS_NODE$|exec )/;

// This test comes first: when the trace shows a command of the script's own, the tests below that run the script
// fail at once and name it, instead of waiting for a script that a sleeper keeps from its end.
test('the script runs no program of its own before the program takes its place: the trace of the shell names each command', async (t) => {
  const place = await makePlace(t);
  fs.writeFileSync(place.server, `
    process.stdin.on('end', () => process.exit(3)).resume();
    console.log(process.pid);
  `);
  const file = await write({ ...place, program: process.execPath });
  // The same shell, with each command that it runs written on the error output before it runs it: a lasting
  // record, also of a command that ends at once. A group of its own, so that a program that it left is ended too.
  const child = spawn('/bin/sh', ['-x', file], { env: { PATH: '/usr/bin:/bin' }, detached: true });
  const endGroup = endsWithTheRun(t, child.pid, atEnd);
  let [stderr, stdout, over] = ['', '', false];
  child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
  child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
  child.stdin.on('error', () => {});
  const ended = new Promise((resolve, reject) => child.once('error', reject).once('close', (code, signal) => resolve({ code, signal })));
  ended.then(() => (over = true), () => (over = true));
  const commands = () => stderr.split('\n').slice(0, -1).filter((line) => /^\++ /.test(line)).map((line) => line.replace(/^\++ /, ''));
  const others = () => commands().filter((command) => !ALLOWED.test(command));

  // The verdict comes from the record: a command that it may not run, or the exec, or the end.
  await until(() => over || others().length > 0 || commands().some((command) => command.startsWith('exec ')), `the trace of ${file} to reach its exec, or a command of its own, or its end`);
  if (others().length > 0) {
    ownCommands = others(); // the tests below do not run such a script: a sleeper in it would keep them waiting
    endGroup(); // it is named below
  }
  else child.stdin.end(); // the server ends with its input
  const { code } = await noted(ended, `the end of ${file}`);
  endGroup();
  assert.deepEqual(others(), [], `the script ran a command of its own before its exec: ${JSON.stringify(commands())}`);
  const execs = commands().filter((command) => command.startsWith('exec '));
  assert.deepEqual([execs.length, commands().at(-1)], [1, execs[0]], `one exec, and nothing after it: ${JSON.stringify(commands())}`);
  assert.ok(execs[0].includes(process.execPath) && execs[0].includes(place.server), `the exec runs the program with the server: ${execs[0]}`);
  assert.deepEqual([code, stdout.trim()], [3, String(child.pid)], 'the server has the process of the script, and ends with its input');
});

for (const name of ['plain', ODD]) {
  test(`the script runs the program with the server, and passes all through, in a folder called ${name}`, async (t) => {
    const place = await makePlace(t, name);
    const file = await write(place);
    const input = 'one line\né 漢字 without an end';
    const end = await run(t, file, { input, env: { HOME: '/nowhere', ORCA_AGENT_SESSION_ID: 'chat-1' } });
    assert.equal(place.report(), `1\nchat-1\n1\n${place.server}\n`, 'ELECTRON_RUN_AS_NODE, the chat, one argument: the server');
    assert.deepEqual(end, { code: 7, signal: null, stdout: input, stderr: 'a note\n' });
  });
}

test('the program takes the place of the script: it has its process, and gets its signals', async (t) => {
  const place = await makePlace(t);
  fs.writeFileSync(place.server, `
    process.on('SIGTERM', () => process.stdout.write('told to end', () => process.exit(9)));
    process.stdin.on('end', () => process.exit(3)).resume();
    console.log(process.pid);
  `);
  const file = await write({ ...place, program: process.execPath });
  const { child, ended } = start(t, file);
  // The script has only commands of the shell before its exec, so it never has a child of its own. A child that
  // shows up in the process tree before the server says a word is kept as seen, whatever a later look shows.
  // A child that ends between two looks can be missed here: the trace in the first test is the lasting record.
  let [said, over] = [false, false];
  const seen = new Map();
  const look = async () => {
    for (const each of await childrenOf(child.pid)) seen.set(each.pid, each);
  };
  child.stdout.once('data', () => (said = true));
  ended.then(() => (over = true), () => (over = true));
  const done = note(`the first word of the server, the end of ${file}, or a program that the script starts`);
  try {
    while (!said && !over && seen.size === 0) {
      await look();
      if (seen.size === 0) await realPause(20);
    }
  } finally {
    done();
  }
  if (!over) await look(); // the server, in the place of the script: no child either
  for (const { pid } of seen.values()) {
    try {
      process.kill(pid, 'SIGKILL'); // ended here, as it outlives the script
    } catch {} // it ended by itself
  }
  assert.deepEqual([...seen.values()].map(({ command }) => command), [], 'the script ran a program before the server took its place');
  child.kill('SIGTERM');
  const { code, signal, stdout } = await ended;
  assert.deepEqual([code, signal, stdout], [9, null, `${child.pid}\ntold to end`]);
});

test('only the person can use the script and the folders that were made for it', async (t) => {
  const place = await makePlace(t);
  const before = process.umask(0); // so that nothing but the plugin takes rights away
  try {
    const file = await write(place);
    const rights = [file, path.dirname(file), place.dir].map((each) => (fs.statSync(each).mode & 0o777).toString(8));
    assert.deepEqual(rights, ['700', '700', '700']);
  } finally {
    process.umask(before);
  }
});

test('written again: another server takes its place, and the same one changes nothing', async (t) => {
  const place = await makePlace(t);
  const file = await write(place);
  const stamp = () => {
    const { ino, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
    return { ino, mtimeNs, ctimeNs };
  };
  const first = stamp();
  await write(place);
  assert.deepEqual(stamp(), first, 'the same content: the file was not touched');

  const next = place.serverCalled('server of the next version.js');
  await write({ ...place, server: next });
  await run(t, file);
  assert.equal(place.report(), `1\n\n1\n${next}\n`, 'it runs the new one');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['tools.sh'], 'nothing else is left there');
});

test('written again: a reader finds the old script or the new one, each whole', async (t) => {
  const place = await makePlace(t);
  const servers = [place.server, place.serverCalled(`${'a long name '.repeat(15)}.js`)];
  const file = await write(place);
  const old = fs.readFileSync(file, 'utf8');

  // A shell reads a script bit by bit: one that began with the old script has to go on with it.
  const opened = fs.openSync(file, 'r');
  try {
    await write({ ...place, server: servers[1] });
    assert.equal(fs.readFileSync(opened, 'utf8'), old, 'the old script, for whoever has it open');
  } finally {
    fs.closeSync(opened);
  }
  const whole = [old, fs.readFileSync(file, 'utf8')];
  assert.notEqual(whole[0], whole[1]);

  const seen = new Set();
  let isOver = false;
  const reading = (async () => {
    while (!isOver) seen.add(await fs.promises.readFile(file, 'utf8').catch(({ code }) => `no file: ${code}`));
  })();
  try {
    for (let i = 0; i < 100; i += 1) await write({ ...place, server: servers[i % 2] });
  } finally {
    isOver = true;
    await reading;
  }
  assert.ok(seen.size > 0, 'it was read meanwhile');
  assert.deepEqual([...seen].filter((text) => !whole.includes(text)), []);
});

test('written by several processes at the same moment: each call succeeds, and the script is that of one of them, whole', async (t) => {
  const place = await makePlace(t);
  const WRITERS = 6;
  const servers = Array.from({ length: WRITERS }, (_, i) => place.serverCalled(`server ${'of a version '.repeat(i)}${i}.js`));
  // Each round has a folder of its own, that nobody made yet. In each second one all have the same server.
  const rounds = Array.from({ length: 40 }, (_, i) => ({
    dir: path.join(place.dir, `round ${i}`),
    serverOf: (writer) => servers[i % 2 ? 0 : writer],
  }));
  // Before each round the writers meet: none begins it before all of them came to it.
  const meeting = await temporaryFolder(t);
  const writers = await Promise.all(servers.map((_, writer) =>
    startChild(t, 'writeLaunchers', {
      calls: rounds.map(({ dir, serverOf }) => ({ dir, program: place.program, server: serverOf(writer) })),
      meeting,
      writers: WRITERS,
      writer,
    })));
  for (const { go } of writers) go();
  const answers = await Promise.all(writers.map(({ done }) => done()));
  assert.deepEqual(answers.flat().flatMap(({ error }) => error ?? []), [], 'the calls that failed');
  const late = answers.flatMap((ofWriter, writer) => ofWriter.flatMap(({ endedBefore }, round) => (endedBefore > 0 ? [{ writer, round, endedBefore }] : [])));
  assert.deepEqual(late, [], 'the writers that came to a round when another one had ended it already: they did not write at once');

  for (const [i, { dir, serverOf }] of rounds.entries()) {
    const file = path.join(dir, 'bin', 'tools.sh');
    const found = fs.readFileSync(file, 'utf8');
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['tools.sh'], `round ${i}: nothing else is left in bin`);
    const beside = fs.readdirSync(dir).filter((name) => name !== 'bin');
    assert.ok(beside.length > 0 && beside.every((name) => name.endsWith('.lock')), `round ${i}: the lock is beside bin: ${beside}`);

    // What each of them writes when it is alone.
    const alone = [];
    for (const server of new Set(servers.map((_, writer) => serverOf(writer)))) {
      await write({ dir, program: place.program, server });
      alone.push(fs.readFileSync(file, 'utf8'));
    }
    assert.equal(new Set(alone).size, i % 2 ? 1 : WRITERS);
    for (const text of [found, ...answers.map((ofWriter) => ofWriter[i].text)]) {
      assert.ok(alone.includes(text), `round ${i}: the script of none of them:\n${text}`);
    }
    assert.deepEqual(answers.map((ofWriter) => ofWriter[i].file), servers.map(() => file), `round ${i}: the path`);
  }
});

test('the server is gone: the script says on standard error that the plugin is not installed, and fails', async (t) => {
  const place = await makePlace(t, ODD);
  const file = await write(place);
  fs.rmSync(place.server);
  const { code, signal, stdout, stderr } = await run(t, file, { input: 'a request\n' });
  assert.match(stderr, /plugin[^]*\b(not|no longer)\b[^]*\binstalled/i);
  assert.equal(stdout, '', 'nothing on standard output');
  assert.ok(signal === null && code !== 0, `it ended with ${code ?? signal}`);
  assert.equal(place.report(), null, 'the program was not started');
});

test('the program or the server is gone: the script names a command that takes the tools from a bot, with the place for the bot', async (t) => {
  for (const gone of ['program', 'server']) {
    const place = await makePlace(t);
    const file = await write(place);
    fs.rmSync(place[gone]);
    const { code, stderr } = await run(t, file);
    assert.notEqual(code, 0, gone);
    assert.ok(stderr.includes('orca bot tools rm codespaces --bot'), `the ${gone} is gone: ${stderr}`);
  }
});

test('the commands: a shell reads them as the right arguments, and the path is quoted once more for Orca', async (t) => {
  const root = await temporaryFolder(t);
  const written = path.join(root, 'arguments');
  fs.writeFileSync(path.join(root, 'orca'), `#!/bin/sh\nprintf '%s\\0' orca "$@" >> '${written}'\n`, { mode: 0o755 });
  /** What a shell makes of a command line: a list of texts, as the program `orca` got them. */
  const readByShell = async (line) => {
    fs.rmSync(written, { force: true });
    const end = await run(t, '/bin/sh', { args: ['-c', line], env: { PATH: root, HOME: '/nowhere' } });
    assert.deepEqual(end, { code: 0, signal: null, stdout: '', stderr: '' }, `the shell ran: ${line}`);
    return fs.existsSync(written) ? fs.readFileSync(written, 'utf8').split('\0').slice(0, -1) : [];
  };

  for (const [dir, bot] of [
    ['/Users/octo/.codespaces-for-orca', 'ranger'],
    [`/Users/octo person/${ODD}/.codespaces-for-orca`, 'Ranger\'s "second" $HOME; two  words'],
  ]) {
    const { add, remove } = toolCommands({ dir, bot });
    const words = await readByShell(add);
    const forOrca = words[4];
    assert.deepEqual(words, ['orca', 'bot', 'tools', 'add', forOrca, '--bot', bot, '--name', 'codespaces']);
    // Orca takes this one argument apart as a command line of its own.
    assert.deepEqual(await readByShell(`orca ${forOrca}`), ['orca', `${dir}/bin/tools.sh`]);
    assert.deepEqual(await readByShell(remove), ['orca', 'bot', 'tools', 'rm', 'codespaces', '--bot', bot]);
  }
});
