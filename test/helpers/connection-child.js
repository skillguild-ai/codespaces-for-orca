// A second process for the tests of the connection, so that several work at once.
// node connection-child.js <job> <options as JSON>. It says "ready", waits for a line, works,
// and says "done".
import { once } from 'node:events';
import fs from 'node:fs';
import { createCore } from '../../core/index.js';

// The third argument is the pid of the process that started this one, which the watch must outlive no moment:
// taken as it was given, not when the watch begins, so that a parent that is gone by then is never taken for it.
const [job, json, parentArgument] = process.argv.slice(2);
const startedBy = parentArgument ? Number(parentArgument) : process.ppid;
const options = JSON.parse(json);
const say = (what) => process.stdout.write(`${JSON.stringify(what)}\n`);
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

const jobs = {
  // One call of core.connection.
  async call({ core, name, args }) {
    try {
      const answer = await createCore(core).connection[name](...args);
      const pub = `${core.recordsDir}/ssh-key.pub`;
      return { answer: answer ?? null, publicKey: fs.existsSync(pub) ? fs.readFileSync(pub, 'utf8') : null };
    } catch (error) {
      return { error: { code: error.code ?? null, message: error.message } };
    }
  },

  // Reads the file without a pause until `stop` is there. Every reading must end with what the
  // person wrote, and hold as many beginnings of blocks as ends.
  async watch({ file, ending, stop }) {
    const end = fs.readFileSync(ending);
    const seen = { readings: 0, blocks: [], wrong: [] };
    say({ watching: true });
    // With no deadline: the test ends this process with it. When the test process is gone, also when it was
    // killed alone, nobody makes the stop file: this process then ends by itself.
    for (let paused = false; !fs.existsSync(stop); ) {
      if (process.ppid !== startedBy) process.exit(0);
      if (!paused) paused = pauseOnce();
      // A test asks whether it still watches (<stop>.ping). Only while it watches: one that has stopped never says yes.
      // It looks at its parent again after it saw the ping, so that no pong comes after the parent is gone.
      if (fs.existsSync(`${stop}.ping`) && !fs.existsSync(stop)) {
        if (process.ppid !== startedBy) process.exit(0);
        fs.writeFileSync(`${stop}.pong`, '');
      }
      for (let i = 0; i < 20; i += 1) {
        let bytes;
        try {
          bytes = fs.readFileSync(file);
        } catch (error) {
          seen.wrong.push(error.code);
          continue;
        }
        seen.readings += 1;
        const top = bytes.subarray(0, Math.max(0, bytes.length - end.length)).toString('latin1');
        const count = (mark) => top.split('\n').filter((line) => line.startsWith(mark)).length;
        const blocks = count('# >>> codespaces-for-orca');
        const whole = bytes.subarray(-end.length).equals(end) && blocks === count('# <<< codespaces-for-orca');
        if (!whole) seen.wrong.push(`${bytes.length} bytes, ${blocks} beginnings`);
        else if (!seen.blocks.includes(blocks)) seen.blocks.push(blocks);
      }
    }
    seen.wrong = seen.wrong.slice(0, 5);
    return seen;
  },
};

say({ ready: true });
await once(process.stdin, 'data');
say({ done: await jobs[job](options) });
process.exit(0);
