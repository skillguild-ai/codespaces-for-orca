// Notices that Orca is connected to a Codespace, and adds the project there. The person clicks
// Connect in Orca; nothing here connects to a Codespace. The proof that the way there stands is that
// the project could be added: Orca's lists name a server also long after its Codespace went off.
const NEW_MS = 30 * 60_000;

// One look at all that the plugin made and that are to be on. Gives the news. `onlyNew` is the quick
// look between two whole ones: at those that were made or started just now, without those in `except`.
export async function newConnections(core, { onlyNew = false, except = [] } = {}) {
  const isNew = ({ id, connected, on }) => !connected && !except.includes(id) && core.now() - new Date(on?.since ?? 0) < NEW_MS;
  const waiting = [];
  for (const id of await core.records.ids()) {
    const { record } = await core.records.read(id);
    if (record?.power !== 'on' || (onlyNew && !isNew(record))) continue;
    // With no block, or one that is not clear, Orca has no way to connect.
    const host = await core.connection.host(id).catch(() => null);
    if (host && record.repository) waiting.push({ record, one: { id: record.id, name: record.name, host, repository: record.repository } });
  }
  if (waiting.length === 0) return [];

  const find = await core.orca.hosts();
  const news = waiting.map(({ record, one }) => {
    const [server] = find(one.host).servers;
    // Another server than before: it was taken out of Orca and connected again, or built anew.
    return server && server.id !== record.connected?.server ? addProject(core, one, server) : null;
  });
  return (await Promise.all(news)).filter(Boolean);
}

async function addProject({ githubHost, gh, orca, records, now }, one, { id: server, name }) {
  let path = `/workspaces/${one.repository.split('/')[1]}`;
  try {
    try {
      await orca.addProject(server, path);
    } catch (error) {
      const codespace = await gh.codespace(one.name).catch(() => null);
      if (codespace?.id !== one.id || codespace.state !== 'Available') return null;
      // The person may have added it from another folder.
      const found = await orca.projectPath(server, one.repository, githubHost).catch(() => null);
      if (!found) throw error;
      path = found;
    }
    let isFirst;
    await records.mustChange(one, (record) => {
      isFirst = record.connected?.server !== server;
      return isFirst ? { ...record, connected: { at: now().toISOString(), path, server, name } } : record;
    });
    return isFirst ? { ...one, status: 'ready', path } : null;
  } catch (error) {
    // It was deleted meanwhile.
    return error.code === 'not-made-here' ? null : { ...one, status: 'failed', path, error };
  }
}
