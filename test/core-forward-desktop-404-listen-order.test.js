// Issue 46: the desktop HTTP 404 retry test and its sibling silent-desktop test in
// `test/core-forward.test.js` must wait until the SSH stand-in is actually listening on its Unix
// socket, not merely until the socket path appears on disk. When the socket path exists and
// refuses connections (`ECONNREFUSED`) before listening begins, those refused attempts must not
// consume the post-listen retry budget.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder } from './helpers/world.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TARGET_FILE = path.join('test', 'core-forward.test.js');
const REQUIRED_REFUSALS = 2;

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
// `ssh-forward-stand-in.js` process. It controls only real Unix socket bind/listen ordering at the
// Node/OS boundary and observes real `ECONNREFUSED` socket errors — with zero sleeps, zero timers,
// and zero coupling to any specific readiness marker or internal helper name.
const LISTEN_ORDER_HOOK = `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const port = Number(process.env.FORWARD_LISTEN_ORDER_PORT);
if (Number.isInteger(port) && port > 0) {
  const scriptName = path.basename(process.argv[1] ?? '');

  const pathOf = (value) => {
    if (typeof value === 'string') return value;
    if (value instanceof URL) return fileURLToPath(value);
    if (Buffer.isBuffer(value)) return value.toString('utf8');
    return '';
  };

  if (scriptName === 'ssh-forward-stand-in.js') {
    const origListen = net.Server.prototype.listen;
    const origConnect = net.connect;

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
      const conn = origConnect({ host: '127.0.0.1', port });
      conn.on('error', () => {});
      const send = (msg) => {
        if (!conn.destroyed) conn.write(\`\${JSON.stringify(msg)}\\n\`);
      };

      const startRealListen = () => {
        server.once('listening', () => {
          send({ type: 'listening', socketPath });
          conn.end();
          conn.unref();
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
    // Test process observer: reports real ECONNREFUSED socket errors, socket path existence polls,
    // and the start-of-ssh look read over a single FIFO connection to the coordinator.
    const origConnect = net.Socket.prototype.connect;
    const origCreateConnection = net.connect;
    const origExistsSync = fs.existsSync;
    const origReadFileSync = fs.readFileSync;
    const observedSockets = new WeakSet();
    let coordinator = null;
    let lookNoted = false;

    const send = (msg) => {
      if (!coordinator) {
        coordinator = origCreateConnection({ host: '127.0.0.1', port });
        coordinator.on('error', () => {});
        coordinator.unref();
      }
      if (!coordinator.destroyed) {
        coordinator.write(\`\${JSON.stringify(msg)}\\n\`);
      }
    };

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
            send({ type: 'econnrefused', socketPath: target });
          }
        });
      }
      return origConnect.apply(this, args);
    };

    fs.existsSync = function (target) {
      const result = origExistsSync.call(this, target);
      const raw = pathOf(target);
      if (raw.endsWith('.sock')) {
        send({ type: 'exists-sync', socketPath: raw, result });
      }
      return result;
    };

    fs.readFileSync = function (target, ...rest) {
      const result = origReadFileSync.call(this, target, ...rest);
      if (!lookNoted) {
        const raw = pathOf(target);
        if (path.basename(raw) === 'calls.jsonl') {
          const text = typeof result === 'string' ? result : Buffer.isBuffer(result) ? result.toString('utf8') : '';
          if (text.includes('"event":"look"')) {
            lookNoted = true;
            setImmediate(() => send({ type: 'after-look-turn' }));
          }
        }
      }
      return result;
    };

    syncBuiltinESMExports();
  }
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
    existsStateByPath: new Map(),
    refusalsAfterExists: 0,
    afterLookTurn: false,
    refusalsAfterLook: 0,
    events: [],
  };

  const maybeRelease = () => {
    if (!state.boundBeforeListen || state.released || !state.heldStandIn) return;
    const existsState = state.existsStateByPath.get(state.targetSocket) ?? 'never';
    let shouldRelease = false;
    if (existsState === 'true') {
      shouldRelease = state.refusalsAfterExists >= REQUIRED_REFUSALS;
    } else if (existsState === 'never') {
      shouldRelease = (state.afterLookTurn && state.refusalsAfterLook >= REQUIRED_REFUSALS)
        || state.refusedBeforeListen >= 20;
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

        if (msg.type === 'exists-sync') {
          const current = state.existsStateByPath.get(msg.socketPath) ?? 'never';
          if (current === 'never' && msg.result === false) {
            state.existsStateByPath.set(msg.socketPath, 'false');
          } else if (current !== 'true' && msg.result === true) {
            state.existsStateByPath.set(msg.socketPath, 'true');
            if (msg.socketPath === state.targetSocket) {
              state.refusalsAfterExists = 0;
              state.events.push('exists-sync-true');
            }
          }
          continue;
        }

        if (msg.type === 'after-look-turn') {
          state.afterLookTurn = true;
          state.refusalsAfterLook = 0;
          state.events.push('after-look-turn');
          maybeRelease();
          continue;
        }

        if (msg.type === 'econnrefused') {
          if (state.boundBeforeListen && !state.listened && msg.socketPath === state.targetSocket) {
            state.refusedBeforeListen += 1;
            state.events.push('econnrefused');
            if (state.existsStateByPath.get(state.targetSocket) === 'true') {
              state.refusalsAfterExists += 1;
            }
            if (state.afterLookTurn) {
              state.refusalsAfterLook += 1;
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

  // On SIGTERM/SIGINT, `waiting.js` re-raises the signal before async `t.after` runs:
  // synchronously kill the detached child process group, close the coordinator, and remove temp dirs.
  const disarmStop = onStop(() => {
    endChildGroup();
    closeCoordinatorSync();
    for (const folder of [...folders].reverse()) {
      try {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20 });
      } catch {}
    }
  });
  atEnd(t, disarmStop);

  const scratch = await temporaryFolder(t);
  folders.push(scratch);

  // Keep the child TMPDIR short so nested Unix socket paths stay well within macOS's 103-byte limit.
  const childTmp = await fs.promises.mkdtemp(path.join(await fs.promises.realpath(os.tmpdir()), 't-'));
  folders.push(childTmp);
  atEnd(t, () => fs.promises.rm(childTmp, { recursive: true, force: true, maxRetries: 5 }));

  const coordinator = await startCoordinator(t);
  closeCoordinatorSync = coordinator.closeSync;

  const hookFile = path.join(scratch, 'listen-order-hook.mjs');
  fs.writeFileSync(hookFile, LISTEN_ORDER_HOOK, 'utf8');

  const env = {
    ...process.env,
    TMPDIR: childTmp,
    FORWARD_LISTEN_ORDER_PORT: String(coordinator.port),
    NODE_OPTIONS: `--import=${pathToFileURL(hookFile).href}`,
    NO_COLOR: '1',
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.CODESPACES_FOR_ORCA_NOTES;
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
    `listened=${state.listened}`,
    `events=${JSON.stringify(state.events)}`,
    `stdout:\n${stdout}`,
    `stderr:\n${stderr}`,
  ].join('\n');

  assert.equal(state.boundBeforeListen, true, `expected stand-in socket path to exist before listening\n${details}`);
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
