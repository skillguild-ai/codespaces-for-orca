// Issue 46: the desktop HTTP 404 retry test and its sibling silent-desktop test in
// `test/core-forward.test.js` must wait until the SSH stand-in is actually listening on its Unix
// socket, not merely until the socket path appears on disk or an early readiness marker is written.
// When the socket path exists and refuses connections (`ECONNREFUSED`) before listening begins,
// retry counting must not begin before the stand-in's real `'listening'` event and those refused
// attempts must not consume the post-listen retry budget.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { noted, onStop } from './helpers/waiting.js';
import { atEnd } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TARGET_FILE = path.join('test', 'core-forward.test.js');
const REQUIRED_REFUSALS = 2;
const EARLY_START_REFUSALS_BEFORE_RELEASE = 3;

const TARGETS = [
  {
    label: 'HTTP 404 retry',
    name: 'there is another page than a good one: that is an error, nothing is left behind, and the next call begins anew',
  },
  {
    label: 'silent desktop',
    name: 'the desktop takes the connection and never answers: that is an error, nothing is left behind, and the next call begins anew',
  },
];

// ESM preload hook inherited by both the targeted `node --test` worker and the spawned
// `ssh-forward-stand-in.js` process. It controls real Unix socket bind/listen ordering at the
// Node/OS boundary, synchronously records the stand-in's real `'listening'` event on disk before
// any stand-in listen callback runs, observes real `ECONNREFUSED` socket errors and the test's
// listen/retry-count wait transitions, and tracks exact child-created temporary directories without
// nesting an extra TMPDIR layer above the socket path.
const LISTEN_ORDER_HOOK = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.FORWARD_LISTEN_ORDER_PORT);
const listenedFile = process.env.FORWARD_LISTEN_ORDER_LISTENED_FILE || '';
const childDirsFile = process.env.FORWARD_LISTEN_ORDER_DIRS_FILE || '';
const notesDir = process.env.CODESPACES_FOR_ORCA_NOTES || '';

