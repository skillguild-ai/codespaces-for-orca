import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { assertNothingOf, atEnd, elsewhere, everythingIn, failsWith, madeUpToken, makeWorld } from './helpers/world.js';

test('openDesktop keeps SSH diagnostics sent between exit and close', async (t) => {
  const recordsDir = await mkdtemp(join(tmpdir(), 'f-'));
  atEnd(t, () => rm(recordsDir, { recursive: true, force: true }));
  const { id, name } = elsewhere(7);
  const world = await makeWorld(t, { codespaces: [elsewhere(7)], allows: [], recordsDir });
  await world.records.change(id, () => ({ id, name, power: 'on' }));
  await world.core().connection.add({ id, name, host: 'cs-one' });

  const ssh = join(world.root, 'ssh with late stderr');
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
  const nextLook = Promise.withResolvers();
  const forwardClock = {
    now: () => 0,
    setTimeout(work, ms) {
      if (ms === pauseMs) nextLook.resolve(work);
      return { unref() {} };
    },
    clearTimeout() {},
  };
  const core = world.core({ ssh, forwardClock, forwardTimes: { pauseMs } });
  const opening = failsWith(core.openDesktop(name, { readyMs: 30_000 }), 'desktop-not-reached');
  const lookAgain = await Promise.race([nextLook.promise, opening.then(() => assert.fail('the desktop check ended before its next look'))]);

  child.exitCode = 255;
  child.emit('exit', child.exitCode, child.signalCode);
  lookAgain();
  // The readiness loop can process exit while Node still has stderr to deliver.
  await new Promise((resolve) => setImmediate(resolve));
  const token = madeUpToken('gho_');
  const read = once(child.stderr, 'end');
  child.stderr.end(`channel setup refused: ${token} while opening the desktop\n`);
  await read;
  child.emit('close', child.exitCode, child.signalCode);

  const error = await opening;
  assertNothingOf(token, everythingIn(error), 'the error');
  assert.match(error.message, /channel setup refused: \[token removed\] while opening the desktop/, 'the error keeps the ordinary SSH text and removes the token');
});
