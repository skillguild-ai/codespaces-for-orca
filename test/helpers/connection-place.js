// What the tests of the connection share: a temporary folder with an SSH configuration, records
// and a stand-in for `gh`; what the real `ssh -G -F <file>` says; and a run of the connection
// script the way ssh runs it, with an eye on every process that comes from it.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCore } from '../../core/index.js';
import { openRecords } from '../../core/records.js';
import { note } from './waiting.js';
import { isAlive, temporaryFolder, until } from './world.js';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
export const SCRIPT = here('../../bin/connect.sh');
/** What an app gets that was started from the Finder. */
const SHORT_PATH = '/usr/bin:/bin';

export const ID = 87654321;
export const NAME = 'hello-x5v7wq9r';
export const HOST = 'cs-one';

/** A folder with a `cksum` that does this, to stand first on the PATH. `real` in it is the one of the system. */
export function folderWithCksum(root, does) {
  const folder = fs.mkdtempSync(path.join(root, 'cksum-'));
  fs.writeFileSync(path.join(folder, 'cksum'), `#!/bin/sh\nreal() { /usr/bin/cksum "$@"; }\n${does}\n`, { mode: 0o755 });
  return folder;
}
/** It gives the sum, and fails all the same. */
export const CKSUM_FAILS = 'real "$@"\nexit 1';

const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;

/** Bytes that look like chance, every value among them, the same ones each time. */
export function manyBytes(length, seed = 1) {
  const bytes = Buffer.alloc(length);
  let state = seed;
  for (let i = 0; i < length; i += 1) {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    bytes[i] = state >>> 16;
  }
  return bytes;
}

/** The same bytes. Says where they part, not all of them. */
export function assertSameBytes(actual, expected, what) {
  if (actual.equals(expected)) return;
  let i = 0;
  while (i < actual.length && actual[i] === expected[i]) i += 1;
  const near = (bytes) => JSON.stringify(bytes.subarray(Math.max(0, i - 20), i + 40).toString('latin1'));
  assert.fail(`${what}: ${actual.length} bytes instead of ${expected.length}, other from byte ${i} on: ${near(actual)} instead of ${near(expected)}`);
}

/** Waits for a condition with a limit of its own, where the limit is a part of what is asked. */
export async function within(ms, condition, what) {
  const giveUpAt = Date.now() + ms;
  for (;;) {
    const value = await condition();
    if (value) return value;
    assert.ok(Date.now() < giveUpAt, `not within ${ms / 1000} seconds: ${what}`);
    await pause(20);
  }
}

/** What the real ssh says that holds for a host. `get(setting)` gives all its values. */
export function sshSays(file, host) {
  const text = execFileSync('ssh', ['-G', '-F', file, host], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = text.split('\n').map((line) => /^(\S+) ?(.*)$/.exec(line)).filter(Boolean);
  return {
    text,
    get: (setting) => lines.filter(([, name]) => name.toLowerCase() === setting).map(([, , value]) => value),
  };
}

/** The value as ssh uses it: it puts something in for each `%` and a letter, and ends at one it does not know. */
export function asSshUsesIt(value, says = null, host = HOST) {
  const get = (setting) => says?.get(setting)[0];
  const known = { '%': '%', n: host, h: get('hostname') ?? host, r: get('user') ?? 'vscode', p: get('port') ?? '22' };
  return value.replace(/%([^]?)/g, (found, letter) => {
    assert.ok(Object.hasOwn(known, letter), `ssh would end here: unknown key "${found}" in ${value}`);
    return known[letter];
  });
}

// ---- processes ----

async function allProcesses() {
  const text = await new Promise((resolve, reject) =>
    execFile('ps', ['-axwwo', 'pid=,ppid=,stat=,command='], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout)),
  );
  return text
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line))
    .filter((found) => found && !found[3].startsWith('Z')) // one that is dead and not yet fetched
    .map(([, pid, parent, , command]) => ({ pid: Number(pid), parent: Number(parent), command }));
}

/** Processes that are still there: of this family, or with the temporary folder in their command. */
async function leftOf(root, family = new Map(), self = null) {
  return (await allProcesses()).filter(
    ({ pid, command }) => command.includes(root) || family.get(pid) === command || (pid === self && command.includes('connect.sh')),
  );
}

async function assertNothingLeft(root, family, limit = 3_000) {
  let left;
  await within(limit, async () => (left = await leftOf(root, family)).length === 0, 'the end of all processes').catch(() => {
    assert.fail(`processes are left: ${left.map(({ pid, command }) => `${pid} ${command}`).join(' | ')}`);
  });
}

