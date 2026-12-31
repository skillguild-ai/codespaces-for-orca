// The settings: the one place with their defaults and limits (design.md, "Settings"). The person's
// own defaults lie in a file, those of a Codespace in its record.
import { join } from 'node:path';
import { PluginError } from './errors.js';
import { DEFAULT_HOST } from './host.js';
import { clock, isStopped, LIMIT_MS, noteState, onTime, sizesOf } from './on-time.js';
import { CORES, dollars, listPriceNote, priceOf } from './prices.js';
import { openStore } from './store.js';

const HOUR_MS = 3_600_000;
const LIMIT_HOURS = LIMIT_MS / HOUR_MS;
const NEVER = 'never';
const FILE = 'defaults';
const NOTHING_CHANGED = 'Nothing was changed.';

const isTime = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value) &&
  !Number.isNaN(Date.parse(value)) &&
  // Date.parse makes 2 March of 30 February.
  new Date(`${value.slice(0, 10)}T00:00Z`).toISOString().startsWith(value.slice(0, 10));
// The form in which a time is kept: the keeper takes no other.
const inSeconds = (time) => `${new Date(time).toISOString().slice(0, 19)}Z`;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// `kind` says whether a value can be one at all. `limitOf` says whose limit a value breaks, if any.
const SETTINGS = {
  cores: {
    value: 2,
    possible: `${CORES.join(', ')} cores`,
    kind: Number.isInteger,
    limitOf: (cores) => !CORES.includes(cores) && 'github',
  },
  idleMinutes: {
    value: 30,
    possible: '5 to 240 whole minutes',
    kind: Number.isInteger,
    limitOf: (minutes) => (minutes < 5 || minutes > 240) && 'github',
  },
  retentionDays: {
    value: 30,
    possible: '1 to 30 whole days; with 0, GitHub would delete the Codespace at its stop',
    kind: Number.isInteger,
    limitOf: (days) => (days > 30 && 'github') || (days < 1 && 'plugin'),
  },
  stopAfterMinutes: {
    value: 30,
    possible: `5 or more whole minutes, or "${NEVER}"`,
    kind: (value) => value === NEVER || Number.isSafeInteger(value),
    limitOf: (minutes) => minutes < 5 && 'plugin',
  },
  programsCount: { value: false, possible: 'true or false', kind: (value) => typeof value === 'boolean' },
  stayOnUntil: {
    value: null,
    // The example can be used as it is.
    possible: (now) => `a time from now to ${LIMIT_HOURS} hours from now, such as ${inSeconds(now.getTime() + 4 * HOUR_MS)}, or null for none`,
    kind: (value) => value === null || isTime(value),
    limitOf: (time, now) =>
      time !== null &&
      ((Date.parse(time) - now > LIMIT_MS && 'github') || (Date.parse(time) <= now && 'plugin')),
  },
  tellBeforeEndMinutes: {
    value: 30,
    possible: `0 (not told) to ${LIMIT_HOURS * 60} whole minutes, which are GitHub's ${LIMIT_HOURS} hours`,
    kind: Number.isInteger,
    limitOf: (minutes) => (minutes > LIMIT_HOURS * 60 && 'github') || (minutes < 0 && 'plugin'),
  },
};
const NAMES = Object.keys(SETTINGS);
// GitHub holds these three. The plugin goes by the others, so they are in the record.
const AT_GITHUB = ['cores', 'idleMinutes', 'retentionDays'];
const OWN = NAMES.filter((name) => !AT_GITHUB.includes(name));
// A fixed time makes sense only for a Codespace that is there.
const FOR_NEW = NAMES.filter((name) => name !== 'stayOnUntil');

// Whether a record holds good settings. A name that this version does not know is no damage.
export const areWhole = (settings, now) =>
  isObject(settings) && OWN.every((name) => !(name in settings) || isKept(name, settings[name], now));

function isKept(name, value, now) {
  const { kind, limitOf } = SETTINGS[name];
  if (!kind(value)) return false;
  if (name !== 'stayOnUntil') return !limitOf?.(value);
  // A time that was kept is past one day.
  return value === null || (value === inSeconds(value) && limitOf(value, now) !== 'github');
}

// `names` with what is set in `stored`, else the plugin's default. A time that has passed is none.
function filled(names, stored, now) {
  const settings = Object.fromEntries(names.map((name) => [name, stored?.[name] ?? SETTINGS[name].value]));
  if (Date.parse(settings.stayOnUntil) <= now) settings.stayOnUntil = null;
  return settings;
}

// What the plugin goes by for one Codespace. A record from before there were settings has none.
export const settingsOf = (record, now = new Date()) => filled(OWN, record?.settings, now);

