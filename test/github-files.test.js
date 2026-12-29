// The small GitHub of the tests (helpers/github-files.js): its state is changed under a lock of its own, which the
// test, its child processes and every run of the stand-in for `gh` share. The lock lives as long as the process
// that holds it, so it has no deadline: an exclusive SQLite transaction on `lock.db` in its folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { filesIn } from './helpers/github-files.js';
import { startChild, temporaryFolder } from './helpers/world.js';

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function smallGitHub(t) {
  const folder = path.join(await temporaryFolder(t), 'small github');
  const files = filesIn(folder);
  files.create({ count: 0 }, 0);
  return { folder, files, lock: path.join(folder, 'lock.db') };
}

/** Tries the lock once, with no wait, from outside `filesIn`. Gives whether it was free. */
function isFree(file) {
  const lock = new DatabaseSync(file, { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return true;
  } catch (error) {
    if (!/locked|busy/i.test(error.message)) throw error;
    return false;
  } finally {
    lock.close();
  }
}

// The ways in which a process can touch a file of the small GitHub without the lock.
const TOUCHES = ['readFileSync', 'existsSync', 'statSync', 'lstatSync', 'accessSync', 'openSync'];

/**
 * Runs `work` so that the clock is stopped once in its middle: right after `work` first touches the file `name`
 * of the small GitHub, by whichever of TOUCHES, as another process could do at that moment. Gives how often
 * the stop came.
 */
function stopRightAfterTouch(t, { folder, files }, name, work) {
  const target = path.join(folder, name);
  const real = Object.fromEntries(TOUCHES.map((touch) => [touch, fs[touch]]));
  const restore = () => Object.assign(fs, real);
  t.after(restore);
  let stops = 0;
  for (const touch of TOUCHES) {
    fs[touch] = function (file, ...rest) {
      const result = real[touch].call(this, file, ...rest);
      if (stops === 0 && String(file) === target) {
        stops += 1; // first, as the stop touches the same files
        files.stopClock();
      }
      return result;
    };
  }
  try {
    work();
  } finally {
    restore();
  }
  return stops;
}

for (const name of ['clock runs since', 'clock']) {
  test(`stopped by another process right after the time is read from "${name}": the time read is one the clock had`, async (t) => {
    const small = await smallGitHub(t);
    const { folder, files } = small;
    // The clock has run for an hour: written as the shared layout of the folder says, with no wait.
    const since = path.join(folder, 'clock runs since');
    fs.writeFileSync(since, String(Date.now() - 3_600_000));
    const before = files.now().getTime();

    let during;
    let error;
    const stops = stopRightAfterTouch(t, small, name, () => {
      try {
        during = files.now().getTime();
      } catch (thrown) {
        error = thrown;
      }
    });
    const after = files.now().getTime();

    assert.equal(stops, 1, `the stop came once, inside the reading of the time, right after it touched "${name}"`);
    assert.equal(fs.existsSync(since), false, 'the clock stands');
    if (error) assert.fail(`reading the time while the clock stopped threw: ${error.message}`);
    assert.ok(during >= before, `the time read (${during}) is no earlier than the time before the stop (${before})`);
    assert.ok(during <= after, `the time read (${during}) is no later than where the clock stands (${after})`);
  });
}

const FIVE_HOURS = 5 * 3_600_000;

/**
 * Runs `work` so that another process reads the time in the middle of each write to a file of the small GitHub:
 * when a write begins, the file is first left as the operating system leaves it at that moment, there and empty,
 * and the time is read; when a file is renamed into the folder, the time is read just before and just after.
 * Gives every time read, with where it was read.
 */
function readInEachWrite(t, { folder, files }, work) {
  const real = { writeFileSync: fs.writeFileSync, renameSync: fs.renameSync };
  const restore = () => Object.assign(fs, real);
  t.after(restore);
  const inFolder = (file) => typeof file !== 'object' && String(file).startsWith(`${folder}${path.sep}`);
  const reads = [];
  let reading = false; // the reads touch the same files: they are not read in again
  const read = (where, file) => {
    if (reading) return;
    reading = true;
    try {
      reads.push({ where, file: path.basename(String(file)), ms: files.now().getTime() });
    } catch (error) {
      reads.push({ where, file: path.basename(String(file)), error: error.message });
    } finally {
      reading = false;
    }
  };
  fs.writeFileSync = function (file, ...rest) {
    if (!reading && inFolder(file)) {
      real.writeFileSync.call(this, file, '');
      read('in a write', file);
    }
    return real.writeFileSync.call(this, file, ...rest);
  };
  fs.renameSync = function (from, to, ...rest) {
    const watched = !reading && inFolder(to);
    if (watched) read('before a rename', to);
    const result = real.renameSync.call(this, from, to, ...rest);
    if (watched) read('after a rename', to);
    return result;
  };
  try {
    work();
  } finally {
    restore();
  }
  return reads;
}

async function standingAt(t, ms) {
  const folder = path.join(await temporaryFolder(t), 'small github');
  const files = filesIn(folder);
  files.create({ count: 0 }, ms);
  return { folder, files };
}

const shown = (reads) => JSON.stringify(reads);

// The real time of the computer at the start of a test on a controlled time source: far from 0, so that a missing
// or empty number shows.
const REAL_START = 1_800_000_000_000;

/**
 * A small GitHub whose clock takes its real time from `time.ms`, which only the test moves. The helper takes the
 * real time from Date.now once, when it loads: so a fresh instance of it is loaded while Date.now gives `time.ms`.
 */
async function onControlledTime(t, instance, standing) {
  const time = { ms: REAL_START };
  const realDateNow = Date.now;
  let helper;
  Date.now = () => time.ms;
  try {
    helper = await import(`./helpers/github-files.js?controlled-time-${instance}`);
  } finally {
    Date.now = realDateNow;
  }
  const folder = path.join(await temporaryFolder(t), 'small github');
  const files = helper.filesIn(folder);
  files.create({ count: 0 }, standing);
  return { folder, files, time };
}

// The steps by which the small GitHub changes its files.
const STEPS = ['writeFileSync', 'renameSync', 'rmSync', 'unlinkSync'];

/**
 * Runs `work` so that another process reads the time at each step it takes on a file of the small GitHub: in the
 * middle of a write, with the file left there and empty as the operating system leaves it at that moment, and right
 * after every step. Gives every time read, with the step it came in or after.
 */
function readAtEachStep(t, { folder, files }, work) {
  const real = Object.fromEntries(STEPS.map((step) => [step, fs[step]]));
  const restore = () => Object.assign(fs, real);
  t.after(restore);
  const inFolder = (file) => typeof file !== 'object' && String(file).startsWith(`${folder}${path.sep}`);
  const reads = [];
  let reading = false; // the reads touch the same files: they are not read in again
  const read = (where, step) => {
    if (reading) return;
    reading = true;
    try {
      reads.push({ where, ...step, ms: files.now().getTime() });
    } catch (error) {
      reads.push({ where, ...step, error: error.message });
    } finally {
      reading = false;
    }
  };
  for (const name of STEPS) {
    fs[name] = function (file, ...rest) {
      const watched = !reading && (inFolder(file) || (name === 'renameSync' && inFolder(rest[0])));
      const step = {
        step: name === 'renameSync'
          ? `${name} of "${path.basename(String(file))}" to "${path.basename(String(rest[0]))}"`
          : `${name} of "${path.basename(String(file))}"`,
        // A file is taken away by its removal, or when the run marker is renamed away.
        removal: name === 'rmSync' || name === 'unlinkSync' || (name === 'renameSync' && path.basename(String(file)) === 'clock runs since'),
      };
      if (watched && name === 'writeFileSync') {
        real.writeFileSync.call(fs, file, '');
        read('in', step);
      }
      const result = real[name].call(this, file, ...rest);
      if (watched) read('after', step);
      return result;
    };
  }
  try {
    work();
  } finally {
    restore();
  }
  return reads;
}

test('stopped while another process reads: each time read is where the clock stops, never the run counted twice', async (t) => {
  const small = await onControlledTime(t, 'stop', FIVE_HOURS);
  const { folder, files, time } = small;
  const stopped = FIVE_HOURS + 5_000;
  files.letClockRun();
  time.ms += 5_000;
  assert.equal(files.now().getTime(), stopped, 'the clock has run for five seconds');

  // The time source stands still during the whole stop: the running clock and the stopped one show the same time.
  const reads = readAtEachStep(t, small, () => files.stopClock());

  for (const read of reads) {
    if (read.error) assert.fail(`reading the time ${read.where} ${read.step} threw: ${read.error}`);
  }
  assert.ok(
    reads.some((read) => read.where === 'after' && !read.removal && /^(writeFileSync|renameSync)/.test(read.step)),
    `the time was read inside the stop, after a write or a rename: ${shown(reads)}`,
  );
  assert.ok(reads.some((read) => read.where === 'after' && read.removal), `the time was read inside the stop, after a file was taken away: ${shown(reads)}`);
  for (const read of reads) {
    assert.equal(read.ms, stopped, `the time read ${read.where} ${read.step} is where the clock stops (${stopped}): ${shown(reads)}`);
  }

  time.ms += 10_000;
  assert.equal(files.now().getTime(), stopped, 'the clock stands where it stopped, while the real time goes on');
  assert.equal(fs.existsSync(path.join(folder, 'clock runs since')), false, 'the clock stands: "clock runs since" is gone');
  assert.equal(Number(fs.readFileSync(path.join(folder, 'clock'), 'utf8')), stopped, `"clock" holds where the clock stands (${stopped})`);
});

test('read by another process while the clock is let run: each time read is where the clock stood, and it runs on from there', async (t) => {
  const small = await onControlledTime(t, 'let-run', FIVE_HOURS);
  const { folder, files, time } = small;
  assert.equal(files.now().getTime(), FIVE_HOURS, 'the clock stands at five hours');

  // The time source stands still while the clock is let run: it has not run yet.
  const reads = readAtEachStep(t, small, () => files.letClockRun());

  assert.ok(reads.some((read) => read.where === 'in'), `the time was read in the middle of a write: ${shown(reads)}`);
  for (const read of reads) {
    if (read.error) assert.fail(`reading the time ${read.where} ${read.step} threw: ${read.error}`);
    assert.equal(read.ms, FIVE_HOURS, `the time read ${read.where} ${read.step} is where the clock stood (${FIVE_HOURS}): ${shown(reads)}`);
  }

  time.ms += 60_001;
  assert.equal(files.now().getTime(), FIVE_HOURS + 60_001, 'the clock runs on with the real time');
  const since = path.join(folder, 'clock runs since');
  assert.ok(fs.existsSync(since), 'the clock runs: "clock runs since" is there');
  const text = fs.readFileSync(since, 'utf8');
  assert.ok(text.trim() !== '', `"clock runs since" is not empty (${JSON.stringify(text)})`);
});

test('read by another process while the clock is moved forward: each time read is the old one or the new one', async (t) => {
  const small = await standingAt(t, FIVE_HOURS);
  const { files } = small;
  const moved = FIVE_HOURS + 60_000;

  const reads = readInEachWrite(t, small, () => files.advance(60_000));

  assert.ok(reads.some((read) => read.where === 'in a write'), `the time was read in the middle of a write: ${shown(reads)}`);
  for (const read of reads) {
    if (read.error) assert.fail(`reading the time ${read.where} of "${read.file}" threw: ${read.error}`);
    assert.ok(read.ms === FIVE_HOURS || read.ms === moved, `the time read ${read.where} of "${read.file}" (${read.ms}) is the old one (${FIVE_HOURS}) or the new one (${moved})`);
  }
  assert.equal(files.now().getTime(), moved, 'the clock stands a minute later');
});

test('at the same time: changes from three processes and from this one are all kept', async (t) => {
  const { folder, files } = await smallGitHub(t);
  const children = await Promise.all([1, 2, 3].map(() => startChild(t, 'countOnGitHub', { github: folder, times: 50 })));

  for (const child of children) child.go();
  const done = Promise.all(children.map((child) => child.done()));
  for (let i = 0; i < 50; i += 1) {
    files.update((state) => { state.count += 1; });
    await nextTurn();
  }
  assert.deepEqual(await done, children.map(() => ({ counted: 50 })));

  assert.equal(files.state().count, 200);
});

test('killed while it holds the lock: the next change works, and no deadline was needed for it', async (t) => {
  const { folder, files, lock } = await smallGitHub(t);
  assert.ok(isFree(lock), 'nobody holds it before');

  const child = await startChild(t, 'holdOnGitHub', { github: folder });
  child.go();
  await child.said('holding');
  assert.equal(isFree(lock), false, 'the child holds the lock on lock.db');
  await child.kill();

  // Right after the kill: the operating system let it go with its process.
  assert.ok(isFree(lock), 'the lock is free once its holder is gone');
  files.update((state) => { state.count += 1; });
  assert.equal(files.state().count, 1, 'the next change came, and what the killed one had begun was never written');
});
