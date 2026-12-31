// What the panel shows of the Codespaces, and of what the person said yes to.
import { short } from './foreign-text.js';
import { isStopped, isUnclear } from './on-time.js';
import { clicksToConnect } from './orca.js';
import { planHost } from './plan.js';
import { orderOf } from './power.js';
import { PRICES_READ_ON, STORAGE_PER_GB_MONTH } from './prices.js';
import { STAY_CONNECTED } from './staying-on.js';
import { useOf } from './use.js';

const LONG_MS = 10 * 60_000;
const YESES = 20;

// `outcomes`: what became of the last click at each, by its name (core/panel.js).
export async function overview(core, outcomes = {}) {
  const list = await core.list();
  const now = core.now();
  const own = await Promise.all(
    list.filter(({ madeByPlugin }) => madeByPlugin).map(async (entry) => {
      // A record that went away since then counts as none.
      const { record } = await core.records.read(entry.id);
      const { on } = entry;
      const state = stateOf(entry.state, record);
      const { onMs, unseenMs, dollars } = useOf(record, now);
      return {
        name: entry.name,
        title: short(entry.displayName || entry.name),
        repository: entry.repository && short(entry.repository),
        state,
        bot: entry.bot && short(entry.bot.name),
        since: on?.since ?? null,
        isEstimate: Boolean(on) && on.certainty !== 'seen',
        endsAt: on?.endsAt ?? null,
        deletesAt: entry.deletesAt,
        cost: { onMs, unseenMs, dollars, storagePerGbMonth: STORAGE_PER_GB_MONTH },
        hasDesktop: hasDesktop(record?.lastLook?.answer?.desktop),
        desktop: core.forwards.openOne(entry.id),
        outcome: stillTrue(outcomes[entry.name], state, [on?.since, record?.stoppedAt, entry.lastUsedAt]),
        problems: problemsOf({ entry, record, state, now, host: await core.connection.host(entry.id).catch(() => null) }),
      };
    }),
  );
  const isOff = ({ state }) => state === 'off';
  return {
    at: now.toISOString(),
    githubHost: core.githubHost,
    pricesReadOn: PRICES_READ_ON,
    storagePerGbMonth: STORAGE_PER_GB_MONTH,
    codespaces: own.sort((a, b) => isOff(a) - isOff(b) || a.title.localeCompare(b.title)),
    others: list.filter(({ madeByPlugin }) => !madeByPlugin).map(({ name, state }) => ({ name: short(name), state: stateOf(state) })),
  };
}

// One that was used once is there, also when it is just starting. Null: not known.
const hasDesktop = (desktop) => (desktop ? desktop.on || desktop.lastInputAt !== null : null);

export function stateOf(state, record) {
  const order = record && orderOf(record);
  if (order) return order.want === 'stop' ? 'stopping' : 'starting';
  if (isStopped(state)) return 'off';
  if (isUnclear(state)) return 'not-known';
  return { Available: 'on', ShuttingDown: 'stopping' }[state] ?? 'starting';
}

// `changes`: when it began to run and when it stopped, as far as anybody saw it. GitHub's `last_used_at` tells a
// start that no look saw. A click that did what it should is not judged by the state: for some seconds GitHub can
// name the one from before.
function stillTrue(outcome, state, changes) {
  if (!outcome) return null;
  const { what, at, error, agents } = outcome;
  const isSettled = (error || agents) && state === (what === 'start' ? 'on' : 'off');
  return isSettled || changes.some((time) => Date.parse(time) > Date.parse(at)) ? null : outcome;
}

