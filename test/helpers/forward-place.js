// What the tests of the way to the desktop share: Codespaces of the plugin that are on, a stand-in for `ssh`
// that is a real program (ssh-forward-stand-in.js), and the desktop of each, a small web server.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openForwards } from '../../core/forward.js';
import { settle } from './clock.js';
import { noted } from './waiting.js';
import { atEnd, elsewhere, isAlive, makeWorld, startChild, until } from './world.js';

export const PAGE = 'made up: the page of the desktop';

// Each server that a test, or the core in it, lets listen: so a port that nobody told of is found too.
const listening = new AsyncLocalStorage();
const { listen } = net.Server.prototype;
net.Server.prototype.listen = function (...args) {
  listening.getStore()?.add(this);
  return listen.apply(this, args);
};
export const test = (name, work) => it(name, (t) => listening.run(new Set(), () => work(t)));

// The runs of the ssh of each place, as the core started them: so a test sees at once whether one was told to end
// (its input is closed) or killed, and whether one was started at all.
const runsOf = new Map();
const { spawn } = childProcess;
childProcess.spawn = function (file, ...rest) {
  const child = spawn.call(this, file, ...rest);
  runsOf.get(file)?.push(child);
  return child;
};
syncBuiltinESMExports();
export const hasEnded = (child) => child.exitCode !== null || child.signalCode !== null;

/** Today's numbers of the core: the pause between two looks for the page, and the delay until ssh is killed. */
export const PAUSE_MS = 250;
export const KILL_AFTER_MS = 1_000;

/**
 * The clock of the ways (`forwardClock` of createCore): it stands until the test moves it with `tick`, which runs
 * each timer that is due, in its order. A pause between two looks for the page takes no time on it and passes by
 * itself, after a few real milliseconds that decide nothing, so that a way opens while the time stands. So does a
 * timer of 1 ms: a look for the page that begins when its time is up already. `pending()` are the milliseconds of
 * the timers that wait. At the end of the test its time is over: each timer runs at once, also one that is set
 * later, so that no way waits on after a test that failed.
 */
function makeForwardClock() {
  let ms = 0;
  let isOver = false;
  const waiting = new Set();
  const pauses = new Set();
  const set = []; // the milliseconds of each timer, in the order they were set
  const run = (timer) => {
    if (waiting.delete(timer)) timer.work();
  };
  const due = (to) => [...waiting].filter(({ at }) => at <= to).sort((a, b) => a.at - b.at)[0];
  return {
    now: () => (isOver ? Infinity : ms),
    setTimeout(work, wait) {
      const timer = { work, ms: wait, at: ms + wait, unref: () => timer, ref: () => timer, hasRef: () => false };
      waiting.add(timer);
      set.push(wait);
      if (isOver) setImmediate(() => run(timer));
      else if (pauses.has(wait) || wait <= 1) setTimeout(() => run(timer), 5);
      return timer;
    },
    clearTimeout: (timer) => void waiting.delete(timer),
    tick(by) {
      const to = ms + by;
      for (let timer = due(to); timer; timer = due(to)) {
        ms = Math.max(ms, timer.at);
        run(timer);
      }
      ms = to;
    },
    pending: () => [...waiting].map((timer) => timer.ms),
    /** A mark for `setSince`: the milliseconds of each timer that was set after it. */
    mark: () => set.length,
    setSince: (mark) => set.slice(mark),
    pauseIs: (pauseMs) => pauses.add(pauseMs),
    over() {
      isOver = true;
      for (let timer = due(Infinity); timer; timer = due(Infinity)) run(timer);
    },
  };
}

/** Turns each byte around, so that nothing that only comes back by itself is taken for an answer. */
export const turned = (bytes) => Buffer.from(bytes.map((byte) => byte ^ 0xff));
export const GREETING = Buffer.from([0, 255, 13, 10, 128, 7]);

/**
 * The desktop: `/vnc.html`, a path that gives back what it gets, one with an answer of its own (`/other`), and a
 * WebSocket's way that speaks first, or refuses (`/no-socket`). Who asks for `/raw`, in either way, gets what
 * `raw(socket)` writes, which need not be HTTP. `seen` are all requests that came through to it,
 * but for the plugin's own questions for the page.
 */
