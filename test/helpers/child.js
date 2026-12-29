// A second process that uses the core, so that a test can run several at once, or kill one.
// node child.js <job> <options as JSON>. It says "ready", waits for a line, then works.
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCore } from '../../core/index.js';
import { openRecords } from '../../core/records.js';
import { writeLauncher } from '../../core/tool-launcher.js';
import { filesIn, sleepSync } from './github-files.js';

// The third argument is the pid of the process that started this one, which the watch must outlive no moment:
// taken as it was given, not when the watch begins, so that a parent that is gone by then is never taken for it.
const [job, json, parentArgument] = process.argv.slice(2);
const startedBy = parentArgument ? Number(parentArgument) : process.ppid;
const options = JSON.parse(json);
const say = (what) => process.stdout.write(`${JSON.stringify(what)}\n`);
// With CLOCK_SPEED the time of the computer goes faster for this process: for a wait of minutes.
if (process.env.CLOCK_SPEED) {
  const real = Date.now;
  const began = real();
  Date.now = () => began + (real() - began) * Number(process.env.CLOCK_SPEED);
}
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
// With LOCK_REFUSED, the path of a lock file: says {"lockRefused":true} once this process asked for that lock while
// somebody else had it, as lockRefused of world.js sees it in the test process.
if (process.env.LOCK_REFUSED) {
  const wanted = () => fs.realpathSync(process.env.LOCK_REFUSED); // there once it was refused
  const exec = DatabaseSync.prototype.exec;
  let told = false;
  DatabaseSync.prototype.exec = function refusedOrNot(...args) {
    try {
      return exec.apply(this, args);
    } catch (error) {
      let where = null;
      try {
        where = this.location();
      } catch {} // closed already: the error is told as it is
      if (!told && where !== null && where === wanted()) {
        told = true;
        say({ lockRefused: true });
      }
      throw error;
    }
  };
}
/**
 * A hook for a test of the watch: with FIXTURE_WATCH_PAUSE, the path of a FIFO, the watch stops once, in its first
 * round, just after it looked at its parent: it says {"paused":true}, then reads one byte from that FIFO and goes
 * on. So a test can let the parent die, and ask, while the watch has looked already. Its read end is open before it
 * says so: for a moment it writes to the FIFO itself, so that the open never waits for a writer. Then the read ends
 * at a byte, or at the end of the input once no process holds the FIFO for writing, also when the test that sets it,
 * which holds the only writer, was gone before.
 * Gives true, so that it is done once. With no FIFO named, it does nothing.
 */
