// Stops and starts a Codespace. What was asked for stands in its record until GitHub confirms it, so
// another process can go on when this one dies. bin/connect.sh lets Orca through only while `power` is
// "on", and it never is while an order is there.
//
//   order  { id, want: 'stop' | 'start', at, by, code, text, lastUsedAt }: the newest one counts
//   sent   { want, at }: the last order that went to GitHub, written before it goes
//   heldOff  true: one that is on again right after its last stop is not stopped once more
//   stoppedAt, usedAtStop  when the plugin saw the last stop, and GitHub's `last_used_at` then. Not while it is on
//
// One process at a time works on the orders of a Codespace, under a lock that a dead process loses.
import { randomBytes } from 'node:crypto';
import { checkCodespace } from './check.js';
import { isBeingDeleted } from './delete.js';
import { PluginError } from './errors.js';
import { shortName } from './foreign-text.js';
import { webUrl } from './host.js';
import { nameOf } from './losses.js';
import { clock, isGone, isStopped, isUnclear, noteState } from './on-time.js';
import { stopWouldDelete } from './read-back.js';
import { keeperContent } from './settings.js';

const LOOKS = 36;
const PAUSE_MS = 5_000;
const LOCK_WAIT_MS = 120_000;
const LOOK_THERE_MS = 60_000;
const SAME_ORDER_AGAIN_MS = { stop: 60_000, start: 30_000 };
// For so long GitHub's state can still be the one from before the last order.
const ON_ITS_WAY_MS = 60_000;
// Nobody expects a start any more that was asked for before a sleep of the computer.
const OLD_MS = 10 * 60_000;
// A connection that asked GitHub just before a stop can start the Codespace again.
const HOLD_OFF_MS = 2 * 60_000;

// ---- What a person or a bot asks for

const ASKED = {
  person: { code: 'asked', text: 'Somebody asked for the stop, and not its bot.' },
  bot: { code: 'asked-by-bot', text: 'Its bot asked for the stop.' },
};

// `by` is 'bot' when the paired or managing bot asks: then it gets no news of the stop.
export async function stopCodespace(core, name, { despite = [], by = 'person' } = {}) {
  if (!Object.hasOwn(ASKED, by)) {
    throw new PluginError('bad-wish', { what: 'A stop is asked for by "person" or by "bot", and nobody else.', state: 'Nothing was asked for.', next: 'Say which of the two.' });
  }
  const codespace = await core.gh.codespace(name);
  if (!isStopped(codespace.state) && stopWouldDelete(codespace)) throw wouldDelete(name);
  const { status, record } = await core.records.read(codespace.id);
  if (status !== 'ok') return stopWithoutRecord(core, codespace);
  if (isStopped(codespace.state) && record.power === 'off' && !record.order) return stopped(record);

  const notices = [];
  if (codespace.state === 'Available' && record.power === 'on') {
    const { agents, isWhole } = await agentsThere(core, codespace);
    if (!agents) notices.push({ code: 'agents-not-known', text: 'It could not be seen whether an agent was at work there.' });
    const atWork = (agents ?? []).filter(({ state }) => state === 'working');
    if (atWork.some(({ key }) => !despite.includes(key))) throw agentsAtWork(name, atWork, isWhole);
  }
  const order = await place(core, codespace, { want: 'stop', by, ...ASKED[by] });
  const answer = (await work(core, codespace.id, order, LOCK_WAIT_MS)) ?? busy(name, order);
  return { ...answer, notices: [...notices, ...answer.notices] };
}

export async function startCodespace(core, name) {
  const codespace = await core.gh.codespace(name);
  await core.checkWay(codespace.id);
  const isOnNow = ({ power, order }) => codespace.state === 'Available' && power === 'on' && !order;
  // Who asks for one that is on wants to use it: the time without work begins anew.
  const record = await core.records.mustChange(codespace, (current) => (isOnNow(current) ? { ...current, watch: undefined } : current));
  if (isOnNow(record)) return isOn(core, record, codespace);
  const order = await place(core, codespace, { want: 'start', code: 'started', text: 'It was started because somebody asked for it.' });
  return (await work(core, codespace.id, order, LOCK_WAIT_MS)) ?? busy(name, order);
}

