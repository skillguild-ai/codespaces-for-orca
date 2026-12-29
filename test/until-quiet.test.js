// Tests of isQuiet and untilQuiet of helpers/quiet.js, through their interface, apart from the tests that use them
// (issue 12: a test waits for an event, never for a time). The work is quiet only when no work on a file is under
// way: a file that is being closed is such work, also while it waits for a busy thread pool.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runToEnd } from './helpers/waiting.js';
import { temporaryFolder } from './helpers/world.js';

const QUIET_BEHIND = fileURLToPath(new URL('./fixtures/clock/quiet-behind.js', import.meta.url));

test('untilQuiet: a file that is closed behind a busy thread pool is work under way, and the wait ends only after it', async (t) => {
  const file = path.join(await temporaryFolder(t), 'a file');
  fs.writeFileSync(file, 'some text\n');
  const { status, signal, stdout, stderr } = await runToEnd(process.execPath, [QUIET_BEHIND, file], {
    env: { ...process.env, UV_THREADPOOL_SIZE: '1' },
  });
  assert.deepEqual([status, signal, stderr], [0, null, ''], 'the process ended well');
  const { underWay, quietAtStart, closed } = JSON.parse(stdout);
  assert.ok(underWay.includes('CloseReq'), `the close waited when the wait began; under way: ${underWay}`);
  assert.equal(closed, true, 'untilQuiet came to rest while the file was still being closed');
  assert.equal(quietAtStart, false, 'isQuiet said quiet while the file was still being closed');
});
