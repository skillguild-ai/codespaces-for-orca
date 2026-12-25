// The sign-ins of the agent tools on a Codespace. Signing in is the person's act: this asks each tool
// for its state, and opens the terminal for one that has no sign-in. The script sign-ins.sh does the
// asking, on the Codespace itself. No link, code or token passes through here.
import { PluginError } from './errors.js';
import { clock } from './on-time.js';
import { mustConnect, runScript } from './remote-script.js';

const LIMIT_MS = 80_000;
// A second call for the same Codespace waits while the first one opens a terminal or starts an agent.
const WAIT_MS = 120_000;

const TOOLS = {
  claude: {
    label: 'Claude Code',
    command: () => 'orca account add --agent claude',
    byOrca: true,
    todo: 'Open the link that it shows in the browser on this computer, sign in, and paste the code from the page into that terminal.',
  },
  codex: {
    label: 'Codex',
    command: () => 'orca account add --agent codex',
    byOrca: true,
    todo: 'Open the link that it shows in the browser on this computer, sign in, and type the code from that terminal into the page.',
  },
  antigravity: {
    label: 'Antigravity',
    command: (program) => program,
    todo: 'Choose the sign-in with Google, open the link that it shows in the browser on this computer, and paste the code from the page into that terminal. The program stays open after the sign-in: close the terminal then.',
  },
  copilot: {
    label: 'GitHub Copilot',
    command: (program) => `${program} login`,
    todo:
      'Open the link that it shows in the browser on this computer, and type the code from that terminal into the page. ' +
      'At the end it asks "Store token in plaintext config file?". Without y the sign-in is not kept. With y every program on this Codespace can use the token, until the Codespace is deleted.',
  },
};

const REASONS = {
  'timed-out': 'it did not answer in time',
  'orca-not-there': 'Orca is not on this Codespace yet',
  'orca-gave-no-answer': 'Orca there gave no answer',
  'not-understood': 'its answer was not understood',
};

// ---- What is signed in

export async function signIns(core, name, options) {
  const { id, tools } = await ask(core, name, options);
  return { id, name, tools, text: textOf(name, tools) };
}

async function ask({ gh, records, checkWay }, name, { connection, timeoutMs = LIMIT_MS } = {}) {
  mustConnect(connection);
  const codespace = await gh.codespace(name);
  const record = await records.mustRead(codespace);
  // `gh` starts a Codespace that is off when something connects to it.
  if (codespace.state !== 'Available') {
    throw refused('codespace-off', `The Codespace ${name} is not on: GitHub says ${codespace.state}.`, 'Start it with codespace_start, then ask again.');
  }
  await checkWay(codespace.id);
  const answer = await runScript(name, connection, {
    script: 'sign-ins.sh',
    limit: 'SIGN_INS_SECONDS',
    timeoutMs,
    fits,
    code: 'sign-ins',
    what: 'The question which tools are signed in on the Codespace',
    state: 'Which tools are signed in there is not known. No sign-in was opened.',
    next: 'Try again. If it stays so, look at the Codespace by hand.',
  });
  const tools = Object.entries(TOOLS).map(([tool, { label }]) => {
    const { program, signedIn, how, account, selected, reason } = answer.tools[tool];
    return { tool, label, installed: program !== null, signedIn, how, account, selected, reason };
  });
  return { id: codespace.id, name, record, tools, programs: answer.tools };
}

// A path goes into a command there, so it holds nothing that a shell reads in another way.
const isProgram = (value) => value === null || (typeof value === 'string' && /^\/[A-Za-z0-9._/-]+$/.test(value));
const isAccount = (value) => value === null || (typeof value === 'string' && /^[A-Za-z0-9-]+$/.test(value));
const isFlag = (value) => value === null || typeof value === 'boolean';

function fits(answer) {
  return (
    answer?.signIns === 1 &&
    Object.keys(TOOLS).every((tool) => {
      const { program, signedIn, how, account, selected, reason } = answer.tools?.[tool] ?? {};
      return (
        isProgram(program) &&
        isFlag(signedIn) &&
        isFlag(selected) &&
        isAccount(account) &&
        [null, 'asked', 'file'].includes(how) &&
        (signedIn === null ? Object.hasOwn(REASONS, reason ?? '') : [null, 'not-selected'].includes(reason))
      );
    })
  );
}

function textOf(name, tools) {
  return [
    `Sign-ins on the Codespace ${name}:`,
    ...tools.map((one) => `- ${one.label}: ${stateOf(one)}`),
    '"Stored there" means that a sign-in is kept there. If it was taken back on the page of its maker, that shows only when the tool is used.',
    'Whether an agent really starts can be tried once for each tool. That starts one agent, without a message to a model. It can be left out.',
  ].join('\n');
}

function stateOf({ installed, signedIn, how, selected, reason }) {
  if (!installed) return 'not installed.';
  if (signedIn === null) return `not known, because ${REASONS[reason]}.`;
  if (!signedIn) return how === 'file' ? 'no sign-in found in its file.' : 'not signed in.';
  if (how === 'file') return 'stored there, by the look of a file. The tool itself cannot be asked.';
  return selected === false ? 'stored there, but Orca does not use this account, and choosing it failed.' : 'stored there.';
}

// ---- The person's sign-in