// For an order that nobody may be working on, such as that of a worker that died.
export async function goOn(core, nameOrId, { waitMs = 0 } = {}) {
  // Without GitHub, which may not answer now.
  for (const id of await core.records.ids()) {
    const { record } = await core.records.read(id);
    if (![id, record?.name].includes(String(nameOrId))) continue;
    const order = record && orderOf(record);
    if (order) return (await work(core, id, order, waitMs)) ?? { status: 'busy' };
  }
  return { status: 'nothing' };
}

// `isWhole` when the look on the Codespace saw them all. Without it there may be others.
async function agentsThere(core, { id, name }) {
  const host = await core.connection.host(id).catch(() => null);
  if (!host) return { agents: null };
  const look = await checkCodespace(core, name, { connection: core.connectionTo(host), timeoutMs: LOOK_THERE_MS }).catch(() => null);
  const { agents: seen, notSeen } = look?.lookedNow ? look.look.answer : {};
  const isWhole = Boolean(seen) && !notSeen.some(({ what }) => ['agents', 'everything'].includes(what));
  // A list that is not whole counts only when somebody in it is at work.
  const isAnswer = isWhole || seen?.some(({ state }) => state === 'working');
  const agents = isAnswer ? seen : await core.orca.agents(host).catch(() => null);
  return { isWhole, agents: agents?.map((agent) => ({ ...agent, key: agent.address ?? [agent.tool, agent.name].filter(Boolean).join(' ') })) };
}

const place = async (core, codespace, wish) => {
  const { order } = await core.records.mustChange(codespace, (record) => withOrder(core, record, codespace, { by: 'person', ...wish }));
  return order;
};

export function withOrder({ now }, record, codespace, wish) {
  const order = { id: randomBytes(8).toString('hex'), at: now().toISOString(), lastUsedAt: codespace.last_used_at ?? null, ...wish };
  // Used up by the second stop itself, and by a start that somebody asked for, also when it fails.
  const heldOff = wish.want === 'start' || wish.code === 'held-off' || undefined;
  return { ...record, power: wish.want === 'stop' ? 'stopping' : 'off', order, heldOff, reason: { at: order.at, code: order.code, text: order.text } };
}

// core/create.js writes "stopping" and no order.
export const orderOf = (record) =>
  record.order ?? (record.power === 'stopping' ? { id: null, want: 'stop', at: null, by: 'plugin', ...record.reason } : null);

// ---- The work on an order, for whoever finds it

// Null when another process was at work on it all the time.
async function work(core, id, order, waitMs) {
  let begun = false;
  try {
    return await core.orders.hold(String(id), waitMs, () => {
      begun = true;
      return finish(core, id, order);
    });
  } catch (error) {
    if (begun || error.code !== 'record-busy') throw error;
    return null;
  }
}

async function finish(core, id, order) {
  const step = order.want === 'stop' ? stopStep : startStep;
  const now = { core, id, order, said: null, again: false };
  // Before GitHub is asked, so that nothing slow comes between its word "Available" and the connection.
  if (order.want === 'start') now.key = await keyOf(core);
  for (let look = 0; look < LOOKS; look += 1) {
    if (look) await core.wait(PAUSE_MS);
    const { record } = await core.records.read(id);
    const present = record && orderOf(record);
    if (present?.id !== order.id) return endedElsewhere(core, order, record);
    Object.assign(now, { record, codespace: null });
    try {
      now.codespace = await core.gh.codespace(record.name);
      now.said = null;
    } catch (error) {
      now.said = error.what;
      if (error.code !== 'not-found') continue;
      now.said = await otherAccount(core, record);
      if (!now.said) return gone(now);
      continue;
    }
    if (isGone(now.codespace.state)) return gone(now);
    const answer = await step(now);
    if (answer) return answer;
  }
  throw await notConfirmed(now);
}

