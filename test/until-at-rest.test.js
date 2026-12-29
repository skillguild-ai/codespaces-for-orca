// Tests of untilAtRest of helpers/clock.js, through its interface, apart from the tests that use them (issue 12: a
// test waits for an event, never for a time). It is at rest only when nothing that ends by itself is under way: a
// file that is being closed is such work, also while it waits for a busy thread pool.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runToEnd } from './helpers/waiting.js';
import { temporaryFolder } from './helpers/world.js';

const CLOSE_BEHIND = fileURLToPath(new URL('./fixtures/clock/close-behind.js', import.meta.url));

test('untilAtRest: a file that is closed behind a busy thread pool is work under way, and the wait ends only after it', async (t) => {
  const file = path.join(await temporaryFolder(t), 'a file');
  fs.writeFileSync(file, 'some text\n');
  const { status, signal, stdout, stderr } = await runToEnd(process.execPath, [CLOSE_BEHIND, file], {
    env: { ...process.env, UV_THREADPOOL_SIZE: '1' },
  });
  assert.deepEqual([status, signal, stderr], [0, null, ''], 'the process ended well');
  const { underWay, closed } = JSON.parse(stdout);
  assert.ok(underWay.includes('CloseReq'), `the close waited when the wait began; under way: ${underWay}`);
  assert.equal(closed, true, 'untilAtRest came to rest while the file was still being closed');
});
