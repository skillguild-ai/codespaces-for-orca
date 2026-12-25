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
import { setTimeout as pause } from 'node:timers/promises';
import { addresses, ask, connect, GREETING, makeForwardPlace, PAGE, question, SOCKET, speak, test } from './helpers/forward-place.js';
import { manyBytes } from './helpers/connection-place.js';
import { assertNothingOf, elsewhere, everythingIn, failsWith, isAlive, madeUpToken, until } from './helpers/world.js';

const ADDRESS = /^http:\/\/127\.0\.0\.1:\d+\/vnc\.html$/;
const portOf = (address) => Number(new URL(address).port);
/** Whether the way of this test still listens there. Another test may take the port as soon as it is free, so that somebody answers says nothing. */
const listens = (address) => addresses().some(([, port]) => port === portOf(address));
const desktopOf = async (core, { name }) => (await core.overview()).codespaces.find((one) => one.name === name).desktop;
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
    await pause(300);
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
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: 1_200 });
    const openedAt = Date.now();
    const foreign = [['Host', `127.0.0.1:${portOf(address)}`], ['Sec-Fetch-Site', 'cross-site']];
    while (listens(address)) {
      assert.ok(Date.now() - openedAt < 4_000, 'the way ends although that page asks again and again');
      speak(t, address, question(foreign));
      speak(t, address, question([...foreign, ...SOCKET], { path: '/websockify' }));
      await pause(100);
    }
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
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: 1_200 });
    const openedAt = Date.now();
    speak(t, address);
    speak(t, address, 'GET /vnc.html HTTP/1.1\r\nHost: 127');
    while (listens(address)) {
      assert.ok(Date.now() - openedAt < 4_000, 'the way ends although they are there');
      speak(t, address, question([['Host', 'example.com']]));
      await pause(100);
    }
    await place.leavesNothing();
  });

  test('a connection without a whole question is ended after 5 seconds, and a quiet WebSocket is not', async (t) => {
    const place = await makeForwardPlace(t);
    const { address } = await place.core().openDesktop(place.all[0].name);
    const browser = await connect(t, address);
    const begun = Date.now();
    const lines = ['', 'GET /vnc.html HTTP/1.1\r\nHost: 127', question([['Host', `127.0.0.1:${portOf(address)}`], ['Content-Length', '9']], { method: 'POST', path: '/echo', body: 'half' })]
      .map((text) => speak(t, address, text));
    await pause(3_000);
    if (Date.now() - begun < 4_500) assert.deepEqual(lines.map(({ isClosed }) => isClosed), [false, false, false], 'a slow one has its time');
    await Promise.all(lines.map((line) => line.ends()));
    assert.ok(Date.now() - begun < 8_000, `after ${Date.now() - begun} ms`);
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
      const { desktop, name } = place.all[0];
      const usual = desktop.status;
      if (status) desktop.status = status;
      place.behave(how);
      const core = place.core();
      const startedAt = Date.now();
      // The time limit is far away for the one that ends by itself.
      const readyMs = how.says ? 50_000 : 1_500;
      const both = [core.openDesktop(name, { readyMs }), core.openDesktop(name, { readyMs })];
      await Promise.all(both.map(isNotReached));
      assert.ok(Date.now() - startedAt < 20_000, 'it does not wait on');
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
    const { address } = await core.openDesktop(name, { idleMs: 700 });
    await place.leavesNothing();
    assert.equal(listens(address), false);
    assert.equal(await desktopOf(core, place.all[0]), null);
    assert.deepEqual(await pageOf((await core.openDesktop(name)).address), [200, PAGE]);
    assert.equal(place.runs().length, 2);
  });

  test('a click while the old way is on its way out gets one that works, also after the old one is gone', async (t) => {
    const place = await makeForwardPlace(t);
    const { name } = place.all[0];
    place.behave({ leavingMs: 1_200 });
    const core = place.core();
    await core.openDesktop(name, { idleMs: 300 });
    await place.leaving();
    place.behave({});
    const { address } = await core.openDesktop(name);
    await until(() => !isAlive(place.runs()[0].pid), 'the end of the old ssh');
    await pause(300);
    assert.deepEqual(await pageOf(address), [200, PAGE]);
  });

  test('while one connection is open it does not end, however quiet that is; the time begins when the last one closes', async (t) => {
    const place = await makeForwardPlace(t);
    const idleMs = 1_500;
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs });
    const two = await connect(t, address);
    await pause(idleMs * 1.5);
    await two.talks(manyBytes(1_000));
    const one = await connect(t, address);
    one.socket.destroy(); // the other one is still there
    await pause(idleMs * 1.5);
    await two.talks(manyBytes(1_000, 2));
    const closedAt = Date.now();
    two.socket.destroy();
    await pause(idleMs / 3);
    const isThere = isAlive(place.runs()[0].pid);
    if (Date.now() - closedAt < idleMs) assert.ok(isThere, 'not at once: a page that is loaded again finds it');
    await place.leavesNothing();
    assert.ok(Date.now() - closedAt >= idleMs - 50, 'not before the time');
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
    await core.closeDesktops();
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
    core.onDesktopEnd((end) => told.push([end, isAlive(place.runs()[0].pid), core.overview()]));
    await Promise.all([core.openDesktop(one.name, { idleMs: 400 }), core.openDesktop(two.name)]);
    await until(() => told.length === 1, 'the word of the first end');
    const [[end, wasThere, overview]] = told;
    assert.deepEqual([end, wasThere], [{ name: one.name }, true], 'while ssh is still on its way out');
    assert.equal((await overview).codespaces.find(({ name }) => name === one.name).desktop, null, 'who asks then hears of no address');

    process.kill(place.runs().find(({ argv }) => argv.at(-2) === two.host).pid, 'SIGTERM');
    await place.leavesNothing();
    place.behave({ says: 'made up: refused' });
    await isNotReached(core.openDesktop(one.name));
    await pause(200);
    assert.deepEqual(told.map(([{ name }]) => name), [one.name, two.name]);
  });

  test('closeDesktops while the ports are still looked at: it does not wait for that, and no ssh starts, also not later', async (t) => {
    const place = await makeForwardPlace(t);
    place.world.change((state) => { state.portLists = [{ hold: true }]; });
    const core = place.core();
    const opening = isNotReached(core.openDesktop(place.all[0].name));
    opening.catch(() => {}); // it is looked at below
    await place.world.reached('ports', opening);
    const startedAt = Date.now();
    await core.closeDesktops();
    assert.ok(Date.now() - startedAt < 1_600, `after ${Date.now() - startedAt} ms`);
    place.world.release('ports');
    await opening;
    await pause(500);
    assert.deepEqual([place.runs(), place.left()], [[], []]);
  });

  test('closeDesktops ends one that is still being opened', async (t) => {
    const place = await makeForwardPlace(t);
    place.behave({ connectingMs: null });
    const core = place.core();
    const opening = isNotReached(core.openDesktop(place.all[0].name, { readyMs: 50_000 }));
    await until(() => place.runs().length > 0, 'the start of ssh');
    await core.closeDesktops();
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

// Orca gives a plugin 2 seconds for its end. After the others, so that nothing else here takes time.
describe('the end is a quick one', () => {
  const LIMIT_MS = 1_600;

  for (const [what, how, isOpen] of [
    ['with a page open, and an ssh that never leaves by itself', { leavingMs: 60_000 }, true], ['with an ssh that is still connecting', { connectingMs: null }, false],
  ]) {
    test(`closeDesktops ${what}: all is gone in time`, async (t) => {
      const place = await makeForwardPlace(t);
      place.behave(how);
      const core = place.core();
      const opening = core.openDesktop(place.all[0].name);
      const outcome = isOpen ? null : isNotReached(opening);
      outcome?.catch(() => {}); // it is looked at below
      const browser = isOpen ? await connect(t, (await opening).address) : null;
      await until(() => place.runs().length > 0, 'the start of ssh');
      const startedAt = Date.now();
      let closedAfter = 0;
      browser?.socket.on('close', () => (closedAfter = Date.now() - startedAt));
      await core.closeDesktops();
      const took = Date.now() - startedAt;
      assert.deepEqual(place.left(), []);
      assert.ok(took < LIMIT_MS, `after ${took} ms`);
      await outcome;
      if (browser) await until(() => browser.isClosed, 'the end of the open connection');
      assert.ok(closedAfter < 700, `the page was let go after ${closedAfter} ms, and not only with ssh`);
    });
  }

  test('nobody comes for the set time: the port closes at once, and an ssh that never leaves is killed', async (t) => {
    const place = await makeForwardPlace(t);
    place.behave({ leavingMs: 60_000 });
    const { address } = await place.core().openDesktop(place.all[0].name, { idleMs: 300 });
    await place.leaving();
    const toldAt = Date.now();
    await until(() => !listens(address), 'the end of the port');
    assert.ok(Date.now() - toldAt < 700, `the port after ${Date.now() - toldAt} ms`);
    await place.leavesNothing();
    assert.ok(Date.now() - toldAt < LIMIT_MS, `all after ${Date.now() - toldAt} ms`);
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
  await core.closeDesktops();
  const [, low, high] = mine.keys();
  await Promise.all([close(high), close(low)]);
  const port = await open();
  assert.ok(port === low || (port < low && port >= 46080 && !mine.has(port)), `${port}, and ${low} was free`);
});
