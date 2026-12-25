// The bot of a Codespace: the paired bot of an attached one, the managing bot of a standalone one. It
// lives on this computer, by Orca's own list, and its id counts: a name can change.
import { PluginError } from './errors.js';
import { short } from './foreign-text.js';

const KINDS = ['attached', 'standalone'];
export const roleOf = (kind) => (kind === 'standalone' ? 'managing bot' : 'paired bot');

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const quoted = (name) => `"${short(name)}"`;

const WHICH_KIND =
  'Ask the person which kind it is to be: "attached", when workers of a bot that they have on this computer shall run there, or "standalone", when bots shall live there.';
const WHICH_BOT = {
  attached: 'Ask the person which bot on this computer it is for. The workers of that bot run there, and it gets the news.',
  standalone: 'Ask the person which bot on this computer manages it: starts and stops it, and gets its news. A bot that lives there cannot do that.',
};

// Gives the kind and the bot that a person named, or refuses with what to ask them. `state` is what the
// refusal says about how things are now.
export async function chosenBot({ orca }, { kind, bot }, state) {
  const refuse = (code, what, next) => {
    throw new PluginError(code, { what, state, next });
  };
  if (kind === undefined || kind === null) {
    refuse('kind-missing', 'It is not said whether the Codespace is attached or standalone.', isText(bot) ? WHICH_KIND : `${WHICH_KIND} Ask also which bot on this computer it is for, or which one manages it.`);
  }
  if (!KINDS.includes(kind)) refuse('bad-wish', 'The kind of a Codespace is "attached" or "standalone", and nothing else.', WHICH_KIND);
  if (!isText(bot)) refuse('bot-missing', `It is not said which bot is the ${roleOf(kind)}.`, WHICH_BOT[kind]);

  const bots = await orca.bots().catch((error) =>
    refuse('bots-not-known', `Which bots there are is not known. ${error.what ?? error.message}`, 'Look whether Orca runs, then try again.'),
  );
  const here = bots.filter(({ server }) => server === null);
  const found = named(here, bot);
  if (found) return { kind, bot: { id: found.id, name: found.name }, isPaused: found.paused };

  const choice = here.length > 0 ? `The bots of this computer are: ${here.map(({ name }) => quoted(name)).join(', ')}.` : '';
  const elsewhere = named(bots, bot);
  if (elsewhere) {
    refuse(
      'bot-elsewhere',
      `The bot ${quoted(elsewhere.name)} lives on ${quoted(elsewhere.server)}, not on this computer. A bot on the Codespace itself cannot start it once it is stopped, and one on another computer cannot be reached for sure.`,
      `Ask the person for a bot of this computer. ${choice || MAKE_ONE}`,
    );
  }
  return refuse('bot-not-found', `This computer has no bot ${quoted(bot)}.`, choice ? `Ask the person which one is meant. ${choice}` : MAKE_ONE);
}
const MAKE_ONE = 'There is no bot on this computer. The person makes one in Orca first, with the dialog New bot.';

// As Orca itself finds a bot: the id first, then the name in any case.
function named(bots, given) {
  const wanted = given.trim();
  return bots.find(({ id }) => id === wanted) ?? bots.find(({ name }) => name.toLowerCase() === wanted.toLowerCase());
}

const PAUSED = (name) => `The bot ${quoted(name)} is paused in Orca. As long as it is, Orca takes no letters to it, and its news is shown to the person as notifications.`;

// What the person says yes to in a plan.
export function botLines(kind, { name }, isPaused) {
  const what =
    kind === 'attached'
      ? `Kind: attached. The workers of your bot ${quoted(name)} run there; it is the paired bot.`
      : `Kind: standalone. Bots of its own live there. Your bot ${quoted(name)} on this computer manages it; it is the managing bot.`;
  return [
    `${what} It gets the news of the Codespace, and is the one bot that can start, stop, change and delete it.`,
    ...(isPaused ? [PAUSED(name)] : []),
  ];
}

