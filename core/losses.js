// What a deletion takes with it, from the answer of a look, and how the person is told.
import { oneLine, short } from './foreign-text.js';
import { clock } from './on-time.js';
import { inWords } from './reasons.js';

const NAMES_SHOWN = 10;

// Only what GitHub does not have, or what could not be looked at.
export function losses({ repositories, bots, notSeen }) {
  return {
    repositories: (repositories ?? [])
      .map(({ path, known, worktrees, branches, tags, looseCommits, stashes }) => ({
        path,
        known,
        files: worktrees.filter(({ files }) => files?.count !== 0).map(({ path: worktree, files }) => ({ worktree, ...(files ?? { count: null, names: [] }) })),
        branches: branches.map(({ name, commits }) => ({ name, commits })),
        tags,
        looseCommits,
        stashes,
      }))
      .filter(({ known, ...found }) => !known || KINDS.some((kind) => found[kind].length > 0)),
    bots: (bots ?? []).map(({ name }) => name),
    notSeen: notSeen.filter(matters).map(({ what, where }) => ({ what, where })),
  };
}
// What git has there is told in full also when one of these could not be looked at.
const NOT_GIT = ['agents', 'bots', 'terminals', 'terminal', 'desktop', 'template'];

// What only the Codespace has by git's word alone, as onlyThere() gives it.
export function notPushedThere(answer, show) {
  const lost = losses(answer);
  return onlyThere(answer, { ...lost, notSeen: lost.notSeen.filter(({ what }) => !NOT_GIT.includes(what)) }, show);
}

// The part of the plugin's template holds nothing that a person could lose.
const matters = ({ what }) => what !== 'template';
const KINDS = ['files', 'branches', 'tags', 'looseCommits', 'stashes'];

export function lossText({ codespace, looked, look, lost }, reason) {
  const { name, displayName, repository, branch, state } = codespace;
  const lines = [
    `This deletes the Codespace ${name}${displayName ? ` ("${short(displayName)}")` : ''} with everything on it, and cannot be undone.`,
    `Repository: ${repository ?? 'not known'}, branch ${short(branch ?? 'not known')}. GitHub's word for its state: ${state}.`,
    howKnown(looked, look, reason),
  ];
  if (look) lines.push(...whatIsThere(look.answer, lost));
  lines.push('Files that git ignores, such as .env, were not looked at. They go too.', `Shall the Codespace ${name} be deleted?`);
  return lines.map(oneLine).join('\n');
}

function howKnown(looked, look, reason) {
  switch (looked) {
    case 'now':
      return `The plugin looked on it at ${clock(look.at)}.`;
    case 'before':
      return `It is stopped. The plugin looked on it at ${clock(look.at)}, shortly before the stop, and it was not on since.`;
    case 'not-known':
      return (
        'The plugin does not know whether everything on it is pushed, because it may have been used after the last look. ' +
        (look ? `That was at ${clock(look.at)}, and the lines below are what it saw then. ` : 'There was no look so far. ') +
        'It can be started to look first, which costs money while it is on. Nothing was started.'
      );
    case 'failed':
      return `The plugin could not look on it, so it is not known what is there. ${reason}`;
    default:
      return 'The plugin did not make this Codespace, so it cannot tell what is on it. Look at it by hand first.';
  }
}

function whatIsThere(answer, lost) {
  const { agents, notSeen } = answer;
  const { bots } = lost;
  const { items, isWhole } = onlyThere(answer, lost);
  const working = (agents ?? []).filter(({ state }) => state === 'working').map(nameOf);
  return [
    ...(isWhole ? [] : ['It is not known whether everything there is on GitHub, because not everything could be looked at.']),
    ...(isWhole && items.length === 0 ? ['Nothing was found that is not on GitHub.'] : []),
    ...(items.length > 0 ? ['Only there, and lost with it:', ...items.map((item) => `- ${item}`), 'Ask the person whether to push this first.'] : []),
    ...(bots.length > 0 ? [`These bots live there and go too, with their memory: ${bots.map((name) => short(name)).join(', ')}.`] : []),
    ...(working.length > 0 ? [`At work there when the plugin looked: ${working.join(', ')}.`] : []),
    ...notLookedAt(notSeen),
  ];
}

// What only the Codespace has, a line for each. `isWhole` when everything there could be looked at. `show`
// makes of a name from there what the reader gets.
export function onlyThere({ repositories: looked }, { repositories, notSeen: missed }, show = short) {
  const items = repositories.flatMap(({ path, files, branches, tags, looseCommits, stashes }) => [
    // What could not be looked at has a line of its own, from `notSeen`.
    ...files.filter(({ count }) => count !== null).map(({ worktree, count, names }) => `${show(worktree)}: files changed or new: ${count} (${firstOf(names, count, show)})`),
    ...branches.map(({ name, commits }) => `${show(path)}: branch ${show(name)}, commits not on GitHub: ${commits}`),
    ...tags.map(({ name, commits }) => `${show(path)}: tag ${show(name)}, commits not on GitHub: ${commits}`),
    ...looseCommits.map(({ commit, commits, worktree }) => `${show(worktree)}: commit ${show(commit)} on no branch, commits not on GitHub: ${commits}`),
    ...stashes.map(({ message, at }) => `${show(path)}: stash "${show(message)}"${at ? ` of ${clock(at)}` : ''}`),
  ]);
  return { items, isWhole: looked !== null && looked.every(({ known }) => known) && missed.length === 0 };
}

export const notLookedAt = (notSeen) =>
  notSeen.filter(matters).map(({ what, where, reason }) => `Could not be looked at: ${short(what)}${where ? ` in ${short(where)}` : ''}: ${inWords(reason)}`);

export const nameOf = ({ tool, name }) => (name ? `${short(tool)} (${short(name)})` : short(tool));

// The first names of a list that has `count` of them.
export const firstOf = (names, count = names.length, show = short) => {
  const first = names.slice(0, NAMES_SHOWN).map(show);
  return first.join(', ') + (count > first.length ? ` and ${count - first.length} more` : '');
};
