// One record per Codespace, in the directory for its GitHub host.
//
// `power` is what the connection script goes by: "on", "stopping" or "off". A record that is
// missing or unreadable is none of the three, so nobody may take it for one.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PluginError } from './errors.js';
import { DEFAULT_HOST, isValidHost } from './host.js';
import { areWhole } from './settings.js';
import { openStore } from './store.js';

const POWER = ['on', 'stopping', 'off'];

export const recordsDirectory = (root, githubHost) =>
  githubHost === DEFAULT_HOST ? root : join(root, 'hosts', githubHost);

export async function recordHosts(root) {
  const entries = await readdir(join(root, 'hosts'), { withFileTypes: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const enterprise = entries.filter((entry) => entry.isDirectory() && isValidHost(entry.name) && entry.name !== DEFAULT_HOST);
  return [DEFAULT_HOST, ...enterprise.map(({ name }) => name).sort()];
}

export function openRecords(root, now = () => new Date(), lockClock, githubHost = DEFAULT_HOST) {
  const dir = recordsDirectory(root, githubHost);
  const store = openStore(
    dir,
    (record, id) =>
      record !== null &&
      typeof record === 'object' &&
      String(record.id) === id &&
      (record.githubHost === githubHost || (githubHost === DEFAULT_HOST && !Object.hasOwn(record, 'githubHost'))) &&
      POWER.includes(record.power) &&
      (record.settings === undefined || areWhole(record.settings, now())),
    lockClock,
  );

  async function read(id) {
    const { status, value, reason } = await store.read(checked(id));
    if (status === 'ok') return { status, record: value };
    return reason ? { status, reason } : { status };
  }

  const ids = async () => (await store.keys()).filter((key) => /^[1-9][0-9]*$/.test(key));

  const unreadable = (id, reason) =>
    new PluginError('record-unreadable', {
      what: `The record of the Codespace ${id} is damaged: ${reason}`,
      state: 'The file was left as it is, and nothing was changed.',
      next: `Look at ${id}.json in ${dir}. The Codespace itself is not touched by this.`,
    });

  const notMadeHere = (name) =>
    new PluginError('not-made-here', {
      what: `The plugin has no record of the Codespace ${name}, so it did not make it.`,
      state: 'Nothing was changed.',
      next: 'Use a Codespace that the plugin made, or ask for a new one for the same repository with codespace_new.',
    });

  // `update` gets the present record, or null when there is none, and returns the new one. With `save`
  // it can write one on the way, for what must be on the disk before it goes on.
  async function change(id, update, { waitMs = 10_000 } = {}) {
    return store.hold(checked(id), waitMs, async (file) => {
      const { status, value, reason } = await file.read();
      if (status === 'unreadable') throw unreadable(id, reason);
      return file.write(await update(value ?? null, file.write));
    });
  }

  return {
    read,
    change,
    ids,

    // The record of a Codespace as GitHub reports it. The plugin changes only what it made itself.
    async mustRead({ id, name }) {
      const { status, record, reason } = await read(id);
      if (status === 'missing') throw notMadeHere(name);
      if (status === 'unreadable') throw unreadable(id, reason);
      return record;
    },

    // The same for one that must be there.
    mustChange: ({ id, name }, update, options) =>
      change(id, (record, save) => {
        if (!record) throw notMadeHere(name);
        return update(record, save);
      }, options),

    // By its name alone, for one that GitHub has no longer. Null when there is none.
    async named(name) {
      for (const id of await ids()) {
        const { record } = await read(id);
        if (record?.name === name) return record;
      }
      return null;
    },

    // Also a damaged one. The empty file of its lock stays.
    remove: (id) => store.hold(checked(id), 10_000, (file) => file.remove()),
  };
}

export function checked(id) {
  const isNumberOrText = typeof id === 'number' || typeof id === 'string';
  if (isNumberOrText && /^[1-9][0-9]*$/.test(String(id))) return String(id);
  throw new PluginError('bad-id', {
    what: "A record needs GitHub's id of the Codespace, which is a number.",
    state: 'Nothing was read or changed.',
    next: 'This is a fault in the plugin: report it.',
  });
}
