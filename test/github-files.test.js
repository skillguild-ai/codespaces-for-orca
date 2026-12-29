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

test('read by another process while the clock is let run: each time read is one the clock had', async (t) => {
  const small = await standingAt(t, FIVE_HOURS);
  const { folder, files } = small;
  assert.equal(files.now().getTime(), FIVE_HOURS, 'the clock stands at five hours');

  const reads = readInEachWrite(t, small, () => files.letClockRun());
  const after = files.now().getTime();

  assert.ok(reads.some((read) => read.where === 'in a write'), `the time was read in the middle of a write: ${shown(reads)}`);
  for (const read of reads) {
    if (read.error) assert.fail(`reading the time ${read.where} of "${read.file}" threw: ${read.error}`);
    assert.ok(read.ms >= FIVE_HOURS, `the time read ${read.where} of "${read.file}" (${read.ms}) is no earlier than where the clock stood (${FIVE_HOURS})`);
    // The clock ran for a few ms at most: a minute above leaves room for any machine, and a time far from it is wrong.
    assert.ok(read.ms <= FIVE_HOURS + 60_000, `the time read ${read.where} of "${read.file}" (${read.ms}) is within a minute of where the clock stood (${FIVE_HOURS})`);
    assert.ok(read.ms <= after, `the time read ${read.where} of "${read.file}" (${read.ms}) is no later than the time right after (${after})`);
  }
  const since = path.join(folder, 'clock runs since');
  assert.ok(fs.existsSync(since), 'the clock runs: "clock runs since" is there');
  const text = fs.readFileSync(since, 'utf8');
  assert.ok(text.trim() !== '' && Number.isFinite(Number(text)) && Number(text) > 0, `"clock runs since" holds a time (${JSON.stringify(text)})`);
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
