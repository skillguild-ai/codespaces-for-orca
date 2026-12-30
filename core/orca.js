// What the plugin asks Orca, through its command `orca`.
import { runCommand } from './command.js';
import { PluginError } from './errors.js';
import { DEFAULT_HOST } from './host.js';
import { holdsToken } from './secrets.js';

// The sender of our letters. Orca 1.4.319 takes any plain name from a process that is no chat and no terminal.
const SENDER = 'codespaces-for-orca';

// The clicks with which a person connects Orca to a host of ~/.ssh/config, as Orca 1.4.319 calls them.
export const clicksToConnect = (host) =>
  `Settings, Remote hosts. At ${host} in the list "SSH Hosts", click Connect, which shows when the mouse is over it. ` +
  'If the name is not in the list, click "Sync ~/.ssh/config" there. If it was removed from Orca before, choose "Restore removed hosts" in the menu beside that.';

export function openOrca(command) {
  async function ask(...args) {
    // These two would send the question to the Orca of another computer.
    const { ORCA_ENVIRONMENT, ORCA_PAIRING_CODE, ...env } = process.env;
    try {
      const { stdout } = await runCommand(command, [...args, '--json'], { timeoutMs: 60_000, env });
      return parsed(stdout).result;
    } catch (error) {
      const { message, code } = errorOf(error);
      throw failed(`"orca ${args.join(' ')}" failed: ${message}`, code);
    }
  }

  // Orca's SSH hosts of a name, and the servers that Orca set up on it. A server is never taken by its
  // own name: one in WSL, one of another host or one that was paired by hand can have the same. With
  // two hosts of the name, which one is meant is not known: then there is no server.
  async function hosts() {
    const [all, servers] = await Promise.all([
      ask('host', 'list').then((result) => listed(result, 'hosts')),
      ask('environment', 'list').then((result) => listed(result, 'environments')),
    ]);
    return (host) => {
      const targets = all.filter(({ kind, name }) => kind === 'ssh' && name === host);
      const isOn = ({ orcadDeployment }) => targets.length === 1 && orcadDeployment?.sshTargetId === targets[0].id;
      return { targets, servers: servers.filter(isOn) };
    };
  }

  return {
    hosts,

    // Those of this computer have no `server`. For the others it is the name of the paired server that they
    // live on; that can be a Codespace.
    async bots() {
      return listed(await ask('bot', 'list'), 'bots')
        .filter(({ id, name }) => typeof id === 'string' && typeof name === 'string')
        .map(({ id, name, paused, server }) => ({ id, name, paused: paused === true, server: server ? (text(server.name) ?? 'another computer') : null }));
    },

    // The chats of a bot, or of the one that asks. Orca marks the chat with the id in the environment as
    // `self`, and leaves its workers out. `bot` is the name of the bot.
    async chats(botId) {
      const result = await ask('bot', 'chats', ...(botId ? ['--bot', botId] : []));
      return { bot: text(result?.bot), chats: listed(result, 'chats') };
    },

    // One letter to the Home Chat of a bot of this computer. Never fails: `isSent` only when Orca says so and
    // names the letter. Else `code` is Orca's own for the reason, or null. Its words and the letter go nowhere.
    async sendLetter(botId, title, body) {
      // Nothing that names another sender or another computer. ORCA_USER_DATA_PATH says which Orca runs here.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('ORCA_') || name === 'ORCA_USER_DATA_PATH'));
      const args = ['orchestration', 'send', '--from', SENDER, '--to', `bot:${botId}`, '--type', 'handoff', '--subject', title, '--body', body, '--json'];
      let code;
      try {
        const { stdout } = await runCommand(command, args, { timeoutMs: 60_000, env });
        const { ok, result, error } = JSON.parse(stdout);
        if (ok === true && text(result?.messageId)?.trim()) return { isSent: true };
        code = error?.code;
      } catch (error) {
        code = errorOf(error).code ?? error.code;
      }
      return { isSent: false, code: typeof code === 'string' && /^[a-z0-9_-]{1,60}$/.test(code) && !holdsToken(code) ? code : null };
    },

    // Each has an `id` that stays: a restart of Orca's server gives new handles to the terminals that run.
    async terminals(serverId) {
      const result = await ask('terminal', 'list', '--environment', serverId, '--limit', '10000');
      if (result?.truncated === true) throw failed('Orca cut its list of terminals off.');
      return listed(result, 'terminals').map((terminal) => ({ ...terminal, id: idOf(terminal) }));
    },

    // Gives the id of the new terminal, in which the command runs.
    async openTerminal(serverId, { path, title, command: typed }) {
      const result = await ask('terminal', 'create', '--environment', serverId, '--worktree', `path:${path}`, '--title', title, '--command', typed);
      const id = idOf(result?.terminal);
      if (typeof id === 'string' && id) return id;
      throw failed("Orca's answer names no terminal.");
    },

    // Shows the project with this folder on that server in the window here. `terminal switch` is the only
    // command that does it for a server without a window: it asks the server first and then the Orca here.
    // Orca wants it only when the person asked for it, and here the person clicked.
    async showProject(serverId, path) {
      const { terminals: all } = await ask('terminal', 'list', '--environment', serverId, '--limit', '10000');
      const open = all?.find(({ worktreePath, connected }) => worktreePath === path && connected);
      const handle = open?.handle ?? (await ask('terminal', 'create', '--environment', serverId, '--worktree', `path:${path}`, '--title', 'Project'))?.terminal?.handle;
      if (!handle) throw failed("Orca's answer names no terminal.");
      const { focus } = await ask('terminal', 'switch', '--terminal', handle, '--environment', serverId);
      if (!focus || focus.navigated === false) throw failed('Orca did not show it.');
    },

    // Whose the tools with this name are: { own: 'ours' | 'other' | null, isInherited }. The command of a tool
    // can hold a key, so it is compared here and goes nowhere. Orca tells it without quotes, and only for the
    // bot's own tools.
    async botTools(botId, name, program) {
      const result = await ask('bot', 'tools', '--bot', botId);
      const find = (list) => listed(result, list).find((tool) => tool.name === name);
      const [own, inherited] = [find('own'), find('inherited')];
      return { own: own ? (own.detail === program ? 'ours' : 'other') : null, isInherited: Boolean(inherited) && result.hostMcpServers !== false };
    },
    changeBotTools: (botId, args) => ask('bot', 'tools', ...args, '--bot', botId),

    // Shows a panel of this plugin. Its key begins with the owner of the repository, or with `local` from a folder.
    async openPanel(plugin, panel) {
      const mine = listed(await ask('plugin', 'list'), 'plugins').filter(({ pluginKey }) => pluginKey?.endsWith(`.${plugin}`));
      const { pluginKey } = mine.find(({ status }) => status === 'running') ?? mine[0] ?? {};
      if (!pluginKey) throw failed('Orca does not name this plugin.');
      await ask('plugin', 'open', pluginKey, '--panel', panel);
    },

    // Without a prompt, so nothing goes to a model.
    launchAgent: (serverId, { path, agent }) =>
      ask('agent', 'launch', '--environment', serverId, '--agent', agent, '--worktree', `path:${path}`),

    // Does no harm when it is there already.
    addProject: (serverId, path) => ask('repo', 'add', '--path', path, '--environment', serverId),

    // The folder of the project with this repository on GitHub, wherever it lies there.
    async projectPath(serverId, repository, githubHost = DEFAULT_HOST) {
      const key = `${githubHost}/${repository}`.toLowerCase();
      const projects = listed(await ask('repo', 'list', '--environment', serverId), 'repos');
      return projects.find(({ gitRemoteIdentity }) => gitRemoteIdentity?.canonicalKey?.toLowerCase() === key)?.path;
    },

    // The agents on the Codespace that Orca has as this SSH host, as Orca's server there tells them.
    // `worktree ps` leaves out the workspaces that the sidebar hides, and `agent list` some facts, so both
    // are asked. When one of them fails, only somebody at work in the other is an answer.
    // `find` is what hosts() gave, for who asks about several.
    async agents(host, find) {
      const only = (list, what) => {
        if (list.length === 1) return list[0];
        throw failed(`Orca has ${list.length} ${what} for ${host}, and one is needed.`);
      };
      const { targets, servers } = (find ?? (await hosts()))(host);
      only(targets, 'SSH hosts');
      const server = only(servers, 'servers');
      const list = async (read, ...question) => {
        try {
          const result = await ask(...question, '--environment', server.id);
          return { rows: read(result), error: result.truncated === true && failed('Orca cut its list of agents off.') };
        } catch (error) {
          return { rows: [], error };
        }
      };
      const [first, second] = await Promise.all([
        list((result) => listed(result, 'worktrees').flatMap((worktree) => listed(worktree, 'agents')), 'worktree', 'ps', '--limit', '10000'),
        list((result) => listed(result, 'agents'), 'agent', 'list'),
      ]);
      const there = new Set(first.rows.map(({ paneKey }) => paneKey).filter(Boolean));
      const agents = [...first.rows.map(agentOf), ...second.rows.filter(({ paneKey }) => !there.has(paneKey)).map(hiddenAgentOf)];
      const error = first.error || second.error;
      if (error && !agents.some(({ state }) => state === 'working')) throw error;
      return agents;
    },

    // Takes the SSH host of this name out of Orca, with Orca's server on it.
    async forgetHost(host) {
      // Without the app, `orca host list` leaves the SSH hosts out and does not say so.
      if ((await ask('status'))?.runtime?.reachable !== true) throw failed('Orca does not run, or does not answer.');
      const { targets, servers } = (await hosts())(host);
      if (targets.length === 0) return;
      if (targets.length > 1) {
        throw new PluginError('orca-host-not-clear', {
          what: `Orca has ${targets.length} SSH hosts with the name ${host}, so the plugin cannot tell which one belongs to this Codespace.`,
          state: 'Nothing was removed in Orca.',
          next: "Look in Orca's settings under Remote hosts, and remove the right one there. The plugin leaves them alone from now on.",
        });
      }
      // In this order: Orca keeps a host as long as its server is there.
      for (const { id } of servers) await ask('environment', 'forget', '--environment', id, '--yes');
      await ask('host', 'rm', '--host', `ssh:${targets[0].id}`);
    },
  };
}

