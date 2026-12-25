// What `ssh` itself says holds for a host, and which line of which file brings a setting in.
import { readFile } from 'node:fs/promises';
import { runCommand } from './command.js';
import { PluginError } from './errors.js';

// ssh must report the same as with the plugin's block alone: for what the block sets, and for `tunnel` and the
// last three, which would open a way back or break any connection, and stand in hardly any configuration.
const OURS = [
  'user', 'proxycommand', 'proxyjump', 'proxyusefdpass', 'connecttimeout', 'userknownhostsfile', 'stricthostkeychecking',
  'identityfile', 'identitiesonly', 'identityagent', 'pkcs11provider', 'preferredauthentications', 'forwardagent',
  'forwardx11', 'tunnel', 'clearallforwardings', 'gatewayports', 'permitlocalcommand', 'remotecommand', 'requesttty', 'controlmaster', 'controlpath',
  'pubkeyauthentication', 'sessiontype', 'stdinnull',
];
// What each entry adds to, and no block can take back. `ClearAllForwardings` would also clear the
// ports that Orca forwards. `-F none` never has one of these.
const ADDED = ['remoteforward', 'localforward', 'dynamicforward', 'sendenv', 'setenv', 'certificatefile'];
// macOS sends LANG and LC_* to every host. These tell the Codespace nothing that is secret.
const HARMLESS = /^(?:LANG|LC_[A-Z_*]+|TERM|COLORTERM)$/;
// A path for the agent holds also when a line before it says "no".
const isAgentPath = (value) => !/^"?(?:yes|no|true|false)(?:["\s]|$)/i.test(value);

export async function readSettings(args, host) {
  // The third v names the place of each Include and Match.
  let answer;
  try {
    answer = await runCommand('ssh', ['-vvv', '-G', ...args, '--', host], { timeoutMs: 20_000 });
  } catch (error) {
    const said = (error.stderr ?? '').split(/\r?\n/).filter((line) => line && !/^debug\d: |^Pseudo-terminal/.test(line));
    throw new PluginError('ssh-config-bad', {
      what: `ssh could not read its configuration for ${host}: ${said.join(' ') || error.message}`,
      state: 'The plugin does not connect this way.',
      next: 'Correct what ssh names, then try again.',
      // Not when it only took too long.
      ...(error.code === 'command-failed' && { brief: `ssh cannot read its configuration. In a terminal, this names the line: ssh -G ${host}` }),
    });
  }
  const values = {};
  for (const line of answer.stdout.split(/\r?\n/)) {
    const [, setting, value] = /^(\S+) (.*)$/.exec(line) ?? [];
    if (setting) (values[setting.toLowerCase()] ??= []).push(value);
  }
  const files = [...answer.stderr.matchAll(/^debug1: Reading configuration data (.*?)\r?$/gm)].map(([, file]) => file);
  return { values, log: answer.stderr, files: [...new Set(files)] };
}

const bare = (address) => address.replace(/[[\]]/g, '');

// { setting, is, should, from } for each setting that differs and matters.
export function explainSettings(alone, real) {
  const differences = [];
  const tell = (setting, is, should, isCulprit) =>
    differences.push(placesOf(real.log, setting, isCulprit).then((from) => ({ setting, is, should, from })));
  for (const setting of OURS) {
    // Of several keys the first is tried first, and it is ours.
    const [is = null, should = null] = [real.values[setting]?.[0], alone.values[setting]?.[0]];
    if (is !== should) tell(setting, is, should, setting === 'forwardagent' && isAgentPath(is) ? isAgentPath : undefined);
  }
  for (const setting of ADDED) {
    for (const is of real.values[setting] ?? []) {
      if (setting === 'certificatefile' && is === 'none') continue;
      const [first] = is.split(setting === 'setenv' ? '=' : ' ');
      if (!setting.endsWith('env')) {
        // `ssh -G` writes an address as [localhost]:9000.
        tell(setting, is, null, (value) => bare(value).includes(bare(first)));
      } else if (!HARMLESS.test(first)) {
        tell(setting, is, null, (value) => value.split(/\s+/).some((word) => word.replaceAll('"', '').split('=')[0] === first));
      }
    }
  }
  return Promise.all(differences);
}

// ssh keeps the first value of a setting. So the first line that applies is the one, or for what
// adds up each line that fits.
async function placesOf(log, setting, isCulprit) {
  const { roots, applied, included } = readLog(log);
  // Of these two ssh takes whichever comes first.
  const names = setting.startsWith('proxy') && setting !== 'proxyusefdpass' ? ['proxycommand', 'proxyjump'] : [setting];
  const found = [];

  async function walk(file, active, depth = 0) {
    const text = await readFile(file, 'utf8').catch(() => '');
    let entry = null;
    let applies = active;
    for (const [index, raw] of text.split('\n').entries()) {
      // Below the plugin's block, which ends with `Host *`, the person's own lines have no entry yet.
      if (raw.startsWith('# <<< codespaces-for-orca ')) entry = null;
      const [, keyword, value] = /^\s*"?([A-Za-z0-9]+)"?(?:\s*=\s*|\s+)(.*?)\s*$/.exec(raw) ?? [];
      if (!keyword) continue;
      const name = keyword.toLowerCase();
      const place = `${file}:${index + 1}`;
      if (name === 'host' || name === 'match') {
        entry = raw.trim();
        // ssh does not name the place of `Match all` and `Match final all`.
        applies = active && (applied.has(place) || /^match(?:\s*=\s*|\s+)(?:final\s+)?all$/i.test(entry));
      } else if (name === 'include' && depth < 16) {
        for (const next of included.get(place) ?? []) await walk(next, applies, depth + 1);
      } else if (applies && names.includes(name)) {
        found.push({ value, place: { file, line: index + 1, entry, text: raw.trim() } });
      }
    }
  }
  for (const root of roots) await walk(root, true);

  const fitting = isCulprit ? found.filter(({ value }) => isCulprit(value)) : found;
  if (OURS.includes(setting)) return fitting.slice(0, 1).map(({ place }) => place);
  // An address can be written in many ways. A variable has one name, and no other line is to blame.
  return (fitting.length > 0 || setting.endsWith('env') ? fitting : found).map(({ place }) => place);
}

// ssh's own words on what it read: the files, the lines with a Host or Match that fits, the Includes.
function readLog(log) {
  const [roots, applied, included] = [[], new Set(), new Map()];
  const refused = new Set();
  const expected = new Set();
  for (const line of log.split(/\r?\n/)) {
    const [, file] = /^debug1: Reading configuration data (.*)$/.exec(line) ?? [];
    if (file && !expected.delete(file)) roots.push(file);
    const [, from, at, said, target] =
      /^debug[13]: (.*) line (\d+): (Including file|Applying options for|matched|not matched) (.*?)(?: depth \d+)?$/.exec(line) ?? [];
    const place = `${from}:${at}`;
    if (said === 'Including file') {
      included.set(place, [...(included.get(place) ?? []), target]);
      expected.add(target);
    } else if (said === 'not matched') refused.add(place);
    else if (said) applied.add(place);
  }
  for (const place of refused) applied.delete(place);
  return { roots: [...new Set(roots)], applied, included };
}