// Another bot for a Codespace that exists. It costs nothing and can be taken back, so it needs no plan.
export async function nameBot(core, name, { kind, bot } = {}) {
  const codespace = await core.gh.codespace(name);
  const record = await core.records.mustRead(codespace);
  const chosen = await chosenBot(core, { kind: kind ?? record.kind, bot }, 'Nothing was changed.');
  // Without a word on the kind, the one of now counts: Orca's answer can have taken a while.
  const written = await core.records.mustChange(codespace, (current) => ({ ...withoutGone(current), kind: kind ?? current.kind ?? chosen.kind, bot: chosen.bot }));
  return {
    id: codespace.id,
    name: codespace.name,
    kind: written.kind,
    bot: written.bot,
    notices: chosen.isPaused ? [{ code: 'bot-paused', text: PAUSED(chosen.bot.name) }] : [],
    text: `The bot ${quoted(chosen.bot.name)} is the ${roleOf(written.kind)} of the Codespace ${codespace.name} now.`,
  };
}

const LIST_EVERY_MS = 5 * 60_000; // Orca asks each paired server for its bots too
// One short list proves nothing, as the sister project heyfleet learned with Orca's lists right after its
// start. Lists count and not time, so a sleep of the computer does not make a bot go away.
const GONE_AFTER_LISTS = 3;

// Gives the function that looks whether the bots of the records are still there, and notes it in them. Its
// answer has a text for each thing that failed.
export function openBotWatch({ orca, records, now }) {
  let missed = new Map(); // by the id of each bot that a record names: in how many good lists in a row it was not
  let askedAt = null;
  let trouble = []; // of the last list, until there is a good one

  // Not when another bot was named meanwhile. A record that is busy waits for the next look.
  const change = (record, update) =>
    records
      .mustChange(record, (current) => (current.bot?.id === record.bot?.id ? update(current) : current), { waitMs: 1_000 })
      .then(() => [], (error) => (error.code === 'not-made-here' ? [] : [`${record.name}: what is known of its bot could not be written: ${error.what ?? error.message}`]));
  const noteGone = (record) => change(record, (current) => ({ ...current, noBot: { at: now().toISOString() } }));

  return async function look() {
    const problems = [];
    const all = [];
    for (const id of await records.ids()) {
      const { record } = await records.read(id);
      if (record) all.push(record);
    }
    // From before there were bots. It needs no list.
    for (const record of all) if (!record.bot && !record.noBot) problems.push(...(await noteGone(record)));
    const withBot = all.filter(({ bot }) => bot);
    if (withBot.length === 0) trouble = [];
    if (withBot.length === 0 || (askedAt && Math.abs(now() - askedAt) < LIST_EVERY_MS)) return [...problems, ...trouble];

    askedAt = now();
    const bots = await orca.bots().catch((error) => {
      trouble = [`Whether the bots are still there is not known: ${error.what ?? error.message}`];
    });
    if (!bots) return [...problems, ...trouble];
    trouble = [];
    const here = new Map(bots.filter(({ server }) => server === null).map((bot) => [bot.id, bot]));
    missed = new Map(withBot.map(({ bot: { id } }) => [id, here.has(id) ? 0 : (missed.get(id) ?? 0) + 1]));
    for (const record of withBot) {
      const { bot, noBot } = record;
      const present = here.get(bot.id);
      if (!present && !noBot && missed.get(bot.id) >= GONE_AFTER_LISTS) problems.push(...(await noteGone(record)));
      if (present && (noBot || present.name !== bot.name)) {
        problems.push(...(await change(record, (current) => ({ ...withoutGone(current), bot: { id: bot.id, name: present.name } }))));
      }
    }
    return problems;
  };
}

function withoutGone({ noBot, news, ...record }) {
  const { 'no-bot': told, ...others } = news ?? {};
  return { ...record, ...(Object.keys(others).length > 0 && { news: others }) };
}