async function stopStep(now) {
  const { core, order, record, codespace } = now;
  const { state } = codespace;
  if (isStopped(state)) {
    if (onItsWay(now, 'start')) return null;
    return stopped(await settle(now, 'off', seenOff(now)));
  }
  // Nobody worked on this order for long, and it was used since. Not by Orca: the word has kept it out.
  if (order.lastUsedAt && codespace.last_used_at !== order.lastUsedAt && age(now, order.at) > OLD_MS && !(age(now, record.sent?.at) <= OLD_MS)) {
    if (state !== 'Available') return null;
    if (!now.key) {
      now.key = await keyOf(core);
      return null;
    }
    return arrive(now, 'started-elsewhere', 'Somebody started it elsewhere after the stop, so it stays on.');
  }
  if (state === 'ShuttingDown') return null;
  if (stopWouldDelete(codespace)) {
    if (state !== 'Available') return null;
    const error = wouldDelete(record.name);
    await settle(now, 'on', { reason: { code: error.code, text: error.what } });
    throw error;
  }
  if (!isDue(now)) return null;
  await noteSent(now);
  // While a Codespace is still being set up GitHub may refuse it. Only the state counts.
  await core.gh.stop(record.name).then(
    () => (now.again = false),
    (error) => Object.assign(now, { again: true, said: error.what }),
  );
  return null;
}

async function startStep(now) {
  const { core, order, record, codespace } = now;
  const { state } = codespace;
  if (state === 'Available') return onItsWay(now, 'stop') ? null : arrive(now, 'started', 'It was started because somebody asked for it.');
  if (!isStopped(state)) return null;
  if (age(now, order.at) > OLD_MS) {
    if (onItsWay(now, 'start')) return null;
    return giveUp(now, new PluginError('start-not-finished', {
      what: `The start of the Codespace ${record.name}, asked for at ${clock(order.at)}, was not finished in time.`,
      state: 'It is stopped.',
      next: 'Ask for the start again with codespace_start.',
    }));
  }
  if (now.refusal && !onItsWay(now, 'start')) return giveUp(now, now.refusal, { code: 'start-refused' });
  if (now.refusal || !isDue(now)) return null;
  await noteSent(now);
  const { outcome, error } = await core.gh.start(record.name);
  now.again = outcome !== 'taken';
  if (error) now.said = error.what;
  // 409: it is busy with something else. 429: asked too often.
  if (outcome !== 'refused' || /HTTP (?:409|429)/.test(error.what)) return null;
  const { code, what, next } = error;
  now.refusal = new PluginError(['signed-out', 'gh-missing'].includes(code) ? code : 'start-refused', { what, state: 'It was not started.', next });
  if (!onItsWay(now, 'start')) return giveUp(now, now.refusal, { code: 'start-refused' });
  // The start before this one may have been taken all the same. So its time counts, and no more are sent.
  await changeOrder(now, () => ({ sent: record.sent }));
  return null;
}

// For one of which nobody asked for anything, though GitHub seems to say something else than the word.
// Gives what became of it as `status`. Without one the word is right, or it cannot be told: then
// `codespace` is what GitHub says, or `problem` why it says nothing.
export async function correct(core, id) {
  try {
    return await core.orders.hold(String(id), 0, () => compare(core, id));
  } catch (error) {
    if (error.code === 'record-busy') return { status: 'busy' };
    throw error;
  }
}