export async function openSignIn(core, name, { tool, ...options } = {}) {
  const { label, command, todo, byOrca } = known(tool);
  const { id, record, tools, programs } = await ask(core, name, options);
  const state = tools.find((one) => one.tool === tool);
  if (state.signedIn) return { status: 'signed-in', tool, text: `${label}: ${stateOf(state)} No sign-in was opened.` };
  mustBeThere(state);
  if (state.signedIn === null) {
    throw refused('sign-in-unknown', `Whether ${label} is signed in is ${stateOf(state)}`, 'Ask again in a minute.');
  }

  const title = `Sign in: ${label}`;
  const steps = `the terminal "${title}" of the Codespace ${name} in Orca. ${todo} A code goes only between the browser and that terminal, never into a chat. Then call codespace_sign_in once more, without a tool: that shows whether it is stored${byOrca ? ', and has Orca use that account' : ''}.`;
  let status;
  await changeConnected(core, { id, name }, record, async (current, save) => {
    const { serverId, path } = await serverOf(core, id, current);
    const note = (what) => ({ ...current, signIns: { ...current.signIns, [tool]: { ...what, at: core.now().toISOString() } } });
    const listed = await core.orca.terminals(serverId);
    const before = current.signIns?.[tool];
    // When a call was cut off, the record has only the terminals from before it: ours is a new one.
    const isOurs = (one) => (before?.terminal ? one.id === before.terminal : before?.others && one.title === title && !before.others.includes(one.id));
    const open = listed.find((one) => isRunning(one) && isOurs(one));
    if (open) {
      status = 'open-already';
      return before.terminal ? current : note({ terminal: open.id });
    }
    await save(note({ others: listed.map(({ id: other }) => other) }));
    const terminal = await core.orca.openTerminal(serverId, { path, title, command: command(programs[tool].program) });
    status = 'opened';
    return note({ terminal });
  });
  const text =
    status === 'opened'
      ? `Go to ${steps}`
      : `The sign-in is open already: go to ${steps} If it ended without a sign-in, close that terminal and ask again.`;
  return { status, tool, text };
}

const isRunning = ({ connected, exitCause }) => connected !== false && !exitCause;

// ---- The last check: an agent starts

export async function tryAgent(core, name, { tool, ...options } = {}) {
  const { label } = known(tool);
  // One that was tried needs no connection.
  const tried = ({ agentTried }) => {
    const before = agentTried?.[tool];
    if (!before) return null;
    const came = before.status === 'started' ? 'It started.' : 'What came of it is not known.';
    return { status: 'tried-before', tool, text: `${label}: an agent was started as a check at ${clock(before.at)}. ${came} It is not done twice.` };
  };
  const already = tried(await core.records.mustRead(await core.gh.codespace(name)));
  if (already) return already;

  const { id, record, tools } = await ask(core, name, options);
  const state = tools.find((one) => one.tool === tool);
  mustBeThere(state);
  if (!state.signedIn || state.selected === false) {
    throw refused('not-signed-in', `${label}: ${stateOf(state)}`, 'Sign in first: codespace_sign_in with this tool.');
  }

  const note = (current, came) => ({ ...current, agentTried: { ...current.agentTried, [tool]: { ...current.agentTried?.[tool], ...came } } });
  let meanwhile;
  let server;
  // Noted before the start, so that a call that is cut off counts too.
  await changeConnected(core, { id, name }, record, async (current) => {
    meanwhile = tried(current);
    if (meanwhile) return current;
    server = await serverOf(core, id, current);
    return note(current, { at: core.now().toISOString() });
  });
  if (meanwhile) return meanwhile;

  try {
    await core.orca.launchAgent(server.serverId, { path: server.path, agent: tool });
  } catch ({ orcaCode }) {
    // It can have started all the same. Orca's own words can name an account or hold a code.
    const said = /^[a-z_]+$/.test(orcaCode ?? '') ? ` Orca's word for it: ${orcaCode}.` : '';
    return { status: 'not-known', tool, text: `${label}: it is not known whether an agent started.${said} Look in Orca, in the workspace of this Codespace.` };
  }
  await core.records.mustChange({ id, name }, (current) => note(current, { status: 'started' }));
  return { status: 'started', tool, text: `${label}: an agent started, without a message to a model. You can close it.` };
}

// ---- Shared

function known(tool) {
  if (typeof tool === 'string' && Object.hasOwn(TOOLS, tool)) return TOOLS[tool];
  throw refused('bad-tool', `There is no tool "${tool}".`, `Use one of: ${Object.keys(TOOLS).join(', ')}.`);
}

function mustBeThere({ label, installed }) {
  if (!installed) throw refused('tool-not-there', `${label} is not installed on this Codespace.`, 'Install it there, then ask again.');
}

const changeConnected = ({ records }, codespace, record, update) => {
  if (!record.connected) throw notConnected(codespace.name);
  return records.mustChange(codespace, update, { waitMs: WAIT_MS });
};

async function serverOf({ orca, connection }, id, { name, connected }) {
  const host = await connection.host(id);
  const [server] = (await orca.hosts())(host).servers;
  // Another server than in the record: Orca was connected anew, and the project may not be there yet.
  if (!server || server.id !== connected?.server) throw notConnected(name);
  return { serverId: server.id, path: connected.path };
}

const notConnected = (name) =>
  refused('not-connected-yet', `The Codespace ${name} is not ready in Orca yet.`, "If the host is not connected, click Connect at it in Orca's settings under Remote hosts. Wait for the news that it is ready, then ask again.");

const refused = (code, what, next) => new PluginError(code, { what, state: 'No sign-in was opened, and no agent was started.', next });
