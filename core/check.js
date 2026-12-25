// One look at a Codespace: what is on it that GitHub does not have, who works there, and when a
// key was last typed. The script check.sh does the looking, on the Codespace itself. What comes
// back is text by others: it is read as data, and never run or put into a shell.
import { PluginError } from './errors.js';
import { isStopped } from './on-time.js';
import { mustConnect, runScript } from './remote-script.js';
import { redactAll } from './secrets.js';
import { notKeptAfter } from './staying-on.js';

const LIMIT_MS = 120_000;
// From the beginning of a look to the end of the stop that follows it (design.md, "Work that is not pushed").
const STOP_AFTER_LOOK_MS = 5 * 60_000;

export async function checkCodespace(core, name, { connection, timeoutMs = LIMIT_MS } = {}) {
  mustConnect(connection);
  const codespace = await core.gh.codespace(name);
  const { id, state, last_used_at: lastUsedAt = null } = codespace;
  const { status, record, reason } = await core.records.read(id);
  if (status === 'missing') throw notMadeHere(name);
  if (status === 'unreadable') throw damaged(name, id, reason);

  // `gh` starts a Codespace that is off, or going off, when something connects to it.
  if (state !== 'Available') {
    const look = record.lastLook ?? null;
    const upToDate = look && isStopped(state) && stoppedRightAfter(look, codespace) ? 'yes' : 'not-known';
    return { id, name, state, lookedNow: false, look, upToDate, kept: true };
  }

  await core.checkWay(id);
  const at = core.now().toISOString();
  const look = redactAll({ at, lastUsedAt, answer: await askCodespace(name, connection, timeoutMs) });
  // A record that was deleted meanwhile is not made again: without an id it is refused.
  const kept = await core.records.change(id, (current) => {
    if (isNewer(current?.lastLook, look, core.now())) return current;
    return { ...current, lastLook: look, notKept: notKeptAfter(current.notKept, look) };
  }).then(({ lastLook }) => lastLook?.at === at, () => false);
  return { id, name, state, lookedNow: true, look, upToDate: 'yes', kept };
}

// Another look can have begun after this one and be done before it. One from the future is none: a clock
// was set back.
const isNewer = (other, look, now) => Date.parse(other?.at) > Date.parse(look.at) && Date.parse(other.at) <= now;

// GitHub's time of last use moves only with a start, so it tells whether there was one since the
// look. GitHub deletes a stopped Codespace a fixed time after its stop, so that time gives the stop.
// The time of the look is the Codespace's own: the clock of this computer can be wrong.
function stoppedRightAfter({ lastUsedAt, answer }, codespace) {
  const { last_used_at: lastUsedNow, retention_expires_at: deleted, retention_period_minutes: kept } = codespace;
  const stopped = Date.parse(deleted) - (Number.isFinite(kept) ? kept : NaN) * 60_000;
  const after = stopped - Date.parse(answer?.startedAt);
  // A time that is missing makes this NaN, and no comparison with it is true.
  return Boolean(lastUsedAt) && lastUsedAt === lastUsedNow && after >= 0 && after <= STOP_AFTER_LOOK_MS;
}

const askCodespace = (name, connection, timeoutMs) =>
  runScript(name, connection, {
    script: 'check.sh',
    limit: 'CHECK_SECONDS',
    timeoutMs,
    fits: (answer) => fits(answer, ANSWER) && PARTS.every((part) => answer[part] !== null || isNamed(part, answer)),
    code: 'check',
    what: 'The look at the Codespace',
    state: NOT_LOOKED,
    next: 'Try again. If it stays so, look at the Codespace by hand.',
  });

// ---- The shape of the answer

const isText = (value) => typeof value === 'string';
const isFlag = (value) => typeof value === 'boolean';
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isTime = (value) => isText(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) && !Number.isNaN(Date.parse(value));
const orNull = (shape) => (value) => value === null || fits(value, shape);
const listOf = (shape) => (value) => Array.isArray(value) && value.every((each) => fits(each, shape));
const oneOf = (...words) => (value) => words.includes(value);

const ANSWER = {
  check: oneOf(1),
  startedAt: orNull(isTime),
  endedAt: orNull(isTime),
  repositories: orNull(
    listOf({
      path: isText,
      known: isFlag,
      remotes: listOf({ name: isText, address: isText, answered: isFlag }),
      worktrees: listOf({ path: isText, branch: orNull(isText), files: orNull({ count: isCount, names: listOf(isText) }) }),
      branches: listOf({ name: isText, commits: isCount, checkedOut: isFlag }),
      tags: listOf({ name: isText, commits: isCount }),
      looseCommits: listOf({ commit: isText, commits: isCount, worktree: isText }),
      stashes: listOf({ message: isText, at: orNull(isTime) }),
    }),
  ),
  agents: orNull(
    listOf({
      tool: isText,
      name: orNull(isText),
      state: oneOf('working', 'blocked', 'waiting', 'done', 'unknown'),
      since: orNull(isTime),
      confirmed: orNull(isFlag),
      workspace: orNull(isText),
      address: orNull(isText),
    }),
  ),
  bots: orNull(listOf({ name: isText, id: isText, agent: orNull(isText), paused: isFlag })),
  terminals: orNull(
    listOf({
      device: isText,
      lastReadAt: isTime,
      orca: orNull(isFlag),
      address: orNull(isText),
      agent: orNull(isFlag),
      tool: orNull(isText),
      program: orNull(isFlag),
    }),
  ),
  lastKeyAt: orNull(isTime),
  desktop: orNull({ on: isFlag, lastInputAt: orNull(isTime) }),
  template: orNull({
    stayOnUntil: orNull(isTime),
    noProgramSince: orNull(isTime),
    keeperLog: listOf(isText),
    notes: listOf({ what: isText, state: oneOf('running', 'failed'), since: isTime, text: isText }),
  }),
  notSeen: listOf({ what: isText, where: orNull(isText), reason: isText }),
};

// A part that is missing without a reason could be taken for "nothing there".
const PARTS = ['repositories', 'agents', 'bots', 'terminals', 'desktop', 'template'];
const isNamed = (part, { notSeen }) => notSeen.some(({ what }) => what === part || what === 'everything');

function fits(value, shape) {
  if (typeof shape === 'function') return shape(value);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(shape).every(([key, inner]) => fits(value[key], inner));
}

// ---- Errors

const NOT_LOOKED = 'What is on the Codespace now is not known. The last look, if there was one, is kept.';

const notMadeHere = (name) =>
  new PluginError('not-made-here', {
    what: `The plugin has no record of the Codespace ${name}, so it did not make it.`,
    state: 'Nothing was connected to: the plugin cannot tell what is on it.',
    next: 'Look at the Codespace by hand.',
  });

const damaged = (name, id, reason) =>
  new PluginError('record-unreadable', {
    what: `The record of the Codespace ${name} is damaged: ${reason}`,
    state: 'Nothing was connected to, and the file was left as it is.',
    next: `Look at the file ${id}.json in the folder of the records.`,
  });
