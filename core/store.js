// JSON files, one per key, each changed only under its own lock and always replaced whole.
//
// The lock is an exclusive SQLite transaction on `<key>.lock`, an empty file that stays. The
// operating system drops the lock when the process that holds it ends, however it ends, so a
// crash leaves none behind. Never open a `.lock` file by other means in the same process: closing
// it would drop the lock (a rule of POSIX locks).
import { closeSync, openSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { PluginError } from './errors.js';
import { redactAll } from './secrets.js';

const SQLITE_BUSY = 5;

// `isValid(value, key)` says whether what was read, or is to be written, is what belongs there.
// `lockClock` is the clock of its locks: see takeLock.
export function openStore(dir, isValid, lockClock) {
  const path = (key) => join(dir, `${key}.json`);

  async function read(key) {
    let text;
    try {
      text = await readFile(path(key), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'missing' };
      return { status: 'unreadable', reason: `The file could not be read (${error.code}).` };
    }
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      return { status: 'unreadable', reason: 'The file is not complete JSON.' };
    }
    if (!isValid(value, key)) {
      return { status: 'unreadable', reason: 'The file does not hold what belongs there.' };
    }
    return { status: 'ok', value };
  }

  // Returns what was written: without tokens, as the next reader gets it.
  async function write(key, value) {
    const written = redactAll(parseOrUndefined(JSON.stringify(value)));
    if (!isValid(written, key)) {
      throw new PluginError('bad-record', {
        what: `What was to be written to ${path(key)} is not a valid record.`,
        state: 'The file is as it was before.',
        next: 'This is a fault in the plugin: report it.',
      });
    }
    const temporary = `${path(key)}.${randomBytes(6).toString('hex')}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try {
      // bin/connect.sh reads this form: one key on each line, the outer ones behind two spaces.
      await file.writeFile(`${JSON.stringify(written, null, 2)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path(key));
    const folder = await open(dir, 'r');
    await folder.sync().finally(() => folder.close());
    return written;
  }

  // Runs `work` while nobody else, in this process or another, holds the same key.
  async function hold(key, waitMs, work) {
    let lock;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      lock = await takeLock(join(dir, `${key}.lock`), waitMs, lockClock);
      if (lock) await removeLeftovers(key);
    } catch (error) {
      lock?.close();
      throw unavailable(error);
    }
    if (!lock) {
      throw new PluginError('record-busy', {
        what: `${path(key)} is in use by another part of the plugin.`,
        state: 'Nothing was changed.',
        next: 'Try again in a moment.',
        key,
      });
    }
    try {
      return await work({
        read: () => read(key),
        write: (value) =>
          write(key, value).catch((error) => {
            throw error instanceof PluginError ? error : unavailable(error);
          }),
        remove: () =>
          rm(path(key), { force: true }).catch((error) => {
            throw unavailable(error);
          }),
      });
    } finally {
      lock.close();
    }
  }

  // Files of a write that a crash cut off. Only under the lock, when no write can be going on.
  async function removeLeftovers(key) {
    for (const name of await readdir(dir)) {
      if (name.startsWith(`${key}.json.`) && name.endsWith('.tmp')) await rm(join(dir, name), { force: true });
    }
  }

  const unavailable = (error) =>
    new PluginError(
      'records-failed',
      {
        what: `The folder ${dir} could not be used (${error.code ?? error.message}).`,
        state: 'The last complete record is still there.',
        next: 'Check that the folder belongs to you and that the disk is not full.',
      },
      { cause: error },
    );

  async function keys() {
    const names = await readdir(dir).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw unavailable(error);
    });
    return names.filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -'.json'.length));
  }

  return { read, hold, keys };
}

function parseOrUndefined(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// The lock, to be closed; or null when somebody else had it for `waitMs`, by the clock `now` (in ms),
// with `wait` between two tries. A test gives a clock of its own.
export async function takeLock(file, waitMs, { now = Date.now, wait = sleep } = {}) {
  try {
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const until = now() + waitMs;
  for (;;) {
    const lock = new DatabaseSync(file, { timeout: 0 });
    try {
      lock.exec('BEGIN EXCLUSIVE');
      return lock;
    } catch (error) {
      lock.close();
      if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
    }
    if (now() >= until) return null;
    await wait(5 + Math.random() * 20);
  }
}
