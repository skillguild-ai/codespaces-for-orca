// The plan that the person sees before anything is made, and the look at whether it still holds.
import { randomBytes } from 'node:crypto';
import { botLines, chosenBot } from './bots.js';
import { PluginError } from './errors.js';
import { short } from './foreign-text.js';
import { DEFAULT_HOST, hostLine } from './host.js';
import { dollars, listPriceNote, priceOf } from './prices.js';
import { holdsToken } from './secrets.js';
import { ownSettings } from './settings.js';

export const PLAN_HOLDS_MS = 24 * 60 * 60_000;
const DISPLAY_NAME_LIMIT = 48;
const NOTHING_MADE = 'Nothing was made.';

// `settings` are all settings for this plan; `given` are those of them that the person gave for it.
export async function draftPlan({ gh, orca, githubHost }, wish, { settings, given }, now) {
  const { repository, machine: machineName } = checkedWish(wish);
  const { kind, bot, isPaused } = await chosenBot({ orca }, wish, NOTHING_MADE);
  const account = await gh.account();
  const branch = wish.branch ?? (await gh.defaultBranch(repository));
  const defaults = await gh.creationDefaults(repository, branch);
  const devcontainerPath = wish.devcontainerPath ?? defaults.devcontainerPath;
  refuseTokens({ branch, devcontainerPath });
  const offered = await gh.machines(repository, branch, devcontainerPath);

  const machine = machineName
    ? offered.find(({ name }) => name === machineName)
    : offered
        .filter(({ cpus }) => cpus === settings.cores)
        .sort((one, other) => one.storage_in_bytes - other.storage_in_bytes)[0];
  if (!machine) {
    throw new PluginError('machine-not-offered', {
      what: `GitHub does not offer ${machineName ? `the machine "${machineName}"` : `a machine with ${settings.cores} cores`} for ${repository}.`,
      state: NOTHING_MADE,
      next: `It offers: ${offered.map(({ name, display_name }) => `${name} (${display_name})`).join('; ') || 'none'}.`,
    });
  }
  const price = priceOf(machine.cpus);
  if (!price) {
    throw new PluginError('price-unknown', {
      what: `The price of a machine with ${machine.cpus} cores is not known to this plugin.`,
      state: NOTHING_MADE,
      next: 'Choose another size, or ask for a newer version of the plugin.',
    });
  }

  const random = randomBytes(5).toString('hex');
  const plan = {
    id: randomBytes(8).toString('hex'),
    status: 'shown',
    githubHost,
    expiresAt: holdsUntil(now),
    account,
    payer: defaults.payer,
    // `kind` says what a plan is for: see core/two-steps.js.
    codespaceKind: kind,
    bot,
    repository,
    branch,
    devcontainerPath,
    machine: { name: machine.name, cores: machine.cpus, label: machine.display_name },
    diskGb: Math.round(machine.storage_in_bytes / 2 ** 30),
    displayName: `${repository.split('/')[1].slice(0, DISPLAY_NAME_LIMIT - random.length - 1)} ${random}`,
    price,
    idleMinutes: settings.idleMinutes,
    retentionDays: settings.retentionDays,
    settings: ownSettings(settings),
    given: { machine: machineName, settings: given },
  };
  return { ...plan, text: planText(plan, isPaused) };
}

// owner/name, as GitHub allows them. A name of only dots would lead to another place.
export const isRepositoryName = (text) => typeof text === 'string' && /^[A-Za-z0-9_-]+\/(?!\.+$)[A-Za-z0-9._-]+$/.test(text);

export const holdsUntil = (now) => new Date(now.getTime() + PLAN_HOLDS_MS).toISOString();

// Older plans were all made on GitHub.com.
export const planHost = (plan) => plan.githubHost ?? DEFAULT_HOST;

