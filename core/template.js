// The template as this version of the plugin brings it, and the mark that tells later what was
// written into a repository.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HOST, ghCommand } from './host.js';

export const MARK = 'template.json';
const CHOICE = 'agent-tools';
export const SETTINGS = 'devcontainer.json';
export const OPTIONS = ['desktop', 'chrome'];
const TEMPLATE = fileURLToPath(new URL('../template', import.meta.url));
const MANIFEST = new URL('../orca-plugin.json', import.meta.url);

// Stands behind each text that leads to a rebuild.
export const rebuildText = (name, githubHost = DEFAULT_HOST) =>
  'First look on the Codespace with codespaces_look (inside: true). ' +
  'That look does not tell whether ~/orca is a link on an older template: run `test -L ~/orca` in a terminal there, or if not sure, commit and push the work in ~/orca first. ' +
  'A rebuild deletes running programs, programs installed by hand, the desktop password (a new one is made), ~/.claude.json, tools in ~/.local (installed again by setup), what own.sh made outside /workspaces (runs again), and other files in the home folder outside the folders kept in /workspaces/.orca-home. ' +
  `Command: ${ghCommand(githubHost, `codespace rebuild${name ? ` -c ${name}` : ''}`)}`;

export const pluginVersion = async () => JSON.parse(await readFile(MANIFEST, 'utf8')).version;

// A release such as 0.1.0, or a test build such as 0.1.0-test.1, which is older than its release.
const VERSION = /^\d+\.\d+\.\d+(?:-test\.\d+)?$/;

// Below 0 when `one` is older than `other`. A release counts as test build Infinity.
function compareVersions(one, other) {
  const numbers = (version) => [...version.split('-test.')[0].split('.'), version.split('-test.')[1] ?? Infinity].map(Number);
  const [a, b] = [numbers(one), numbers(other)];
  return a.map((part, i) => part - b[i]).find((step) => step !== 0 && !Number.isNaN(step)) ?? 0;
}

// The files as { path: text }, with these tools and options chosen. A name that is not offered does nothing.
export async function templateFiles(tools, options) {
  const entries = await readdir(TEMPLATE, { recursive: true, withFileTypes: true });
  const paths = entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => join(entry.parentPath, entry.name).slice(TEMPLATE.length + 1))
    .sort();
  const files = {};
  for (const path of paths) files[path] = await readFile(join(TEMPLATE, path), 'utf8');
  files[CHOICE] = files[CHOICE].replace(/^#(\S+)$/gm, (line, name) => (tools.includes(name) ? name : line));
  for (const name of options.filter((one) => OPTIONS.includes(one))) {
    files[SETTINGS] = files[SETTINGS].replace(`"${name}": false`, `"${name}": true`);
  }
  if (options.includes('chrome')) files[SETTINGS] = files[SETTINGS].replace(/^( *)\/\/ (?="(?:securityOpt|runArgs)")/gm, '$1');
  return files;
}

export const offeredTools = async () =>
  [...(await readFile(join(TEMPLATE, CHOICE), 'utf8')).matchAll(/^#(\S+)$/gm)].map(([, name]) => name);

// The tools that a file `agent-tools` chooses, read as start.sh reads it.
export const chosenTools = (text = '') => text.replace(/#.*/g, '').split(/\s+/).filter(Boolean);

// The options that a file `devcontainer.json` chooses. It has comment lines, and people change it.
export function chosenOptions(text = '') {
  const code = text.replace(/^[^\S\n\r\u2028\u2029]*\/\/.*$/gm, '');
  return OPTIONS.filter((name) => new RegExp(`"${name}"\\s*:\\s*true\\b`).test(code));
}

// The id that git, and so GitHub, gives to a file with this content.
export function blobId(text) {
  const bytes = Buffer.from(text);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export const idsOf = (files) => Object.fromEntries(Object.entries(files).map(([path, text]) => [path, blobId(text)]));

export async function markFor(files, tools, options) {
  const mark = {
    about: 'Codespaces for Orca wrote this folder. By this file it tells what you changed, and whether it has a newer template.',
    version: await pluginVersion(),
    tools,
    options,
    files: idsOf(files),
  };
  return `${JSON.stringify(mark, null, 2)}\n`;
}

const isText = (value, form) => typeof value === 'string' && form.test(value);

// The mark as it was read from a copy, or null when it is none that markFor could have written.
export function readMark(text) {
  try {
    const { version, tools, options = [], files } = JSON.parse(text); // a copy from before the options has none
    const isMark =
      isText(version, VERSION) &&
      [tools, options].every((names) => Array.isArray(names) && names.every((name) => isText(name, /^\S+$/))) &&
      !Array.isArray(files) &&
      Object.keys(files).length > 0 &&
      Object.values(files).every((id) => isText(id, /^[0-9a-f]{40}$/));
    return isMark ? { version, tools, options, files } : null;
  } catch {
    return null;
  }
}

// This plugin's template against the one that the mark was made from.
export async function compareTemplate(mark) {
  const ours = idsOf(await templateFiles(mark.tools, mark.options));
  const paths = new Set([...Object.keys(ours), ...Object.keys(mark.files)]);
  if ([...paths].every((path) => ours[path] === mark.files[path])) return 'same';
  return compareVersions(await pluginVersion(), mark.version) < 0 ? 'older' : 'newer';
}