// One line each, and what the person can do. In the order of the list.
const PROBLEMS = [
  {
    code: 'record-damaged',
    is: ({ entry }) => entry.record === 'unreadable',
    text: "The plugin's own note of it is damaged, so it does not look after it.",
    next: 'Stop it here or on GitHub when you do not need it. It costs money while it is on.',
  },
  {
    code: 'not-finished',
    is: ({ entry }) => entry.unfinishedPlan !== null,
    text: 'Its creation is not finished.',
    next: 'Tell the bot that made it to go on with it.',
  },
  {
    code: 'order-stuck',
    is: ({ record, now }) => now - Date.parse(record?.order?.at) > LONG_MS,
    text: ({ record }) => `Its ${record.order.want} takes unusually long.`,
    next: 'The plugin goes on trying. You can also look at your list of Codespaces on GitHub.',
  },
  {
    code: 'on-not-connected',
    is: ({ record, state }) => record?.reason?.code === 'on-not-connected' && state !== 'off',
    text: 'It seems to be on, though nobody asked for that here.',
    next: 'It may cost money. Stop it on GitHub in your list of Codespaces if you do not need it.',
  },
  {
    code: 'way-changed',
    is: ({ record, state }) => record?.wayChanged && state !== 'off',
    text: 'Something in the SSH configuration of this computer changes the connection to it, or cannot be read. So nothing new connects.',
    next: ({ record }) => record.wayChanged.text,
  },
  {
    code: 'not-connected',
    is: ({ record, state }) => record && state === 'on' && !record.connected,
    text: 'Orca is not connected to it yet.',
    next: ({ host }) =>
      host ? `In Orca: ${clicksToConnect(host)}` : 'Tell your bot to start it once more: that repairs the way there.',
  },
  {
    code: 'not-kept',
    is: ({ record, state }) => record?.notKept && state !== 'off',
    text: 'It does not stay on by itself: GitHub may stop it while an agent works there.',
    next: STAY_CONNECTED,
  },
  {
    code: 'work-not-known',
    is: ({ record, state, now }) => state === 'on' && now - Date.parse(record?.watch?.trouble?.since) >= LONG_MS,
    text: 'The plugin cannot tell whether there is work on it, so it does not stop it.',
    next: 'Stop it when you do not need it. It costs money while it is on.',
  },
  {
    code: 'no-bot',
    is: ({ entry, record }) => record && !entry.bot,
    text: 'It has no bot, so its news comes to you.',
    next: 'Tell one of your bots which bot shall look after it.',
  },
];

function problemsOf(facts) {
  const say = (part) => (typeof part === 'function' ? part(facts) : part);
  return PROBLEMS.filter(({ is }) => is(facts)).map(({ code, text, next }) => ({ code, text: say(text), next: say(next) }));
}

// By the records alone, so that it can be asked each minute.
export async function countOn({ records }) {
  const read = await Promise.all((await records.ids()).map((id) => records.read(id)));
  return read.filter(({ record }) => record?.power === 'on').length;
}

export async function hostRecords({ records }) {
  const ids = await records.ids();
  const entries = await Promise.all(
    ids.map(async (id) => {
      const { status, record } = await records.read(id);
      if (status === 'missing') return null;
      if (status === 'unreadable') return { id: String(id), status, name: String(id), power: null, order: null };
      const displayName = typeof record.displayName === 'string' ? short(record.displayName).trim() : '';
      return {
        id: String(id),
        status,
        name: record.name ?? String(id),
        ...(displayName && { displayName }),
        power: record.power,
        order: record.order ?? null,
      };
    }),
  );
  return entries.filter(Boolean);
}

const WHAT = {
  create: ({ status, name, displayName }) => status === 'made' && { what: 'made', name: name ?? displayName },
  size: ({ status, codespace }) => status === 'done' && { what: 'resized', name: codespace.name },
  delete: ({ status, codespace }) => ['done', 'gone'].includes(status) && { what: 'deleted', name: codespace.name },
};

export async function yeses({ plans, githubHost }) {
  const read = await Promise.all((await plans.keys()).map((id) => plans.read(id)));
  return read
    .flatMap(({ value: plan }) => {
      const it = plan?.yes?.words && planHost(plan) === githubHost && WHAT[plan.kind ?? 'create']?.(plan);
      return it ? [{ what: it.what, name: short(it.name), words: short(plan.yes.words), at: plan.yes.at }] : [];
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, YESES);
}