async function makeDesktop(t) {
  const desktop = { status: () => 200, asked: 0, seen: [], raw: (socket) => socket.end() };
  const sockets = new Set();
  const note = ({ method, url, headers }) => desktop.seen.push({ method, url, headers });
  const server = http.createServer((request, response) => {
    if (request.url !== '/vnc.html' || request.method !== 'GET') note(request);
    if (request.url === '/raw') return void desktop.raw(request.socket);
    if (request.url.startsWith('/other')) {
      response.writeHead(207, { 'x-of-the-desktop': 'yes, "so"', 'set-cookie': ['a=1', 'b=2'], 'content-type': 'text/made-up' });
      return void request.pipe(response);
    }
    if (request.method === 'POST') return void request.pipe(response);
    if (request.url !== '/vnc.html') return void response.writeHead(404).end();
    desktop.asked += 1;
    const status = desktop.status(desktop.asked);
    if (status) response.writeHead(status, { 'content-type': 'text/html' }).end(PAGE);
    return undefined; // without a status it never answers
  });
  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    note(request);
    if (request.url === '/raw') return void desktop.raw(socket);
    if (request.url === '/no-socket') return void socket.end('HTTP/1.1 418 Made Up\r\nContent-Length: 2\r\nConnection: close\r\n\r\nno');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.write(GREETING);
    if (head.length > 0) socket.write(turned(head));
    socket.on('data', (bytes) => socket.write(turned(bytes)));
    socket.on('end', () => socket.end());
    return undefined;
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  listening.getStore()?.delete(server);
  desktop.port = server.address().port;
  atEnd(t, async () => {
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => server.close(resolve));
  });
  return desktop;
}