// One look at the processes for all runs of this file together, a few times each second.
const watched = new Set();
let watching = false;
async function watchFamilies() {
  if (watching) return;
  watching = true;
  try {
    while (watched.size > 0) {
      const all = await allProcesses();
      for (const run of watched) run.noteFamily(all);
      await pause(200);
    }
  } finally {
    watching = false;
  }
}

// Node gives a child sockets, and a named pipe of macOS does not always tell Node its end. ssh
// gives real pipes: so does this, with a `cat` on each side that stands for ssh. What the script
// says goes to the files `out` and `errors`; `out.end` and `errors.end` are there when nobody
// holds that stream any more and all of it is in the file. The words come from a file, so that
// no process but the script has the temporary folder in its command.
const launcher = (at, words, leave) => `exec 2>/dev/null
as() { exec /bin/sh -c 'echo $$ > "$0.new"; mv "$0.new" "$0"; cd /; exec "$@"' "$@"; }
script() { as ${quoted(at('script'))} ${words.map(quoted).join(' ')} 2> ${quoted(at('errors.pipe'))}; }
mkfifo ${quoted(at('errors.pipe'))}
{ cat < ${quoted(at('errors.pipe'))} > ${quoted(at('errors'))}; : > ${quoted(at('errors.end'))}; } &
(as ${quoted(at('reader'))} cat) | {
  ${leave ? `exec 3<&0; /bin/sh -c 'echo $PPID' > ${quoted(at('starter'))}; script <&3 3<&- &` : `(script); echo $? > ${quoted(at('code.new'))}; mv ${quoted(at('code.new'))} ${quoted(at('code'))}`}
} | { (as ${quoted(at('writer'))} cat) > ${quoted(at('out'))}; : > ${quoted(at('out.end'))}; }
`;

/** So long may something that the script left behind live on, or hold its output open. */
const LEFT_BEHIND = 3_000;

function killNow(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {} // it ended by itself
}

