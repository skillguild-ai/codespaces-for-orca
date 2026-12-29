// Issue 7, task 7.2: the way to the desktop of a Codespace (specs template, "Desktop and Chrome are
// options"; connection, "An open port is closed"; agent-tools, "Clear errors"). Seam: `createCore(...)`, with
// `.openDesktop(name, options)`, `.closeDesktops()`, `.onDesktopEnd(listener)`, and `desktop` in `.overview()`. The connections, the
// sockets and the processes are real: `ssh` is a small program that listens on the socket which it is told
// (helpers/ssh-forward-stand-in.js), and the desktop is a web server of the test. `gh` is the stand-in.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { settle, untilAtRest } from './helpers/clock.js';
import {
  addresses, ask, connect, connectionsOf, GREETING, hasEnded, KILL_AFTER_MS, makeForwardPlace, PAGE, PAUSE_MS, question, serverOf, SOCKET, speak, test,
} from './helpers/forward-place.js';
import { manyBytes } from './helpers/connection-place.js';
import { assertNothingOf, elsewhere, everythingIn, failsWith, isAlive, madeUpToken, settledOf, until } from './helpers/world.js';
import { noted } from './helpers/waiting.js';

const ADDRESS = /^http:\/\/127\.0\.0\.1:\d+\/vnc\.html$/;
// The time with nobody there, on the clock of the test. Unlike any other time of the core, so that its timer is known by it.
const IDLE_MS = 40_000;
// A day: an ssh that leaves only so long after its input ended does not leave while the test runs.
const NEVER_MS = 86_400_000;
const portOf = (address) => Number(new URL(address).port);
/** Whether the way of this test still listens there. Another test may take the port as soon as it is free, so that somebody answers says nothing. */
const listens = (address) => addresses().some(([, port]) => port === portOf(address));
const desktopOf = async (core, { name }) => (await core.overview()).codespaces.find((one) => one.name === name).desktop;
/** closeDesktops, which tells each ssh of the place to end at once, or finds it ended, and lets go of every connection, before it is waited for. */
async function closeAll(place, core) {
  const closing = core.closeDesktops();
  for (const run of place.sshes()) assert.ok(run.stdin.writableEnded || hasEnded(run), `ssh ${run.pid} is told to end at once`);
  await place.letsGoOfAll();
  await closing;
}
/** Waits until the server of the way has so many connections, and its end of each closed one is heard. */
async function hasConnections(server, count) {
  await until(async () => (await connectionsOf(server)) === count, `${count} connections to the way`);
  await settle();
}
const pageOf = async (address) => {
  const { status, body } = await ask(address);
  return [status, body.toString()];
};
/** The way was never opened, or is not there: that says where the person can still find the desktop. */
async function isNotReached(promise) {
  const error = await failsWith(promise, 'desktop-not-reached');
  assert.match(error.next, /\bPorts\b/);
  return error;
}

