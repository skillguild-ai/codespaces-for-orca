// The way from this computer to the desktop of a Codespace, open only while somebody looks at it. Orca gives a
// plugin no way to forward a port, and Orca's own browser reaches 127.0.0.1 there only when the server may
// control this computer (design.md, "The way to the desktop").
//
// `ssh` serves a Unix socket here, and a small server on 127.0.0.1 passes on to it what the page of the desktop
// asks for. So the plugin sees whether somebody is connected. Each web site in the person's browser can reach
// 127.0.0.1 too, so the server looks at each request: from where it comes, and for which address.
//
// On the other side `cat` waits for the end of its input, and that is a pipe of this process: when it ends, also
// when it is killed, `ssh` ends with it.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer, get, request as ask } from 'node:http';
import { connect } from 'node:net';
import { join } from 'node:path';
import { pipeline } from 'node:stream';
import { PluginError } from './errors.js';
import { redact } from './secrets.js';

const PORT_THERE = 6080; // template/desktop.sh
// The same port again when it is free: Orca lets the person allow an address with its port for good.
const PORTS_HERE = Array.from({ length: 10 }, (_, i) => 46080 + i);
const PAGE = '/vnc.html';
// A test gives other times, and a clock of its own. The last three go to Node's server, which keeps its own time.
const TIMES = {
  pauseMs: 250,
  // Orca ends the plugin's process 2 seconds after it told it to end.
  killAfterMs: 1_000,
  // One that sends no whole request in this time is ended. Node looks for such ones only twice a minute otherwise.
  headersTimeout: 5_000,
  requestTimeout: 5_000,
  connectionsCheckingInterval: 1_000,
};
const CLOCK = { now: () => Date.now(), setTimeout: (work, ms) => setTimeout(work, ms), clearTimeout: (timer) => clearTimeout(timer) };
// Of what ssh says. Much more is kept than is told, so that no token is cut before it is taken out.
const SAID_KEPT = 100_000;
const SAID_LIMIT = 2_000;

