// lockRefused (helpers/world.js) intercepts DatabaseSync.prototype.exec for the whole process.
// Concurrent tests call it with overlapping lifetimes and finish in any order, so one test ending
// must neither drop another's watch nor leave a wrapper behind on DatabaseSync.prototype.exec.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atEnd, lockRefused, temporaryFolder } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 60_000 }, work);
const ORIGINAL_EXEC = DatabaseSync.prototype.exec;

function makeLockFile(folder, name) {
  const file = path.join(folder, name);
  fs.writeFileSync(file, '');
  return file;
}

function holdLock(t, file) {
  const lock = new DatabaseSync(file, { timeout: 0 });
  atEnd(t, () => {
    if (lock.isOpen) lock.close();
  });
  lock.exec('BEGIN EXCLUSIVE');
  return lock;
}

function tryLock(file) {
  const lock = new DatabaseSync(file, { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } finally {
    lock.close();
  }
}

describe('lockRefused', () => {
  test('two concurrent tests overlap and the first ends first: the second still sees its lock refused', async (t) => {
    const folder = await temporaryFolder(t);
    const firstFile = makeLockFile(folder, 'first.lock');
    const secondFile = makeLockFile(folder, 'second.lock');

    const firstInstalled = Promise.withResolvers();
    const secondInstalled = Promise.withResolvers();

    await t.test('overlapping callers', { concurrency: 2 }, async (suite) => {
      const one = suite.test('first', async (t1) => {
        const refused = lockRefused(t1, firstFile);
        firstInstalled.resolve();
        await secondInstalled.promise;
        assert.equal(refused(), false);
      });

      const two = suite.test('second', async (t2) => {
        await firstInstalled.promise;
        const refused = lockRefused(t2, secondFile);
        secondInstalled.resolve();
        await one;

        const holder = holdLock(t2, secondFile);
        assert.equal(refused(), false);
        assert.throws(() => tryLock(secondFile));
        assert.equal(refused(), true, 'the second test still sees its lock refused after the first ended');
        holder.close();
      });

      await Promise.all([one, two]);
    });

    assert.equal(DatabaseSync.prototype.exec, ORIGINAL_EXEC, 'DatabaseSync.prototype.exec is restored after all callers end');
  });

  test('two concurrent tests overlap and finish out of order: DatabaseSync.prototype.exec is restored cleanly', async (t) => {
    const folder = await temporaryFolder(t);
    const firstFile = makeLockFile(folder, 'first.lock');
    const secondFile = makeLockFile(folder, 'second.lock');

    const firstInstalled = Promise.withResolvers();
    const secondInstalled = Promise.withResolvers();

    await t.test('out-of-order finish', { concurrency: 2 }, async (suite) => {
      const one = suite.test('first', async (t1) => {
        lockRefused(t1, firstFile);
        firstInstalled.resolve();
        await secondInstalled.promise;
      });

      const two = suite.test('second', async (t2) => {
        await firstInstalled.promise;
        lockRefused(t2, secondFile);
        secondInstalled.resolve();
        await one;
      });

      await Promise.all([one, two]);
    });

    assert.equal(DatabaseSync.prototype.exec, ORIGINAL_EXEC, 'no wrapper is left on DatabaseSync.prototype.exec');

    await t.test('a later caller still works and restores exec', async (later) => {
      const refused = lockRefused(later, firstFile);
      const holder = holdLock(later, firstFile);
      assert.throws(() => tryLock(firstFile));
      assert.equal(refused(), true);
      holder.close();
    });

    assert.equal(DatabaseSync.prototype.exec, ORIGINAL_EXEC, 'DatabaseSync.prototype.exec is restored again after the later caller ends');
  });

  test('concurrent callers watch different files and the same file: each sees only its own file', async (t) => {
    const folder = await temporaryFolder(t);
    const sharedFile = makeLockFile(folder, 'shared.lock');
    const otherFile = makeLockFile(folder, 'other.lock');

    const bothInstalled = Promise.withResolvers();
    const firstInstalled = Promise.withResolvers();
    const checkedWhileBothActive = Promise.withResolvers();

    await t.test('shared and separate files', { concurrency: 2 }, async (suite) => {
      const one = suite.test('first', async (t1) => {
        const sawShared = lockRefused(t1, sharedFile);
        const sawOther = lockRefused(t1, otherFile);
        firstInstalled.resolve();
        await bothInstalled.promise;

        const holder = holdLock(t1, otherFile);
        assert.throws(() => tryLock(otherFile));
        assert.equal(sawOther(), true);
        assert.equal(sawShared(), false);
        holder.close();

        checkedWhileBothActive.resolve();
      });

      const two = suite.test('second', async (t2) => {
        await firstInstalled.promise;
        const sawShared = lockRefused(t2, sharedFile);
        bothInstalled.resolve();
        await checkedWhileBothActive.promise;
        assert.equal(sawShared(), false, 'refusal on another file does not trigger this watcher');
        await one;

        const holder = holdLock(t2, sharedFile);
        assert.throws(() => tryLock(sharedFile));
        assert.equal(sawShared(), true, 'still sees refusal on the shared file after the other watcher ended');
        holder.close();
      });

      await Promise.all([one, two]);
    });

    assert.equal(DatabaseSync.prototype.exec, ORIGINAL_EXEC, 'DatabaseSync.prototype.exec is restored after all callers end');
  });
});