async function compare(core, id) {
  const { record } = await core.records.read(id);
  if (!record || orderOf(record)) return { status: 'asked-meanwhile' };
  // An order without an id: settle() then goes on only while there is none.
  const now = { core, id, record, order: {} };
  if (record.power !== 'on') now.key = await keyOf(core);
  try {
    now.codespace = await core.gh.codespace(record.name);
  } catch (error) {
    if (error.code !== 'not-found') return { problem: error.what };
    const problem = await otherAccount(core, record);
    return problem ? { problem } : gone(now);
  }
  const { codespace } = now;
  const { state } = codespace;
  if (isGone(state)) return gone(now);

  if (record.power === 'on') {
    if (!isStopped(state)) return { codespace };
    const text = `It was stopped, and not by this plugin: its 12 hours or its idle time were over, or somebody stopped it elsewhere.${lastAtWork(record)}`;
    await settle(now, 'off', { ...seenOff(now), reason: { code: 'stopped-elsewhere', text } });
    return { status: 'stopped-elsewhere' };
  }
  if (isStopped(state) || state === 'ShuttingDown' || (await isBeingDeleted(core, id))) return { codespace };
  const isHeldOff = record.stoppedAt && !record.heldOff && age(now, record.stoppedAt) <= HOLD_OFF_MS;
  if (isHeldOff && !isUnclear(state) && !stopWouldDelete(codespace)) {
    const wish = { want: 'stop', by: 'plugin', code: 'held-off', text: 'It was on again right after its stop, though nobody asked for a start. So the plugin stopped it once more.' };
    const { order } = await core.records.mustChange(record, (current) => {
      if (orderOf(current)) throw overtaken(current);
      return withOrder(core, current, codespace, wish);
    });
    return finish(core, id, order);
  }
  if (state === 'Available') {
    const answer = await arrive(now, 'started-elsewhere', 'Somebody started it elsewhere, so it stays on.');
    return answer ? { status: 'started-elsewhere' } : { codespace };
  }
  const text = `GitHub says ${state} about it, though nobody asked for a start here. It may cost money, and Orca is not connected to it.`;
  const reason = record.reason?.code === 'on-not-connected' ? record.reason : { code: 'on-not-connected', text };
  await settle(now, 'off', { reason, ...noteState(record, codespace, core.now()) });
  return { status: 'on-not-connected' };
}

function seenOff({ core, record, codespace }) {
  const at = core.now();
  return { stoppedAt: at.toISOString(), usedAtStop: codespace.last_used_at ?? null, ...noteState(record, codespace, at) };
}

function lastAtWork({ agents }) {
  const atWork = (agents?.list ?? []).filter(({ state }) => state === 'working').map(({ name, tool }) => shortName(name ?? tool));
  return atWork.length > 0 ? ` At work when it was last seen, at ${clock(agents.at)}: ${atWork.join(', ')}.` : '';
}

// GitHub says that it is on. The keeper there hears of the settings first, but a person is never kept out
// by a setting. Null when its deletion began meanwhile.
async function arrive(now, code, text) {
  const { core, codespace } = now;
  const keeper = await tellKeeper(core, now.record, now.key);
  if (await isBeingDeleted(core, now.id)) return null;
  const record = await settle(now, 'on', { keeper, watch: undefined, reason: { code, text }, ...noteState(now.record, codespace, core.now()) });
  return isOn(core, record, codespace);
}

async function giveUp(now, error, { code = error.code, ...change } = {}) {
  await settle(now, 'off', { ...change, reason: { code, text: error.message } });
  throw error;
}

// `stoppedAt` only for one that was on until then, and not for its bot, which has the answer of its call.
function gone(now) {
  const { core, order, record } = now;
  const { lastSeen, power } = record;
  const wasOn = lastSeen ? !isStopped(lastSeen.state) && !isGone(lastSeen.state) : power === 'on';
  return giveUp(now, isNoMore(record.name), { stoppedAt: wasOn && order.code !== 'asked-by-bot' ? core.now().toISOString() : undefined });
}

// The end of an order: the word, and no order any more.
async function settle({ core, id, order, record: { name } }, power, change) {
  const at = core.now().toISOString();
  return core.records.mustChange({ id, name }, (record) => {
    if (orderOf(record)?.id !== order.id) throw overtaken(record);
    const reason = { at, ...(change.reason ?? { code: order.code ?? 'other-payer', text: order.text ?? 'The plugin stopped it at its creation, because somebody else pays for it than the plan said.' }) };
    return { ...record, ...change, power, order: undefined, reason, ...(power === 'on' && { heldOff: undefined, stoppedAt: undefined, usedAtStop: undefined }) };
  });
}

// GitHub can say "Available" for some seconds after a stop, and "Shutdown" after a start.
const onItsWay = (now, want) => now.record.sent?.want === want && age(now, now.record.sent.at) < ON_ITS_WAY_MS;
const isDue = (now) => {
  const { sent } = now.record;
  return now.again || sent?.want !== now.order.want || age(now, sent.at) >= SAME_ORDER_AGAIN_MS[now.order.want];
};
const age = ({ core }, at) => Math.abs(core.now() - new Date(at));
const changeOrder = ({ core, record, order }, change) =>
  core.records.mustChange(record, (current) => {
    if (orderOf(current)?.id !== order.id) throw overtaken(current);
    return { ...current, ...change(current) };
  });
