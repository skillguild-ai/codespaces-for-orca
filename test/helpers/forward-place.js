// What the tests of the way to the desktop share: Codespaces of the plugin that are on, a stand-in for `ssh`
// that is a real program (ssh-forward-stand-in.js), and the desktop of each, a small web server.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { atEnd, elsewhere, isAlive, makeWorld, startChild, until } from './world.js';

export const PAGE = 'made up: the page of the desktop';

// Each server that a test, or the core in it, lets listen: so a port that nobody told of is found too.
const listening = new AsyncLocalStorage();
const { listen } = net.Server.prototype;
net.Server.prototype.listen = function (...args) {
  listening.getStore()?.add(this);
  return listen.apply(this, args);
};
export const test = (name, work) => it(name, { timeout: 60_000 }, (t) => listening.run(new Set(), () => work(t)));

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
  const place = {
    world, all, ssh,
    /** What ssh does for the first Codespace: { connectingMs, leavingMs, says }. `says` can be a list of pieces. */
    behave(how) {
      const each = all.map(({ host, desktop }, i) => [host, { web: desktop.port, ...(i === 0 && how) }]);
      fs.writeFileSync(path.join(github, 'forward.json'), JSON.stringify(Object.fromEntries(each)));
    },
    /** Works in the real time: programs and connections do too. */
    core(options) {
      const core = world.core({ ssh, now: () => new Date(), wait: (ms) => sleep(ms), ...options });
      cores.push(core);
      return core;
    },
    /** Waits until an ssh was told to end, and is on its way out. */
    leaving: () => until(() => fs.existsSync(path.join(github, 'ssh-leaves')), 'ssh to be told to end'),
    /** The runs of ssh: { pid, argv }. */
    runs: () => world.everyCall().filter(({ event }) => event === 'look'),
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
    leavesNothing: () => until(() => place.left().length === 0, 'the end of ssh, the port and the socket file').catch(() => assert.deepEqual(place.left(), [])),
  };
  place.behave({});
  // What a failed test left open. Before the look of `world` whether all programs ended.
  atEnd(t, async () => {
    await Promise.race([Promise.allSettled(cores.map((core) => core.closeDesktops?.())), sleep(5_000)]);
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
