import { join, resolve } from 'node:path';
import { PluginError } from './errors.js';
import { openStore } from './store.js';

export const DEFAULT_HOST = 'github.com';
const GHE_HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ghe\.com$/;
const KEY = 'host';

export function isValidHost(value) {
  return typeof value === 'string' && (value === DEFAULT_HOST || GHE_HOST.test(value));
}

const lowerHost = (value) => (typeof value === 'string' ? value.toLowerCase() : undefined);

export function openHost(recordsDir) {
  const dir = resolve(recordsDir, 'settings');
  const store = openStore(dir, (stored) => isValidHost(lowerHost(stored?.githubHost)));

  return {
    async read() {
      const { status, reason, value } = await store.read(KEY);
      if (status === 'missing') return DEFAULT_HOST;
      if (status === 'unreadable') {
        throw new PluginError('host-unreadable', {
          what: `The GitHub host setting at ${join(dir, `${KEY}.json`)} could not be read. ${reason}`,
          state: 'No GitHub host was selected.',
          next: 'Correct the GitHub host in the file and try again.',
        });
      }
      return lowerHost(value.githubHost);
    },

    async write(value) {
      const githubHost = lowerHost(value);
      if (!isValidHost(githubHost)) {
        throw new PluginError('bad-host', {
          what: 'The GitHub host is invalid.',
          state: 'The GitHub host setting was not changed.',
          next: 'Choose github.com or a host of the form <name>.ghe.com.',
        });
      }
      await store.hold(KEY, 10_000, (file) => file.write({ githubHost }));
      return githubHost;
    },
  };
}

export function webUrl(githubHost, path) {
  return `https://${githubHost}${path}`;
}

export const hostLine = (githubHost = DEFAULT_HOST) =>
  githubHost === DEFAULT_HOST ? null : `Host: ${githubHost}.`;

export function ghCommand(githubHost, args) {
  const prefix = githubHost === DEFAULT_HOST ? '' : `GH_HOST=${githubHost} `;
  return `${prefix}gh ${args}`;
}
