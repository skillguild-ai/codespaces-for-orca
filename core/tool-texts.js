// The words of the tools' answers. What comes from a Codespace or from GitHub is data: each such text
// goes through short(), which keeps it on one line and cuts it.
import { createHash } from 'node:crypto';
import { roleOf } from './bots.js';
import { PluginError } from './errors.js';
import { clean, cut, oneLine, short } from './foreign-text.js';
import { DEFAULT_HOST, ghCommand, webUrl } from './host.js';
import { losses, nameOf, notLookedAt, onlyThere } from './losses.js';
import { clock, isGone, isStopped, isUnclear } from './on-time.js';
import { dollars, listPriceNote, priceOf, STORAGE_PER_GB_MONTH } from './prices.js';
import { inWords } from './reasons.js';
import { redact } from './secrets.js';
import { STAY_CONNECTED } from './staying-on.js';
import { rebuildText } from './template.js';
import { DELETED } from './two-steps.js';
import { long } from './use.js';

const PART = 2_000;
const DIFFERENCE = 20_000;
const MINUTE_MS = 60_000;
const LAST_TIME = 'GitHub stops it 12 hours after its start all the same';

export const estimateNote = (githubHost = DEFAULT_HOST) =>
  `Estimates at ${listPriceNote(githubHost !== DEFAULT_HOST)} ` +
  `Storage costs ${dollars(STORAGE_PER_GB_MONTH)} per GB and month, also while stopped. Storage is not in the estimate because GitHub does not say how much is used.`;

export function tokenGiven(githubHost = DEFAULT_HOST) {
  const revoke = githubHost
    ? `: at ${webUrl(githubHost, '/settings/personal-access-tokens')}, or for the classic kind at ${webUrl(githubHost, '/settings/tokens')}.`
    : " in GitHub's settings for the host that issued it.";
  const where = githubHost
    ? `GitHub's own page, or at the prompt of \`${ghCommand(githubHost, 'secret set')}\` in a terminal of the person: codespace_access gives the steps.`
    : "GitHub's own page.";
  return errorText(new PluginError('token-given', {
    what: 'This call holds what looks like a GitHub token. No tool here takes one.',
    state: 'It was refused before anything was kept or sent.',
    next: `The token was in this chat, so tell the person to take it back and to make a new one${revoke} A token belongs only on ${where}`,
  }));
}

export const lines = (...parts) => parts.flat().filter(Boolean).join('\n');

// A text of the core, line for line. The names in it are cut there.
const part = (text) => cut(oneLine(redact(text)), PART, '...');
const said = (text) => text.split('\n').map(part);
export const textOf = ({ text, notices = [] }) => lines(said(text), notices.map(noticeOf));

// A difference keeps its lines, without what could steer a terminal or turn the text around.
export function differenceOf(text) {
  const clean = redact(text).replace(/[^\P{C}\n\t]|[\u2028\u2029]/gu, ' ');
  return clean.length > DIFFERENCE ? `${clean.slice(0, DIFFERENCE)}\n... (cut here: it is longer)` : clean;
}
// Stands for exactly this difference, and is short enough to pass on.
export const codeOf = (difference) => createHash('sha256').update(difference).digest('hex').slice(0, 8);
const withCode = (difference) => lines('The difference:', differenceOf(difference), `The code of this difference, for agreedTo: ${codeOf(difference)}`);

export const noticeOf = ({ text, difference }) =>
  lines(part(difference ? text.replace(difference, 'see below.') : text), difference && withCode(difference));

// The three parts of an error, each on a line. What is no error of ours is a fault, and its state is not known.
export function errorText(error) {
  const { what, state, next, difference, newPlan } =
    error.what === undefined
      ? { what: `The plugin failed: ${redact(error.message)}`, state: 'What was done until then is not known.', next: 'Look with codespaces_look, then try again.' }
      : error;
  return lines(
    part(difference ? what.replace(difference, 'see below.') : what),
    part(state),
    newPlan ? planText(newPlan) : part(next),
    difference && withCode(difference),
  );
}

export const planText = (plan, more) =>
  lines(
    said(plan.text),
    more,
    `Plan: ${plan.id}`,
    plan.begun
      ? 'Next: call codespace_yes with this plan and the words of that yes.'
      : 'Next: show all of this to the person. After their yes to it, call codespace_yes with this plan and their own words. It holds for 24 hours and once.',
  );

// ---- One Codespace

const stateOf = (state) => {
  if (isStopped(state)) return 'stopped';
  const word = (isGone(state) && 'gone') || (isUnclear(state) && 'not known') || 'on';
  return `${word} (${short(state)})`;
};