/** `place.all` are `count` Codespaces { id, name, host, desktop, socket } that are on and have an entry for ssh. */
export async function makeForwardPlace(t, count = 1) {
  // The path of a Unix socket has 103 characters at most on a Mac, and the usual folder of a test is long.
  const recordsDir = await fs.promises.mkdtemp(path.join(fs.realpathSync(os.tmpdir()), 'f-'));
  atEnd(t, () => fs.promises.rm(recordsDir, { recursive: true, force: true, maxRetries: 5 }));
  const codespaces = [7, 9].slice(0, count).map((number) => elsewhere(number));
  const world = await makeWorld(t, { codespaces, allows: ['port'], recordsDir });
  const { github } = world.childOptions;

  const all = [];
  for (const [i, { id, name }] of codespaces.entries()) {
    const host = ['cs-one', 'cs-two'][i];
    await world.records.change(id, () => ({ id, name, power: 'on', kept: ['as it is'] }));
    await world.core().connection.add({ id, name, host });
    const socket = path.join(recordsDir, `${id}.sock`);
    assert.ok(socket.length <= 103, `too long for a socket: ${socket}`);
    all.push({ id, name, host, socket, desktop: await makeDesktop(t) });
  }

  const ssh = path.join(world.root, 'ssh forward');
  const standIn = fileURLToPath(new URL('ssh-forward-stand-in.js', import.meta.url));
  fs.writeFileSync(ssh, `#!/bin/sh\nexec ${[process.execPath, standIn, github].map((word) => `'${word}'`).join(' ')} "$@"\n`, { mode: 0o755 });

  const cores = [];
  const servers = listening.getStore(); // those of this test, also once the test is over
  const clock = makeForwardClock();
  runsOf.set(ssh, []);
  const place = {
    world, all, ssh, clock,
    /** What ssh does for the first Codespace: { connectingMs, leavingMs, says }. `says` can be a list of pieces. */
    behave(how) {
      const each = all.map(({ host, desktop }, i) => [host, { web: desktop.port, ...(i === 0 && how) }]);
      fs.writeFileSync(path.join(github, 'forward.json'), JSON.stringify(Object.fromEntries(each)));
    },
    /** The ways alone, as the core has them (`openForwards`), on `place.clock`, ended with the test as a core is. */
    forwards() {
      clock.pauseIs(PAUSE_MS);
      const forwards = openForwards({ dir: recordsDir, ssh, clock });
      cores.push({ closeDesktops: forwards.close });
      return forwards;
    },
    /** Works in the real time, as programs and connections do, but for the ways, which go by `place.clock`. */
    core(options) {
      clock.pauseIs(options?.forwardTimes?.pauseMs ?? PAUSE_MS);
      const core = world.core({ ssh, now: () => new Date(), wait: (ms) => sleep(ms), forwardClock: clock, ...options });
      cores.push(core);
      return core;
    },
    /** Waits until this run of ssh (or the latest one) is actually listening on its socket. */
    listening: (run) => until(() => {
      const current = run ?? place.sshes().at(-1);
      if (!current) return false;
      if (fs.existsSync(path.join(github, `ssh-listens-${current.pid}`))) return true;
      assert.equal(hasEnded(current), false, `ssh ${current.pid} ended before listening on its socket`);
      return false;
    }, 'ssh to listen on its socket'),
    /** Waits until an ssh was told to end, and is on its way out. */
    leaving: () => until(() => fs.existsSync(path.join(github, 'ssh-leaves')), 'ssh to be told to end'),
    /** The runs of ssh: { pid, argv }. */
    runs: () => world.everyCall().filter(({ event }) => event === 'look'),
    /** The runs of ssh as processes of the core, from the moment each was started. */
    sshes: () => [...runsOf.get(ssh)],
    /** Waits until this run of ssh is told to end, sees that its KILL delay is on the clock, and lets that delay pass. */
    async killDelayPasses(run) {
      await until(() => run.stdin.writableEnded || hasEnded(run) || clock.pending().includes(KILL_AFTER_MS), 'this ssh to be told to end, or its KILL delay to be on the clock');
      await settle();
      assert.ok(clock.pending().includes(KILL_AFTER_MS), `the KILL delay is on the clock of the test: ${clock.pending()}`);
      clock.tick(KILL_AFTER_MS);
      assert.ok(run.killed || hasEnded(run), 'SIGKILL when the KILL delay is over');
    },
    /** Another process with a core that opens the way to the first one. `said('opened')` has the answer. */
    async child() {
      const child = await startChild(t, 'openDesktop', { ...world.childOptions, ssh, name: all[0].name });
      child.go();
      return child;
    },
    /** What is there of all ways now: runs of ssh, servers of this process, socket files. */
    left: () => [
      ...place.runs().filter(({ pid }) => isAlive(pid)).map(({ pid }) => `ssh ${pid}`),
      ...[...(listening.getStore() ?? [])].filter((server) => server.listening).map((server) => `a server on ${JSON.stringify(server.address())}`),
      ...fs.readdirSync(recordsDir).filter((file) => file.endsWith('.sock')),
    ],
    /** After the end of the ways began: no server of a way still holds a connection, once the close of each is heard. */
    async letsGoOfAll() {
      await settle();
      const held = await Promise.all([...listening.getStore()].map(connectionsOf));
      assert.deepEqual(held.filter((count) => count > 0), [], 'no connection to a way is left open');
    },
    /**
     * After the end of the ways began by itself, as the test saw: waits for the end of each ssh, sees that no port
     * of a way is open then, lets every core finish (closeDesktops resolves only once each way is gone), and finds
     * nothing left.
     */
    async leavesNothing() {
      const told = (run) => run.stdin.writableEnded || hasEnded(run);
      // A way that ends by the end of its ssh closes its port only then; one that was ended has closed it already.
      const anyPort = () => place.left().some((what) => what.startsWith('a server'));
      await until(() => place.sshes().every(told) || !anyPort(), 'every ssh to be told to end, or every port of a way to be closed');
      for (const run of place.sshes()) assert.ok(told(run), `ssh ${run.pid} is told to end`);
      await until(() => place.sshes().every(hasEnded), 'the end of every ssh');
      assert.deepEqual(place.left().filter((what) => !what.endsWith('.sock')), [], 'the port closes with ssh');
      await place.letsGoOfAll();
      await noted(Promise.all(cores.map((core) => core.closeDesktops())), 'closeDesktops of every core of the test');
      assert.deepEqual(place.left(), []);
    },
  };
  place.behave({});
  // What a failed test left open. Before the look of `world` whether all programs ended. The time of the ways is
  // over, so that a KILL delay passes at once; and each ssh that is still there is killed here too, so that the end
  // comes also when that of the core is what is broken.
  atEnd(t, async () => {
    clock.over();
    const closing = Promise.allSettled(cores.map((core) => core.closeDesktops?.()));
    for (const run of place.sshes()) if (!hasEnded(run)) run.kill('SIGKILL');
    await noted(closing, 'closeDesktops of every core, at the end of the test');
    // A server that a broken end left listening would keep this process alive.
    const left = [...(servers ?? [])].filter((server) => server.listening);
    await noted(Promise.all(left.map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    }))), 'the servers left listening, at the end of the test');
    for (const { pid } of place.runs()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error; // ESRCH: it ended by itself, before or just now
      }
    }
  });
  return place;
}