/** One notice, which says in words that this port was open and is private again. */
function isToldOf(port, notices) {
  assert.equal(notices?.length, 1, 'one notice');
  const [{ text }] = notices;
  for (const fact of [new RegExp(`\\b${port}\\b`), /\bopen\b/i, /\bprivate\b/i]) assert.match(text, fact);
  assert.doesNotMatch(text, /undefined|\bnull\b|\[object|codespaces?_[a-z]/);
}

describe('openDesktop', { concurrency: 4 }, () => {
  test('it starts ssh once with the host of our entry, and gives an address on this computer alone', async (t) => {
    const place = await makeForwardPlace(t);
    const { world, all: [one] } = place;
    const file = path.join(world.recordsDir, `${one.id}.json`);
    const before = fs.readFileSync(file, 'utf8');
    const core = place.core();
    const way = await core.openDesktop(one.name);

    assert.deepEqual(Object.keys(way).sort(), ['address', 'name']);
    assert.equal(way.name, one.name);
    assert.match(way.address, ADDRESS, 'with nothing else in it, such as a password');
    assert.deepEqual(await pageOf(way.address), [200, PAGE]);
    assert.deepEqual(addresses(), [['127.0.0.1', portOf(way.address)]], 'one server, for this computer alone');
    assert.deepEqual(place.runs().map(({ argv }) => argv), [[
      '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'StreamLocalBindUnlink=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4',
      '-L', `${one.socket}:127.0.0.1:6080`, one.host, 'cat >/dev/null',
    ]]);
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing is written into the record');
    assert.deepEqual([await desktopOf(core, one), await desktopOf(place.core(), one)], [{ address: way.address }, null], 'known to the core that opened it');
  });

  test('two calls at the same time make one way, and a later one gets it again; another Codespace has its own', async (t) => {
    const place = await makeForwardPlace(t, 2);
    const [one, two] = place.all;
    place.behave({ connectingMs: 300 });
    const core = place.core();
    const [first, second, other] = await Promise.all([core.openDesktop(one.name), core.openDesktop(one.name), core.openDesktop(two.name)]);
    assert.deepEqual(second, first);
    assert.deepEqual(await core.openDesktop(one.name), first);
    assert.deepEqual(place.runs().map(({ argv }) => argv.at(-2)).sort(), ['cs-one', 'cs-two']);
    assert.notEqual(other.address, first.address);
    const before = [one, two].map(({ desktop }) => desktop.asked);
    await pageOf(other.address);
    assert.deepEqual([one, two].map(({ desktop }) => desktop.asked), [before[0], before[1] + 1], 'each address leads to its own desktop');
  });

  test('bytes go both ways as they are, many at once, and after the change to a WebSocket too', async (t) => {
    const place = await makeForwardPlace(t);
    const { address } = await place.core().openDesktop(place.all[0].name);
    const many = manyBytes(3_000_000);
    const [{ body }] = await Promise.all([ask(address, { path: '/echo', method: 'POST', body: many }), pageOf(address)]);
    assert.ok(body.equals(many), `${body.length} of ${many.length} bytes came back as they were`);

    const first = Buffer.from([1, 2, 3]);
    const browser = await connect(t, address, first);
    assert.deepEqual([...await browser.read(3)], [254, 253, 252], 'what was sent together with the question');
    await browser.talks(manyBytes(1_000_000, 7));
    await browser.talks(manyBytes(100, 8));
    browser.socket.end();
    await until(() => browser.isClosed, 'the end of the connection on both sides');
  });

  test('a browser that goes away in the middle ends neither the way nor the plugin', async (t) => {
    const place = await makeForwardPlace(t);
    const { address } = await place.core().openDesktop(place.all[0].name);
    const [one, two] = [await connect(t, address), await connect(t, address)];
    one.socket.write(manyBytes(2_000_000));
    one.socket.resetAndDestroy();
    await two.talks(manyBytes(1_000));
    assert.deepEqual(await pageOf(address), [200, PAGE]);
  });

  test('the address is given only when the page is there: not before ssh is connected, and not for another answer', async (t) => {
    const place = await makeForwardPlace(t);
    const { desktop, name } = place.all[0];
    place.behave({ connectingMs: 700 });
    desktop.status = (asked) => [503, 404][asked - 1] ?? 200;
    const { address } = await place.core().openDesktop(name);
    assert.ok(desktop.asked >= 3, `asked ${desktop.asked} times`);
    assert.equal(place.runs().length, 1, 'one ssh, however long it took');
    assert.deepEqual(await pageOf(address), [200, PAGE]);
  });

  // ---- Who gets through: a web site that the person has open can reach this computer too

  test('what is let through goes on as it is, and so does the answer; the other side need not wait for more', async (t) => {
    const place = await makeForwardPlace(t);
    const { name, desktop } = place.all[0];
    const { address } = await place.core().openDesktop(name);
    const host = `127.0.0.1:${portOf(address)}`;
    const sent = [['Host', host], ['Origin', `http://${host}`], ['X-Made-Up', 'a "b"; c'], ['Content-Type', 'text/plain'], ['Content-Length', '9']];
    const plain = speak(t, address, question(sent, { method: 'PUT', path: '/other/%20a?b=1&b=%2F', body: 'made\r\n up' }));
    await until(() => plain.answer().endsWith('made\r\n up') || plain.answer().includes('0\r\n\r\n'), 'the whole answer');
    const [{ method, url, headers }] = desktop.seen;
    assert.deepEqual([method, url, headers.connection], ['PUT', '/other/%20a?b=1&b=%2F', 'close']);
    for (const [header, value] of sent) assert.equal(headers[header.toLowerCase()], value, header);
    assert.match(plain.answer(), /^HTTP\/1\.1 207 /);
    for (const line of [/^x-of-the-desktop: yes, "so"\r$/im, /^set-cookie: a=1\r$/im, /^set-cookie: b=2\r$/im, /^content-type: text\/made-up\r$/im, /made\r\n up/]) assert.match(plain.answer(), line);
    assert.equal((await ask(address, { path: '/nothing' })).status, 404);

    await connect(t, address);
    const socket = desktop.seen.at(-1);
    assert.deepEqual([socket.url, socket.headers.upgrade, socket.headers['sec-websocket-key']], ['/websockify', 'websocket', SOCKET[2][1]]);
    const refused = speak(t, address, question([['Host', host], ...SOCKET], { path: '/no-socket' }));
    await until(() => refused.answer().endsWith('no'), 'the answer of a desktop that wants no WebSocket');
    assert.match(refused.answer(), /^HTTP\/1\.1 418 /);
  });

  test('another Host or Origin than the address itself: 403, the end, and nothing of it reaches the desktop', async (t) => {
    const place = await makeForwardPlace(t);
    const { name, desktop } = place.all[0];
    const { address } = await place.core().openDesktop(name);
    const port = portOf(address);
    const good = ['Host', `127.0.0.1:${port}`];
    const asked = desktop.asked;
    const foreign = [
      ...['example.com', `example.com:${port}`, `localhost:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `127.0.0.1:${port}.example.com`, `[::1]:${port}`].map((host) => [['Host', host]]),
      ...['https://example.com', 'null', 'http://127.0.0.1', `http://localhost:${port}`, `https://127.0.0.1:${port}`, `http://127.0.0.1:${port + 1}`, `http://127.0.0.1:${port}.example.com`].map((origin) => [good, ['Origin', origin]]),
      [['Host', 'example.com'], ['Origin', `http://127.0.0.1:${port}`]],
    ];
    await Promise.all(foreign.flatMap((headers) => [[], SOCKET].map(async (more) => {
      const line = speak(t, address, question([...headers, ...more], { path: more.length > 0 ? '/websockify' : '/vnc.html' }));
      await line.ends();
      assert.match(line.answer(), /^HTTP\/1\.1 403 /, JSON.stringify([...headers, ...more.slice(0, 1)]));
      assert.ok(!line.answer().includes(PAGE) && !line.answer().includes(GREETING.toString('latin1')));
    })));
    const without = speak(t, address, question([], { version: '1.0' }));
    await without.ends();
    assert.match(without.answer(), /^HTTP\/1\.\d 40[03] /, 'without a Host');
    assert.deepEqual([desktop.seen, desktop.asked], [[], asked]);
    assert.deepEqual(await pageOf(address), [200, PAGE], 'who comes by the address still gets the page');
  });

  test('a cookie of another program on this computer does not reach the desktop, whatever the case of its name; other headers do', async (t) => {
    const place = await makeForwardPlace(t);
    const { name, desktop } = place.all[0];
    const { address } = await place.core().openDesktop(name);
    const host = ['Host', `127.0.0.1:${portOf(address)}`];
    for (const cookies of [['Cookie'], ['cookie'], ['COOKIE'], ['cOOkie', 'Cookie']]) {
      for (const [path, more, status] of [['/other', [], 207], ['/websockify', SOCKET, 101]]) {
        const sent = [host, ...cookies.map((header) => [header, 'session=of-another-program']), ['X-Made-Up', 'kept'], ...more];
        const line = speak(t, address, question(sent, { path }));
        await until(() => line.answer().includes('\r\n\r\n'), 'the head of the answer');
        assert.match(line.answer(), new RegExp(`^HTTP/1\\.1 ${status} `));
        const { url, headers } = desktop.seen.at(-1);
        assert.deepEqual([url, headers['x-made-up']], [path, 'kept']);
        assert.doesNotMatch(JSON.stringify(headers), /cookie|another-program/i, `${path} with ${cookies}`);
      }
    }
  });

  // A browser sends no Origin for a picture, a frame or a link, but says where the question comes from.
  test('a page of another site by Sec-Fetch-Site: 403, the end, and nothing of it reaches the desktop; the own page gets through', async (t) => {
    const place = await makeForwardPlace(t);
    const { name, desktop } = place.all[0];
    const { address } = await place.core().openDesktop(name);
    const host = `127.0.0.1:${portOf(address)}`;
    const asked = desktop.asked;
    const from = (site, more = []) => [['Host', host], ...(site === undefined ? [] : [['Sec-Fetch-Site', site]]), ...more];
    const foreign = [...['cross-site', 'same-site', 'made-up', '', 'same-origin, cross-site'].map((site) => from(site)), from('cross-site', [['Origin', `http://${host}`]])];
    await Promise.all(foreign.flatMap((headers) => [[], SOCKET].map(async (more) => {
      const line = speak(t, address, question([...headers, ...more], { path: more.length > 0 ? '/websockify' : '/vnc.html' }));
      const what = JSON.stringify([...headers.slice(1), ...more.slice(0, 1)]);
      await until(() => line.answer().includes('\r\n\r\n'), `an answer to ${what}`);
      assert.match(line.answer(), /^HTTP\/1\.1 403 /, what);
      await line.ends();
      assert.ok(!line.answer().includes(PAGE) && !line.answer().includes(GREETING.toString('latin1')));
    })));
    assert.deepEqual([desktop.seen, desktop.asked], [[], asked]);

    for (const site of ['same-origin', 'none', undefined]) {
      const page = speak(t, address, question(from(site)));
      await until(() => page.answer().includes(PAGE), `the page for ${site}`);
      const browser = speak(t, address, question(from(site, SOCKET), { path: '/websockify' }));
      await until(() => browser.answer().endsWith(GREETING.toString('latin1')), `the WebSocket for ${site}`);
      assert.match(browser.answer(), /^HTTP\/1\.1 101 /);
    }
  });

  test('a page of another site by Sec-Fetch-Site does not put off the end', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: IDLE_MS });
    const server = serverOf(address);
    assert.ok(clock.pending().includes(IDLE_MS), `the time with nobody there goes by the clock of the test: ${clock.pending()}`);
    const foreign = [['Host', `127.0.0.1:${portOf(address)}`], ['Sec-Fetch-Site', 'cross-site']];
    for (let quarter = 0; quarter < 4; quarter += 1) {
      assert.ok(listens(address), `still there after ${quarter} quarters of the time`);
      const lines = [speak(t, address, question(foreign)), speak(t, address, question([...foreign, ...SOCKET], { path: '/websockify' }))];
      await Promise.all(lines.map((line) => line.ends()));
      for (const line of lines) assert.match(line.answer(), /^HTTP\/1\.1 403 /);
      await hasConnections(server, 0);
      clock.tick(IDLE_MS / 4);
    }
    await settle();
    assert.equal(listens(address), false, 'the way ends although that page asks again and again');
    await place.leavesNothing();
  });

  test('a second question on a connection is looked at like the first one', async (t) => {
    const place = await makeForwardPlace(t);
    const { name, desktop } = place.all[0];
    const { address } = await place.core().openDesktop(name);
    const good = question([['Host', `127.0.0.1:${portOf(address)}`], ['Content-Length', '4']], { method: 'POST', path: '/first', body: 'good' });
    const bad = question([['Host', 'example.com'], ['Content-Length', '3']], { method: 'POST', path: '/second', body: 'bad' });
    const [together, later] = [speak(t, address, good + bad), speak(t, address, good)];
    await until(() => later.answer().includes('good'), 'the first answer');
    later.socket.write(bad); // the connection may be closed by then: that is good too
    await Promise.all([together.ends(), later.ends()]);
    for (const line of [together, later]) assert.doesNotMatch(line.answer().replace(/^HTTP\/1\.1 200 /, ''), /HTTP\/1\.1 200 |bad/);
    assert.deepEqual([...new Set(desktop.seen.map(({ url }) => url))], ['/first']);
  });

  test('one who is refused, or who says nothing, does not put off the end', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    // So that Node does not end those who say nothing while the test runs.
    const hour = 3_600_000;
    const core = place.core({ forwardTimes: { headersTimeout: hour, requestTimeout: hour } });
    const { address } = await core.openDesktop(place.all[0].name, { idleMs: IDLE_MS });
    const server = serverOf(address);
    assert.ok(clock.pending().includes(IDLE_MS), `the time with nobody there goes by the clock of the test: ${clock.pending()}`);
    const quiet = [speak(t, address), speak(t, address, 'GET /vnc.html HTTP/1.1\r\nHost: 127')];
    await hasConnections(server, quiet.length);
    for (let quarter = 0; quarter < 4; quarter += 1) {
      assert.ok(listens(address), `still there after ${quarter} quarters of the time`);
      assert.deepEqual(quiet.map(({ isClosed }) => isClosed), [false, false], 'those who say nothing are still there');
      const refused = speak(t, address, question([['Host', 'example.com']]));
      await refused.ends();
      assert.match(refused.answer(), /^HTTP\/1\.1 403 /);
      await hasConnections(server, quiet.length);
      clock.tick(IDLE_MS / 4);
    }
    await settle();
    assert.equal(listens(address), false, 'the way ends although they are there');
    await place.leavesNothing();
  });

  // Node keeps these limits on its own timers, in real time, which no clock of the test moves.
  test('a connection without a whole question is ended after the limit, 5 seconds unless set, and a quiet WebSocket is not', async (t) => {
    const place = await makeForwardPlace(t, 2);
    const [one, two] = place.all;
    const limits = { headersTimeout: 4_000, requestTimeout: 4_000, connectionsCheckingInterval: 100 };
    const { address } = await place.core({ forwardTimes: limits }).openDesktop(one.name);
    const server = serverOf(address);
    assert.deepEqual([server.headersTimeout, server.requestTimeout, server.connectionsCheckingInterval], [4_000, 4_000, 100], 'the limits as set');
    const usual = serverOf((await place.core().openDesktop(two.name)).address);
    assert.deepEqual([usual.headersTimeout, usual.requestTimeout, usual.connectionsCheckingInterval], [5_000, 5_000, 1_000], 'the limits unless set');

    const browser = await connect(t, address);
    const begun = performance.now();
    const lines = ['', 'GET /vnc.html HTTP/1.1\r\nHost: 127', question([['Host', `127.0.0.1:${portOf(address)}`], ['Content-Length', '9']], { method: 'POST', path: '/echo', body: 'half' })]
      .map((text) => {
        const line = speak(t, address, text);
        line.socket.on('close', () => (line.closedAfter = performance.now() - begun));
        return line;
      });
    await Promise.all(lines.map((line) => line.ends()));
    for (const [i, { closedAfter }] of lines.entries()) assert.ok(closedAfter >= limits.headersTimeout, `${i}: a slow one has its time, ended after ${closedAfter} ms`);
    await browser.talks(manyBytes(1_000));
  });

  // ---- What a program on the Codespace answers may be wrong in any way. The core is in a process of its own, as in
  // ---- the plugin's worker, so that the test sees whether that process lives.

  const NO_ANSWERS = [
    ['a status under 100', 'HTTP/1.1 099 Made Up\r\nContent-Length: 2\r\n\r\nno'],
    ['a control character in the reason', 'HTTP/1.1 200 Made\x01Up\r\nContent-Length: 2\r\n\r\nno'],
    // Node reads it, and refuses to send it on: a trailer needs an answer in chunks.
    ['a header that Node does not send', 'HTTP/1.1 200 OK\r\nTrailer: X-Made-Up\r\nContent-Length: 2\r\n\r\nno'],
    ['a change to a WebSocket that nobody asked for', 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'],
    ['bytes that are no HTTP', 'SSH-2.0-made-up\r\n\x00\x01\x02'],
    ['the end in the middle of the head', 'HTTP/1.1 200 OK\r\nContent-Le', true],
  ];
  for (const [what, bytes, isTheEnd = false] of NO_ANSWERS) {
    test(`the desktop answers with ${what}: a 502 on that connection, its end, and the way goes on`, async (t) => {
      const place = await makeForwardPlace(t);
      const { opened: { address } } = await (await place.child()).said('opened');
      // It leaves the connection open, unless its end is what is wrong.
      place.all[0].desktop.raw = (socket) => (isTheEnd ? socket.end(bytes) : socket.write(bytes));
      const line = speak(t, address, question([['Host', `127.0.0.1:${portOf(address)}`]], { path: '/raw' }));
      await line.ends();
      assert.match(line.answer(), /^HTTP\/1\.1 502 /);
      // Else Node leaves it open for some 5 seconds more, in case of a next question.
      assert.match(line.answer(), /^connection: close\r$/im, 'it ends at once');
      assert.deepEqual(await pageOf(address), [200, PAGE], 'the process lives, and the way gives the page');
    });
  }

  // Node reads such a question too, and refuses to send it on: a trailer needs a body in chunks.
  for (const [what, more, body] of [['no body', [], ''], ['a body of a known length', [['Content-Length', '4']], 'good']]) {
    test(`a question with a Trailer header and ${what}: it is answered as if the header were not there, and the way goes on`, async (t) => {
      const place = await makeForwardPlace(t);
      const { opened: { address } } = await (await place.child()).said('opened');
      const sent = [['Host', `127.0.0.1:${portOf(address)}`], ['Trailer', 'X-Made-Up'], ['X-Other', 'kept'], ...more];
      const line = speak(t, address, question(sent, { method: body ? 'POST' : 'GET', path: '/other', body }));
      await line.ends();
      assert.match(line.answer(), /^HTTP\/1\.1 207 [^]*\r\nx-of-the-desktop: yes, "so"\r\n/);
      assert.ok(line.answer().includes(body));
      const [{ url, headers }] = place.all[0].desktop.seen;
      assert.deepEqual([url, headers['x-other'], headers.trailer], ['/other', 'kept', undefined]);
      assert.deepEqual(await pageOf(address), [200, PAGE], 'the process lives, and the way gives the page');
    });
  }

  // What is said to the question for a WebSocket can go on byte by byte, so nothing has to become a 502 there.
  test('the desktop answers with any of that to who asks for a WebSocket: that connection ends with the other side, and the way goes on', async (t) => {
    const place = await makeForwardPlace(t);
    const { opened: { address } } = await (await place.child()).said('opened');
    for (const [what, bytes] of NO_ANSWERS) {
      place.all[0].desktop.raw = (socket) => socket.end(bytes, 'latin1');
      const line = speak(t, address, question([['Host', `127.0.0.1:${portOf(address)}`], ...SOCKET], { path: '/raw' }));
      await line.ends();
      assert.ok(line.answer() === bytes || line.answer().startsWith('HTTP/1.1 502 '), `${what}: ${JSON.stringify(line.answer())}`);
      assert.deepEqual(await pageOf(address), [200, PAGE], what);
    }
  });

  for (const [what, raw] of [
    ['breaks off', (socket) => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf')],
    ['goes on with what is no HTTP', (socket) => socket.write('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nhalf\r\nno length of a chunk\r\n')],
  ]) {
    test(`an answer that begins well and ${what}: that connection ends, and the way goes on`, async (t) => {
      const place = await makeForwardPlace(t);
      const { opened: { address } } = await (await place.child()).said('opened');
      place.all[0].desktop.raw = raw;
      await speak(t, address, question([['Host', `127.0.0.1:${portOf(address)}`]], { path: '/raw' })).ends();
      assert.deepEqual(await pageOf(address), [200, PAGE]);
    });
  }

  // ---- Ports, and what cannot have a desktop

  test('nothing connects while a port is open to others, or while that is not known', async (t) => {
    const refused = 'error updating port 3000 to private: HTTP 403: refused, made up';
    for (const [state, said] of [
      [{ portChanges: { 3000: { fails: refused } } }, /3000/],
      [{ portLists: [{ fails: 'error getting ports of shared servers: made up' }] }, /shared servers/],
    ]) {
      const place = await makeForwardPlace(t);
      place.world.setCodespace(place.all[0].name, { _ports: [{ sourcePort: 3000, visibility: 'public' }] });
      place.world.change((now) => { Object.assign(now, state); });
      const error = await failsWith(place.core().openDesktop(place.all[0].name), 'ports-not-private');
      assert.match(error.message, said, 'it says what was found');
      assert.deepEqual([place.runs(), place.left()], [[], []]);
    }
  });

  test('a port that was open is private again before anything connects', async (t) => {
    const place = await makeForwardPlace(t);
    place.world.setCodespace(place.all[0].name, { _ports: [{ sourcePort: 3000, visibility: 'org' }] });
    const { name, address, notices, ...rest } = await place.core().openDesktop(place.all[0].name);
    assert.deepEqual([name, rest], [place.all[0].name, {}]);
    assert.match(address, ADDRESS);
    isToldOf(3000, notices);
    const steps = place.world.everyCall().map(({ event, kind }) => (event === 'look' ? 'ssh' : kind)).filter((step) => ['ssh', 'port', 'ports'].includes(step));
    assert.deepEqual(steps, ['ports', 'port', 'ports', 'ssh']);
  });

  test('a port was open and is set back, and then the desktop does not come: the error says so too, for no later look finds it open', async (t) => {
    const place = await makeForwardPlace(t);
    place.world.setCodespace(place.all[0].name, { _ports: [{ sourcePort: 3000, visibility: 'public' }] });
    place.behave({ says: 'made up: refused' });
    const core = place.core();
    const { notices } = await isNotReached(core.openDesktop(place.all[0].name));
    isToldOf(3000, notices);
    const again = await isNotReached(core.openDesktop(place.all[0].name));
    assert.ok(!again.notices?.length, 'the next one has nothing to tell of it');
  });

  test('one that is off, has no entry for ssh, or was not made here: nothing connects', async (t) => {
    const place = await makeForwardPlace(t, 2);
    const { world, all: [one, two] } = place;
    const stranger = elsewhere(8);
    world.change((state) => { state.codespaces.push(stranger); });
    world.turnOff(one.name);
    await world.core().connection.remove(two.id);
    const core = place.core();
    await failsWith(core.openDesktop(one.name), 'codespace-off');
    await failsWith(core.openDesktop(two.name), 'not-connected');
    await failsWith(core.openDesktop(stranger.name), 'not-made-here');
    assert.deepEqual([place.runs(), place.left()], [[], []]);
  });

  // ---- It does not come

  const token = madeUpToken('gho_');
  for (const [what, { status, ...how }] of [
    ['the desktop takes the connection and never answers', { status: () => null }],
    ['there is another page than a good one', { status: () => 404 }],
    ['ssh never gets there, and does not hear that its input ended', { connectingMs: null }],
    ['ssh ends before, with a token in its words', { says: `refused: ${token}` }],
  ]) {
    test(`${what}: that is an error, nothing is left behind, and the next call begins anew`, async (t) => {
      const place = await makeForwardPlace(t);
      const { desktop, name, socket } = place.all[0];
      const usual = desktop.status;
      if (status) desktop.status = status;
      place.behave(how);
      const { clock } = place;
      const core = place.core();
      const readyMs = 30_000;
      const both = Promise.all([core.openDesktop(name, { readyMs }), core.openDesktop(name, { readyMs })].map(isNotReached));
      const ended = settledOf(both);
      // The one that ends by itself needs no time to pass.
      if (!how.says) {
        await until(() => place.sshes().length > 0 && place.runs().length > 0, 'the start of ssh');
        if (status) {
          // Once ssh listens, each look reaches the desktop: one that failed before may pause once more. The page
          // that never comes is asked once; another page is asked again after the first one.
          const wanted = status() === null ? 1 : 2;
          await until(() => fs.existsSync(socket), 'ssh to listen on its socket');
          const from = clock.mark();
          const pauses = () => clock.setSince(from).filter((ms) => ms === PAUSE_MS).length;
          await until(() => {
            assert.equal(ended(), false, `the calls ended while the desktop was asked ${desktop.asked} times`);
            return desktop.asked >= wanted || pauses() > wanted;
          }, `the desktop to be asked ${wanted} times`);
          assert.ok(desktop.asked >= wanted, `the desktop is asked ${wanted} times before the time is up, and was asked ${desktop.asked} times in ${pauses()} looks since ssh listens`);
        }
        await settle();
        assert.ok(clock.setSince(0).includes(readyMs), `the first look has the whole time as its limit, on the clock of the test: ${clock.setSince(0)}`);
        assert.equal(ended(), false, 'it waits while the time stands');
        const mark = clock.mark();
        clock.tick(readyMs);
        const longer = () => clock.setSince(mark).filter((ms) => ms > 1 && ms !== KILL_AFTER_MS);
        await until(() => ended() || clock.pending().includes(KILL_AFTER_MS) || longer().length > 0, 'the end of both calls, or the KILL delay of ssh');
        assert.deepEqual(longer(), [], 'once the time is up, no look waits any longer');
        const [ssh] = place.sshes();
        assert.ok(ssh.stdin.writableEnded || hasEnded(ssh), 'once the time is up, ssh is told to end');
        if (how.connectingMs === null) await place.killDelayPasses(place.sshes()[0]); // it does not hear that its input ended
      }
      await noted(both, 'both calls to end once the time is up');
      assert.deepEqual(place.left(), [], 'when it is said, all is gone');
      assert.equal(place.runs().length, 1);

      desktop.status = usual;
      place.behave({});
      assert.deepEqual(await pageOf((await core.openDesktop(name)).address), [200, PAGE]);
    });
  }

  // It is taken out before the text is cut, else what is left of it at the cut is not known as one any more.
  for (const [kind, last] of [['gho_', 20], ['ghs_ long', 100]]) {
    const secret = madeUpToken(kind);
    const [half, otherHalf] = [secret.slice(0, 30), secret.slice(30)];
    const much = 'made up, '.repeat(300);
    // So long that the last 2000 characters begin inside the token.
    const after = ` ${much.slice(0, 2_000 - last - 2)}`;
    for (const [what, says] of [
      ['in the middle of much text', [`${much}${secret}${after}`]],
      ['in two pieces', [`refused: ${half}`, `${otherHalf} and more`]],
      ['in two pieces, with much text around', [`${much}${half}`, `${otherHalf}${after}`]],
    ]) {
      test(`ssh ends with a token (${kind}) in its words, ${what}: no part of it is in the error`, async (t) => {
        const place = await makeForwardPlace(t);
        place.behave({ says });
        const error = await isNotReached(place.core().openDesktop(place.all[0].name));
        assertNothingOf(secret, everythingIn(error), 'the error');
        assert.match(error.message, what === 'in two pieces' ? /refused: .* and more/ : /made up, made up/, 'what else it said is there');
      });
    }
  }

  test('without a program ssh on this computer it is an error like the others', async (t) => {
    const place = await makeForwardPlace(t);
    await isNotReached(place.core({ ssh: path.join(place.world.root, 'no such program') }).openDesktop(place.all[0].name));
    assert.deepEqual(place.left(), []);
  });

  // ---- The end

  test('nobody comes for the set time: all of it ends, and the next call makes a new way', async (t) => {
    const place = await makeForwardPlace(t);
    const { name } = place.all[0];
    const core = place.core();
    const { address } = await core.openDesktop(name, { idleMs: IDLE_MS });
    place.clock.tick(IDLE_MS);
    await settle();
    assert.equal(listens(address), false, 'it ends when the time is up');
    await place.leavesNothing();
    assert.equal(listens(address), false);
    assert.equal(await desktopOf(core, place.all[0]), null);
    assert.deepEqual(await pageOf((await core.openDesktop(name)).address), [200, PAGE]);
    assert.equal(place.runs().length, 2);
  });

  test('a click while the old way is on its way out gets one that works, also after the old one is gone', async (t) => {
    const place = await makeForwardPlace(t);
    const { name } = place.all[0];
    place.behave({ leavingMs: NEVER_MS });
    const core = place.core();
    const old = await core.openDesktop(name, { idleMs: IDLE_MS });
    place.clock.tick(IDLE_MS);
    await settle();
    assert.equal(listens(old.address), false, 'the old way ends when its time is up');
    const [oldSsh] = place.sshes();
    assert.ok(oldSsh.stdin.writableEnded, 'the old ssh is told to end');
    let startedWhileThere = null;
    oldSsh.on('exit', () => (startedWhileThere = place.sshes().length - 1));
    await place.leaving();
    place.behave({});
    const opening = core.openDesktop(name);
    await place.killDelayPasses(oldSsh);
    const { address } = await opening;
    assert.ok(hasEnded(oldSsh), 'the old ssh has ended');
    assert.equal(startedWhileThere, 0, 'no new ssh starts while the old one is on its way out');
    assert.ok(listens(address), 'the new way listens');
    assert.deepEqual(await pageOf(address), [200, PAGE]);
  });

  test('a way that is opened again while the old one is on its way out is prepared only once the old one is gone', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    const [{ id, host, name }] = place.all;
    place.behave({ leavingMs: NEVER_MS });
    const forwards = place.forwards();
    let prepared = 0;
    const times = { idleMs: IDLE_MS, readyMs: 30_000, prepare: async () => { prepared += 1; } };
    const old = await forwards.open({ id, host, name }, times);
    clock.tick(IDLE_MS);
    await settle();
    assert.equal(listens(old), false, 'the old way ends when its time is up');
    const [oldSsh] = place.sshes();
    assert.ok(oldSsh.stdin.writableEnded, 'the old ssh is told to end');
    await place.leaving();
    place.behave({});
    const opening = forwards.open({ id, host, name }, times);
    await settle();
    assert.equal(prepared, 1, 'the second call does not prepare while the old ssh is there');
    assert.equal(place.sshes().length, 1, 'nor does it start ssh');
    assert.ok(isAlive(oldSsh.pid), 'the old ssh is still on its way out');
    await place.killDelayPasses(oldSsh);
    const address = await opening;
    assert.ok(hasEnded(oldSsh), 'the old ssh has ended');
    assert.deepEqual([prepared, place.sshes().length], [2, 2], 'then it is prepared, and its own ssh starts');
    assert.ok(listens(address), 'the new way listens');
    assert.deepEqual(await pageOf(address), [200, PAGE]);
  });

  test('while one connection is open it does not end, however quiet that is; the time begins when the last one closes', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: IDLE_MS });
    const server = serverOf(address);
    const two = await connect(t, address);
    clock.tick(2 * IDLE_MS);
    await settle();
    assert.ok(listens(address), 'not while a connection is open');
    await two.talks(manyBytes(1_000));
    const one = await connect(t, address);
    one.socket.destroy(); // the other one is still there
    await hasConnections(server, 1);
    clock.tick(2 * IDLE_MS);
    await settle();
    assert.ok(listens(address), 'not while the other connection is still open');
    await two.talks(manyBytes(1_000, 2));
    two.socket.destroy();
    await hasConnections(server, 0);
    assert.ok(clock.pending().includes(IDLE_MS), `the time begins when the last one closes, on the clock of the test: ${clock.pending()}`);
    clock.tick(IDLE_MS - 1);
    await settle();
    assert.ok(listens(address) && isAlive(place.runs()[0].pid), 'not before the time: a page that is loaded again finds it');
    clock.tick(1);
    await settle();
    assert.equal(listens(address), false, 'when the time is up');
    await place.leavesNothing();
  });

  test('ssh ends, as at a stop of the Codespace: the port closes with it, also for who is connected', async (t) => {
    const place = await makeForwardPlace(t);
    const core = place.core();
    const { address } = await core.openDesktop(place.all[0].name);
    const browser = await connect(t, address);
    process.kill(place.runs()[0].pid, 'SIGTERM');
    await place.leavesNothing();
    await until(() => browser.isClosed, 'the end of the open connection');
    assert.equal(await desktopOf(core, place.all[0]), null);
    assert.deepEqual(await pageOf((await core.openDesktop(place.all[0].name)).address), [200, PAGE]);
  });

  test('closeDesktops ends every way, also one in use, and all is gone when it resolves', async (t) => {
    const place = await makeForwardPlace(t, 2);
    const core = place.core();
    const ways = await Promise.all(place.all.map(({ name }) => core.openDesktop(name)));
    const browser = await connect(t, ways[0].address);
    await closeAll(place, core);
    assert.deepEqual(place.left(), []);
    await until(() => browser.isClosed, 'the end of the open connection');
    assert.deepEqual(await Promise.all(place.all.map((one) => desktopOf(core, one))), [null, null]);
    await core.closeDesktops(); // with nothing to do
  });

  test('the end of a way is told once, as soon as it begins, and never for one that had no address', async (t) => {
    const place = await makeForwardPlace(t, 2);
    const [one, two] = place.all;
    place.behave({ leavingMs: 1_500 });
    const core = place.core();
    const told = [];
    const sshOf = ({ host }) => place.runs().find(({ argv }) => argv.at(-2) === host);
    core.onDesktopEnd((end) => told.push([end, isAlive(sshOf(one).pid), core.overview()]));
    await Promise.all([core.openDesktop(one.name, { idleMs: IDLE_MS }), core.openDesktop(two.name)]);
    place.clock.tick(IDLE_MS);
    await settle();
    assert.equal(told.length, 1, 'the word of the first end, as soon as its time is up');
    const [[end, wasThere, overview]] = told;
    assert.deepEqual([end, wasThere], [{ name: one.name }, true], 'while ssh is still on its way out');
    assert.equal((await overview).codespaces.find(({ name }) => name === one.name).desktop, null, 'who asks then hears of no address');

    process.kill(sshOf(two).pid, 'SIGTERM');
    await place.leavesNothing();
    place.behave({ says: 'made up: refused' });
    await isNotReached(core.openDesktop(one.name));
    await settle(); // what the way that was refused still does once its call has ended
    assert.deepEqual(told.map(([{ name }]) => name), [one.name, two.name]);
  });

  test('closeDesktops while the ports are still looked at: it does not wait for that, and no ssh starts, also not later', async (t) => {
    const place = await makeForwardPlace(t);
    place.world.change((state) => { state.portLists = [{ hold: true }]; });
    const core = place.core();
    const opening = isNotReached(core.openDesktop(place.all[0].name));
    opening.catch(() => {}); // it is looked at below
    await place.world.reached('ports', opening);
    const closing = core.closeDesktops();
    const closed = settledOf(closing);
    await settle();
    assert.ok(closed(), 'closeDesktops resolves while the look at the ports is still held');
    await closing;
    place.world.release('ports');
    await opening;
    await settle();
    assert.deepEqual([place.sshes(), place.runs(), place.left()], [[], [], []], 'no ssh was started');
  });

  test('closeDesktops ends one that is still being opened', async (t) => {
    const place = await makeForwardPlace(t);
    place.behave({ connectingMs: null });
    const core = place.core();
    const opening = isNotReached(core.openDesktop(place.all[0].name, { readyMs: 50_000 }));
    await until(() => place.runs().length > 0, 'the start of ssh');
    const closing = core.closeDesktops();
    await place.killDelayPasses(place.sshes()[0]); // it does not hear that its input ended
    await closing;
    assert.deepEqual(place.left(), []);
    await opening;
  });

  // ---- The process of the plugin is killed

  test('killed with SIGKILL while somebody is connected: no ssh is left, and what lies there keeps nobody from a new way', async (t) => {
    const place = await makeForwardPlace(t);
    const child = await place.child();
    const { opened: { address } } = await child.said('opened');
    const browser = await connect(t, address);
    await browser.talks(manyBytes(1_000));
    const [{ pid }] = place.runs();
    assert.ok(isAlive(pid));

    await child.kill();

    await until(() => !isAlive(pid), 'the end of ssh');
    assert.ok(fs.existsSync(place.all[0].socket), 'the stand-in leaves its file, as ssh may');
    assert.deepEqual(await pageOf((await place.core().openDesktop(place.all[0].name)).address), [200, PAGE]);
  });

  test('killed with SIGKILL while ssh is still connecting: it ends as soon as it is there', async (t) => {
    const place = await makeForwardPlace(t);
    place.behave({ connectingMs: 2_000 });
    const child = await place.child();
    const [{ pid }] = await until(() => place.runs().length > 0 && place.runs(), 'the start of ssh');
    await child.kill();
    await until(() => !isAlive(pid), 'the end of ssh');
  });
});