if (Number.isInteger(port) && port > 0) {
  const scriptName = path.basename(process.argv[1] ?? '');

  const pathOf = (value) => {
    if (typeof value === 'string') return value;
    if (value instanceof URL) return fileURLToPath(value);
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    return '';
  };

  const origExistsSync = fs.existsSync;
  const origWriteFileSync = fs.writeFileSync;
  const origAppendFileSync = fs.appendFileSync;
  const origMkdtempSync = fs.mkdtempSync;
  const origConnect = net.Socket.prototype.connect;
  const origCreateConnection = net.connect;

  let coordinator = null;
  const sendToCoordinator = (msg) => {
    if (!coordinator) {
      coordinator = origCreateConnection({ host: '127.0.0.1', port });
      coordinator.on('error', () => {});
      coordinator.unref();
    }
    if (!coordinator.destroyed) {
      coordinator.write(\`\${JSON.stringify(msg)}\\n\`);
    }
  };

  const recordChildDir = (dir) => {
    const raw = pathOf(dir);
    if (!raw) return;
    if (childDirsFile) {
      try {
        origAppendFileSync.call(fs, childDirsFile, \`\${raw}\\n\`, 'utf8');
      } catch {}
    }
    sendToCoordinator({ type: 'child-dir', dir: raw });
  };

  // Record every child-created temporary directory synchronously in the same turn as creation so
  // outer cleanup removes only exact directories owned by this run without adding a wrapper TMPDIR.
  fs.mkdtempSync = function (prefix, options) {
    const dir = origMkdtempSync.call(this, prefix, options);
    recordChildDir(dir);
    return dir;
  };
  fs.mkdtemp = function (prefix, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'function' ? undefined : options;
    let dir;
    try {
      dir = origMkdtempSync.call(this, prefix, opts);
      recordChildDir(dir);
    } catch (err) {
      process.nextTick(cb, err);
      return;
    }
    process.nextTick(cb, null, dir);
  };
  fs.promises.mkdtemp = async function (prefix, options) {
    const dir = origMkdtempSync.call(fs, prefix, options);
    recordChildDir(dir);
    return dir;
  };

  if (scriptName === 'ssh-forward-stand-in.js') {
    const origListen = net.Server.prototype.listen;

    async function placeNonListeningSocket(socketPath) {
      const dir = path.dirname(socketPath);
      const tempBind = path.join(dir, '.b1');
      const tempMoved = path.join(dir, '.b2');
      fs.rmSync(tempBind, { force: true });
      fs.rmSync(tempMoved, { force: true });
      const tempServer = net.createServer();
      try {
        await new Promise((resolve, reject) => {
          tempServer.once('error', reject);
          origListen.call(tempServer, tempBind, resolve);
        });
        // Move the bound socket path out before closing the temporary server so the inode remains
        // on disk as a real, closed Unix domain socket that yields OS ECONNREFUSED on connect().
        fs.renameSync(tempBind, tempMoved);
        await new Promise((resolve, reject) => {
          tempServer.close((err) => (err ? reject(err) : resolve()));
        });
        fs.renameSync(tempMoved, socketPath);
      } catch (err) {
        fs.rmSync(tempBind, { force: true });
        fs.rmSync(tempMoved, { force: true });
        throw err;
      }
      if (!fs.lstatSync(socketPath).isSocket()) {
        throw new Error(\`expected Unix socket inode at \${socketPath}\`);
      }
    }

    net.Server.prototype.listen = function (...args) {
      const first = args[0];
      const socketPath = typeof first === 'string'
        ? first
        : (first && typeof first === 'object' && typeof first.path === 'string' ? first.path : null);
      if (!socketPath || !socketPath.endsWith('.sock')) {
        return origListen.apply(this, args);
      }

      const server = this;
      const conn = origCreateConnection({ host: '127.0.0.1', port });
      conn.on('error', () => {});
      const send = (msg) => {
        if (!conn.destroyed) conn.write(\`\${JSON.stringify(msg)}\\n\`);
      };

      const startRealListen = () => {
        // Prepend so the listening record is written synchronously BEFORE any listen callback
        // registered by the stand-in (via server.on('listening', ...) or server.listen(path, cb)).
        server.prependOnceListener('listening', () => {
          if (listenedFile) {
            origWriteFileSync.call(fs, listenedFile, String(process.pid), 'utf8');
          }
          send({ type: 'listening', socketPath });
          conn.end();
          conn.unref();
        });
        server.once('error', () => {
          conn.destroy();
        });
        origListen.apply(server, args);
      };

      let decided = false;
      let buffer = '';
      conn.setEncoding('utf8');
      conn.on('data', (chunk) => {
        buffer += chunk;
        for (let nl = buffer.indexOf('\\n'); nl !== -1; nl = buffer.indexOf('\\n')) {
          const raw = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          let msg;
          try {
            msg = JSON.parse(raw);
          } catch {
            continue;
          }
          if (!decided && msg.action === 'passthrough') {
            decided = true;
            conn.end();
            conn.unref();
            origListen.apply(server, args);
            continue;
          }
          if (!decided && msg.action === 'hold') {
            decided = true;
            placeNonListeningSocket(socketPath)
              .then(() => {
                send({ type: 'bound-not-listening', socketPath });
              })
              .catch((err) => {
                conn.destroy();
                server.emit('error', err);
              });
            continue;
          }
          if (msg.action === 'release') {
            try {
              fs.rmSync(socketPath, { force: true });
              startRealListen();
            } catch (err) {
              conn.destroy();
              server.emit('error', err);
            }
          }
        }
      });

      send({ type: 'standin-intercept', socketPath });
      return server;
    };
  } else {
    // Test worker observer: reports real ECONNREFUSED socket errors, the start of the listen wait
    // and retry-counting wait (via waiting.js notes), whether the stand-in had already emitted its
    // real 'listening' event when retry counting began, and negative fs.existsSync polls while
    // waiting for listening.
    const observedSockets = new WeakSet();
    const notesPrefix = notesDir ? (notesDir.endsWith(path.sep) ? notesDir : \`\${notesDir}\${path.sep}\`) : '';
    let listeningWaitStarted = false;
    let retryCountStarted = false;

    const socketTargetOf = (args) => {
      const first = args[0];
      if (typeof first === 'string') return first;
      if (Array.isArray(first)) {
        const opts = first[0];
        if (typeof opts === 'string') return opts;
        if (opts && typeof opts === 'object' && typeof opts.path === 'string') return opts.path;
      }
      if (first && typeof first === 'object' && typeof first.path === 'string') return first.path;
      return null;
    };

    net.Socket.prototype.connect = function (...args) {
      const target = socketTargetOf(args);
      if (typeof target === 'string' && target.endsWith('.sock') && !observedSockets.has(this)) {
        observedSockets.add(this);
        this.on('error', (err) => {
          if (err?.code === 'ECONNREFUSED') {
            sendToCoordinator({ type: 'econnrefused', socketPath: target });
          }
        });
      }
      return origConnect.apply(this, args);
    };

    fs.writeFileSync = function (target, data, ...rest) {
      const raw = pathOf(target);
      if (notesPrefix && raw.startsWith(notesPrefix)) {
        const text = typeof data === 'string' ? data : (Buffer.isBuffer(data) ? data.toString('utf8') : '');
        let notes = null;
        try {
          notes = JSON.parse(text);
        } catch {}
        if (Array.isArray(notes)) {
          if (!listeningWaitStarted && notes.some((entry) => entry === 'ssh to listen on its socket')) {
            listeningWaitStarted = true;
            sendToCoordinator({ type: 'listening-wait-started' });
          }
          if (!retryCountStarted && notes.some((entry) => typeof entry === 'string' && entry.startsWith('the desktop to be asked '))) {
            retryCountStarted = true;
            const listenedAtStart = Boolean(listenedFile) && origExistsSync.call(fs, listenedFile);
            sendToCoordinator({ type: 'retry-count-started', listenedAtStart });
          }
        }
      }
      return origWriteFileSync.call(this, target, data, ...rest);
    };

    fs.existsSync = function (target) {
      const result = origExistsSync.call(this, target);
      if (listeningWaitStarted && !retryCountStarted && result === false) {
        const raw = pathOf(target);
        if (raw && raw !== listenedFile && (!notesPrefix || !raw.startsWith(notesPrefix))) {
          sendToCoordinator({ type: 'poll-false' });
        }
      }
      return result;
    };
  }

  syncBuiltinESMExports();
}
`;

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function startCoordinator(t) {
  const sockets = new Set();
  const state = {
    heldStandIn: null,
    targetSocket: null,
    boundBeforeListen: false,
    released: false,
    listened: false,
    refusedBeforeListen: 0,
    listeningWaitStarted: false,
    refusalsAfterListenWait: 0,
    sawExistsPollDuringWait: false,
    polledFalseAfterRefusals: false,
    retryCountStarted: false,
    listenedWhenCountingStarted: null,
    refusalsAfterRetryCountStart: 0,
    childDirs: new Set(),
    events: [],
  };

  const maybeRelease = () => {
    if (!state.boundBeforeListen || state.released || !state.heldStandIn) return;
    let shouldRelease = false;
    if (state.retryCountStarted && !state.listenedWhenCountingStarted) {
      // Retry counting began before the stand-in actually emitted 'listening'. Keep refusing long
      // enough for the child's own retry-budget check (pauses > wanted) to fail too, then release
      // so the child cannot hang even if its own check were loosened.
      shouldRelease = state.refusalsAfterRetryCountStart >= EARLY_START_REFUSALS_BEFORE_RELEASE;
    } else if (state.listeningWaitStarted && state.refusalsAfterListenWait >= REQUIRED_REFUSALS) {
      // Require at least one negative poll AFTER the refusals whenever the listen wait polls
      // fs.existsSync, so an early readiness marker cannot slip past release on a delayed poll.
      shouldRelease = !state.sawExistsPollDuringWait || state.polledFalseAfterRefusals;
    }
    if (shouldRelease) {
      state.released = true;
      state.events.push('release');
      if (!state.heldStandIn.destroyed) {
        state.heldStandIn.write(`${JSON.stringify({ action: 'release' })}\n`);
      }
    }
  };

  const server = net.createServer((conn) => {
    sockets.add(conn);
    conn.on('error', () => {});
    conn.on('close', () => sockets.delete(conn));
    let buffer = '';
    conn.setEncoding('utf8');
    conn.on('data', (chunk) => {
      buffer += chunk;
      for (let nl = buffer.indexOf('\n'); nl !== -1; nl = buffer.indexOf('\n')) {
        const raw = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          continue;
        }

        if (msg.type === 'child-dir') {
          if (typeof msg.dir === 'string' && msg.dir) state.childDirs.add(msg.dir);
          continue;
        }

        if (msg.type === 'standin-intercept') {
          if (state.heldStandIn !== null || state.released) {
            conn.write(`${JSON.stringify({ action: 'passthrough' })}\n`);
          } else {
            state.heldStandIn = conn;
            state.targetSocket = msg.socketPath;
            state.events.push('standin-intercept');
            conn.write(`${JSON.stringify({ action: 'hold' })}\n`);
          }
          continue;
        }

        if (msg.type === 'bound-not-listening') {
          if (msg.socketPath === state.targetSocket) {
            state.boundBeforeListen = true;
            state.events.push('bound-not-listening');
            maybeRelease();
          }
          continue;
        }

        if (msg.type === 'listening-wait-started') {
          if (!state.listeningWaitStarted) {
            state.listeningWaitStarted = true;
            state.refusalsAfterListenWait = 0;
            state.polledFalseAfterRefusals = false;
            state.events.push('listening-wait-started');
            maybeRelease();
          }
          continue;
        }

        if (msg.type === 'poll-false') {
          if (state.listeningWaitStarted && !state.retryCountStarted) {
            state.sawExistsPollDuringWait = true;
            if (state.boundBeforeListen && state.refusalsAfterListenWait >= REQUIRED_REFUSALS) {
              state.polledFalseAfterRefusals = true;
              state.events.push('poll-false-after-refusals');
              maybeRelease();
            }
          }
          continue;
        }

        if (msg.type === 'retry-count-started') {
          if (!state.retryCountStarted) {
            state.retryCountStarted = true;
            state.listenedWhenCountingStarted = Boolean(msg.listenedAtStart);
            state.refusalsAfterRetryCountStart = 0;
            state.events.push(
              state.listenedWhenCountingStarted
                ? 'retry-count-started-after-listen'
                : 'retry-count-started-before-listen',
            );
            maybeRelease();
          }
          continue;
        }

        if (msg.type === 'econnrefused') {
          if (state.boundBeforeListen && !state.listened && msg.socketPath === state.targetSocket) {
            state.refusedBeforeListen += 1;
            state.events.push('econnrefused');
            if (state.listeningWaitStarted && !state.retryCountStarted) {
              state.refusalsAfterListenWait += 1;
            }
            if (state.retryCountStarted && !state.listenedWhenCountingStarted) {
              state.refusalsAfterRetryCountStart += 1;
            }
            maybeRelease();
          }
          continue;
        }

        if (msg.type === 'listening') {
          if (msg.socketPath === state.targetSocket) {
            state.listened = true;
            state.events.push('listening');
          }
        }
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const closeSync = () => {
    for (const sock of sockets) sock.destroy();
    sockets.clear();
    try {
      server.close();
    } catch {}
  };

  atEnd(t, async () => {
    for (const sock of sockets) sock.destroy();
    sockets.clear();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  return { port: server.address().port, state, closeSync };
}

async function assertPassesWhenSocketPathRefusesBeforeListen(t, target) {
  const folders = [];
  let childDirsFile = null;
  let recordedChildDirs = new Set();
  let childPid = null;
  let groupEnded = false;
  let closeCoordinatorSync = () => {};

  const endChildGroup = () => {
    if (groupEnded || childPid === null) return;
    groupEnded = true;
    try {
      process.kill(-childPid, 'SIGKILL');
    } catch {} // already gone
  };

  const cleanupOwnedDirsSync = () => {
    const owned = new Set();
    if (childDirsFile) {
      try {
        const raw = fs.readFileSync(childDirsFile, 'utf8');
        for (const line of raw.split('\n')) {
          const dir = line.trim();
          if (dir) owned.add(dir);
        }
      } catch {} // not created yet or already removed
    }
    for (const dir of recordedChildDirs) owned.add(dir);
    for (const dir of owned) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20 });
      } catch {}
    }
    for (const folder of [...folders].reverse()) {
      try {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20 });
      } catch {}
    }
  };

  // Register stop cleanup BEFORE creating any directory so SIGTERM/SIGINT during setup or run
  // synchronously kills the detached child process group, closes the coordinator, and removes
  // every directory owned by this test.
  const disarmStop = onStop(() => {
    endChildGroup();
    closeCoordinatorSync();
    cleanupOwnedDirsSync();
  });
  atEnd(t, disarmStop);
  atEnd(t, cleanupOwnedDirsSync);

  // Create and register the wrapper scratch folder in the same synchronous turn before any await.
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'codespaces-for-orca-'));
  folders.push(scratch);

  const notesDir = path.join(scratch, 'notes');
  fs.mkdirSync(notesDir);
  const listenedFile = path.join(scratch, 'standin-listened');
  childDirsFile = path.join(scratch, 'child-dirs.log');

  const coordinator = await startCoordinator(t);
  closeCoordinatorSync = coordinator.closeSync;
  recordedChildDirs = coordinator.state.childDirs;

  const hookFile = path.join(scratch, 'listen-order-hook.mjs');
  fs.writeFileSync(hookFile, LISTEN_ORDER_HOOK, 'utf8');

  const env = {
    ...process.env,
    CODESPACES_FOR_ORCA_NOTES: notesDir,
    FORWARD_LISTEN_ORDER_PORT: String(coordinator.port),
    FORWARD_LISTEN_ORDER_LISTENED_FILE: listenedFile,
    FORWARD_LISTEN_ORDER_DIRS_FILE: childDirsFile,
    NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${pathToFileURL(hookFile).href}`].filter(Boolean).join(' '),
    NO_COLOR: '1',
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.FORCE_COLOR;

  const args = [
    '--test',
    '--test-reporter=spec',
    `--test-name-pattern=^${escapeRegex(target.name)}$`,
    TARGET_FILE,
  ];
  const child = spawn(process.execPath, args, {
    cwd: REPO,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  childPid = child.pid;
  atEnd(t, endChildGroup);

  const chunks = { stdout: [], stderr: [] };
  child.stdout.on('data', (chunk) => chunks.stdout.push(chunk));
  child.stderr.on('data', (chunk) => chunks.stderr.push(chunk));

  const [code, signal] = await noted(
    new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode, exitSignal) => resolve([exitCode, exitSignal]));
    }),
    `child node --test run of core-forward ${target.label} test under socket bind-before-listen order`,
  );
  endChildGroup();

  const stdout = Buffer.concat(chunks.stdout).toString('utf8');
  const stderr = Buffer.concat(chunks.stderr).toString('utf8');
  const { state } = coordinator;
  const details = [
    `target=${target.label}`,
    `exit=${JSON.stringify({ code, signal })}`,
    `boundBeforeListen=${state.boundBeforeListen}`,
    `refusedBeforeListen=${state.refusedBeforeListen}`,
    `retryCountStarted=${state.retryCountStarted}`,
    `listenedWhenCountingStarted=${state.listenedWhenCountingStarted}`,
    `listened=${state.listened}`,
    `events=${JSON.stringify(state.events)}`,
    `stdout:\n${stdout}`,
    `stderr:\n${stderr}`,
  ].join('\n');

  if (state.retryCountStarted) {
    assert.equal(
      state.listenedWhenCountingStarted,
      true,
      `expected SSH stand-in to be listening before post-listen retry counting began\n${details}`,
    );
  }
  assert.equal(state.boundBeforeListen, true, `expected stand-in socket path to exist before listening\n${details}`);
  assert.equal(state.retryCountStarted, true, `expected targeted test to enter post-listen retry counting\n${details}`);
  assert.equal(
    state.listenedWhenCountingStarted,
    true,
    `expected SSH stand-in to be listening before post-listen retry counting began\n${details}`,
  );
  assert.ok(
    state.refusedBeforeListen >= REQUIRED_REFUSALS,
    `expected at least ${REQUIRED_REFUSALS} real ECONNREFUSED attempts before listening, got ${state.refusedBeforeListen}\n${details}`,
  );
  assert.equal(signal, null, `child test runner exited with signal\n${details}`);
  assert.equal(code, 0, `expected targeted core-forward ${target.label} test to pass cleanly\n${details}`);
  assert.equal(state.listened, true, `expected stand-in to begin listening after the ECONNREFUSED attempts\n${details}`);

  const boundIdx = state.events.indexOf('bound-not-listening');
  const listenIdx = state.events.indexOf('listening');
  const refusalsInWindow = state.events
    .slice(boundIdx + 1, listenIdx)
    .filter((event) => event === 'econnrefused').length;
  assert.ok(boundIdx >= 0 && listenIdx > boundIdx, `expected bound-not-listening before listening\n${details}`);
  assert.ok(
    refusalsInWindow >= REQUIRED_REFUSALS,
    `expected at least ${REQUIRED_REFUSALS} ECONNREFUSED events between socket path appearance and listening, got ${refusalsInWindow}\n${details}`,
  );

  assert.ok(stdout.includes(target.name), `expected targeted test name in output\n${details}`);
  assert.match(stdout, /^ℹ tests 1$/m, `expected exactly 1 test to run\n${details}`);
  assert.match(stdout, /^ℹ pass 1$/m, `expected 1 test to pass\n${details}`);
  assert.match(stdout, /^ℹ fail 0$/m, `expected 0 tests to fail\n${details}`);
  assert.match(stdout, /^ℹ cancelled 0$/m, `expected 0 tests cancelled\n${details}`);
  assert.match(stdout, /^ℹ skipped 0$/m, `expected 0 tests skipped\n${details}`);
}

test('core-forward HTTP 404 retry test passes when the SSH stand-in socket path refuses connections (ECONNREFUSED) before listening', async (t) => {
  await assertPassesWhenSocketPathRefusesBeforeListen(t, TARGETS[0]);
});

test('core-forward silent-desktop test passes when the SSH stand-in socket path refuses connections (ECONNREFUSED) before listening', async (t) => {
  await assertPassesWhenSocketPathRefusesBeforeListen(t, TARGETS[1]);
});
