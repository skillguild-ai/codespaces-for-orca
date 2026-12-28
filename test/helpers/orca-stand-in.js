// Plays the `orca` command: a real program that keeps its hosts and environments in the small
// GitHub's file and writes each call into the same list, so that one order holds for both. It knows
// only what the clean-up after a deletion, the look at the agents, the look for new connections, the
// sign-ins, the look for the bots, the letter to a bot and the question who calls a tool need; the rest it refuses, and the test then fails.
// node orca-stand-in.js <folder of the small GitHub> <arguments of orca...>
import fs from 'node:fs';
import { filesIn, sleepSync } from './github-files.js';

const [folder, ...given] = process.argv.slice(2);
// `--environment <id>` may stand anywhere, also before the command.
const early = given.slice(0, 2).indexOf('--environment');
const argv = early < 0 ? given : [...given.toSpliced(early, 2), ...given.slice(early, early + 2)];
const files = filesIn(folder);
const words = argv.slice(0, 2).filter((word) => !word.startsWith('-'));
const command = words.join(' ');
const flags = argv.slice(words.length).sort();

function finish(code, answer) {
  fs.writeSync(1, `${JSON.stringify(answer)}\n`);
  if (code !== 0) fs.writeSync(2, `${answer.error.message}\n`);
  files.log({ event: 'end', pid: process.pid });
  process.exit(code);
}
const good = (result) => finish(0, { id: 'made-up', ok: true, result });
const bad = (message, code = 'made_up') => finish(1, { id: 'made-up', ok: false, error: { code, message } });
function refuse(why) {
  files.log({ event: 'violation', program: 'orca', pid: process.pid, argv, why });
  bad(`orca stand-in: ${why}`);
}

const isLetter = command === 'orchestration send';
// Of the environment only the names of Orca's variables, and the one value that a letter may have.
const orcaVariables = Object.keys(process.env).filter((name) => name.startsWith('ORCA_')).sort();
files.log({
  event: 'orca', pid: process.pid, argv, command, ...files.witness(),
  ...(isLetter && { orcaVariables, userData: process.env.ORCA_USER_DATA_PATH ?? null }),
});
for (const name of ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE']) {
  if (name in process.env) refuse(`${name} would send it to another computer`);
}

/** Stands still when a test set `holdAt` to this point, the first time that a call comes there. */
function holdAt(point) {
  const isHere = files.update((state) => {
    if (state.holdAt !== point) return false;
    state.holdAt = null;
    return true;
  });
  if (!isHere) return;
  // Before the mark: a test that has seen the mark finds the note there too.
  const leave = files.noteHeld(`a call of orca held at "${point.replace(/^orca /, '')}" until the test lets it go`);
  files.mark(`reached-${point}`);
  // With no deadline: the test's processes end with it.
  let isTold = false;
  // Also once the test process that made the small GitHub is gone: nobody is left to let it go.
  const isLetGo = () => files.marked(`release-${point}`) || files.marked('over') || files.ownerGone();
  while (!isLetGo()) {
    // Once: it looked for the release, did not find it, and now waits (world.holding).
    if (!isTold) files.mark(`holding-${point}`);
    isTold = true;
    // A test asks whether it still stands here. Only while it is not let go: one that is let go never says yes.
    if (files.marked(`ping-${point}`) && !isLetGo()) files.mark(`pong-${point}`);
    sleepSync(5);
  }
  leave();
}
holdAt(`orca ${command}`);

/** The flags are these and no others; gives the values of those that have a value. */
function onlyThese(named, ...plain) {
  const values = named.map((name) => {
    const at = argv.indexOf(name);
    if (at < 0 || argv[at + 1] === undefined) refuse(`${name} is missing`);
    return argv[at + 1];
  });
  const wanted = [...plain, ...named.flatMap((name, i) => [name, values[i]])].sort();
  if (JSON.stringify(flags) !== JSON.stringify(wanted)) refuse('other flags than expected');
  return values;
}
const only = (named, ...plain) => onlyThese(named ? [named] : [], ...plain)[0];