// Both the same as core/check.sh makes of them there.
const text = (value) => (typeof value === 'string' ? value : null);
const known = (state) => (['working', 'blocked', 'waiting', 'done'].includes(state) ? state : 'unknown');
const hiddenAgentOf = ({ agent, title, state }) => ({
  address: null,
  tool: text(agent) ?? 'unknown',
  name: text(title),
  state: known(state),
  since: null,
  confirmed: null,
});
function agentOf({ address, agentType, conversationName, displayName, state, stateStartedAt, restoredUnconfirmed }) {
  return {
    address: text(address),
    tool: text(agentType) ?? 'unknown',
    name: text(conversationName ?? displayName),
    state: known(state),
    since: Number.isFinite(stateStartedAt) ? `${new Date(stateStartedAt).toISOString().slice(0, 19)}Z` : null,
    confirmed: restoredUnconfirmed !== true,
  };
}

function listed(result, name) {
  if (Array.isArray(result?.[name])) return result[name];
  throw failed(`Orca's answer has no list of ${name}.`);
}

// Node's own words quote the beginning of the text, and that can hold a key.
function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('its answer is no JSON.');
  }
}

const idOf = (terminal) => terminal?.ptyId ?? terminal?.handle;

// With --json, Orca writes its error as JSON too.
function errorOf(error) {
  for (const text of [error.stdout, error.stderr]) {
    try {
      const { message, code } = JSON.parse(text).error;
      if (message) return { message, code };
    } catch {
      // Not this one.
    }
  }
  return { message: error.what ?? error.message };
}

const failed = (what, orcaCode) =>
  new PluginError('orca-failed', { orcaCode, what, state: 'What Orca did of it is not known.', next: 'Look whether Orca runs, then try again.' });