// Orca gives a plugin 2 seconds for its end. After the others, so that nothing else here is under way.
describe('the end is a quick one', () => {
  const ORCA_GIVES_MS = 2_000;

  /** The ssh, which never leaves by itself, is alive and not killed before the KILL delay; killed with it; and then closeDesktops resolves. */
  /** closeDesktops, watched from its start: whether it has resolved, and what was left at that moment. */
  function closeWatched(place, core, ssh) {
    const watch = { closing: core.closeDesktops(), closed: false };
    watch.closing.then(() => Object.assign(watch, { closed: true, left: place.left(), sshEnded: hasEnded(ssh) }), () => (watch.closed = true));
    return watch;
  }

  async function killedWithTheDelay(place, ssh, watch) {
    assert.ok(isAlive(ssh.pid) && !ssh.killed, 'ssh is still there before the KILL delay');
    assert.equal(watch.closed, false, 'closeDesktops waits for ssh');
    place.clock.tick(KILL_AFTER_MS - 1);
    await settle();
    assert.ok(!ssh.killed && !hasEnded(ssh), 'not before the KILL delay');
    assert.equal(watch.closed, false, 'closeDesktops still waits for ssh');
    place.clock.tick(1);
    assert.ok(ssh.killed, 'SIGKILL when the KILL delay is over');
    await until(() => hasEnded(ssh), 'the end of ssh');
    assert.equal(ssh.signalCode, 'SIGKILL');
    assert.equal(isAlive(ssh.pid), false);
    await untilAtRest();
    assert.ok(watch.closed, 'closeDesktops resolves then, with no more time');
    await watch.closing;
    assert.deepEqual([watch.left, watch.sshEnded], [[], true], 'all is gone when closeDesktops resolves');
  }

  test('closeDesktops with a page open, and an ssh that never leaves by itself: the page is let go at once, ssh is killed after the KILL delay, and that is all it waits for', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    place.behave({ leavingMs: NEVER_MS });
    const core = place.core();
    const { address } = await core.openDesktop(place.all[0].name);
    const server = serverOf(address);
    const browser = await connect(t, address);
    const [ssh] = place.sshes();
    const order = [];
    browser.socket.on('close', () => order.push('the page is let go'));
    ssh.on('exit', () => order.push('ssh ends'));
    const mark = clock.mark();
    const watch = closeWatched(place, core, ssh);
    await settle();
    assert.equal(listens(address), false, 'the port is closed');
    assert.equal(await connectionsOf(server), 0, 'the page is let go at once');
    await until(() => browser.isClosed, 'the page to know it');
    assert.ok(ssh.stdin.writableEnded, 'ssh is told to end');
    const waits = clock.setSince(mark);
    assert.deepEqual(waits, [KILL_AFTER_MS], 'the end waits on the clock for the KILL delay and nothing else');
    assert.ok(waits.reduce((sum, ms) => sum + ms, 0) < ORCA_GIVES_MS, `under the ${ORCA_GIVES_MS} ms that Orca gives`);
    await place.leaving();
    await killedWithTheDelay(place, ssh, watch);
    assert.deepEqual(order, ['the page is let go', 'ssh ends']);
  });

  test('closeDesktops with an ssh that is still connecting: it is killed after the KILL delay', async (t) => {
    const place = await makeForwardPlace(t);
    place.behave({ connectingMs: null });
    const core = place.core();
    const opening = isNotReached(core.openDesktop(place.all[0].name));
    opening.catch(() => {}); // it is looked at below
    await until(() => place.sshes().length > 0 && place.runs().length > 0, 'the start of ssh');
    const [ssh] = place.sshes();
    const watch = closeWatched(place, core, ssh);
    assert.ok(ssh.stdin.writableEnded, 'ssh is told to end');
    await settle();
    assert.ok(place.clock.pending().includes(KILL_AFTER_MS), `the KILL delay is on the clock of the test: ${place.clock.pending()}`);
    await killedWithTheDelay(place, ssh, watch);
    await opening;
  });

  test('nobody comes for the set time: the port closes at once, and an ssh that never leaves is killed after the KILL delay', async (t) => {
    const place = await makeForwardPlace(t);
    const { clock } = place;
    place.behave({ leavingMs: NEVER_MS });
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: IDLE_MS });
    const [ssh] = place.sshes();
    assert.ok(clock.pending().includes(IDLE_MS), `the time with nobody there goes by the clock of the test: ${clock.pending()}`);
    const mark = clock.mark();
    clock.tick(IDLE_MS);
    await settle();
    assert.equal(listens(address), false, 'the port closes at once');
    assert.ok(ssh.stdin.writableEnded, 'ssh is told to end');
    assert.deepEqual(clock.setSince(mark), [KILL_AFTER_MS], 'the end waits on the clock for the KILL delay and nothing else');
    await place.leaving();
    assert.ok(isAlive(ssh.pid) && !ssh.killed, 'ssh is still there before the KILL delay');
    clock.tick(KILL_AFTER_MS);
    assert.ok(ssh.killed, 'SIGKILL when the KILL delay is over');
    await until(() => hasEnded(ssh), 'the end of ssh');
    assert.equal(ssh.signalCode, 'SIGKILL');
    await place.leavesNothing();
  });
});

// After the others: these take all ten ports.
test('the port is the first free one of 46080 to 46089, and another one when none of them is free', async (t) => {
  const place = await makeForwardPlace(t);
  const core = place.core();
  const open = async () => portOf((await core.openDesktop(place.all[0].name)).address);
  const mine = new Map(); // the others belong to another program on this computer
  const close = (port) => new Promise((resolve) => mine.get(port).close(resolve));
  for (let port = 46080; port <= 46089; port += 1) {
    const server = net.createServer();
    const isMine = await new Promise((resolve) => server.once('error', () => resolve(false)).listen(port, '127.0.0.1', () => resolve(true)));
    if (isMine) mine.set(port, server);
  }
  t.after(() => mine.forEach((server) => server.close()));
  assert.ok(mine.size >= 3, `free here: ${[...mine.keys()]}`);

  assert.ok(!mine.has(await open()), 'one that is taken is not used');
  await closeAll(place, core);
  const [, low, high] = mine.keys();
  await Promise.all([close(high), close(low)]);
  const port = await open();
  assert.ok(port === low || (port < low && port >= 46080 && !mine.has(port)), `${port}, and ${low} was free`);
});
