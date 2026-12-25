// What the worker does once a minute for each Codespace that has a record. It goes on with what was
// asked for and is not finished, corrects the word when GitHub says something else, and stops a Codespace
// that has had no work for the set time.
import { checkCodespace } from './check.js';
import { decide } from './decide.js';
import { forgetUnreadable, noteUnreadable } from './news.js';
import { isGone, isStopped, isUnclear, noteState } from './on-time.js';
import { correct, goOn, keepUp, orderOf, withOrder } from './power.js';
import { redact } from './secrets.js';

const LOOK_LIMIT_MS = 120_000;
// A look that nothing waits for, but the next round at this Codespace does.
const FIRST_LOOK_LIMIT_MS = 60_000;
const FIRST_LOOK_AGAIN_MS = 5 * 60_000;
// So that the time since when it is on is known when somebody starts it elsewhere: see core/on-time.js.
const NOTE_AGAIN_MS = 4 * 60_000;

// Gives the function for one round. A Codespace that an earlier round is still at work on is left to it,
// so a round can begin while the last one goes on. Its answer has a line for each other one:
// { id, name, status } or { id, name, error }, and with `problem` when the record cannot be read.
export function openRounds(core) {
  const atWork = new Set();
  // By the id: in which row, and when, the last look came to its end.
  const tried = new Map();

  return async function round() {
    const ids = (await core.records.ids()).filter((id) => !atWork.has(id));
    if (ids.length === 0) return [];
    ids.forEach((id) => atWork.add(id));
    const asked = await core.gh.codespaces().then((list) => ({ list }), (error) => ({ problem: error.what ?? error.message }));
    // Orca's hosts, for all Codespaces of this round, and only when one is on.
    let hosts;
    asked.hosts = () => (hosts ??= core.orca.hosts());
    return Promise.all(
      ids.map(async (id) => {
        let record;
        try {
          let status, reason;
          ({ status, record, reason } = await core.records.read(id));
          if (record) return { id, name: record.name, status: await one(core, id, record, { ...asked, tried }) };
          return status === 'missing' ? { id, name: null, status } : await unreadable(core, id, reason, asked);
        } catch (error) {
          return { id, name: record?.name ?? null, error };
        } finally {
          atWork.delete(id);
        }
      }),
    );
  };
}

const inList = (list, id) => list?.find((each) => String(each.id) === id) ?? null;

async function unreadable(core, id, reason, { list }) {
  await core.checkWay(id);
  const codespace = inList(list, id);
  const isOn = codespace && ![isStopped, isGone, isUnclear].some((is) => is(codespace.state));
  if (isOn) await noteUnreadable(core, id, codespace.name);
  else if (list && !isUnclear(codespace?.state)) await forgetUnreadable(core, id);
  const costs = isOn ? ' GitHub says that it is on, so it costs money, and the plugin does not stop it.' : '';
  const problem = redact(`The plugin's record of it cannot be read: ${reason}${costs}`);
  return { id, name: codespace?.name ?? null, status: 'unreadable', problem };
}

async function one(core, id, record, { list, problem, hosts, tried }) {
  if (orderOf(record)) return (await goOn(core, id)).status;
  const codespace = inList(list, id);
  if (record.power === 'on') {
    if (codespace && !isStopped(codespace.state) && !isGone(codespace.state)) return lookForWork(core, id, { hosts, tried }, codespace);
    if (!list) return lookForWork(core, id, { hosts, tried }, null, problem);
    const { status, codespace: present, problem: why } = await correct(core, id);
    return status ?? lookForWork(core, id, { hosts, tried }, present ?? null, why);
  }
  if (!codespace || isGone(codespace.state)) {
    // The list says that GitHub has it no longer. Noted once, without a look of its own, so that nobody is asked for a bot for it.
    // It keeps the time of the last real sighting: nobody watched it since.
    if (list && !isGone(record.lastSeen?.state)) {
      await core.records.mustChange(record, (current) => {
        if (current.power !== 'off' || current.order) return current;
        const at = current.lastSeen?.at ?? core.now().toISOString();
        return { ...current, lastSeen: { state: codespace?.state ?? 'Deleted', at }, on: null, running: null };
      });
    }
    return 'off';
  }
  if (!isStopped(codespace.state)) return (await correct(core, id)).status ?? 'off';
  if (!record.lastSeen || isGone(record.lastSeen.state) || Math.abs(core.now() - new Date(record.lastSeen.at)) > NOTE_AGAIN_MS) {
    await core.records.mustChange(record, (current) =>
      // A start can have come and be done since the record was read.
      current.power !== 'off' || current.order ? current : { ...current, ...noteState(current, codespace, core.now()) },
    );
  }
  return 'off';
}

