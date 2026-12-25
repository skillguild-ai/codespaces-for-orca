// The desktop of a Codespace: the way to it, and its password.
import { PluginError } from './errors.js';
import { mustConnect, runScript } from './remote-script.js';

// Gives the address on this computer, and never the password. Nothing is connected while a port is open to others.
export async function openDesktop(core, name, { idleMs = 5 * 60_000, readyMs = 60_000 } = {}) {
  const { id, host } = await hostOf(core, name);
  // A port that was open is told, whatever becomes of the desktop.
  const notices = [];
  const prepare = async () => {
    await core.checkWay(id);
    const { status, text } = await core.closePorts(name);
    if (status === 'set-back') notices.push({ code: 'port-set-back', text });
    if (status === 'private' || status === 'set-back') return;
    throw status === 'not-looked' ? isOff(name) : new PluginError('ports-not-private', { what: text, state: 'The desktop was not opened.', next: 'Try again in a moment. A stop of the Codespace shuts all its ports.' });
  };
  const address = await core.forwards.open({ id, host, name }, { idleMs, readyMs, prepare }).catch((error) => {
    throw Object.assign(error, { notices });
  });
  return { name, address, ...(notices.length > 0 && { notices }) };
}

async function hostOf(core, name) {
  const { id } = await core.records.mustRead(await core.gh.codespace(name));
  const host = await core.connection.host(id);
  if (host) return { id, host };
  throw new PluginError('not-connected', {
    what: `The Codespace ${name} has no entry in the SSH configuration, so nothing here can connect to it.`,
    state: 'Nothing was opened.',
    next: 'Tell your bot to start it once more: that repairs the way there.',
  });
}

// The password over the way of our own entry.
export const showPassword = async (core, name) => desktopPassword(core, name, { connection: core.connectionTo((await hostOf(core, name)).host) });

const isOff = (name) =>
  new PluginError('codespace-off', {
    what: `The Codespace ${name} is not on, or it is just starting or stopping.`,
    state: 'Nothing was opened.',
    next: 'Start it first, or wait a moment.',
  });

// The password. template/desktop.sh made it there. It is read when the person
// clicks for it in the panel, and goes nowhere else: into no record, no error and no other answer.
export async function desktopPassword(core, name, { connection, timeoutMs = 60_000 } = {}) {
  mustConnect(connection);
  const { id, state } = await core.gh.codespace(name);
  // `gh` starts a Codespace that is off when something connects to it.
  if (state !== 'Available') {
    throw new PluginError('codespace-off', {
      what: `GitHub says ${state} about the Codespace ${name}, so its desktop does not run.`,
      state: 'Nothing was connected to.',
      next: 'Start it first.',
    });
  }
  await core.checkWay(id);
  const { password } = await runScript(name, connection, {
    script: 'desktop-password.sh',
    limit: 'SECONDS_LEFT',
    timeoutMs,
    fits: (answer) => typeof answer?.password === 'string' && /^(?:[A-Za-z0-9]{8})?$/.test(answer.password),
    code: 'desktop',
    what: 'The question for the password of the desktop to the Codespace',
    state: 'Nothing was changed.',
    next: 'Try again.',
  }).catch(({ code }) => {
    // Without what the connection printed: the password can be in it.
    throw new PluginError(code, {
      what: `The Codespace ${name} did not tell the password of its desktop${code === 'desktop-timed-out' ? ' in time' : ''}.`,
      state: 'Nothing was changed.',
      next: 'Look whether the Codespace can be reached (codespaces_look with inside), then try again.',
    });
  });
  if (password) return { name, password };
  throw new PluginError('desktop-not-there', {
    what: `The Codespace ${name} has no password for a desktop.`,
    state: 'Nothing was changed.',
    next: 'Ask your bot to look on the Codespace to see whether a note says why the desktop does not run. Without a note it was not chosen, or needs a moment after the creation.',
  });
}