// With the state from before it, so that after a start it is known since when it is on.
const noteSent = (now) =>
  changeOrder(now, (current) => {
    const at = now.core.now();
    return { ...noteState(current, now.codespace, at), sent: { want: now.order.want, at: at.toISOString() } };
  });

// For another account GitHub's "not found" says nothing about it.
// Null when the right one is signed in, or when it is not known which one that is.
async function otherAccount({ gh, plans, githubHost }, { planId = 'none' }) {
  const { value: plan } = await plans.read(planId);
  if (!plan?.account) return null;
  try {
    const account = await gh.account();
    return account === plan.account
      ? null
      : `The account ${account} is signed in, but the Codespace belongs to ${plan.account}. Sign in with: gh auth switch -h ${githubHost} -u ${plan.account}`;
  } catch (error) {
    return error.what;
  }
}

// Another process had the lock before, and finished the order or found a newer one. The word alone does
// not tell which: a deletion writes "off" too, before it asks GitHub.
async function endedElsewhere(core, order, record) {
  if (record && !record.order && record.power === (order.want === 'stop' ? 'off' : 'on')) {
    const codespace = await core.gh.codespace(record.name).catch(() => null);
    if (order.want === 'stop' && isStopped(codespace?.state)) return stopped(record);
    if (order.want === 'start' && codespace?.state === 'Available') return isOn(core, record, codespace);
  }
  throw overtaken(record);
}

async function stopWithoutRecord(core, { name }) {
  const now = { core, said: null };
  let sentAt = -Infinity;
  for (let look = 0; look < LOOKS; look += 1) {
    if (look) await core.wait(PAUSE_MS);
    now.codespace = await core.gh.codespace(name).catch((error) => {
      if (error.code === 'not-found') throw error;
      now.said = error.what;
      return null;
    });
    const state = now.codespace?.state;
    if (isGone(state)) throw isNoMore(name);
    if (isStopped(state)) {
      const text = 'The plugin has no good record of it, so it cannot see whether something starts it again.';
      return { ...stopped({ name, stoppedAt: core.now().toISOString() }), notices: [{ code: 'no-record', text }] };
    }
    if (!state || state === 'ShuttingDown' || core.now() - sentAt < SAME_ORDER_AGAIN_MS.stop) continue;
    await core.gh.stop(name).then(
      () => (sentAt = core.now()),
      (error) => (now.said = error.what),
    );
  }
  throw stopNotConfirmed(name, now);
}

// ---- The settings file for the keeper

// Whether the file there says something else than the settings, or may do so. Without a word on it, there
// is none, and the keeper goes by the defaults.
const isBehind = ({ settings, keeper }, now) =>
  Boolean(keeper?.problem) ||
  // At the time of the writing: a set time that has passed since then changes nothing.
  keeperContent({ settings }, keeper?.at ? new Date(keeper.at) : now) !== (keeper?.content ?? keeperContent({}, now));

const keyOf = ({ connection }) => connection.key().then((path) => ({ path }), (error) => ({ error }));

// Gives what the record then says about the file.
async function tellKeeper({ gh, now }, record, key) {
  const at = now();
  const content = keeperContent(record, at);
  try {
    if (key.error) throw key.error;
    await gh.writeSettings(record.name, key.path, content);
    return { at: at.toISOString(), content };
  } catch (error) {
    return { ...record.keeper, problem: error.what ?? error.message };
  }
}

// Writes the file when it is behind and the Codespace is on. Gives a notice when it could not.
export async function keepUp(core, id) {
  const due = async () => {
    const { record } = await core.records.read(id);
    return record?.power === 'on' && !record.order && isBehind(record, core.now()) ? record : null;
  };
  if (!(await due())) return null;
  const key = await keyOf(core);
  try {
    return await core.orders.hold(String(id), 10_000, async () => {
      const record = await due();
      if (!record || (await core.gh.codespace(record.name)).state !== 'Available') return null;
      const keeper = await tellKeeper(core, record, key);
      await core.records.mustChange(record, (current) => ({ ...current, keeper }));
      return keeper.problem ? notTold(keeper.problem) : null;
    });
  } catch (error) {
    return notTold(error.what ?? error.message);
  }
}

