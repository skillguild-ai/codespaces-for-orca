import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { test } from 'node:test';
import { atEnd, elsewhere, failsWith, makeWorld } from './helpers/world.js';

test('closeDesktops finishes while an SSH helper holds stderr open', async (t) => {
  const recordsDir = await mkdtemp(join(tmpdir(), 'f-'));
  atEnd(t, () => rm(recordsDir, { recursive: true, force: true }));
  const codespace = elsewhere(7);
  const { id, name } = codespace;
  const world = await makeWorld(t, { codespaces: [codespace], allows: [], recordsDir });
  await world.records.change(id, () => ({ id, name, power: 'on' }));
  await world.core().connection.add({ id, name, host: 'cs-one' });

  const ssh = join(world.root, 'ssh with held stderr');
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: () => false,
  });
  const { spawn } = childProcess;
  const standIn = t.mock.method(childProcess, 'spawn', (file, ...args) => file === ssh ? child : spawn(file, ...args));
  syncBuiltinESMExports();
  atEnd(t, () => {
    standIn.mock.restore();
    syncBuiltinESMExports();
  });

  const pauseMs = 250;
  const killAfterMs = 1_000;
  const nextLook = Promise.withResolvers();
  const sshCleanedUp = Promise.withResolvers();
  const forwardClock = {
    now: () => 0,
    setTimeout(work, ms) {
      if (ms === pauseMs) nextLook.resolve(work);
      return { ms, unref() {} };
    },
    clearTimeout(timer) {
      if (timer?.ms === killAfterMs) sshCleanedUp.resolve();
    },
  };
  const core = world.core({ ssh, forwardClock, forwardTimes: { pauseMs, killAfterMs } });
  let openingFinished = false;
  const opening = failsWith(core.openDesktop(name, { readyMs: 30_000 }), 'desktop-not-reached').then(() => {
    openingFinished = true;
  });
  const lookAgain = await Promise.race([nextLook.promise, opening.then(() => assert.fail('the desktop check ended before its next look'))]);

  child.exitCode = 255;
  child.emit('exit', child.exitCode, child.signalCode);
  lookAgain();
  let closing;
  try {
    await nextTurn();
    assert.equal(openingFinished, false, 'the open call is still pending while stderr is held');
    let closed = false;
    closing = core.closeDesktops().then(() => { closed = true; });
    // The kill timer is cleared when SSH shutdown and socket cleanup are done.
    await Promise.race([sshCleanedUp.promise, closing]);
    await nextTurn();
    assert.equal(closed, true, 'closeDesktops returns before the SSH helper releases stderr');
  } finally {
    if (!child.stderr.closed) {
      const closed = once(child.stderr, 'close');
      child.stderr.resume();
      child.stderr.end();
      await closed;
    }
    child.emit('close', child.exitCode, child.signalCode);
    await Promise.all([opening, closing]);
  }
});