// Before anything can fail as a test wants it, so that each letter is looked at.
if (isLetter) {
  const [from, to, type] = onlyThese(['--from', '--to', '--type', '--subject', '--body'], '--json');
  if (from !== 'codespaces-for-orca') refuse('another sender than the fixed words');
  if (!/^bot:[0-9a-f-]{36}$/.test(to)) refuse('a letter that goes to no id of a bot');
  if (type !== 'handoff') refuse('a letter of another type');
  const others = orcaVariables.filter((name) => name !== 'ORCA_USER_DATA_PATH');
  if (others.length > 0) refuse(`a letter with ${others.join(', ')}`);
}

const { running, bots, chats = {}, hosts, environments, worktrees, agents, repos, fails, message, code, says, loses } = files.state().orca;
/** `fails` is one of these commands, or an object with a text of its own for each that fails. */
function failWhenTold(what) {
  if (fails === what) bad(message ?? 'made up by the test: this failed', code);
  if (typeof fails === 'object' && fails?.[what]) bad(fails[what]);
}
failWhenTold(command);
// A text, or { exit, out } for one with another exit code.
if (says[command] !== undefined) {
  const { exit = 0, out = says[command] } = Object(says[command]);
  fs.writeSync(1, out);
  files.log({ event: 'end', pid: process.pid });
  process.exit(exit);
}
/** The end of a command that made something: a test can hold it there, or have its answer lost on the way. */
function made(result) {
  holdAt(`orca ${command} done`);
  if (loses === command) bad('made up by the test: the connection was cut off');
  good(result);
}
function mustBeOrcasOwn(id) {
  const environment = environments.find((one) => one.id === id);
  if (!environment) bad(`there is no environment ${id}`);
  if (!environment.orcadDeployment) refuse('a server that the person paired by hand');
}
const isFolder = (selector) => selector.startsWith('path:/') || refuse('a worktree that is not named by its path');
/** The words of a command, as a shell reads them, joined by a space. */
const withoutQuotes = (text) => (text.match(/(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\])+/g) ?? [])
  .map((word) => word.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)/g, (_, double, single, one) => double?.replace(/\\(["\\$`])/g, '$1') ?? single ?? one))
  .join(' ');
const remove = (list, gone) =>
  files.update((state) => {
    state.orca[list] = state.orca[list].filter((one) => !gone(one));
  });

switch (command) {
  case 'status':
    only(null, '--json');
    good({ app: { running }, runtime: { state: running ? 'ready' : 'not_running', reachable: running } });
    break;
  case 'bot list':
    only(null, '--json');
    // The app has the list, so without it there is none.
    if (!running) bad('Orca is not running');
    good({ bots, unreachable: [{ name: 'another server' }], clients: [] });
    break;
  case 'bot chats': {
    // As the real one (1.4.319): the asking chat is known by the id of its session, and has `self: true` in
    // the list of its own bot only. A worker is in no list, but Orca knows its bot.
    const asked = argv.includes('--bot') ? only('--bot', '--json') : only(null, '--json');
    if (!running) bad('Orca is not running');
    const session = process.env.ORCA_AGENT_SESSION_ID;
    const bot = asked === undefined
      ? bots.find(({ id }) => id === chats[session]?.bot)
      : (bots.find(({ id }) => id === asked) ?? bots.find(({ name }) => name.toLowerCase() === asked.toLowerCase()));
    if (!bot) bad(asked === undefined ? 'this is no chat of a bot: name one with --bot' : `there is no bot ${asked}`);
    good({
      bot: bot.name,
      chats: Object.entries(chats)
        .filter(([, one]) => one.bot === bot.id && !one.worker)
        .map(([id, { title }], i) => ({
          id: `chat-of-${id}`, title, self: id === session, closed: false, home: i === 0, agent: 'claude', state: 'working', updatedAt: 1797967822000,
        })),
    });
    break;
  }
  case 'bot tools': {
    // `tools` of the state: { [id of a bot]: { own, inherited, hostMcpServers, stays } }. With `hostMcpServers: false`
    // the bot gets none of the inherited ones. With `stays` a change is answered well and does nothing. `fails` and
    // `loses` can name "bot tools add" and "bot tools rm" too. As the real one, it takes the quotes of the command
    // apart before it keeps it: `detail` has the command and its arguments, joined by a space.
    const what = ['add', 'rm'].includes(argv[2]) ? argv[2] : null;
    const word = argv[3];
    if (what && (!word || word.startsWith('-'))) refuse(`${what} without its word`);
    let id, name;
    if (what === 'add') [id, name] = onlyThese(['--bot', '--name'], 'add', word, '--json');
    else [id, name] = [only('--bot', ...(what ? ['rm', word] : []), '--json'), word];
    if (what) holdAt(`orca ${command} ${what}`);
    if (what) failWhenTold(`${command} ${what}`);
    if (!running) bad('Orca is not running');
    if (!bots.some((bot) => bot.id === id && !bot.server)) bad(`there is no bot ${id}`);
    const { own = [], inherited = [], stays = false, ...more } = files.state().orca.tools?.[id] ?? {};
    if (!what) good({ own, inherited, ...more, problems: [] });
    const isThere = own.some((one) => one.name === name);
    if (isThere === (what === 'add')) bad(`${name} is ${isThere ? 'there already' : 'not there'}`);
    const after = what === 'add' ? [...own, { name, detail: withoutQuotes(word), remote: false }] : own.filter((one) => one.name !== name);
    if (!stays) files.update((state) => { state.orca.tools = { ...state.orca.tools, [id]: { ...more, own: after, inherited } }; });
    if (loses === `${command} ${what}`) bad('made up by the test: the connection was cut off');
    good({ name });
    break;
  }
  case 'orchestration send': {
    // The words and codes of Orca 1.4.319. It wakes the bot, so each one counts.
    const bot = bots.find(({ id, server }) => `bot:${id}` === argv[argv.indexOf('--to') + 1] && !server);
    if (!running) bad('Orca is not running', 'runtime_unavailable');
    // Seen on 2026-12-23: no code of its own, and a message with the names of all bots and with the letter.
    if (!bot) bad(`There is no such bot. There are: ${bots.map(({ name }) => name).join(', ')}. ${argv.join(' ')}`, 'runtime_error');
    if (bot.paused) bad(`${bot.name} is paused`, 'bot_paused');
    const number = files.update((state) => (state.orca.letters = (state.orca.letters ?? 0) + 1));
    made({ messageId: `msg_${number}`, next: 'made up: what to do next' });
    break;
  }
  case 'host list':
    only(null, '--json');
    // As the real one: without the running app the SSH hosts are left out, and nothing says so.
    // Seen on 2026-12-22: each environment is in this list too, under its own name and id.
    good({
      hosts: [
        ...hosts.filter((host) => running || host.kind !== 'ssh'),
        ...environments.map(({ id, name }) => ({ kind: 'environment', name, id })),
      ],
    });
    break;
  case 'environment list':
    only(null, '--json');
    good({ environments });
    break;
  case 'environment forget': {
    const id = only('--environment', '--yes', '--json');
    const environment = environments.find((one) => one.id === id);
    if (!environment) bad(`there is no environment ${id}`);
    // As the real one (1.4.319): it forgets only a server that Orca put there itself, over SSH or in WSL.
    if (!environment.orcadDeployment) bad(`the environment ${id} was paired by hand`);
    remove('environments', (one) => one.id === id);
    good({ removed: { id } });
    break;
  }
  case 'repo add': {
    const [place, id] = onlyThese(['--path', '--environment'], '--json');
    mustBeOrcasOwn(id);
    failWhenTold(`${command} ${id}`);
    // One that is there already is given as it is.
    good(files.update((state) => {
      const { repos } = state.orca;
      let repo = repos.find((one) => one.path === place && one.environment === id);
      if (!repo) repos.push((repo = { id: `repo-${repos.length + 1}`, path: place, environment: id }));
      return { repo: { id: repo.id, path: repo.path } };
    }));
    break;
  }
  case 'terminal list': {
    const [id, limit] = onlyThese(['--environment', '--limit'], '--json');
    mustBeOrcasOwn(id);
    if (!/^[1-9]\d*$/.test(limit)) refuse('a limit that is no number');
    const terminals = files.state().orca.terminals ?? [];
    good({ terminals: terminals.slice(0, limit), truncated: terminals.length > limit });
    break;
  }
  case 'terminal create': {
    // Without a command it is an empty one, for the person.
    const isEmpty = !argv.includes('--command');
    const [id, worktree, title] = onlyThese(['--environment', '--worktree', '--title', ...(isEmpty ? [] : ['--command'])], '--json');
    mustBeOrcasOwn(id);
    isFolder(worktree);
    made(files.update((state) => {
      const terminals = (state.orca.terminals ??= []);
      state.orca.lastTerminal = (state.orca.lastTerminal ?? 0) + 1;
      const terminal = {
        handle: `term_made-up-${state.orca.lastTerminal}`, ptyId: `pty-made-up-${state.orca.lastTerminal}`, title, connected: true, writable: true,
        preview: 'somebody@private.example, open https://sign-in.example/device/MADE-UP-CODE',
        ...(isEmpty && { worktreePath: worktree.slice('path:'.length) }),
      };
      terminals.push(terminal);
      return { terminal };
    }));
    break;
  }
  case 'terminal switch': {
    const [handle, id] = onlyThese(['--terminal', '--environment'], '--json');
    mustBeOrcasOwn(id);
    if (!running) bad('Orca is not running');
    if (!(files.state().orca.terminals ?? []).some((one) => one.handle === handle)) bad(`there is no terminal ${handle}`);
    good({ focus: { handle, tabId: 'tab-made-up', worktreeId: 'worktree-made-up', navigated: true } });
    break;
  }
  case 'plugin list':
    only(null, '--json');
    good({ plugins: files.state().orca.plugins ?? [] });
    break;
  case 'plugin open': {
    const key = argv[2];
    const panel = only('--panel', key, '--json');
    if (!running) bad('Orca is not running');
    const plugin = (files.state().orca.plugins ?? []).find(({ pluginKey }) => pluginKey === key);
    if (plugin?.status !== 'running') bad(`the plugin ${key} does not run`);
    if (panel !== 'codespaces') bad(`the plugin ${key} has no panel ${panel}`);
    good({ pluginKey: key, panel });
    break;
  }
  case 'agent launch': {
    // No other flag is taken, so a prompt or a model is refused.
    const [id, , worktree] = onlyThese(['--environment', '--agent', '--worktree'], '--json');
    mustBeOrcasOwn(id);
    isFolder(worktree);
    made({ outcome: { kind: 'terminal' }, receipt: { detail: 'somebody@private.example' } });
    break;
  }
  case 'repo list': {
    const id = only('--environment', '--json');
    mustBeOrcasOwn(id);
    failWhenTold(`${command} ${id}`);
    good({ repos: repos.filter((one) => one.environment === id).map(({ environment, ...repo }) => repo) });
    break;
  }
  case 'host rm': {
    const target = only('--host', '--json');
    if (!running) bad('Orca is not running');
    const host = hosts.find((one) => one.kind === 'ssh' && `ssh:${one.id}` === target);
    if (!host) bad(`there is no host ${target}`);
    if (environments.some((one) => one.orcadDeployment?.sshTargetId === host.id)) bad('an environment is still linked to this host');
    remove('hosts', (one) => one === host || (one.kind === 'ssh' && one.id === host.id));
    good({ removed: { id: host.id } });
    break;
  }
  case 'worktree ps': {
    const id = only('--environment', '--limit', '10000', '--json');
    if (!Object.hasOwn(worktrees, id)) bad(`there is no environment ${id}`);
    good(worktrees[id]);
    break;
  }
  case 'agent list': {
    const id = only('--environment', '--json');
    if (!Object.hasOwn(agents, id)) bad(`there is no environment ${id}`);
    good(agents[id]);
    break;
  }
  default:
    refuse('a command that the core must not use');
}