async function lookForWork(core, id, { hosts, tried }, codespace, problem) {
  if (codespace?.state === 'Available') await keepUp(core, id);
  // Orca's own new connections go by what this finds. It runs ssh, and with it each `Match exec` of the person, only
  // after a change.
  await core.checkWay(id, { onlyIfChanged: true }).catch(() => {});
  const host = await core.connection.host(id).catch(() => null);
  const askAgents = async () => {
    if (codespace?.state !== 'Available' || !host) return null;
    return hosts().then((find) => core.orca.agents(host, find)).catch(() => null);
  };

  const { status, record } = await core.records.read(id);
  if (!record) return status;
  // Decides by the record of the moment when it is written: a setting can have changed. Null when somebody
  // asked for something since, also when that is done already: each start begins a new `watch`.
  const note = async (seen, before) => {
    let decision;
    await core.records.mustChange(record, (current) => {
      decision = null;
      if (current.power !== 'on' || current.order || (before && JSON.stringify(current.watch) !== JSON.stringify(before))) return current;
      const now = core.now();
      decision = decide({ record: current, codespace, problem, ...seen, now });
      const next = { ...current, ...(codespace && noteState(current, codespace, now)), ...decision.note };
      if (decision.do !== 'stop') return next;
      return withOrder(core, next, codespace, { want: 'stop', by: 'plugin', code: decision.code, text: decision.text });
    });
    return decision;
  };

  let agents = await askAgents();
  let decision = await note({ agents });
  if (decision?.do === 'look' && new Date(decision.at) <= core.now()) {
    const { watch } = decision.note;
    const check = await lookThere(core, record.name, host);
    tried.set(id, { since: watch.since, at: core.now() });
    agents = await askAgents();
    decision = await note({ check, agents }, watch);
  }
  if (decision?.do === 'stop') return (await goOn(core, id)).status;
  if (decision && agents) await firstLook(core, id, host, tried);
  return decision?.code ?? 'asked-meanwhile';
}

// Once in each unbroken row of rounds, so after each start and each time when this computer was away: only the
// log there tells whether the Codespace stays on without it (core/staying-on.js). Nothing is decided by it.
async function firstLook(core, id, host, tried) {
  const { record } = await core.records.read(id);
  const since = record?.watch?.since;
  if (record?.power !== 'on' || record.order || !since || Date.parse(record.lastLook?.at) >= Date.parse(since)) return;
  const last = tried.get(id);
  if (last?.since === since && Math.abs(core.now() - last.at) < FIRST_LOOK_AGAIN_MS) return;
  await lookThere(core, record.name, host, FIRST_LOOK_LIMIT_MS);
  tried.set(id, { since, at: core.now() });
}

async function lookThere(core, name, host, timeoutMs = LOOK_LIMIT_MS) {
  const at = core.now().toISOString();
  try {
    const { lookedNow, look, state } = await checkCodespace(core, name, { connection: core.connectionTo(host), timeoutMs });
    return lookedNow ? look : { at, failed: `GitHub says ${state} about it.` };
  } catch (error) {
    return { at, failed: error.brief ?? error.what ?? error.message };
  }
}

// Runs a round each minute, and never waits for the one before. Gives a function that ends it. A round that
// is under way then may be cut off anywhere: what was asked for stands in the record. `alongside` is what else is
// done each minute.
export function startRounds({ core, log, everyMs = 60_000, alongside = () => {} }) {
  // The same trouble at each round is one line, until it is over.
  const troubles = new Map();
  const note = (id, what, trouble) => {
    const text = trouble && `${what}: ${trouble.message ?? trouble}`;
    if (text && troubles.get(id) !== text) log(text);
    if (text) troubles.set(id, text);
    else troubles.delete(id);
  };
  const ALL = 'The look at the Codespaces failed';
  const timer = setInterval(() => {
    (async () => alongside())().catch(() => {});
    core
      .round()
      .then(
        (seen) => [{ id: ALL }, ...seen].forEach(({ id, name, error, problem }) => note(id, name ?? id, error ?? problem)),
        (error) => note(ALL, ALL, error),
      )
      .catch(() => {}); // a log that fails must not end the worker
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
