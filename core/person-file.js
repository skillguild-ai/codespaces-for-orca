// Changes a file that belongs to the person and that other programs write too.
import { randomBytes } from 'node:crypto';
import { access, constants, mkdir, open, readFile, readdir, readlink, realpath, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { PluginError } from './errors.js';

const TRIES = 50;
const LEFTOVER = '.codespaces-for-orca.';

// `change` gets the text, one character for each byte, or null when there is no file, and gives the new
// one, or null for no file. Gives back what is there in the end. A link stays, and its target changes.
export async function editFile(link, change) {
  try {
    const file = await targetOf(link);
    for (let tries = 0; tries < TRIES; tries += 1) {
      const before = await read(file);
      const after = await change(before);
      if (after === before) return after;
      const mode = before === null ? 0o600 : await rightsOf(file);
      if (mode === null) continue; // it was deleted meanwhile
      const unchanged = async () => (await read(file)) === before;
      if (after === null) {
        if (!(await unchanged())) continue;
        await rm(file, { force: true });
        return null;
      }
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      if (await writeWhole(file, Buffer.from(after, 'latin1'), mode, unchanged)) return after;
    }
  } catch (error) {
    throw error instanceof PluginError ? error : failed(link, error.code ?? error.message, error);
  }
  throw failed(link, 'another program writes it all the time');
}

// Replaces the file as a whole, or not at all when `still` says no right before it.
export async function writeWhole(file, content, mode, still = async () => true) {
  const folder = dirname(file);
  // Of a write that a crash cut off. The caller holds the plugin's lock.
  for (const name of await readdir(folder)) {
    if (name.startsWith(LEFTOVER)) await rm(join(folder, name), { force: true });
  }
  // The dot keeps it out of an `Include` with a star.
  const temporary = join(folder, `${LEFTOVER}${randomBytes(6).toString('hex')}`);
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (!(await still())) return false;
    await rename(temporary, file);
    return true;
  } finally {
    await rm(temporary, { force: true });
  }
}

async function read(file) {
  try {
    return await readFile(file, 'latin1');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Fails for a file that the person made read-only: replacing it would go through all the same.
async function rightsOf(file) {
  try {
    await access(file, constants.W_OK);
    return (await stat(file)).mode & 0o777;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Step by step when the target does not exist yet. A link counts from the real folder that it is in.
async function targetOf(link) {
  let file = await realpath(link).catch(() => link);
  for (let steps = 0; steps < 40; steps += 1) {
    const next = await readlink(file).catch(() => null);
    if (next === null) return file;
    file = resolve(await realpath(dirname(file)).catch(() => dirname(file)), next);
  }
  throw new Error('its links go round in a circle');
}

const failed = (file, reason, cause) =>
  new PluginError(
    'ssh-config-failed',
    {
      what: `The file ${file} could not be read or written (${reason}).`,
      state: 'It is as it was before.',
      next: 'Check that the file and its folder belong to you and can be written.',
    },
    { cause },
  );
