// Shows the project of a Codespace in the window of Orca here, when the person clicks for it.
import { PluginError } from './errors.js';
import { short, shortName } from './foreign-text.js';

export async function openProject(core, name) {
  const codespace = await core.gh.codespace(name);
  const record = await core.records.mustRead(codespace);
  // The record can be older than what GitHub just said.
  if (codespace.state !== 'Available' || record.power !== 'on' || record.order) {
    throw new PluginError('codespace-off', {
      what: `The Codespace ${name} is not on, or it is just starting or stopping.`,
      state: 'Nothing was opened.',
      next: 'Start it first, or wait a moment.',
    });
  }
  const { connected } = record;
  let place = connected?.name?.trim();
  try {
    if (!connected) throw new Error('Orca was not connected to it so far.');
    const host = await core.connection.host(record.id);
    place ||= host;
    const [server] = host ? (await core.orca.hosts())(host).servers : [];
    if (!server) throw new Error('Orca has no server for it.');
    await core.orca.showProject(server.id, connected.path);
    return { shown: true };
  } catch (error) {
    throw new PluginError('project-not-shown', {
      what: `Orca could not show the project of the Codespace ${name}. ${short(error.what ?? error.message)}`,
      state: 'The Codespace is on, and nothing on it was changed.',
      next: `In the list at the left of Orca, click the project under ${shortName(place || name)}.`,
    });
  }
}