// The part of a plan's `settings` that belongs in the record.
export const ownSettings = (settings) =>
  Object.fromEntries(OWN.filter((name) => FOR_NEW.includes(name)).map((name) => [name, settings[name]]));

// The text of /workspaces/.orca-keeper/settings.json. The keeper takes a missing time for none.
export function keeperContent(record, now) {
  const { programsCount, stayOnUntil } = settingsOf(record, now);
  return `${JSON.stringify({ programsCount, ...(stayOnUntil && { stayOnUntil }) })}\n`;
}

// Refuses a change that names nothing, or something that is not in `allowed`.
function checkNames(change, allowed, { mayBeEmpty = false } = {}) {
  const names = isObject(change) ? Object.keys(change) : [];
  if (!isObject(change) || (names.length === 0 && !mayBeEmpty)) {
    throw refusal('bad-setting', 'The change must name at least one setting and its new value.', `The settings are: ${NAMES.join(', ')}.`);
  }
  const unknown = names.find((name) => !NAMES.includes(name));
  if (unknown !== undefined) {
    throw refusal(
      'setting-unknown',
      `"${unknown}" is not a setting. Private ports, and the yes before a creation or a deletion, always hold.`,
      `The settings are: ${NAMES.join(', ')}.`,
    );
  }
  const elsewhere = names.find((name) => !allowed.includes(name));
  if (elsewhere) throw notHere(elsewhere);
}

// Gives the values as they are kept, or refuses all of them.
function checkedValues(change, now) {
  const entries = Object.entries(change).map(([setting, given]) => {
    const { kind, limitOf, possible } = SETTINGS[setting];
    const next = `Possible is: ${typeof possible === 'function' ? possible(now) : possible}.`;
    if (!kind(given)) throw refusal('bad-setting', `The value for ${setting} is of the wrong kind.`, next, { setting });
    const value = setting === 'stayOnUntil' && given ? inSeconds(given) : given;
    const owner = limitOf?.(value, now);
    if (owner) {
      const whose = owner === 'github' ? "GitHub's" : "the plugin's";
      throw refusal('setting-out-of-limits', `The value for ${setting} is out of its limits. This limit is ${whose}.`, next, {
        setting,
        limitOf: owner,
      });
    }
    return [setting, value];
  });
  return Object.fromEntries(entries);
}

export function openSettings({ recordsDir, gh, records, now, githubHost = DEFAULT_HOST }) {
  // Holds only what the person changed.
  const store = openStore(
    join(recordsDir, 'settings'),
    (stored) =>
      isObject(stored) && Object.entries(stored).every(([name, value]) => FOR_NEW.includes(name) && isKept(name, value)),
  );

  function stored({ status, value, reason }) {
    if (status !== 'unreadable') return value ?? {};
    throw refusal(
      'settings-unreadable',
      `The file with the person's defaults is damaged: ${reason}`,
      `Look at ${join(recordsDir, 'settings', `${FILE}.json`)}. Without this file the plugin's own defaults hold.`,
    );
  }

  const defaults = async () => filled(FOR_NEW, stored(await store.read(FILE)));

  const answer = (codespace, record, at) => ({
    id: codespace.id,
    name: codespace.name,
    settings: { ...atGitHub(codespace), ...settingsOf(record, at) },
  });

  return {
    defaults: async () => ({ settings: await defaults() }),

    async changeDefaults(change) {
      checkNames(change, FOR_NEW);
      const checked = checkedValues(change);
      return store.hold(FILE, 10_000, async (file) => {
        const present = stored(await file.read());
        const settings = filled(FOR_NEW, await file.write({ ...present, ...checked }));
        return { settings, notices: costNotices(filled(FOR_NEW, present), settings, undefined, githubHost) };
      });
    },

    // The settings of a plan: the person's defaults, and over them what was given for this plan.
    async forPlan(given = {}) {
      checkNames(given, FOR_NEW, { mayBeEmpty: true });
      const checked = checkedValues(given);
      return { settings: { ...(await defaults()), ...checked }, given: checked };
    },

    async of(name) {
      const codespace = await gh.codespace(name);
      return answer(codespace, await records.mustRead(codespace), now());
    },

    async change(name, change) {
      checkNames(change, OWN);
      const codespace = await gh.codespace(name);
      let at, before, checked;
      const record = await records.mustChange(codespace, (current) => {
        // One time for the whole change. GitHub's answer can have taken a while.
        at = now();
        checked = checkedValues(change, at);
        before = answer(codespace, current, at);
        return { ...current, settings: { ...current.settings, ...checked } };
      });
      const after = answer(codespace, record, at);
      const runningCores = sizesOf(record, codespace).machine?.cores ?? null;
      // What it can cost: another size comes with the next start, so the dearer of the two counts.
      const cores = Math.max(after.settings.cores, runningCores) || null;
      const notices = costNotices({ ...before.settings, cores }, { ...after.settings, cores }, at, githubHost);
      const { on } = { ...record, ...noteState(record, codespace, at) };
      const endsAt = onTime(on, codespace.state)?.endsAt ?? null;
      if (checked.stayOnUntil && endsAt && Date.parse(checked.stayOnUntil) > Date.parse(endsAt)) {
        notices.push({
          code: 'github-stops-first',
          text: `GitHub stops this Codespace at about ${clock(endsAt)}, ${LIMIT_HOURS} hours after its start, also when it is to stay on for longer.`,
        });
      }
      if (isStopped(codespace.state)) {
        notices.push({ code: 'from-next-start', text: 'The Codespace is stopped, so this holds from its next start on.' });
      }
      return { ...after, endsAt, runningCores, notices };
    },
  };
}

