// What Orca's own SSH connection to a Codespace needs on this computer: a key, a copy of the
// connection script, and one marked block in the person's SSH configuration.
import { createHash, randomBytes } from 'node:crypto';
import { access, chmod, constants, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCommand } from './command.js';
import { PluginError } from './errors.js';
import { DEFAULT_HOST } from './host.js';
import { editFile, writeWhole } from './person-file.js';
import { checked, recordHosts, recordsDirectory } from './records.js';
import { explainSettings, readSettings } from './ssh-settings.js';
import { takeLock } from './store.js';

const SCRIPT = fileURLToPath(new URL('../bin/connect.sh', import.meta.url));
const LOCK_WAIT_MS = 30_000;
// What `check` says when the way is not good, or when nobody can tell.
export const WAY_ERRORS = ['settings-differ', 'ssh-config-bad', 'ssh-config-failed', 'block-unclear', 'sum-failed'];

export function openConnection({ dir, gh, sshConfig = join(homedir(), '.ssh', 'config'), githubHost = DEFAULT_HOST }) {
  const key = join(dir, 'ssh-key');
  const script = join(dir, 'connect.sh');
  const recordDir = recordsDirectory(dir, githubHost);
  // ssh takes the home folder from the system and not from HOME, and with -F it leaves out the
  // configuration of the computer. So the file is named only when it is not the usual one.
  const which = sshConfig === join(userInfo().homedir, '.ssh', 'config') ? [] : ['-F', sshConfig];

  // The entry of the host. ssh takes the first value that it finds, and this stands at the top of the
  // file. What it cannot take back (forwarded ports, variables) is refused in ssh-settings.js.
  function entryOf({ id, name, host }, ghPath) {
    const command = ['/bin/bash', script, join(recordDir, `${id}.json`), name, ghPath, key];
    if (command.some((word) => /["\r\n]|\$\{/.test(word))) throw badPath(dir, ghPath);
    return [
      `Host ${host}`,
      '  User vscode',
      `  ProxyCommand ${percent(command.map(quoted).join(' '))}`,
      '  ProxyUseFdpass no',
      // The script asks GitHub first, and gh takes a while to connect.
      '  ConnectTimeout 120',
      // The way there is GitHub's own signed-in tunnel, and each rebuild makes new host keys.
      '  UserKnownHostsFile /dev/null',
      '  StrictHostKeyChecking no',
      `  IdentityFile "${percent(key)}"`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      '  PKCS11Provider none',
      '  PreferredAuthentications publickey',
      '  ForwardAgent no',
      '  ForwardX11 no',
      // It would also drop the ports that Orca forwards.
      '  ClearAllForwardings no',
      '  GatewayPorts no',
      '  PermitLocalCommand no',
      '  RemoteCommand none',
      '  RequestTTY auto',
      '  ControlMaster no',
      '  ControlPath none',
    ];
  }

  async function add({ id: given, name, host, agreedTo }) {
    const id = checked(given);
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(name)) throw badName(`The name of the Codespace, "${name}",`);
    if (typeof host !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(host)) throw badName(`The name for Orca, "${host}",`);
    const ghPath = await fullPath(gh);
    const blockId = blockKey(githubHost, id);
    const block = makeBlock({ id: blockId, name, host }, entryOf({ id, name, host }, ghPath));
    return locked(async () => {
      await makeKey();
      await copyScript();
      let edited = false;
      let found;
      let differences = [];
      try {
        await editOwn(
          (text) => {
            const existing = findBlock(text, blockId, sshConfig);
            if (!existing) return `${endLike(text, block)}${text ?? endLike(text, MADE_HERE)}`;
            if (existing.edited) agree(existing, entryOf({ ...existing, id }, ghPath), agreedTo, sshConfig);
            else if (withLf(existing.text) === block) return text;
            return existing.before + endLike(text, block) + existing.after;
          },
          {
            skip: (entry) => entry.id === id && entry.host === githubHost,
            also: async (after) => {
              edited = true;
              ({ found, differences } = await look(id, { knownNow: after }));
            },
          },
        );
        if (differences.length === 0) return { host, key };
      } finally {
        // Without the block nothing can connect.
        if (edited && (!found || differences.length > 0)) {
          await editOwn(
            (text) => without(text, findBlock(text, blockId, sshConfig)),
            { skip: (entry) => entry.id === id && entry.host === githubHost },
          );
        }
      }
      throw settingsDiffer(host, asWithout(found, differences), 'The plugin took its own entry out again, so that nothing connects this way.');
    });
  }

  // With `onlyIfChanged` what the last look found still counts while no file that ssh read then has other content.
  async function check(given, options) {
    const id = checked(given);
    await renewScript();
    const { host, differences } = await look(id, options);
    if (differences.length === 0) return { host };
    throw settingsDiffer(host, differences, 'Nothing was changed. The plugin must not connect this way.');
  }

  // Nothing new may connect until a check is good again.
  async function shut(given) {
    await unmark(markFile(githubHost, checked(given)));
    await renewScript();
  }

  // The same as whatHolds, and leaves the mark by which bin/connect.sh goes: the file that was checked, and its sum.
  // Without a mark, or with another sum, the script lets nothing new through. When it cannot be told what holds, the
  // mark stays: it still says what was good.
  const markFile = (host, id) => join(recordsDirectory(dir, host), `${id}.checked`);
  const sums = async (files) => (await runCommand('cksum', files).catch(() => null))?.stdout;
  const sum = async () => (await sums([sshConfig]))?.match(/^\d+ \d+/)?.[0];
  const unmark = (file) => rm(file, { force: true });
  // As a whole, because bin/connect.sh can read it at any moment. Not by writeWhole, which needs the lock.
  async function mark(file, now) {
    const fresh = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeFile(fresh, markWith(now), { mode: 0o600 });
      await rename(fresh, file);
    } finally {
      await rm(fresh, { force: true });
    }
  }
  const sumOf = (output, target) => {
    if (!output) return undefined;
    for (const line of output.split('\n')) {
      const match = /^(\d+ \d+) (.*)$/.exec(line);
      if (match && match[2] === target) return match[1];
    }
    return undefined;
  };
  const markWith = (now) => `${resolve(sshConfig)}\n${now}\n`;
  const hasMark = async (file, now) => (await readFile(file, 'utf8').catch(() => null)) === markWith(now);
  const lasts = new Map();
  async function look(id, { onlyIfChanged = false, knownNow, onMainChanged } = {}, host = githubHost) {
    const blockId = blockKey(host, id);
    const file = markFile(host, id);
    const last = lasts.get(blockId);
    if (onlyIfChanged && last && (await sums(last.seen.files)) === last.all && (await hasMark(file, last.now)) === last.isGood) return last.seen;
    const now = knownNow !== undefined ? knownNow : await sum();
    const begun = Date.now();
    const seen = await whatHolds(blockId);
    const isGood = seen.differences.length === 0;
    if (!isGood) await unmark(file);
    else if (!now) throw noSum(sshConfig);
    const all = seen.files.length > 0 ? await sums(seen.files) : null;
    const after = sumOf(all, sshConfig) ?? (await sum());
    if (after !== now) onMainChanged?.();
    // With a change meanwhile nobody knows which content ssh read. The next look tells.
    if (isGood && after === now && !(await hasMark(file, now))) await mark(file, now);
    const isOld = (file) => stat(file).then(({ ctimeMs }) => ctimeMs < begun, () => false);
    const isSettled = all && after === now && (await Promise.all(seen.files.map(isOld))).every(Boolean);
    if (isSettled) lasts.set(blockId, { seen, now, all, isGood });
    else lasts.delete(blockId);
    return seen;
  }

  // Changes the file for one Codespace, and looks again at the others that were good until then.
  async function editOwn(change, { skip, also } = {}) {
    const before = await sum();
    const good = await Promise.all((await recordHosts(dir)).map(async (host) => {
      const files = await readdir(recordsDirectory(dir, host)).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return [];
      });
      const ids = files.map((name) => /^(\d+)\.checked$/.exec(name)?.[1]).filter(Boolean);
      const marked = await Promise.all(ids.map(async (id) => (await hasMark(markFile(host, id), before)) && { id, host }));
      return marked.filter(Boolean);
    }));
    const left = await editFile(sshConfig, change);
    const after = await sum();
    const others = after !== before ? good.flat().filter((entry) => !skip?.(entry)) : [];
    let mainChanged = false;
    // Finish all sibling checks (including any Match exec hooks) before checking and marking the target.
    if (others.length > 0) {
      await Promise.all(
        others.map(({ id, host }) => look(id, { knownNow: after, onMainChanged: () => { mainChanged = true; } }, host).catch(() => {})),
      );
    }
    if (also) await also(mainChanged ? undefined : after);
    return left;
  }

  // The block in the file, and what ssh reports otherwise than for the block alone. For it as it stands there: one
  // from before an update, or one that the person changed, is no other entry. But no line may let the Codespace in here.
  async function whatHolds(id) {
    const found = findBlock(await editFile(sshConfig, (present) => present), id, sshConfig);
    if (!found) {
      throw new PluginError('not-connected', {
        what: `The Codespace ${id} has no entry of the plugin in ${sshConfig}.`,
        state: NOTHING_CHANGED,
        next: 'Call codespace_start for it: that writes the entry.',
      });
    }
    const lines = Buffer.from(found.inside, 'latin1').toString('utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
    const given = /^"?(?:host|match|include|forwardagent|forwardx11|gatewayports|tunnel)\b/i;
    const own = ['ForwardAgent no', 'ForwardX11 no', 'GatewayPorts no', 'Tunnel no', ...lines.filter((line) => !given.test(line))];
    // Orca goes by this line, and not by the first one of the block.
    const host = lines.map((line) => /^host(?:\s*=\s*|\s+)"?([^\s"]+)/i.exec(line)?.[1]).find(Boolean) ?? found.host;
    const [aloneResult, realResult] = await Promise.allSettled([
      readSettings(['-F', 'none', ...own.flatMap((line) => ['-o', line])], host),
      readSettings(which, host),
    ]);
    if (aloneResult.status === 'rejected') throw aloneResult.reason;
    if (realResult.status === 'rejected') throw realResult.reason;
    const alone = aloneResult.value;
    const real = realResult.value;
    const [first, last] = [found.before, found.before + found.text].map((part) => part.split('\n').length - 1);
    const placed = (place) => (place.file === sshConfig && place.line > first && place.line <= last ? { ...place, isOurs: true } : place);
    const differences = (await explainSettings(alone, real)).map((one) => ({ ...one, from: one.from.map(placed) }));
    return { found, host, differences, files: real.files };
  }

  // The numbers of the lines as the person finds them once the block is gone.
  function asWithout({ before, text }, differences) {
    const [first, length] = [before, text].map((part) => part.split('\n').length - 1);
    const moved = (place) => (place.file === sshConfig && place.line > first ? { ...place, line: place.line - length } : place);
    return differences.map((one) => ({ ...one, from: one.from.map(moved) }));
  }

  // Orca's name for the Codespace, or null when it has no block.
  async function host(id) {
    return findBlock(await editFile(sshConfig, (text) => text), blockKey(githubHost, checked(id)), sshConfig)?.host ?? null;
  }

  async function remove(given, { agreedTo } = {}) {
    const id = checked(given);
    const blockId = blockKey(githubHost, id);
    return locked(async () => {
      let removed = false;
      const left = await editOwn(
        async (text) => {
          const found = findBlock(text, blockId, sshConfig);
          removed = found !== null;
          // Without gh on this computer a block can still go.
          if (found?.edited) agree(found, entryOf({ ...found, id }, await fullPath(gh).catch(() => gh)), agreedTo, sshConfig);
          return without(text, found);
        },
        { skip: (entry) => removed && entry.id === id && entry.host === githubHost },
      );
      await unmark(markFile(githubHost, id));
      if (!hasBlocks(left)) await Promise.all([key, `${key}.pub`, script].map((file) => rm(file, { force: true })));
      return { removed };
    });
  }

  // Made here and not by gh: three first connections of gh at once fought over the key that it makes.
  async function makeKey() {
    const ssh = (...args) => runCommand('ssh-keygen', args, { timeoutMs: 20_000 });
    try {
      await chmod(key, 0o600);
      const { stdout } = await ssh('-y', '-P', '', '-f', key);
      if (sameKey(stdout, await readFile(`${key}.pub`, 'utf8'))) return;
    } catch {
      // Missing or damaged: a new one does no harm, because gh brings the public half each time.
    }
    const fresh = `${key}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await ssh('-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', fresh);
      await rename(`${fresh}.pub`, `${key}.pub`);
      await rename(fresh, key);
    } catch (error) {
      await Promise.all([fresh, `${fresh}.pub`].map((file) => rm(file, { force: true })));
      throw new PluginError('key-failed', {
        what: `The SSH key for Codespaces could not be made. ${error.what ?? error.message}`,
        state: 'The SSH configuration was not changed.',
        next: `Look whether ssh-keygen works and ${dir} can be written.`,
      });
    }
  }

  // Orca keeps each version of a plugin in a folder of its own, and the block needs a path that stays.
  async function copyScript() {
    const wanted = await readFile(SCRIPT);
    const present = await readFile(script).catch(() => null);
    if (!present?.equals(wanted)) await writeWhole(script, wanted, 0o700);
  }

  // One from before an update of the plugin may let everybody through.
  async function renewScript() {
    await isOlder().then((older) => older && locked(async () => (await isOlder()) && copyScript())).catch(() => {});
  }

  async function isOlder() {
    const present = await readFile(script).catch(() => null);
    return Boolean(present) && !present.equals(await readFile(SCRIPT));
  }

  async function locked(work) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const lock = await takeLock(join(dir, 'connection.lock'), LOCK_WAIT_MS);
    if (!lock) {
      throw new PluginError('connection-busy', {
        what: 'Another part of the plugin is changing the SSH configuration.',
        state: NOTHING_CHANGED,
        next: 'Try again in a moment.',
      });
    }
    try {
      return await work();
    } finally {
      lock.close();
    }
  }

  const givenKey = () => locked(async () => {
    await makeKey();
    return key;
  });

  return { add, check, host, key: givenKey, remove, renew: renewScript, shut };
}

// ---- The block, in a text whose characters are the bytes of the file (latin1)

const BEGIN = '# >>> codespaces-for-orca';
const END = '# <<< codespaces-for-orca';
const blockKey = (host, id) => host === DEFAULT_HOST ? id : `${host}/${id}`;
// Below the first block of a file that the plugin made, so that the last removal deletes the file.
const MADE_HERE = '# The plugin codespaces-for-orca made this file.\n';

// `Host *` at the end: what the person wrote above the first Host line goes on to hold for all hosts.
const insideOf = (entry) =>
  ['# The plugin Codespaces for Orca wrote this, and takes it out again with the Codespace.', ...entry, 'Host *', ''].join('\n');

function makeBlock({ id, name, host }, entry) {
  const inside = insideOf(entry);
  const text = `${BEGIN} ${id} ${name} ${host} ${markOf(bytes(`${name} ${host}\n${inside}`))}\n${inside}${END} ${id}\n`;
  return bytes(text);
}

// Tells whether a person changed the block. An older version of the plugin took the inside alone.
const markOf = (text) => createHash('sha256').update(withLf(text), 'latin1').digest('hex').slice(0, 16);
const bytes = (text) => Buffer.from(text, 'utf8').toString('latin1');
const withLf = (text) => text.replaceAll('\r\n', '\n');
const endLike = (text, added) => (/^[^\n]*\r\n/.test(text ?? '') ? added.replaceAll('\n', '\r\n') : added);
const isMark = (line) => /^# (?:>>>|<<<) codespaces-for-orca (?:[a-z0-9-]+\.ghe\.com\/)?[1-9][0-9]*(?:\s|$)/.test(line);
const hasBlocks = (text) => (text ?? '').split('\n').some(isMark);

function findBlock(text, id, file) {
  const lines = (text ?? '').match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = (marker) => lines.flatMap((line, index) => (marker.test(line) ? [index] : []));
  const escaped = id.replaceAll('.', '\\.');
  const [begins, ends] = [at(new RegExp(`^${BEGIN} ${escaped}(?:\\s|$)`)), at(new RegExp(`^${END} ${escaped}\\s*$`))];
  if (begins.length === 0 && ends.length === 0) return null;
  const [begin, end] = [begins[0], ends[0]];
  const facts = /^(\S+) (\S+) ([0-9a-f]{16})$/.exec(lines[begin]?.trimEnd().slice(`${BEGIN} ${id} `.length));
  const inner = lines.slice(begin + 1, end);
  if (begins.length !== 1 || ends.length !== 1 || end < begin || !facts || inner.some(isMark)) {
    throw new PluginError('block-unclear', {
      what: `The plugin's entry for the Codespace ${id} in ${file} has no clear beginning and end: a line that begins with "${BEGIN}" or "${END}" is missing, changed or there twice.`,
      state: NOTHING_CHANGED,
      next: 'Take what is left of this entry out by hand, then try again.',
      brief: `The plugin's own entry for it in ${file} has no clear beginning and end. Take what is left of it out by hand, then have the Codespace started once more.`,
    });
  }
  const [, name, host, mark] = facts;
  return {
    id,
    name,
    host,
    edited: ![`${name} ${host}\n`, ''].some((first) => markOf(first + inner.join('')) === mark),
    inside: inner.join(''),
    text: lines.slice(begin, end + 1).join(''),
    before: lines.slice(0, begin).join(''),
    after: lines.slice(end + 1).join(''),
  };
}