export function openForwards({ dir, ssh, times, clock: given }) {
  const clock = given ?? CLOCK;
  const { pauseMs, killAfterMs, ...serverTimes } = { ...TIMES, ...times };
  const ways = new Map();
  let onEnd = () => {};

  // `prepare` runs before anything is connected, once for calls at the same time.
  async function open({ id, host, name }, { idleMs, readyMs, prepare }) {
    const present = ways.get(String(id));
    if (present && !present.isOver) return present.ready;
    const way = { isOver: false };
    ways.set(String(id), way);
    way.ready = (async () => {
      // The one before may be on its way out, with the same socket file.
      await present?.gone;
      await prepare();
      if (way.isOver) throw notReached(name, 'The plugin was switched off meanwhile.');
      const over = () => {
        if (way.isOver) return;
        way.isOver = true;
        if (way.address) onEnd({ name });
      };
      Object.assign(way, start({ socket: join(dir, `${id}.sock`), host, idleMs, over }));
      return (way.address = await way.reach(readyMs, name));
    })();
    way.gone = way.ready.then(() => way.ended, () => {}).then(() => {
      way.isOver = true;
      if (ways.get(String(id)) === way) ways.delete(String(id));
    });
    return way.ready;
  }

  // `over` is called as soon as it begins to end.
  function start({ socket, host, idleMs, over }) {
    const child = spawn(ssh, [
      '-T',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'StreamLocalBindUnlink=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4',
      '-L', `${socket}:127.0.0.1:${PORT_THERE}`,
      host,
      'cat >/dev/null',
    ], { stdio: ['pipe', 'ignore', 'pipe'] });
    const connections = new Set();
    const open = new Set(); // those of them that were let in
    let said = '';
    let isEnding = false;
    let isEnded = false;
    let idle;
    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8').on('data', (text) => (said = (said + text).slice(-SAID_KEPT)));
    const stderrDone = Promise.withResolvers();
    child.once('close', () => stderrDone.resolve(true));

    const server = createServer(serverTimes, (request, response) => {
      if (!letIn(request)) return void response.writeHead(403, { connection: 'close' }).end();
      // `trailer` announces headers behind the body. `pipe` passes none on, and Node throws for one without chunks.
      const { method, url: path, headers: { cookie, trailer, ...headers } } = request;
      const there = ask({ socketPath: socket, method, path, headers: { ...headers, connection: 'close' }, agent: false }, (answer) => {
        try {
          response.writeHead(answer.statusCode, answer.statusMessage, answer.headers);
          pipeline(answer, response, () => {});
        } catch {
          there.destroy(); // Node refuses to send it on, such as the status 99
        }
      });
      there.on('error', () => {});
      // Each way to end without an answer that could be passed on comes by here.
      there.on('close', () => {
        if (!response.headersSent) response.writeHead(502, 'Bad Gateway', { connection: 'close', 'content-length': 0 }).end();
      });
      response.on('close', () => there.destroy());
      request.pipe(there);
    });
    server.on('upgrade', (request, here, first) => {
      here.on('error', () => here.destroy());
      if (!letIn(request)) {
        here.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return void here.destroySoon();
      }
      const there = connect(socket);
      there.on('error', () => here.destroy());
      there.on('close', () => here.destroySoon());
      here.on('close', () => there.destroy());
      there.write(headOf(request), 'latin1');
      there.write(first);
      here.pipe(there).pipe(here);
    });
    server.on('connection', (here) => {
      connections.add(here);
      here.on('close', () => {
        connections.delete(here);
        if (open.delete(here)) wait();
      });
    });
    // Whether the request is for our address and from our own page. A browser names both truly. For a picture, a
    // frame or a link it sends no Origin, but says in Sec-Fetch-Site from where it comes: `none` is the person.
    function letIn({ socket: here, headers: { host: wanted, origin, 'sec-fetch-site': site } }) {
      const own = `127.0.0.1:${here.localPort}`;
      if (wanted !== own || ![undefined, `http://${own}`].includes(origin)) return false;
      if (![undefined, 'same-origin', 'none'].includes(site)) return false;
      clock.clearTimeout(idle);
      open.add(here);
      return true;
    }
    // No new connection any more, and the end of the present ones.
    let isShut = Promise.resolve();
    function shut() {
      if (server.listening) isShut = new Promise((resolve) => server.close(resolve));
      connections.forEach((here) => here.destroy());
      return isShut;
    }
    const wait = () => {
      clock.clearTimeout(idle);
      if (open.size > 0 || isEnding) return;
      idle = clock.setTimeout(end, idleMs);
      idle.unref();
    };

    const ended = new Promise((resolve) => {
      const finish = async (error) => {
        if (isEnded) return;
        isEnding = isEnded = true;
        over();
        if (error) {
          said = error.message;
          stderrDone.resolve(true);
        }
        clock.clearTimeout(idle);
        await shut();
        await rm(socket, { force: true }).catch(() => {});
        resolve();
      };
      child.on('error', finish);
      child.on('exit', () => finish());
    });

    // Its input ends, so that the other side ends too, and no connection is left for which `ssh` would wait.
    function end() {
      // An explicit shutdown can finish while a helper still holds stderr open.
      stderrDone.resolve(false);
      isEnding = true;
      over();
      clock.clearTimeout(idle);
      child.stdin.end();
      shut();
      const timer = clock.setTimeout(() => child.kill('SIGKILL'), killAfterMs);
      timer.unref();
      ended.then(() => clock.clearTimeout(timer));
      return ended;
    }

    async function reach(readyMs, name) {
      const until = clock.now() + readyMs;
      let why = 'It did not answer in time.';
      try {
        for (;;) {
          if (isEnded) {
            // SSH can exit before stderr is drained. A helper holding the pipe open must not extend the deadline.
            let limit;
            const late = new Promise((resolve) => {
              limit = clock.setTimeout(() => resolve(false), Math.max(0, until - clock.now()));
            });
            const complete = await Promise.race([stderrDone.promise, late]);
            clock.clearTimeout(limit);
            if (!complete) child.stderr.destroy();
            const words = complete ? redact(said).trim().slice(-SAID_LIMIT) : '';
            why = `The connection ended.${words ? ` ssh said: ${words}` : ''}`;
            break;
          }
          if (await answers(socket, Math.max(1, until - clock.now()), given)) {
            const port = await listen(server);
            if (isEnding) {
              await shut();
              await ended;
              continue;
            }
            wait();
            return `http://127.0.0.1:${port}${PAGE}`;
          }
          if (clock.now() >= until) break;
          await Promise.race([ended, new Promise((resolve) => clock.setTimeout(resolve, pauseMs))]);
        }
      } catch (error) {
        why = error.message;
      }
      await end();
      throw notReached(name, why);
    }

    return { reach, end, ended };
  }

  return {
    open,
    // `listener` hears the name of each Codespace whose way was open and ends by itself.
    onEnd: (listener) => (onEnd = listener),
    openOne: (id) => {
      const { address, isOver } = ways.get(String(id)) ?? {};
      return address && !isOver ? { address } : null;
    },
    async close() {
      await Promise.all(
        [...ways.values()].map(async (way) => {
          way.isOver = true;
          // One that only looks at the ports so far starts nothing any more, and that look can take long.
          if (!way.end) return;
          await way.end();
          await way.gone;
        }),
      );
    },
  };
}

// Whether the page of the desktop comes through the socket. `timeout` is the idle time of its socket, or, with the
// clock of a test, the time from the start of the question.
function answers(socketPath, timeout, clock) {
  return new Promise((resolve) => {
    const idle = clock ? {} : { timeout };
    const request = get({ socketPath, path: PAGE, ...idle, headers: { host: '127.0.0.1' }, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode === 200);
      request.destroy();
    });
    const limit = clock?.setTimeout(() => request.destroy(), timeout);
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
    request.on('close', () => {
      clock?.clearTimeout(limit);
      resolve(false);
    });
  });
}

// The head of a request as it came, but for the cookies: a browser sends those of every program on 127.0.0.1.
function headOf({ method, url, rawHeaders }) {
  const lines = rawHeaders.flatMap((name, i) => (i % 2 || name.toLowerCase() === 'cookie' ? [] : `${name}: ${rawHeaders[i + 1]}`));
  return [`${method} ${url} HTTP/1.1`, ...lines, '', ''].join('\r\n');
}

async function listen(server) {
  for (const port of [...PORTS_HERE, 0]) {
    server.listen(port, '127.0.0.1');
    try {
      await once(server, 'listening');
      return server.address().port;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw new Error('No port of this computer is free.');
}

const notReached = (name, why) =>
  new PluginError('desktop-not-reached', {
    what: `The desktop of the Codespace ${name} could not be reached. ${why}`,
    state: 'Nothing is left open on this computer.',
    next: `Try again in a moment. Or open its project in Orca, and click the port ${PORT_THERE} in the list "Ports" there.`,
  });