function atGitHub({ machine, idle_timeout_minutes: idle, retention_period_minutes: kept }) {
  return {
    cores: machine?.cpus ?? null,
    idleMinutes: idle ?? null,
    retentionDays: Number.isFinite(kept) ? kept / 1440 : null,
  };
}

// One for each setting that can cost more than before.
function costNotices(before, after, now, githubHost = DEFAULT_HOST) {
  const price = priceOf(after.cores);
  const size = `${after.cores ?? 'an unknown number of'} cores`;
  const canCost = (hours) =>
    price
      ? `can cost about ${dollars(hours * price.perHour)} with ${size}`
      : `costs an unknown amount, because this plugin does not know the price of ${size}`;
  const minutes = (value) => (value === NEVER ? Infinity : value);
  const longer = (name) => minutes(after[name]) > minutes(before[name]);
  const texts = [];

  if (longer('stopAfterMinutes')) {
    const when = after.stopAfterMinutes === NEVER ? 'The plugin never stops it for lack of work' : `The plugin stops it only after ${after.stopAfterMinutes} minutes without work`;
    texts.push(
      `${when}. A whole day on ${canCost(24)}. While the computer is closed, GitHub's idle time goes on counting: ${after.idleMinutes ?? 'an unknown number of'} minutes without use.`,
    );
  }
  if (after.programsCount && !before.programsCount) {
    texts.push(`It stays on while a program runs in the foreground of a terminal. A shell inside a shell, tmux and screen count too, also with nothing running in them. A forgotten one keeps it on for up to ${LIMIT_HOURS} hours, which ${canCost(LIMIT_HOURS)}.`);
  }
  if (after.stayOnUntil && !(Date.parse(after.stayOnUntil) <= Date.parse(before.stayOnUntil))) {
    texts.push(`It stays on until ${clock(after.stayOnUntil)} whatever happens there. The time from now until then ${canCost((Date.parse(after.stayOnUntil) - now) / HOUR_MS)}.`);
  }
  // These three change only in the defaults, whose size always has a price.
  if (longer('idleMinutes')) {
    texts.push(`GitHub stops it only after ${after.idleMinutes} minutes without use. That time ${canCost(after.idleMinutes / 60)}, each time.`);
  }
  if (longer('retentionDays')) {
    texts.push(`A stopped one is kept for ${after.retentionDays} days. Its storage can cost about ${dollars(price.storagePerGbMonth)} per GB and month.`);
  }
  if (longer('cores')) texts.push(`An hour on ${canCost(1)}.`);
  const listPrices = `These are ${listPriceNote(githubHost !== DEFAULT_HOST)}`;
  return texts.map((text) => ({ code: 'costs-more', text: price ? `${text} ${listPrices}` : text }));
}

// ---- Errors

const refusal = (code, what, next, details) => new PluginError(code, { what, state: NOTHING_CHANGED, next, ...details });

// For a setting that has its place elsewhere: at the creation, in a plan, or at one Codespace.
function notHere(setting) {
  if (setting === 'stayOnUntil') {
    return refusal('setting-only-for-one', 'A time until which it stays on can be set only for one Codespace that exists, not for new ones.', 'Set it for the Codespace as soon as it is there.', { setting });
  }
  return setting === 'cores'
    ? refusal('setting-needs-yes', 'The size of a Codespace changes only with a plan and a yes.', 'Ask for a plan for the new size: codespace_change with cores.', { setting })
    : refusal('setting-fixed', `GitHub sets ${setting} only at the creation of a Codespace.`, 'Choose it for a new Codespace, or change the default for new ones.', { setting });
}