function pauseOnce() {
  const fifo = process.env.FIXTURE_WATCH_PAUSE;
  if (!fifo) return true;
  const own = fs.openSync(fifo, 'r+');
  const fd = fs.openSync(fifo, 'r');
  fs.closeSync(own);
  fs.writeSync(1, `${JSON.stringify({ paused: true })}\n`);
  try {
    fs.readSync(fd, Buffer.alloc(1), 0, 1, null);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

function coreOf({ recordsDir, gh, sshConfig, orca, ssh, github }) {
  const files = filesIn(github);
  return createCore({
    recordsDir,
    gh,
    sshConfig,
    orca,
    ssh,
    now: files.now,
    wait: async (ms) => {
      files.advance(ms);
      await nextTurn();
    },
  });
}

async function tryToCreate(core, planId, yes) {
  try {
    return { result: await core.create({ planId, yes }) };
  } catch (error) {
    return { error: { code: error.code, message: error.message } };
  }
}

/** Waits for the word of the test. */
async function word() {
  await once(process.stdin, 'data');
}

const jobs = {
  create: ({ planId, yes, ...options }) => tryToCreate(coreOf(options), planId, yes),

  // One call of the core. The method can be one of a part, such as "settings.change".
  async call({ method, args, ...options }) {
    try {
      return { result: await method.split('.').reduce((part, name) => part[name], coreOf(options))(...args) };
    } catch (error) {
      return { error: { code: error.code ?? null, message: error.message } };
    }
  },

  // One plan after the other, each at a word of the test, so that several start at once.
  async createEach({ planIds, yes, ...options }) {
    const core = coreOf(options);
    for (const planId of planIds) {
      say({ [`answer to ${planId}`]: await tryToCreate(core, planId, yes) });
      await word();
    }
    return true;
  },

  // All that the core can do, one after the other.
  async everything({ wish, yes, ...options }) {
    const core = coreOf(options);
    const plan = await core.plan(wish);
    const { codespace } = await core.create({ planId: plan.id, yes });
    await core.list();
    await core.look(codespace.name);
    return codespace.name;
  },

  showCopy: ({ wish, ...options }) => coreOf(options).showCopy(wish),

  // Changes settings one after the other, of one Codespace or the defaults, and tells which of its
  // own changes were gone when it looked again.
  async changeSettings({ name, changes, ...options }) {
    const { settings } = coreOf(options);
    const lost = [];
    for (const change of changes) {
      await (name ? settings.change(name, change) : settings.changeDefaults(change));
      const now = (await (name ? settings.of(name) : settings.defaults())).settings;
      for (const [key, value] of Object.entries(change)) if (now[key] !== value) lost.push({ change, found: now[key] });
    }
    return lost;
  },

  // Reads one record without a pause, and tells each new word that its `power` had.
  async watch({ file, github }) {
    const files = filesIn(github);
    const powers = [];
    say({ watching: true });
    // With no deadline: the test ends this process with it. When the test process is gone, also when it was
    // killed alone, nobody marks "watched-enough": this process then ends by itself.
    for (let over = false, paused = false; !over; ) {
      if (process.ppid !== startedBy) process.exit(0);
      if (!paused) paused = pauseOnce();
      over = files.marked('watched-enough'); // looked at first, so that the last word is read after it
      // A test asks whether it still watches. Only while it watches: one that has stopped never says yes.
      // It looks at its parent again after it saw the ping, so that no pong comes after the parent is gone.
      if (!over && files.marked('ping-watch')) {
        if (process.ppid !== startedBy) process.exit(0);
        files.mark('pong-watch');
      }
      for (let i = 0; i < 50; i += 1) {
        let power;
        try {
          ({ power } = JSON.parse(fs.readFileSync(file, 'utf8')));
        } catch {
          continue; // not there yet
        }
        if (power !== powers.at(-1)) powers.push(power);
      }
    }
    return powers;
  },

  async count({ recordsDir, id, times }) {
    const records = openRecords(recordsDir);
    for (let i = 0; i < times; i += 1) {
      await records.change(id, async (current) => {
        await nextTurn();
        return { ...current, count: current.count + 1 };
      });
    }
    return { counted: times };
  },

  // One pass of the news. What the person is shown it says as { shown }.
  tellNews: (options) =>
    coreOf(options).tellNews({
      async tell(title, text) {
        say({ shown: { title, text } });
      },
    }),

  // Opens the way to a desktop and stays, as the worker of the plugin does, until this process is killed.
  async openDesktop({ recordsDir, gh, sshConfig, orca, ssh, name }) {
    const core = createCore({ recordsDir, gh, sshConfig, orca, ssh }); // in the real time
    say({ opened: await core.openDesktop(name) });
    await once(process.stdin, 'data');
  },

  // Counts up in the state of the small GitHub, under its own lock, so many times.
  countOnGitHub({ github, times }) {
    const files = filesIn(github);
    for (let i = 0; i < times; i += 1) files.update((state) => { state.count += 1; });
    return { counted: times };
  },

  // Takes the lock of the small GitHub and keeps it until this process is killed, or its parent is gone. It stands
  // still in there, so it says so on its own, at once.
  holdOnGitHub({ github }) {
    filesIn(github).update((state) => {
      state.count = 'never written';
      fs.writeSync(1, `${JSON.stringify({ holding: true })}\n`);
      while (process.ppid === startedBy) sleepSync(20);
    });
  },

  // Takes the lock and keeps it until this process is killed, or told to let go.
  async hold({ recordsDir, id }) {
    await openRecords(recordsDir).change(id, async (current) => {
      say({ holding: true });
      await once(process.stdin, 'data');
      return { ...current, heldBy: 'child' };
    });
    return { letGo: true };
  },

  // Writes one launcher after the other, together with the other writers: in each round it waits until all of them
  // came to it, in the folder `meeting`, so that they write at once. Tells for each what the call gave, what stood
  // in the file right after it, and how many writers had ended that round already when this one came to it.
  async writeLaunchers({ calls, meeting, writers, writer }) {
    const answers = [];
    const count = (what, i) => fs.readdirSync(meeting).filter((name) => name.startsWith(`${i} ${what} `)).length;
    for (const [i, call] of calls.entries()) {
      const endedBefore = count('ended', i);
      fs.writeFileSync(path.join(meeting, `${i} came ${writer}`), '');
      // With no deadline: a writer that ended early fails the test, which ends this process; so does a test that is gone.
      while (count('came', i) < writers) if (process.ppid !== startedBy) process.exit(0);
      try {
        const file = await writeLauncher(call);
        answers.push({ endedBefore, file, text: fs.readFileSync(file, 'utf8') });
      } catch (error) {
        answers.push({ endedBefore, error: error.message });
      }
      fs.writeFileSync(path.join(meeting, `${i} ended ${writer}`), '');
    }
    return answers;
  },

  // Writes a big record again and again, until this process is killed.
  async write({ recordsDir, id }) {
    const records = openRecords(recordsDir);
    for (;;) {
      const written = await records.change(id, (current) => {
        const count = current.count + 1;
        return { ...current, count, big: `${count} `.repeat(200_000), end: count };
      });
      if (!written) return { wrote: 'nothing' };
      say({ count: written.count });
      await nextTurn();
    }
  },
};

say({ ready: true });
await word();
say({ done: await jobs[job](options) });
process.exit(0);