const notTold = (problem) => ({
  code: 'keeper-not-told',
  text: `The settings are kept, but on the Codespace itself what changed does not hold yet: ${problem} The plugin tries again.`,
});

// ---- Answers and errors

const stopped = ({ name, stoppedAt = null }) => ({
  status: 'stopped',
  name,
  stoppedAt,
  notices: [],
  text: `GitHub confirmed that the Codespace ${name} is stopped. It stays stopped until somebody asks for a start.`,
});

async function isOn(core, { name, keeper }, codespace) {
  return {
    status: 'on',
    name,
    codespace: await core.entry(codespace, []),
    notices: keeper?.problem ? [notTold(keeper.problem)] : [],
    text: `The Codespace ${name} is on. Orca connects to it by itself within about a minute. When it does not, click Connect for it in Orca, under Settings, Remote hosts.`,
  };
}

const stateOf = ({ codespace, said }) => `${codespace ? `GitHub says ${codespace.state}.` : 'GitHub did not say how it is.'}${said ? ` ${said}` : ''}`;

const stopNotConfirmed = (name, now) =>
  new PluginError('stop-not-confirmed', {
    what: `The stop of the Codespace ${name} is not confirmed. ${stateOf(now)}`,
    state: 'It may still be on and cost money. Orca is kept out of it.',
    next: `Look at ${webUrl(now.core.githubHost, '/codespaces')}, or ask for the stop again with codespace_stop.`,
  });

const startNotConfirmed = (name, now) =>
  new PluginError('start-not-confirmed', {
    what: `The start of the Codespace ${name} is not finished. ${stateOf(now)}`,
    state: `It ${now.codespace && !isStopped(now.codespace.state) && !isUnclear(now.codespace.state) ? 'is on and costs money' : 'may be on and cost money'}, and Orca is not connected to it.`,
    next: 'Wait a little and look again with codespaces_look, or ask for a stop with codespace_stop.',
  });

// The order stays, for whoever goes on with it.
async function notConfirmed(now) {
  const { core, order, record } = now;
  const error = (order.want === 'stop' ? stopNotConfirmed : startNotConfirmed)(record.name, now);
  await changeOrder(now, () => ({ reason: { at: core.now().toISOString(), code: error.code, text: error.message } }));
  return error;
}

const busy = (name, { want }) => {
  throw new PluginError('busy', {
    what: `Another call is still at work on the Codespace ${name}.`,
    state: `That a ${want} is asked for stands in the record, and the plugin goes on with it.`,
    next: 'Look at the Codespace in a minute, with codespaces_look.',
  });
};

const overtaken = (record) =>
  new PluginError('overtaken', {
    what: `Something else was asked for meanwhile${record?.order ? `: a ${record.order.want}` : ''}.`,
    state: 'The newer order counts, and this one ended.',
    next: 'Look at the Codespace to see how it is now.',
  });

const isNoMore = (name) =>
  new PluginError('gone', {
    what: `GitHub has the Codespace ${name} no longer. Somebody deleted it elsewhere.`,
    state: 'It is not on, and costs nothing.',
    next: 'Ask for its deletion to clear up what is left of it on this computer.',
  });

const wouldDelete = (name) =>
  new PluginError('stop-would-delete', {
    what: `A stop could delete the Codespace ${name} with everything on it: GitHub keeps it for zero days, or did not say how long.`,
    state: 'It was not stopped.',
    next: 'Tell the person. To end it, ask for its deletion with codespace_delete: that says first what would be lost.',
  });

function agentsAtWork(name, atWork, isWhole) {
  const agents = atWork.map(({ key, tool, name: title, since }) => ({ key, tool, name: title, since }));
  return new PluginError('agents-at-work', {
    what: `On the Codespace ${name} is at work: ${agents.map(nameOf).join(', ')}. A stop ends it.${isWhole ? '' : ' There may be others: not all agents could be seen.'}`,
    state: 'It was not stopped.',
    next: `To stop it all the same, ask again with despite: ${JSON.stringify(agents.map(({ key }) => key))}.`,
    agents,
  });
}