// The text without the block, or null when the file is to go.
function without(text, found) {
  if (!found) return text;
  const left = found.before + found.after;
  if (hasBlocks(left)) return left;
  const rest = left.replace(new RegExp(`^${MADE_HERE.trimEnd()}\\r?\\n?`, 'm'), '');
  return rest === '' && left !== '' ? null : rest;
}

// The person's yes counts only for the difference that the person saw.
function agree({ id, inside }, entry, agreedTo, file) {
  const spare = bytes(insideOf(entry)).split('\n');
  const added = withLf(inside).split('\n').filter((line) => {
    const at = spare.indexOf(line);
    if (at >= 0) spare.splice(at, 1);
    return at < 0;
  });
  const lines = [...spare.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)];
  const difference = Buffer.from(lines.join('\n') || 'The same lines, in another order or under a changed first line.', 'latin1').toString('utf8');
  if (difference === agreedTo) return;
  throw new PluginError('block-edited', {
    what: `Somebody changed the plugin's entry for the Codespace ${id} in ${file}:\n${difference}\n`,
    state: NOTHING_CHANGED,
    next: 'Show this to the person, and ask whether the plugin may write there: the change is lost then. After a yes, make the same call with the code of this difference as agreedTo.',
    difference,
  });
}

// ---- Small things

