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
