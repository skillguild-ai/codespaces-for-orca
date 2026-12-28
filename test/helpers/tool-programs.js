// Issue 53: what the tests of the start script of the tools share. Programs that can run the tool server and
// some that cannot, in made-up layouts of Orca and on a made-up PATH, and a start of the script as a bot's chat does it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { blockingProbe } from './blocking.js';
import { runToEnd } from './waiting.js';
import { atEnd, until } from './world.js';

/** The server of this copy of the plugin. */
export const SERVER = fileURLToPath(new URL('../../bin/server.js', import.meta.url));

const quoted = (word) => `'${word.replaceAll("'", "'\\''")}'`;
const NODE = quoted(process.execPath);
const PROGRAMS = {
  node: `exec ${NODE} "$@"`,
  // Electron opens as an app without that variable. Here it only writes that down.
  electron: `[ "$ELECTRON_RUN_AS_NODE" = 1 ] || { echo opened >> "$0.opened"; exit 0; }\nexec ${NODE} "$@"`,
  'does not start': null, // its interpreter is not there
  // As a Node before 22.5.
  'has no node:sqlite': `exec ${NODE} --no-experimental-sqlite "$@"`,
  'ends well and is no server': 'echo v26.0.0',
  // It writes down its process, so that a test can see its end.
  hangs: `echo $$ >> "$0.pids"\nexec ${NODE} -e 'setInterval(() => {}, 1e6)'`,
};
/** The kinds of program that cannot run the server, but for the one that hangs: each of those costs seconds. */
export const BAD = Object.keys(PROGRAMS).filter((kind) => !['node', 'electron', 'hangs'].includes(kind));

export function writeProgram(file, kind) {
  assert.ok(kind in PROGRAMS, kind);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, PROGRAMS[kind] === null ? '#!/nowhere/at/all\n' : `#!/bin/sh\n${PROGRAMS[kind]}\n`, { mode: 0o755 });
  return file;
}

/** Writes a program that notes each of its starts and takes a second before it goes on as one of this kind. Gives how often it was started. */
export function writeSlow(file, kind) {
  writeProgram(file, kind);
  const [shell, ...rest] = fs.readFileSync(file, 'utf8').split('\n');
  fs.writeFileSync(file, [shell, 'echo started >> "$0.starts"', '/bin/sleep 1', ...rest].join('\n'));
  return () => (fs.existsSync(`${file}.starts`) ? fs.readFileSync(`${file}.starts`, 'utf8').trim().split('\n').length : 0);
}

/** Writes a program that never answers nor ends. `started()` gives its processes, `alive()` those that still run. None outlives the test. */
export function writeHanging(t, file) {
  writeProgram(file, 'hangs');
  const started = () => (fs.existsSync(`${file}.pids`) ? fs.readFileSync(`${file}.pids`, 'utf8').trim().split('\n').map(Number) : []);
  const signal = (pid, name) => {
    try {
      return process.kill(pid, name);
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };
  const alive = () => started().filter((pid) => signal(pid, 0));
  atEnd(t, async () => {
    alive().forEach((pid) => signal(pid, 'SIGKILL'));
    await until(() => alive().length === 0, 'the end of the program that hangs');
  });
  return { started, alive };
}

/** Orca as it is installed on a system, below `folder`. Each of `programs` is a right choice; `opened()` are those that were started as an app. */
export function makeOrca(folder, layout, kind = 'electron') {
  const [resources, names] = {
    mac: ["Orca's.app/Contents/Resources", ["Orca's.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper", "Orca's.app/Contents/MacOS/Orca"]],
    linux: ["orca's folder/resources", ["orca's folder/orca-ide"]],
  }[layout];
  fs.mkdirSync(path.join(folder, resources), { recursive: true });
  const programs = names.map((name) => writeProgram(path.join(folder, name), kind));
  return { resources: path.join(folder, resources), programs, opened: () => programs.filter((file) => fs.existsSync(`${file}.opened`)) };
}

/** Until the end of the test the plugin finds only this: the folders of the PATH, and the resources that Orca names, or none. */
export function onlyThere(t, { PATH, resources }) {
  const wanted = { PATH: PATH.join(path.delimiter), ORCA_APP_RESOURCES_PATH: resources };
  const put = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const before = Object.fromEntries(Object.keys(wanted).map((name) => [name, process.env[name]]));
  atEnd(t, () => put(before));
  put(wanted);
}

/** Bun says so in `process.versions`, as Node says its own version there. Until the end of the test. */
export function pretendBun(t) {
  const versions = Object.getOwnPropertyDescriptor(process, 'versions');
  atEnd(t, () => Object.defineProperty(process, 'versions', versions));
  Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, bun: '1.3.0' } });
}

/** The program and the server that a script names. Null when there is no script, or one without them. */
export function namedIn(script) {
  if (!fs.existsSync(script)) return null;
  const text = fs.readFileSync(script, 'utf8');
  const [program, server] = ['program', 'server'].map((name) => new RegExp(`^${name}='(.*)'$`, 'm').exec(text)?.[1].replaceAll("'\\''", "'"));
  return program && server ? { program, server } : null;
}

/** The folder of the script can be read and not written, until the end of the test. Root can write it all the same. */
export const NO_RIGHTS = process.getuid?.() === 0 ? 'root can write everywhere' : false;
export function lockFolder(t, folder) {
  atEnd(t, () => fs.chmodSync(folder, 0o700));
  fs.chmodSync(folder, 0o500);
}

/**
 * Runs the script with an empty home folder, as a bot's chat does, and has the answer of the tool server to
 * `initialize`. Its input is closed after the question, so a server that works answers and ends. A server
 * that blocks in a call such as Atomics.wait fails, named by the probe (blocking.js). One that waits in any
 * other way and never ends is a hang that only the guard of the run stops (waiting.js).
 */
export async function assertAnswers(script, home) {
  fs.mkdirSync(home, { recursive: true });
  const notes = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'codespaces-for-orca-answers-'));
  try {
    const probe = blockingProbe(notes);
    const params = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a test', version: '1' } };
    const { status, stdout, stderr } = await runToEnd(script, [], {
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params })}\n`,
      env: { HOME: home, PATH: '/usr/bin:/bin', ...probe.env },
    });
    probe.assertNone(`the tool server started by ${script}`);
    assert.equal(status, 0, stderr);
    const lines = stdout.split('\n').filter(Boolean);
    assert.equal(lines.length, 1, `the server gave one answer, to initialize, before its input ended: ${JSON.stringify(stdout)}\n${stderr}`);
    let answer;
    try {
      answer = JSON.parse(lines[0]);
    } catch {
      assert.fail(`the answer to initialize is JSON: ${lines[0]}`);
    }
    assert.deepEqual([answer.id, answer.result?.serverInfo?.name], [1, 'codespaces'], `the answer to initialize: ${lines[0]}`);
  } finally {
    fs.rmSync(notes, { recursive: true, force: true });
  }
}