// What the person said yes to. The rest of a plan cannot change under it.
export function samePromise(plan, fresh) {
  const promise = ({ bot, account, payer, machine, diskGb, price, idleMinutes, retentionDays, settings }) =>
    JSON.stringify([
      bot.id,
      account,
      payer.login,
      payer.type,
      machine.name,
      machine.cores,
      diskGb,
      price.perHour,
      price.storagePerGbMonth,
      idleMinutes,
      retentionDays,
      settings,
    ]);
  return planHost(plan) === planHost(fresh) && promise(plan) === promise(fresh);
}

export function payerName({ login, type }, githubHost) {
  if (type === 'Organization') return `The organization ${login}`;
  if (type === 'Enterprise' && githubHost !== DEFAULT_HOST) return `The enterprise ${login}`;
  return login;
}

function planText({ githubHost, codespaceKind, bot, account, payer, repository, branch, machine, diskGb, price, idleMinutes, retentionDays, settings }, isPaused) {
  const { stopAfterMinutes, programsCount, tellBeforeEndMinutes } = settings;
  const sameLogin = payer.login === account;
  return [
    sameLogin && githubHost === DEFAULT_HOST
      ? `Your account ${account} pays for this Codespace.`
      : `${payerName(payer, githubHost)} pays for this Codespace${sameLogin ? '' : `, not your account ${account}`}.`,
    hostLine(githubHost),
    `Repository: ${repository}, branch ${short(branch)}.`,
    ...botLines(codespaceKind, bot, isPaused),
    `Size: ${short(machine.label)}.`,
    `Price while it is on: ${dollars(price.perHour)} per hour.`,
    `Price of storage, also while it is stopped: ${dollars(price.storagePerGbMonth)} per GB and month for what is stored, ` +
      `so at most about ${dollars(price.storagePerGbMonth * diskGb)} a month when its disk of ${diskGb} GB is full.`,
    `These are ${listPriceNote(githubHost !== DEFAULT_HOST)}`,
    `GitHub is asked to stop it after ${idleMinutes} minutes without use, and to delete it ${days(retentionDays)} after a stop. These two are fixed at the creation; the settings below can be changed at any time.`,
    stopAfterMinutes === 'never'
      ? `The plugin never stops it for lack of work. A whole day on can cost about ${dollars(24 * price.perHour)}.`
      : `The plugin stops it after ${stopAfterMinutes} minutes without work, also while Orca is connected.`,
    `A program that runs in a terminal ${programsCount ? 'counts' : 'does not count'} as work.`,
    'GitHub stops every Codespace after 12 hours, also while it is in use: programs end then, files stay. ' +
      (tellBeforeEndMinutes ? `Its bot is told ${tellBeforeEndMinutes} minutes before.` : 'Its bot is not told before.'),
    'After the creation the plugin writes one marked entry into ~/.ssh/config on this computer, so that Orca can connect. Nothing else in that file changes, and the entry goes with the Codespace.',
    'Orca starts agents there with all permissions open: they run commands and change files without asking first.',
  ].filter(Boolean).join('\n');
}

const days = (count) => `${count} ${count === 1 ? 'day' : 'days'}`;

function checkedWish(wish) {
  const { repository, branch, machine, devcontainerPath } = wish ?? {};
  const isText = (value) => typeof value === 'string' && value.trim() !== '';
  if (!isRepositoryName(repository)) {
    refuse('The repository must be written as owner/name.');
  }
  if (machine !== undefined && !isText(machine)) refuse('The size of the machine is empty.');
  if (branch !== undefined && !isText(branch)) refuse('The branch is empty.');
  if (devcontainerPath !== undefined && !isText(devcontainerPath)) refuse('The path of the devcontainer file is empty.');
  refuseTokens({ repository, branch, machine, devcontainerPath });
  return { repository, machine };
}

// A token would be taken out of the plan's file, and the plan would then name something else than
// the person saw. The value is not repeated.
function refuseTokens(names) {
  for (const [name, value] of Object.entries(names)) {
    if (value && holdsToken(value)) {
      refuse(`The value for ${name} looks like a GitHub token. A token belongs only in GitHub's own page or prompt.`);
    }
  }
}

function refuse(what) {
  throw new PluginError('bad-wish', { what, state: NOTHING_MADE, next: 'Correct it and ask for the plan again.' });
}
