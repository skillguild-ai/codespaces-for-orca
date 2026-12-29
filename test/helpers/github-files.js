// The small GitHub behind the stand-in for `gh`: a few files in the temporary folder of one
// test. The test, its child processes and every run of the stand-in share them.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SQLITE_BUSY = 5;

const sleeper = new Int32Array(new SharedArrayBuffer(4));
export const sleepSync = (ms) => Atomics.wait(sleeper, 0, 0, ms);
// The time of the computer, also in a process where helpers/server-clock.js puts another one in its place.
const realNow = Date.now.bind(Date);

export function filesIn(folder) {
  const at = (name) => path.join(folder, name);
  const stateFile = at('github.json');
  const clockFile = at('clock');
  const callsFile = at('calls.jsonl');

  // An exclusive SQLite transaction, as the locks of the core: the operating system lets it go when its holder ends,
  // however it ends, so a holder that died never holds anybody up. While a living one holds it, this waits.
  function locked(work) {
    const lock = new DatabaseSync(at('lock.db'), { timeout: 0 });
    try {
      for (;;) {
        try {
          lock.exec('BEGIN EXCLUSIVE');
          break;
        } catch (error) {
          if ((error.errcode & 0xff) !== SQLITE_BUSY) throw error;
          sleepSync(2);
        }
      }
      return work();
    } finally {
      lock.close();
    }
  }

  const load = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const readClock = () => Number(fs.readFileSync(clockFile, 'utf8'));
  // Written beside and renamed, so that a reader without the lock never sees half a number.
  const writeWhole = (file, text) => {
    fs.writeFileSync(`${file}.${process.pid}`, text);
    fs.renameSync(`${file}.${process.pid}`, file);
  };
  const writeClock = (ms) => writeWhole(clockFile, String(ms));
  // "clock runs since" holds the real time at which the clock began to run, or, while a stop is under way,
  // "stopped at" and the time where it stops. No file: the clock stands.
  const readMarker = () => {
    let text;
    try {
      text = fs.readFileSync(at('clock runs since'), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    return text.startsWith('stopped at ') ? { stoppedAt: Number(text.slice('stopped at '.length)) } : { since: Number(text) };
  };

  return {
    state: () => locked(load),
    /** Changes the state under the lock; gives what `change` returns. */
    update: (change) =>
      locked(() => {
        const state = load();
        const result = change(state);
        fs.writeFileSync(stateFile, JSON.stringify(state));
        return result;
      }),
    create(state, ms) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(stateFile, JSON.stringify(state));
      fs.writeFileSync(callsFile, '');
      writeClock(ms);
    },
    /**
     * The clock stands, and only the test moves it. After `letClockRun` it also goes on by itself.
     * Read without the lock, so another process may stop the clock in the middle. A stop says the time where the
     * clock stops in "clock runs since" first, in one step, and only then writes it to "clock" and removes the file.
     * A read of the running clock counts only when "clock runs since" still says the same after the time was taken.
     */
    now() {
      for (;;) {
        const marker = readMarker();
        if (marker?.stoppedAt !== undefined) return new Date(marker.stoppedAt);
        const ms = readClock();
        const real = realNow();
        if (JSON.stringify(readMarker()) === JSON.stringify(marker)) return new Date(ms + (marker ? real - marker.since : 0));
      }
    },
    letClockRun: () => writeWhole(at('clock runs since'), String(realNow())),
    /** The clock stands again where it is, and only the test (or a jump of the server's clock) moves it. */
    stopClock: () =>
      locked(() => {
        const marker = readMarker();
        if (!marker) return;
        const stoppedAt = marker.stoppedAt ?? readClock() + realNow() - marker.since;
        writeWhole(at('clock runs since'), `stopped at ${stoppedAt}`);
        writeClock(stoppedAt);
        fs.rmSync(at('clock runs since'));
      }),
    advance: (ms) => locked(() => writeClock(readClock() + ms)),
    /** For the order of the steps: what stood in the record and the SSH configuration just now. */
    witness() {
      const { watch } = locked(load);
      if (!watch) return {};
      const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
      const text = read(watch.record);
      const power = /"power": "(\w+)"/.exec(text)?.[1] ?? null;
      const order = orderIn(text);
      return { seen: { power, block: read(watch.sshConfig).includes(watch.block), ...(order && { order }) } };
    },
    /** One line in one write: runs at the same time do not mix. */
    log: (line) => fs.appendFileSync(callsFile, `${JSON.stringify(line)}\n`),
    lines: () =>
      fs
        .readFileSync(callsFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    mark: (name) => fs.writeFileSync(at(name), ''),
    /** Notes this process as the owner of the small GitHub: a stand-in that stands still leaves once it is gone. */
    own: () => fs.writeFileSync(at('owner'), String(process.pid)),
    /** Whether the process that made the small GitHub is gone, such as a test process that was killed alone. */
    ownerGone() {
      const owner = Number(fs.existsSync(at('owner')) ? fs.readFileSync(at('owner'), 'utf8') : 0);
      if (!owner) return false;
      try {
        process.kill(owner, 0);
        return false;
      } catch (error) {
        return error.code === 'ESRCH';
      }
    },
    unmark: (name) => fs.rmSync(at(name), { force: true }),
    marked: (name) => fs.existsSync(at(name)),
    /**
     * For a stand-in that stands at a hold: puts `what` into the notes folder of the run (test/run.js,
     * helpers/waiting.js) as a note of this process, held-<pid>.json, so that a stop of the run names the hold,
     * whoever waits for it. run.js tells it only while this process lives: one that is killed while it stands
     * is told no more. Gives `leave`, which takes the note away again, except after a stop (the mark
     * `stopped`): then the stop let the stand-in go, and its note becomes kept-<pid>.json, which is told
     * though the process is gone. The test ends what is left (world.js).
     */
    noteHeld(what) {
      const notes = process.env.CODESPACES_FOR_ORCA_NOTES;
      if (!notes) return () => {}; // not under test/run.js: the test process tells its own notes
      const file = path.join(notes, `held-${process.pid}.json`);
      try {
        fs.appendFileSync(at('held notes'), `${file}\n`);
        fs.writeFileSync(`${file}.new`, JSON.stringify([what]));
        fs.renameSync(`${file}.new`, file);
      } catch {
        return () => {}; // the folder is gone: the run has ended
      }
      return () => {
        try {
          if (fs.existsSync(at('stopped'))) fs.renameSync(file, path.join(notes, `kept-${process.pid}.json`));
          else fs.rmSync(file, { force: true });
        } catch {} // the folder is gone: the run has ended
      };
    },
    /** The notes that stand-ins left, such as one that was killed while it stood: gone at the end of the test. */
    forgetHeld() {
      const listed = fs.existsSync(at('held notes')) ? fs.readFileSync(at('held notes'), 'utf8').split('\n').filter(Boolean) : [];
      for (const file of listed) fs.rmSync(file, { force: true });
    },
  };
}

function orderIn(text) {
  try {
    return JSON.parse(text).order;
  } catch {
    return undefined; // no record, or a damaged one
  }
}

/**
 * Brings the Codespaces to where they are at this time. `_course` holds what is still to come after an
 * order: [{ at, state }]. "gone" is no state of GitHub's: from then on it is not there.
 */
export function passTime(state, ms) {
  for (const codespace of state.codespaces) {
    while (codespace._course?.length > 0 && codespace._course[0].at <= ms) {
      const { at, state: next, usedAgain } = codespace._course.shift();
      if (next === 'Shutdown') stopNow(codespace, at);
      else if (next === 'gone') codespace._looksLeft = 0;
      else codespace.state = next;
      if (next === 'Available') codespace.retention_expires_at = null;
      if (usedAgain) codespace.last_used_at = gitHubTime(at);
    }
  }
}

/** GitHub writes its times with an offset, not in UTC. */
export function gitHubTime(ms) {
  return `${new Date(ms - 5 * 3_600_000).toISOString().slice(0, 19)}-05:00`;
}

export function stopNow(codespace, ms) {
  codespace.state = 'Shutdown';
  codespace.updated_at = gitHubTime(ms);
  codespace.retention_expires_at = gitHubTime(
    ms + (codespace.retention_period_minutes ?? 0) * 60_000,
  );
}

/** All fields of a real Codespace, names changed. */
export function codespaceJson({ id, name, displayName, owner, repository, machine, ms, ...rest }) {
  const [repositoryOwner, repositoryName] = repository.split('/');
  return {
    id,
    name,
    display_name: displayName,
    environment_id: '00000000-0000-0000-0000-000000000000',
    owner,
    billable_owner: owner,
    repository: {
      id: 2002,
      name: repositoryName,
      full_name: repository,
      private: true,
      default_branch: null,
      owner: { login: repositoryOwner, id: 1001, type: 'User' },
    },
    machine,
    prebuild: false,
    created_at: gitHubTime(ms),
    updated_at: gitHubTime(ms),
    last_used_at: gitHubTime(ms),
    state: 'Available',
    url: `https://api.github.com/user/codespaces/${name}`,
    git_status: {
      ahead: 0,
      behind: 0,
      has_unpushed_changes: false,
      has_uncommitted_changes: false,
      ref: 'main',
    },
    location: 'EastUs',
    idle_timeout_minutes: 30,
    retention_period_minutes: 43_200,
    retention_expires_at: null,
    devcontainer_path: '.devcontainer/devcontainer.json',
    pending_operation: false,
    template: null,
    web_url: `https://${name}.github.dev`,
    ...rest,
  };
}
