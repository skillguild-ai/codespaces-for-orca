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
import { groupEnds, note, onStop } from './waiting.js';
import { atEnd, isAlive, temporaryFolder, until } from './world.js';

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

/** A folder on PATH that logs every command name run from /usr/bin or /bin, then execs the real one. */
export function folderLoggingCommands(root, logFile) {
  const folder = fs.mkdtempSync(path.join(root, 'cmds-'));
  const wrapper = path.join(folder, '.wrapper');
  fs.writeFileSync(
    wrapper,
    `#!/bin/sh\nname=\${0##*/}\nprintf '%s\\n' "$name" >> ${quoted(logFile)}\nif [ -x "/usr/bin/$name" ]; then exec "/usr/bin/$name" "$@"; fi\nexec "/bin/$name" "$@"\n`,
    { mode: 0o755 },
  );
  const linked = new Set(['.wrapper']);
  for (const from of ['/usr/bin', '/bin']) {
    for (const name of fs.readdirSync(from)) {
      if (linked.has(name)) continue;
      fs.symlinkSync(wrapper, path.join(folder, name));
      linked.add(name);
    }
  }
  return folder;
}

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

function processInspectionError(error) {
  if (error?.processInspectionUnavailable) return error;
  const code = error?.code;
  const denied = code === 'EPERM' || code === 'EACCES';
  const detail = denied ? `permission denied (${code})` : code ? `failed (${code})` : 'failed';
  const wrapped = new Error(
    `Process inspection prerequisite unavailable: ps ${detail}: ${error?.message ?? String(error)}. Connection tests require permission to inspect processes with ps.`,
    { cause: error },
  );
  wrapped.processInspectionUnavailable = true;
  if (code !== undefined) wrapped.code = code;
  return wrapped;
}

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

async function inspectProcesses(listProcesses) {
  try {
    return await listProcesses();
  } catch (error) {
    throw processInspectionError(error);
  }
}

/** Processes that are still there: of this family, or with the temporary folder in their command. */
async function leftOf(root, family = new Map(), self = null, listProcesses = allProcesses) {
  return (await inspectProcesses(listProcesses)).filter(
    ({ pid, command }) => command.includes(root) || family.get(pid) === command || (pid === self && command.includes('connect.sh')),
  );
}

function makeGhProber(small, callsFrom = 0) {
  const probed = new Set();
  return () => {
    if (!small) return;
    const calls = small.calls().slice(callsFrom);
    for (const { pid } of calls) {
      if (!probed.has(pid)) {
        probed.add(pid);
        try {
          process.kill(pid, 'SIGUSR1');
        } catch {}
      }
    }
    const watchedPids = new Set(calls.map(({ pid }) => pid));
    const survived = small.survived().filter(({ pid }) => watchedPids.has(pid));
    assert.deepEqual(
      survived.map(({ pid }) => pid),
      [],
      `gh process survived after connect.sh ended: ${survived.map(({ pid }) => pid).join(', ')}`,
    );
  };
}

async function assertNothingLeft(root, family = new Map(), small = null, callsFrom = 0, listProcesses = allProcesses) {
  const probeAndCheck = makeGhProber(small, callsFrom);
  await until(async () => {
    probeAndCheck();
    return (await leftOf(root, family, null, listProcesses)).length === 0;
  }, 'the end of all processes');
  probeAndCheck();
}

// One look at the processes for all runs sharing a process-inspection source, a few times each second.
// Custom `listProcesses` sources get their own watcher so injected failures never affect sibling tests.
const watchers = new Map();
function watcherFor(listProcesses) {
  let state = watchers.get(listProcesses);
  if (!state) {
    state = { watched: new Set(), watching: false };
    watchers.set(listProcesses, state);
  }
  return state;
}

