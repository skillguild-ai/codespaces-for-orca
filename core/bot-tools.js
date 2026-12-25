// Gives the plugin's tools to a bot of this computer, or takes them back, when the person clicks for it.
import { errorOf, PluginError } from './errors.js';
import { short, shortName } from './foreign-text.js';
import { keepLauncher, launcherIn, SERVER, toolCommands, toolSource } from './tool-launcher.js';

// Orca starts all tools of this bot for the answer, to see whether they work. So ask for one bot only.
// `trouble` says why the plugin's tools cannot start for any bot.
export async function botTools(core, id) {
  const { id: bot } = await mustBeHere(core.orca, id);
  const trouble = await keepLauncher(core.recordsDir).then(() => null, errorOf);
  return { ...answer(await look(core, bot)), ...(trouble && { trouble }) };
}

// `isTaken`: another tool of this bot has the name. For Orca its own one goes before one that it inherits.
async function look({ orca, recordsDir }, bot) {
  const { own, isInherited } = await orca.botTools(bot, SERVER, launcherIn(recordsDir));
  return { hasTools: own === 'ours' || (!own && isInherited), isOwn: own === 'ours', isTaken: own === 'other' };
}
const answer = ({ hasTools, isOwn }) => ({ hasTools, isOwn });

export const giveTools = (core, id) => change(core, id, { want: true, args: ['add', toolSource(core.recordsDir), '--name', SERVER], command: 'add' });
export const takeTools = (core, id) => change(core, id, { want: false, args: ['rm', SERVER], command: 'remove' });

async function change(core, id, { want, args, command }) {
  const { orca } = core;
  const bot = await mustBeHere(orca, id);
  // No bot gets the path of a script that is not there.
  if (want) await keepLauncher(core.recordsDir);
  const before = await look(core, bot.id);
  if (before.hasTools === want) return answer(before);
  if (before.isTaken) {
    throw new PluginError('name-taken', {
      what: `The bot ${shortName(bot.name)} has another tool with the name ${SERVER}, so it cannot get the plugin's tools.`,
      state: 'Nothing was changed.',
      next: "Take that tool out in the bot's settings in Orca, under Tools, or add it there with another name. Then try again.",
    });
  }
  const what = (error) => error.what ?? error.message;
  let why;
  // Only what Orca says afterwards counts: the answer to the change can be lost.
  if (want || before.isOwn) why = await orca.changeBotTools(bot.id, args).then(() => null, what);
  const after = await look(core, bot.id).catch((error) => {
    why ??= what(error);
    return null;
  });
  if (after?.hasTools === want) return answer(after);
  const isInherited = after && !want && !after.isOwn;
  if (isInherited) why = "It gets them from the settings of the person's agent tool.";
  why ??= 'Orca does not show the change.';
  throw new PluginError('tools-not-changed', {
    what: `The tools of the bot ${shortName(bot.name)} could not be changed. ${short(why)}`,
    state: after ? `It ${after.hasTools ? 'has' : 'does not have'} them now.` : 'Whether it has them now is not known.',
    next: isInherited ? 'Take them out of those settings.' : `You can type this in a terminal: ${toolCommands({ dir: core.recordsDir, bot: bot.id })[command]}`,
  });
}

async function mustBeHere(orca, id) {
  const bot = (await orca.bots()).find((one) => one.id === id && !one.server);
  if (bot) return bot;
  throw new PluginError('bad-bot', {
    what: 'Orca has no such bot on this computer.',
    state: 'Nothing was changed.',
    next: 'Choose one of the bots of this computer.',
  });
}