/** Where the servers of this test listen, as [address, port]. */
export const addresses = () => [...listening.getStore()].filter((server) => server.listening).map((server) => server.address()).filter((at) => typeof at === 'object').map(({ address, port }) => [address, port]);
/** The server of this test that listens at the address. */
export const serverOf = (address) => [...listening.getStore()].find((server) => server.listening && server.address()?.port === Number(new URL(address).port));
/** How many connections the server has now. */
export const connectionsOf = (server) => new Promise((resolve, reject) => server.getConnections((error, count) => (error ? reject(error) : resolve(count))));

/** One request with a connection of its own, which is closed after it. Gives { status, body }. */
export function ask(address, { path: where, method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const url = where ? new URL(where, address) : address;
    const request = http.request(url, { method, agent: false, headers: { connection: 'close' } }, (response) => {
      const pieces = [];
      response.on('data', (piece) => pieces.push(piece)).on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(pieces) }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

/**
 * Bytes to the address as somebody else than a browser of ours may send them. `answer()` is what came back,
 * `ends()` waits until the other side closed the connection.
 */
export function speak(t, address, text = '') {
  const pieces = [];
  const line = { isClosed: false, answer: () => Buffer.concat(pieces).toString('latin1'), ends: () => until(() => line.isClosed, 'the end of the connection') };
  line.socket = net.connect({ host: '127.0.0.1', port: Number(new URL(address).port) });
  line.socket.on('data', (piece) => pieces.push(piece)).on('error', () => {}).on('close', () => (line.isClosed = true));
  if (text) line.socket.write(text);
  atEnd(t, () => line.socket.destroy());
  return line;
}

/** The text of a question. `headers` are [name, value], and only these. */
export const question = (headers, { method = 'GET', path: where = '/vnc.html', version = '1.1', body = '' } = {}) =>
  `${method} ${where} HTTP/${version}\r\n${headers.map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n${body}`;
export const SOCKET = [['Upgrade', 'websocket'], ['Connection', 'Upgrade'], ['Sec-WebSocket-Key', 'bWFkZSB1cCwgYWxsIG9m'], ['Sec-WebSocket-Version', '13']];

/** A browser with a WebSocket open. The first bytes go out together with the question, as they may. */
export async function connect(t, address, first = Buffer.alloc(0)) {
  const { hostname, port } = new URL(address);
  const socket = net.connect({ host: hostname, port: Number(port) });
  const pieces = [];
  const line = { socket, isClosed: false };
  socket.on('data', (piece) => pieces.push(piece)).on('error', () => {}).on('close', () => (line.isClosed = true));
  atEnd(t, () => socket.destroy());
  const head = question([['Host', `${hostname}:${port}`], ['Origin', `http://${hostname}:${port}`], ...SOCKET], { path: '/websockify' });
  socket.write(Buffer.concat([Buffer.from(head), first]));
  let taken = 0;
  /** The next bytes that come, as many as asked for. */
  line.read = async (length) => {
    const size = () => pieces.reduce((sum, piece) => sum + piece.length, 0);
    await until(() => {
      assert.ok(!line.isClosed || size() >= taken + length, 'the connection was closed');
      return size() >= taken + length;
    }, `${length} bytes`);
    const bytes = Buffer.concat(pieces).subarray(taken, taken + length);
    taken += length;
    return bytes;
  };
  const endOfHead = await until(() => {
    assert.ok(!line.isClosed, `the connection was closed after: ${Buffer.concat(pieces).toString('latin1')}`);
    return Buffer.concat(pieces).indexOf('\r\n\r\n') + 1;
  }, 'the head of the answer');
  line.head = (await line.read(endOfHead + 3)).toString('latin1');
  assert.match(line.head, /^HTTP\/1\.1 101 /);
  assert.deepEqual(await line.read(GREETING.length), GREETING);
  /** Sends the bytes and waits for the answer to them. */
  line.talks = async (bytes) => {
    socket.write(bytes);
    assert.ok((await line.read(bytes.length)).equals(turned(bytes)), 'the bytes came through as they are');
  };
  return line;
}
