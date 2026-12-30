// The loop of the plugin's worker. An unhandled rejection would end the worker, so every failure
// ends here, in the log.
import { openTell } from './tell.js';

const EVERY_MS = 15_000;
// Each fourth round is a whole one. Those between are for new Codespaces, and for none that failed.
const WHOLE = 4;
// The person hears of a failure when it lasts: one bad moment of the network is none.
const TELL_AFTER = 12;
const TITLES = { 'set-back': 'A port was open', open: 'A port is open', 'not-known': 'Ports not checked' };

// Gives a function that stops it.
export function watch({ core, host, log, everyMs = EVERY_MS }) {
  // By the id of the Codespace, until it is well again: since which round, what was logged, and whether the person knows.
  const troubles = new Map();
  // By the id too, while it is on: the last look at the ports, what it had to tell, and whether the person knows.
  const ports = new Map();
  // What was open and is private again. The person hears of each, whatever comes after it.
  const setBack = new Set();
  const tell = openTell(host);
  let broken;
  let brokenPorts;
  let githubHost;
  let round = 0;
  let stopped = false;
  let timer;

  async function look(scope) {
    const isWhole = round % WHOLE === 0;
    const news = await scope.newConnections(isWhole ? {} : { onlyNew: true, except: [...troubles.keys()] });
    if (isWhole) {
      broken = undefined;
      for (const id of troubles.keys()) if (!news.some((one) => one.id === id && one.status === 'failed')) troubles.delete(id);
    }
    for (const one of news) {
      if (stopped) return;
      // Of the others core/news.js tells.
      if (one.status === 'failed') await fail(one);
    }
  }

  async function fail({ id, host: name, repository, path, error }) {
    const trouble = troubles.get(id) ?? { since: round };
    troubles.set(id, trouble);
    // The same trouble at each round is one line.
    const logOnce = (kind, text) => {
      if (trouble[kind] !== text) log(text);
      trouble[kind] = text;
    };
    logOnce('failure', `${name}: ${error.message}`);
    if (trouble.told || round - trouble.since < TELL_AFTER) return;
    const body =
      `Orca has a server for ${name}, but the project ${repository} could not be added. The plugin goes on trying. ` +
      `It looked in the folder ${path}. The reason: ${error.what ?? error.message}`;
    await tell('Codespace not ready', body).then(
      () => (trouble.told = true),
      (failure) => logOnce('notification', `${name}: the notification failed: ${messageOf(failure)}`),
    );
  }

  // After the news, because a new connection is one reason for a look at the ports.
  async function lookAtPorts(scope) {
    const { looks, on } = await scope.checkPorts({ done: [...ports.values()].map(({ key }) => key) });
    if (stopped) return;
    brokenPorts = undefined;
    for (const id of ports.keys()) if (!on.includes(id)) ports.delete(id);
    for (const { id, key, host: name, status, text } of looks) {
      if (status === 'not-looked') continue;
      const title = TITLES[status];
      const body = title && `${name}: ${text}`;
      if (status === 'set-back') {
        log(body);
        setBack.add({ title, body });
        ports.set(id, { key, told: true });
        continue;
      }
      const before = ports.get(id);
      const isKnown = before?.body === body;
      ports.set(id, { key, title, body, told: !body || (isKnown && before.told), failure: isKnown ? before?.failure : undefined });
      if (body && !isKnown) log(body);
    }
    for (const one of [...setBack, ...ports.values()]) {
      if (stopped) return;
      if (one.told) continue;
      await tell(one.title, one.body).then(
        () => {
          one.told = true;
          setBack.delete(one);
        },
        (error) => {
          const failure = `The notification about the ports failed: ${messageOf(error)}`;
          if (one.failure !== failure) log(failure);
          one.failure = failure;
        },
      );
    }
  }

  function faultOf(what, before, error) {
    const text = `The look ${what} failed: ${messageOf(error)}`;
    if (!stopped && before !== text) log(text);
    return text;
  }

  async function pass(scope) {
    if (scope.githubHost !== githubHost) {
      githubHost = scope.githubHost;
      // The first pass on a host checks every connection and port there.
      round = 0;
      troubles.clear();
      ports.clear();
      broken = brokenPorts = undefined;
    }
    await look(scope).catch((error) => (broken = faultOf('for new connections', broken, error)));
    if (round % WHOLE === 0 && !stopped) {
      await lookAtPorts(scope).catch((error) => (brokenPorts = faultOf('at the ports', brokenPorts, error)));
    }
  }

  function next() {
    if (stopped) return;
    timer = setTimeout(() => {
      (core.withHost ? core.withHost(pass) : pass(core))
        .catch((error) => (broken = faultOf('for new connections', broken, error)))
        .finally(() => (round += 1))
        .then(next, next);
    }, everyMs);
    timer.unref();
  }

  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

const messageOf = (error) => error?.message ?? error;