async function watchFamilies(listProcesses) {
  const state = watcherFor(listProcesses);
  if (state.watching) return;
  state.watching = true;
  try {
    while (state.watched.size > 0) {
      let all;
      try {
        all = await inspectProcesses(listProcesses);
      } catch (error) {
        const failed = [...state.watched];
        state.watched.clear();
        for (const run of failed) run.failWatch(error);
        return;
      }
      for (const run of state.watched) run.noteFamily(all);
      if (state.watched.size > 0) await pause(200);
    }
  } finally {
    state.watching = false;
    if (state.watched.size === 0 && listProcesses !== allProcesses) {
      watchers.delete(listProcesses);
    }
  }
}

// Node gives a child sockets, and a named pipe of macOS does not always tell Node its end. ssh
// gives the script real pipes as its input and output: so does this, with a `cat` on each side
// that stands for ssh. Its standard error ssh may pass on from its own; here it is a third pipe,
// so that the test can read it. None of the three has a name: on macOS a `cat` that reads a named
// pipe can, rarely, wait for ever after its last writer closed it (issue 35). What the script says
// goes to the files `out` and `errors`; `out.end` and `errors.end` are there when nobody holds that
// stream any more and all of it is in the file. Inside, fd 4 is the way to `out`, while the
// script's standard error goes to the `cat` of `errors`; the shell in between keeps `out` open
// until `errors` has ended. The words come from a file, so that no process but the script has the
// temporary folder in its command.
const launcher = (at, words, leave) => `exec 2>/dev/null
as() { exec /bin/sh -c 'echo $$ > "$0.new"; mv "$0.new" "$0"; cd /; exec "$@"' "$@"; }
script() { as ${quoted(at('script'))} ${words.map(quoted).join(' ')}; }
(as ${quoted(at('reader'))} cat) | {
  {
    ${leave ? `exec 3<&0; /bin/sh -c 'echo $PPID' > ${quoted(at('starter'))}; script <&3 3<&- 2>&1 >&4 4>&- &` : `(script) 2>&1 >&4 4>&-; echo $? > ${quoted(at('code.new'))}; mv ${quoted(at('code.new'))} ${quoted(at('code'))}`}
  } | { cat > ${quoted(at('errors'))}; : > ${quoted(at('errors.end'))}; } >/dev/null 4>&-
} 4>&1 | { (as ${quoted(at('writer'))} cat) > ${quoted(at('out'))}; : > ${quoted(at('out.end'))}; }
`;

function killNow(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {} // it ended by itself
}