function whose({ madeByPlugin, record, kind, bot, state }) {
  if (!madeByPlugin) return 'Not made by this plugin.';
  if (record === 'unreadable') return 'The plugin made it, and its record of it is damaged.';
  if (record === 'missing') return null; // its creation is not finished
  const role = roleOf(kind);
  if (!bot) {
    if (state === DELETED) return `It has no ${role} now; any bot with the tools can clear it up with codespace_delete.`;
    if (isGone(state)) return `It has no ${role} now.`;
    return `It has no ${role} now, so no bot can start, stop or delete it (the person can still start and stop it in the panel). Ask the person which bot it is to be, then call codespace_change with bot.`;
  }
  return `${role[0].toUpperCase()}${role.slice(1)}: ${short(bot.name)}.`;
}

function useText(use) {
  if (!use) return null;
  const { onMs, unseenMs, dollars: cost } = use;
  const spent = cost === null ? 'price not known' : `about ${dollars(cost)}`;
  const unseen = unseenMs >= MINUTE_MS ? `; not watched for ${long(unseenMs)}, not counted` : '';
  return `This month: ${long(onMs)}, ${spent}${unseen}.`;
}

function sinceWhen({ on, deletesAt }) {
  if (deletesAt) return `GitHub deletes it at about ${clock(deletesAt)}.`;
  if (!on) return null;
  if (!on.since) return 'Since when it is on is not known. GitHub stops it 12 hours after its start.';
  return `On since ${on.certainty === 'seen' ? '' : 'about '}${clock(on.since)}; GitHub stops it at about ${clock(on.endsAt)}.`;
}

export const lineOf = (entry, use) => {
  const { name, displayName, state, repository, branch, machine, nextMachine, price, unfinishedPlan } = entry;
  const facts = [
    stateOf(state),
    repository ? short(repository) : 'repository not known',
    branch && `branch ${short(branch)}`,
    machine ? `${machine.cores} cores` : 'size not known',
    nextMachine && `${nextMachine.cores} cores from the next start on`,
    price && `${dollars(price.perHour)} per hour${isStopped(state) ? ' while on' : ''}`,
  ];
  const label = `${short(name)}${displayName && displayName !== name ? ` ("${short(displayName)}")` : ''}`;
  const creation = unfinishedPlan && `Its creation is not finished: call codespace_yes with the plan ${unfinishedPlan} and the words of the person's yes.`;
  return [`${label}: ${facts.filter(Boolean).join(', ')}.`, whose(entry), sinceWhen(entry), useText(use), creation].filter(Boolean).join(' ');
};

export function detailsOf({ entry, record }, { settings, use, githubHost } = {}) {
  const { payer } = entry;
  const { order, reason, connected, notKept } = record ?? {};
  return lines(
    lineOf(entry, use),
    payer && `${short(payer)} pays for it.`,
    estimateNote(githubHost),
    record && (connected ? `Orca knows it since ${clock(connected.at)}. The project is in ${short(connected.path)}.` : 'Orca was not connected to it so far.'),
    notKept && !isStopped(entry.state) && `It does not stay on by itself: GitHub may stop it while agents work there. ${STAY_CONNECTED}`,
    order && `A ${order.want} was asked for at ${clock(order.at)} and is not finished.`,
    reason && `The last change${reason.at ? `, at ${clock(reason.at)}` : ''}: ${part(reason.text ?? reason.code)}`,
    settings && settingsText(settings),
  );
}

const SETUP_NAMES = {
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  copilot: 'GitHub Copilot',
  own: 'own setup (.devcontainer/orca/own.sh)',
  chrome: 'Chrome',
  desktop: 'desktop',
  home: 'home folders',
  keeper: 'keeper',
  'agent-tools': 'agent tools list (.devcontainer/orca/agent-tools)',
};
const LOGGED_SETUP = new Set(['claude', 'codex', 'antigravity', 'copilot', 'own', 'chrome', 'desktop']);
const IMAGE_BUILD_FAILURE = /^It could not be installed when the image was built\b/;

const NOTE_LIMIT = 200;
const NOTE_HEAD_LIMIT = 80;

// Keeps the first line (such as the exit code) and the end of the rest (where the cause stands),
// cleaned as a whole first so no token, link, mail address or line break survives.
function noteText(text) {
  const parts = redact(text).split(/\r?\n|\r|\u2028|\u2029/);
  const first = clean(parts[0]).trim();
  const rest = clean(parts.slice(1).join(' ')).trim();
  if (!rest) return cut(first, NOTE_LIMIT, '...');
  const joined = first ? `${first}: ${rest}` : rest;
  if (joined.length <= NOTE_LIMIT) return joined;
  const head = first ? `${cut(first, NOTE_HEAD_LIMIT, '...')} ... ` : '...';
  return head + rest.slice(-(NOTE_LIMIT - head.length));
}