/** One temporary place. `odd` puts the records and `gh` into a folder with this name. */
export async function makePlace(t, { odd = '' } = {}) {
  const cleanups = [];
  // Before the folder goes: hooks run in the order in which they were made.
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const root = await temporaryFolder(t);
  const recordsDir = path.join(root, odd, 'records');
  const sshConfig = path.join(root, 'home', '.ssh', 'config');
  fs.mkdirSync(path.dirname(sshConfig), { recursive: true, mode: 0o700 });

  /** A `gh` with a list of calls and a behaviour of its own. */
  function makeGh(folderName) {
    const folder = path.join(root, odd, folderName);
    fs.mkdirSync(folder, { recursive: true });
    const gh = path.join(folder, 'gh');
    const words = [process.execPath, here('gh-connection-stand-in.js'), folder].map(quoted);
    // Node takes a while to start. A call that is ended before that shows only in `started`.
    const started = path.join(folder, 'started');
    fs.writeFileSync(started, '');
    fs.writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' "$1 $2" >> ${quoted(started)}\nexec ${words.join(' ')} "$@"\n`, { mode: 0o755 });
    const log = path.join(folder, 'calls.jsonl');
    fs.writeFileSync(log, '');
    const lines = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const calls = (kind) => lines().filter((line) => line.event === 'call' && (!kind || line.kind === kind));
    const behave = (change) => {
      const usual = { state: 'Available', api: 'answer', apiExit: 0, apiError: '', connection: 'echo', sshExit: 0, ignoresSignals: false };
      fs.writeFileSync(path.join(folder, 'behaviour.json'), JSON.stringify({ ...usual, ...change }));
    };
    behave({});
    return {
      gh, folder, lines, calls, behave,
      /** The first two words of each call, written before anything else. */
      started: () => fs.readFileSync(started, 'utf8').split('\n').filter(Boolean),
      asks: () => calls('api'),
      connections: () => calls('ssh'),
      release: () => fs.writeFileSync(path.join(folder, 'release'), ''),
      says: (bytes) => fs.writeFileSync(path.join(folder, 'says.bin'), bytes),
    };
  }
  const small = makeGh('small gh');
  const key = path.join(recordsDir, 'ssh-key');

  const place = {
    root, recordsDir, sshConfig, key, makeGh, small,
    gh: small.gh,

    // ---- the records ----
    recordFile: path.join(recordsDir, `${ID}.json`),
    /** Written the way the plugin writes them. */
    setPower: (power, more = {}) => openRecords(recordsDir).change(ID, () => ({ id: ID, name: NAME, power, ...more })),
    writeRecord(text) {
      fs.mkdirSync(recordsDir, { recursive: true });
      fs.writeFileSync(place.recordFile, text);
    },

    // ---- the core ----
    coreOptions: { recordsDir, gh: small.gh, sshConfig },
    connection(options = {}) {
      const { connection } = createCore({ ...place.coreOptions, ...options });
      assert.ok(connection, 'createCore() hands out "connection"');
      return connection;
    },
    codespace: (more = {}) => ({ id: ID, name: NAME, host: HOST, ...more }),
    write: (content) => fs.writeFileSync(sshConfig, content),
    read: () => fs.readFileSync(sshConfig),
    text: () => fs.readFileSync(sshConfig, 'latin1'),
    says: (host = HOST) => sshSays(sshConfig, host),

    /** A process of its own with one job of connection-child.js. */
    async child(job, options, env = {}) {
      const child = spawn(process.execPath, [here('connection-child.js'), job, JSON.stringify(options), String(process.pid)], {
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { ...process.env, ...env },
      });
      const said = [];
      let gone = false;
      const closed = new Promise((resolve) => child.once('close', resolve)).then(() => (gone = true));
      readline.createInterface({ input: child.stdout }).on('line', (line) => said.push(JSON.parse(line)));
      child.stdin.on('error', () => {});
      // What this child waits for by itself, beside the "done" that the test may wait for.
      if (job === 'watch') closed.then(note(`the watching child, which reads ${options.file} until the test makes ${options.stop}`));
      cleanups.push(async () => {
        child.kill('SIGKILL');
        await closed;
      });
      const hears = (word) =>
        until(() => {
          const line = said.find((each) => word in each);
          assert.ok(line || !gone, `the child ended and never said "${word}"`);
          return line;
        }, `the child says "${word}"`);
      await hears('ready');
      return { go: () => child.stdin.write('go\n'), hears, done: async () => (await hears('done')).done };
    },
    /** Calls of core.connection at the same moment, each in its own process. */
    async together(calls) {
      const children = await Promise.all(
        calls.map(([name, ...args]) => place.child('call', { core: place.coreOptions, name, args })),
      );
      for (const child of children) child.go();
      return Promise.all(children.map((child) => child.done()));
    },

    /**
     * The command that the real ssh takes from the configuration for this host, run the way ssh
     * runs it, through real pipes, with the short PATH: sends the bytes, waits until as many came
     * back, closes, and gives all that came back.
     */
    async throughProxyCommand(host, bytes) {
      const says = place.says(host);
      const [command] = says.get('proxycommand');
      assert.ok(command, `ssh finds a ProxyCommand for ${host}`);
      const child = spawn('/bin/sh', ['-c', 'cat | /bin/sh -c "$1" | cat', 'sh', `exec ${asSshUsesIt(command, says, host)}`], {
        env: { PATH: SHORT_PATH, HOME: path.join(root, 'home'), TMPDIR: root },
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      });
      let closed = false;
      cleanups.push(async () => {
        if (!closed) killNow(-child.pid);
        for (const { pid } of await leftOf(root)) killNow(pid);
      });
      const out = [];
      let errors = '';
      let errorAt = Infinity;
      child.stdout.on('data', (piece) => out.push(piece));
      child.stderr.on('data', (piece) => {
        errors += piece;
        errorAt = Math.min(errorAt, Date.now());
      });
      child.once('close', () => (closed = true));
      child.stdin.on('error', () => {});
      child.stdin.write(bytes);
      await until(() => {
        const { length } = Buffer.concat(out);
        // The first `cat` waits for its input, so an end of the command shows only in what it said.
        const over = closed || Date.now() > errorAt + 5_000;
        assert.ok(length >= bytes.length || !over, `the command gave ${length} of ${bytes.length} bytes, and said: ${errors}`);
        return length >= bytes.length;
      }, 'all bytes to come back');
      child.stdin.end();
      await until(() => closed, 'the command to end');
      await assertNothingLeft(root);
      return Buffer.concat(out);
    },

    // ---- the script ----

    /**
     * Starts bin/connect.sh as ssh does: its standard input and output are pipes. With `leave`,
     * the process that started it ends at once, while the pipes stay open.
     */
    async start({ env = {}, leave = false, script = SCRIPT } = {}) {
      const folder = path.join(root, `run-${cleanups.length}`);
      fs.mkdirSync(folder);
      const at = (name) => path.join(folder, name);
      const temporary = path.join(root, 'temporary');
      fs.mkdirSync(temporary, { recursive: true });
      const words = ['/bin/bash', script, place.recordFile, NAME, small.gh, key];
      for (const name of ['out', 'errors']) fs.writeFileSync(at(name), '');
      fs.writeFileSync(at('launch.sh'), launcher(at, words, leave));
      const startedAt = Date.now();
      const child = spawn('/bin/sh', ['./launch.sh'], {
        cwd: folder,
        env: { PATH: SHORT_PATH, HOME: path.join(root, 'home'), TMPDIR: temporary, ...env },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.stdin.on('error', () => {}); // the script may be gone
      const pidOf = async (name) =>
        Number(await until(() => fs.existsSync(at(name)) && fs.readFileSync(at(name), 'utf8').trim(), `the start of the ${name}`));
      const [pid, reader, writer] = await Promise.all(['script', 'reader', 'writer'].map(pidOf));
      let exited = null;
      const isOver = () => {
        const over = leave ? !isAlive(pid) : fs.existsSync(at('code'));
        if (over) exited ??= { code: leave ? null : Number(fs.readFileSync(at('code'), 'utf8')), ms: Date.now() - startedAt };
        return exited;
      };

      // Of one that left something behind, which holds the output open, the output has no end.
      const timeLeft = () => startedAt + exited.ms + LEFT_BEHIND - Date.now();
      const isReadToTheEnd = () => ['out.end', 'errors.end'].every((name) => fs.existsSync(at(name)));
      const isSilent = () => Boolean(isOver()) && (isReadToTheEnd() || timeLeft() <= 0);
      const length = () => fs.statSync(at('out')).size;
      const said = () => `it said: ${run.errors.trim() || 'nothing'}`;
      const run = {
        pid,
        startedAt,
        get errors() {
          return fs.readFileSync(at('errors'), 'utf8');
        },
        out: () => fs.readFileSync(at('out')),
        send: (bytes) => child.stdin.write(bytes),
        closeInput: () => child.stdin.end(),
        /** As when ssh is killed: both ends are gone at once. */
        hangUp() {
          killNow(reader);
          killNow(writer);
        },

        family: new Map(),
        looks: 0,
        noteFamily(all) {
          run.looks += 1;
          for (const { pid, command } of all) {
            if (run.family.has(pid)) run.family.set(pid, command); // it can become another program
          }
          for (let found = true; found; ) {
            found = false;
            for (const { pid, parent, command } of all) {
              if (pid !== run.pid && !run.family.has(pid) && (parent === run.pid || run.family.has(parent))) {
                run.family.set(pid, command);
                found = true;
              }
            }
          }
        },
        /** Waits for so many more looks at the processes of the script. */
        async lookedAt(times) {
          const enough = run.looks + times;
          await until(() => run.looks >= enough, 'more looks at the processes');
        },

        /** The script ended, and what it said is all there. */
        isSilent,
        /**
         * The script ends within this time, counted from now: gives { code, ms }, when all that it
         * said is there. Something left behind that holds the output open does not hold up this:
         * leavesNothing() finds it.
         */
        async ends(ms, what) {
          await within(ms, isOver, `the end of the script after ${what}`).catch((error) => {
            error.message += `; ${said()}`;
            throw error;
          });
          await until(isSilent, 'all that the script said');
          return exited;
        },
        receives: (expected) =>
          until(() => {
            const silent = isSilent(); // looked at first, so that nothing can come after it
            const received = length();
            if (received >= expected) return true;
            assert.ok(!silent, `the script ended with ${received} of ${expected} bytes; ${said()}`);
            return false;
          }, `${expected} bytes from the connection`),
        /** The bytes go through and come back, exactly, after what came before. */
        async echoes(bytes) {
          const before = length();
          run.send(bytes);
          await run.receives(before + bytes.length);
          assertSameBytes(run.out().subarray(before), bytes, 'what came back');
        },
        /** No process that came from the script is alive or holds its output, and no temporary file is there. */
        async leavesNothing() {
          await assertNothingLeft(root, run.family, Math.max(500, timeLeft()));
          await within(1_000, isReadToTheEnd, 'the end of its output, which something still holds open');
          assert.deepEqual(fs.readdirSync(temporary), [], 'no temporary file is left');
        },
      };
      cleanups.push(async () => {
        watched.delete(run);
        for (const left of await leftOf(root, run.family, pid)) killNow(left.pid);
        child.kill('SIGKILL');
        child.stdin.destroy(); // so that the two `cat` end
      });
      if (leave) {
        const starter = await pidOf('starter');
        await until(() => !isAlive(starter), 'the process that started the script to end');
      }
      watched.add(run);
      watchFamilies();
      return run;
    },
  };
  return place;
}

/** One with an entry that the core wrote and found good: without that the script connects nothing, whatever a record says. */
export async function makeCheckedPlace(t, options) {
  const place = await makePlace(t, options);
  await place.connection().add(place.codespace());
  return place;
}