/** One temporary place. `odd` puts the records and `gh` into a folder with this name. */
export async function makePlace(t, { odd = '', listProcesses = allProcesses } = {}) {
  const root = await temporaryFolder(t);
  const cleanups = [];
  // Registered after temporaryFolder(t): atEnd runs last-in-first-out, so these run before `root`
  // is removed and every later cleanup, sibling place, and folder still runs if one throws.
  atEnd(t, async () => {
    let firstError = null;
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  });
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
      survived: () => lines().filter((line) => line.event === 'survived'),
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
      const callsFrom = small.calls().length;
      const startedFrom = small.started().length;
      const statusFile = path.join(root, `proxy-status-${cleanups.length}`);
      const child = spawn(
        '/bin/sh',
        [
          '-c',
          'cat | { /bin/sh -c "$1"; printf "%s\\n" "$?" > "$2.new"; mv "$2.new" "$2"; } | cat',
          'sh',
          `exec ${asSshUsesIt(command, says, host)}`,
          statusFile,
        ],
        {
          env: { PATH: SHORT_PATH, HOME: path.join(root, 'home'), TMPDIR: root },
          stdio: ['pipe', 'pipe', 'pipe'],
          detached: true,
        },
      );
      let closed = false;
      let proxyInspectionReported = false;
      cleanups.push(async () => {
        if (!closed) killNow(-child.pid);
        try {
          for (const { pid } of await leftOf(root, new Map(), null, listProcesses)) killNow(pid);
        } catch (error) {
          if (!proxyInspectionReported) throw error;
        }
      });
      const out = [];
      let errors = '';
      child.stdout.on('data', (piece) => out.push(piece));
      child.stderr.on('data', (piece) => (errors += piece));
      child.once('close', () => (closed = true));
      child.stdin.on('error', () => {});
      child.stdin.write(bytes);
      await until(
        () => Buffer.concat(out).length >= bytes.length || closed || fs.existsSync(statusFile),
        'all bytes to come back or the proxy command to end',
      );
      child.stdin.end();
      await until(() => closed, 'the command to end');
      const all = Buffer.concat(out);
      assert.ok(all.length >= bytes.length, `the command gave ${all.length} of ${bytes.length} bytes, and said: ${errors}`);
      try {
        await assertNothingLeft(root, new Map(), small, callsFrom, listProcesses);
      } catch (error) {
        if (error?.processInspectionUnavailable) proxyInspectionReported = true;
        throw error;
      }
      return all;
    },

    // ---- the script ----

    /**
     * Starts bin/connect.sh as ssh does: its standard input and output are pipes. With `leave`,
     * the process that started it ends at once, while the pipes stay open.
     */
    async start({
      env = {},
      leave = false,
      script = SCRIPT,
      clock,
      tick = false,
      trace = tick || clock !== undefined,
      limitSeconds,
      maxRounds,
      roundSeconds,
    } = {}) {
      const folder = path.join(root, `run-${cleanups.length}`);
      fs.mkdirSync(folder);
      const at = (name) => path.join(folder, name);
      const temporary = path.join(root, 'temporary');
      fs.mkdirSync(temporary, { recursive: true });
      const callsFrom = small.calls().length;
      const startedFrom = small.started().length;
      const seamEnv = {};
      const clockFile = clock !== undefined ? at('clock') : null;
      let apiPipeFd = null;
      if (clockFile) {
        fs.writeFileSync(clockFile, `${clock}\n`);
        seamEnv.CODESPACES_FOR_ORCA_CLOCK = clockFile;
        const apiPipe = at('api-tick');
        execFileSync('mkfifo', ['-m', '600', apiPipe]);
        apiPipeFd = fs.openSync(apiPipe, fs.constants.O_RDWR);
        seamEnv.CODESPACES_FOR_ORCA_CONNECT_API_PIPE = apiPipe;
      }
      const traceFile = trace ? at('trace') : null;
      if (traceFile) {
        fs.writeFileSync(traceFile, '');
        seamEnv.CODESPACES_FOR_ORCA_CONNECT_TRACE = traceFile;
      }
      let tickFd = null;
      if (tick) {
        const tickFile = at('tick');
        execFileSync('mkfifo', ['-m', '600', tickFile]);
        tickFd = fs.openSync(tickFile, fs.constants.O_RDWR);
        seamEnv.CODESPACES_FOR_ORCA_CONNECT_TICK = tickFile;
      }
      if (limitSeconds !== undefined) seamEnv.CODESPACES_FOR_ORCA_CONNECT_LIMIT_SECONDS = String(limitSeconds);
      if (maxRounds !== undefined) seamEnv.CODESPACES_FOR_ORCA_CONNECT_MAX_ROUNDS = String(maxRounds);
      if (roundSeconds !== undefined) seamEnv.CODESPACES_FOR_ORCA_CONNECT_ROUND_SECONDS = String(roundSeconds);

      const words = ['/bin/bash', script, place.recordFile, NAME, small.gh, key];
      for (const name of ['out', 'errors']) fs.writeFileSync(at(name), '');
      fs.writeFileSync(at('launch.sh'), launcher(at, words, leave));
      const startedAt = Date.now();
      const child = spawn('/bin/sh', ['./launch.sh'], {
        cwd: folder,
        env: { PATH: SHORT_PATH, HOME: path.join(root, 'home'), TMPDIR: temporary, ...seamEnv, ...env },
        stdio: ['pipe', 'ignore', 'ignore'],
        detached: true,
      });
      const childClosed = new Promise((resolve) => child.once('close', resolve));
      const disarmStop = onStop(() => {
        if (child.pid) killNow(-child.pid);
      });
      child.stdin.on('error', () => {}); // the script may be gone
      const pidOf = async (name) =>
        Number(await until(() => fs.existsSync(at(name)) && fs.readFileSync(at(name), 'utf8').trim(), `the start of the ${name}`));
      let pid;
      let reader;
      let writer;
      try {
        [pid, reader, writer] = await Promise.all(['script', 'reader', 'writer'].map(pidOf));
      } catch (error) {
        if (child.pid) killNow(-child.pid);
        child.stdin.destroy();
        for (const fd of [tickFd, apiPipeFd]) {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {}
          }
        }
        await childClosed;
        if (child.pid) await groupEnds(child.pid, 'the end of the launcher process group');
        disarmStop();
        throw error;
      }
      let exited = null;
      const isOver = () => {
        const over = leave ? !isAlive(pid) : fs.existsSync(at('code'));
        if (over) exited ??= { code: leave ? null : Number(fs.readFileSync(at('code'), 'utf8')), ms: Date.now() - startedAt };
        return exited;
      };

      const isReadToTheEnd = () => ['out.end', 'errors.end'].every((name) => fs.existsSync(at(name)));
      // For the note of a wait that does not end. Neither says who holds which stream: an end marker can wait for
      // the other stream (see the launcher), and the processes are only those that a look at them saw. Only pids,
      // so that no path or argument of a command goes into a log.
      const markersPending = () => ['out.end', 'errors.end'].filter((name) => !fs.existsSync(at(name))).join(' and ');
      const observedLive = () => [...run.family.keys()].filter(isAlive).join(', ') || 'none';
      const isSilent = () => Boolean(isOver()) && isReadToTheEnd();
      const length = () => fs.statSync(at('out')).size;
      const said = () => `it said: ${run.errors.trim() || 'nothing'}`;
      let ticksSent = 0;
      let watchError = null;
      let runInspectionReported = false;
      const lookWaiters = new Set();
      const settleWaiters = () => {
        for (const waiter of [...lookWaiters]) {
          if (watchError) {
            lookWaiters.delete(waiter);
            waiter.reject(watchError);
          } else if (run.looks >= waiter.enough) {
            lookWaiters.delete(waiter);
            waiter.resolve();
          }
        }
      };
      const probeAndCheckGh = makeGhProber(small, callsFrom);
      const readTrace = () => (traceFile && fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean) : []);
      const run = {
        pid,
        startedAt,
        isOver,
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

        setClock(seconds) {
          assert.ok(clockFile, 'setClock requires start({ clock })');
          const next = `${clockFile}.new`;
          fs.writeFileSync(next, `${seconds}\n`);
          fs.renameSync(next, clockFile);
        },
        trace: readTrace,
        apiRounds: () => readTrace().filter((line) => line.startsWith('api ')).length,
        pauses: () => readTrace().filter((line) => line === 'pause').length,
        async waitForApiRound(n) {
          await until(() => {
            if (run.apiRounds() >= n) return true;
            assert.ok(!isOver(), `the script ended before api round ${n} (saw ${run.apiRounds()}); ${said()}`);
            return false;
          }, `api round ${n}`);
        },
        async stepApi() {
          assert.ok(apiPipeFd !== null, 'stepApi requires start({ clock })');
          const before = run.apiRounds();
          fs.writeSync(apiPipeFd, '\n');
          await until(
            () => run.apiRounds() > before || isOver() || small.started().slice(startedFrom).includes('codespace ssh'),
            `api round past ${before}`,
          );
        },
        async waitForPause(n) {
          await until(() => {
            if (run.pauses() >= n) return true;
            assert.ok(!isOver(), `the script ended before pause ${n} (saw ${run.pauses()}); ${said()}`);
            return false;
          }, `pause ${n}`);
        },
        tickPause() {
          assert.ok(tickFd !== null, 'tickPause requires start({ tick: true })');
          fs.writeSync(tickFd, '\n');
          ticksSent += 1;
        },
        async stepRounds(n) {
          const start = Math.max(1, run.pauses());
          await run.waitForPause(start);
          for (let i = 1; i <= n; i += 1) {
            run.tickPause();
            await run.waitForPause(start + i);
          }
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
          settleWaiters();
        },
        failWatch(error) {
          watchError ??= error;
          settleWaiters();
        },
        /** Waits for so many more looks at the processes of the script. */
        async lookedAt(times) {
          if (watchError) {
            runInspectionReported = true;
            throw watchError;
          }
          const enough = run.looks + times;
          const done = note('more looks at the processes');
          try {
            await new Promise((resolve, reject) => {
              lookWaiters.add({ enough, resolve, reject });
            });
          } catch (error) {
            runInspectionReported = true;
            throw error;
          } finally {
            done();
          }
        },

        /** The script ended, and what it said is all there. */
        isSilent,
        /**
         * Waits for the script to end and for all of its output to be read: gives { code, ms }.
         */
        async ends(what, { flushTicks = false, forbidPause = false, forbidConnect = false } = {}) {
          const checkNoConnect = () => {
            if (!forbidConnect) return;
            const started = small.started().slice(startedFrom);
            assert.ok(
              !started.includes('codespace ssh'),
              `the script started a connection instead of ending after ${what}: ${started.join(', ')}`,
            );
          };
          await until(() => {
            if (forbidPause) {
              assert.equal(run.pauses(), 0, `the script paused before ending after ${what}`);
            }
            checkNoConnect();
            if (isOver()) return true;
            if (flushTicks && tickFd !== null) {
              const seen = run.pauses();
              while (ticksSent < seen) run.tickPause();
            }
            return false;
          }, () => `the end of the script after ${what}; ${said()}`);
          if (forbidPause) {
            assert.equal(run.pauses(), 0, `the script paused before ending after ${what}`);
          }
          checkNoConnect();
          await until(() => {
            probeAndCheckGh();
            return isReadToTheEnd();
          }, () => `all that the script said; end markers pending: ${markersPending()}; observed live PIDs of the script: ${observedLive()}`);
          probeAndCheckGh();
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
          try {
            await assertNothingLeft(root, run.family, small, callsFrom, listProcesses);
          } catch (error) {
            if (error?.processInspectionUnavailable) runInspectionReported = true;
            throw error;
          }
          assert.ok(isReadToTheEnd(), 'the end of its output, which something still holds open');
          assert.deepEqual(fs.readdirSync(temporary), [], 'no temporary file is left');
        },
      };
      cleanups.push(async () => {
        const state = watcherFor(listProcesses);
        state.watched.delete(run);
        let cleanupError = null;
        try {
          for (const left of await leftOf(root, run.family, pid, listProcesses)) killNow(left.pid);
        } catch (error) {
          cleanupError = error;
        }
        // Terminate the whole launcher process group (script, pipe cats, and any hanging descendants)
        // even when process inspection failed and run.family is empty.
        if (child.pid) killNow(-child.pid);
        if (cleanupError) {
          for (const familyPid of run.family.keys()) killNow(familyPid);
        }
        child.kill('SIGKILL');
        child.stdin.destroy(); // so that the two `cat` end
        for (const fd of [tickFd, apiPipeFd]) {
          if (fd !== null) {
            try {
              fs.closeSync(fd);
            } catch {}
          }
        }
        await childClosed;
        if (child.pid) await groupEnds(child.pid, 'the end of the launcher process group');
        disarmStop();
        if (state.watched.size === 0 && !state.watching && listProcesses !== allProcesses) {
          watchers.delete(listProcesses);
        }
        const unreported = cleanupError ?? watchError;
        if (unreported && !runInspectionReported) throw unreported;
      });
      if (leave) {
        const starter = await pidOf('starter');
        await until(() => !isAlive(starter), 'the process that started the script to end');
      }
      watcherFor(listProcesses).watched.add(run);
      watchFamilies(listProcesses);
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