const NOTHING_CHANGED = 'Nothing was changed.';
const quoted = (word) => (/^[\w@+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);
const percent = (text) => text.replaceAll('%', '%%');
const sameKey = (one, other) => one.trim() !== '' && one.trim().split(' ').slice(0, 2).join(' ') === other.trim().split(' ').slice(0, 2).join(' ');

// Orca starts the script with a short PATH, so it needs to know where gh is.
async function fullPath(command) {
  const folders = command.includes('/') ? [''] : (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  for (const folder of folders) {
    const file = resolve(folder, command);
    if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  }
  throw new PluginError('gh-missing', {
    what: `The command "${command}" was not found.`,
    state: NOTHING_CHANGED,
    next: 'Install the GitHub command line tool gh (https://cli.github.com), then try again.',
  });
}

const badPath = (dir, gh) =>
  new PluginError('bad-path', {
    what: `An SSH configuration cannot hold a path with a quotation mark, a line break or "\${": ${JSON.stringify([dir, gh])}.`,
    state: NOTHING_CHANGED,
    next: 'Put the folder of the records, and gh, in a place without them.',
  });

const noSum = (file) =>
  new PluginError('sum-failed', {
    what: `The program cksum gave no sum of ${file}.`,
    state: 'Without it nothing new may connect, because nobody could tell later whether the file changed.',
    next: 'Look in a terminal whether this works: cksum ~/.ssh/config',
    brief: `The program cksum gave no sum of ${file}, so nobody can tell whether it changed. Look in a terminal whether this works: cksum ~/.ssh/config`,
  });

const badName = (what) =>
  new PluginError('bad-name', {
    what: `${what} cannot stand in an SSH configuration.`,
    state: NOTHING_CHANGED,
    next: 'Take the name from the list of Codespaces, and for Orca small letters, digits and hyphens.',
  });

function settingsDiffer(host, differences, state) {
  const said = differences.map(({ setting, is, should, from }) => {
    const places = from.map(({ file, line, entry, text }) => `"${text}" in ${file}, line ${line}${entry ? `, under "${entry}"` : ''}`);
    return `${setting} is ${is ?? 'not set'} and must be ${should ?? 'not set'}: ${places.join('; ') || 'the place was not found'}.`;
  });
  const hintFor = ({ entry, isOurs }) => {
    if (isOurs) return "Take the line out of the plugin's own entry by hand.";
    if (!entry) return `A line above the first Host line holds for all hosts: put "Host * !${host}" above it.`;
    if (/^match/i.test(entry)) return `A Match entry leaves this host out when !originalhost ${host} is added to its Match line, or stands there in the place of "all".`;
    return `An entry leaves this host out when !${host} is added to its Host line.`;
  };
  const from = differences.flatMap((one) => one.from);
  const repair = [...new Set((from.length > 0 ? from : [{ entry: 'Host' }]).map(hintFor))].join(' ');
  // For the record: without the values, which can be a secret of the person.
  const places = differences.flatMap(({ setting, from }) => from.map(({ file, line, entry }) => `${setting} in ${file}, line ${line}${entry ? `, under "${entry}"` : ''}`));
  return new PluginError('settings-differ', {
    what: `The SSH configuration of this computer changes the connection to ${host}. ${said.join(' ')}`,
    state,
    next: `Let the person decide. ${repair}`,
    differences,
    brief: `${[...new Set(places)].join('; ') || `${differences[0].setting}, the place was not found`}. ${repair}`,
  });
}