function setupProblems(template, name, githubHost) {
  if (!template) return [];
  const failedNotes = (template.notes ?? []).filter(({ state }) => state === 'failed');
  const failed = failedNotes.map(({ what, text }) => {
    const label = Object.hasOwn(SETUP_NAMES, what) ? SETUP_NAMES[what] : short(what);
    const detail = text ? `: ${noteText(text)}` : '';
    const hasLog = LOGGED_SETUP.has(what) && !((what === 'chrome' || what === 'desktop') && IMAGE_BUILD_FAILURE.test(text));
    return `- ${label}${detail}${hasLog ? ` (log: /workspaces/.orca-keeper/${what}.log)` : ''}`;
  });
  const lastKeeper = (template.keeperLog ?? []).filter((line) => !/^\S+ keeper starts$/.test(line)).at(-1);
  if (lastKeeper && /; settings damaged$/.test(lastKeeper)) {
    failed.push('- keeper settings damaged (/workspaces/.orca-keeper/settings.json); defaults are used (log: /workspaces/.orca-keeper/keeper.log)');
  }
  if (failed.length === 0) return [];
  const needsRebuild = failedNotes.some(({ text }) => IMAGE_BUILD_FAILURE.test(text));
  return ['Setup failed:', ...failed, ...(needsRebuild ? [rebuildText(name, githubHost)] : [])];
}

// What a look on the Codespace found, or found the last time.
export function insideOf({ at, answer }, name, githubHost) {
  const { agents, bots, template, notSeen } = answer;
  const lost = losses(answer);
  const { items, isWhole } = onlyThere(answer, lost);
  const templateMissed = template === null ? notSeen.find(({ what }) => what === 'template') : null;
  return lines(
    `On it, as seen at ${clock(at)}:`,
    agents && (agents.length > 0 ? agents.map((agent) => `- agent ${agentOf(agent)}`) : '- no agent'),
    bots?.length > 0 && `- bots that live there: ${bots.map(({ name: botName }) => short(botName)).join(', ')}`,
    template === null && (templateMissed ? `What failed in the setup could not be read: ${inWords(templateMissed.reason)}.` : 'What failed in the setup could not be read.'),
    setupProblems(template, name, githubHost),
    items.length > 0 && ['Not on GitHub, only there:', ...items.map((item) => `- ${item}`)],
    isWhole && items.length === 0 && 'Nothing was found that is not on GitHub.',
    !isWhole && 'It is not known whether everything there is on GitHub, because not everything could be looked at.',
    notLookedAt(notSeen),
  );
}

const agentOf = (agent) =>
  `${nameOf(agent)}: ${agent.state === 'unknown' ? 'state not known' : agent.state}${agent.since ? ` since ${clock(agent.since)}` : ''}${agent.confirmed === false ? ', by the last word from before a restart of Orca there' : ''}`;

export const agentsOf = ({ at, list }) => lines(`Agents, as seen at ${clock(at)}:`, list.length > 0 ? list.map((agent) => `- ${agentOf(agent)}`) : '- none');

// ---- Settings

export const settingsText = (settings) => lines('Settings:', Object.entries(settings).map(([name, value]) => `- ${name}: ${value ?? 'not set'}`));

// After a change that can keep it on for longer: until when, at what price, and what ends it anyway.
// `run`: the end and the size of the present run, or nothing for the defaults.
export function untilWhen({ stopAfterMinutes, stayOnUntil, cores: set }, { endsAt, cores = set } = {}) {
  const price = priceOf(cores);
  const limit = endsAt ? `at about ${clock(endsAt)}` : '12 hours after its start';
  const isLate = endsAt && stayOnUntil && Date.parse(stayOnUntil) > Date.parse(endsAt);
  let until = `${stopAfterMinutes} minutes after the last work there`;
  if (stopAfterMinutes === 'never') until = `GitHub stops it, ${limit}`;
  else if (stayOnUntil) until = isLate ? `GitHub stops it, ${limit}` : `${clock(stayOnUntil)}, and then until ${until}`;
  return `It can now run until ${until}. ${price ? `Each hour costs ${dollars(price.perHour)}.` : 'The price of its size is not known to this plugin.'} ${LAST_TIME}.`;
}

