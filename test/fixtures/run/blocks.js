// A test file that begins a wait and then blocks in a synchronous call for ever. Its event loop never
// turns again, so it cannot tell anything itself, not even on SIGTERM. A second wait has begun and ended
// after the first began: only what was kept before the block can say that it ended.
import { test } from 'node:test';
import { note } from '../../helpers/waiting.js';
import { mark } from './mark.js';

test('blocks.js blocks in a synchronous call while it waits', () => {
  note('blocks.js blocked in a synchronous call');
  note('a wait of blocks.js that has ended')();
  mark('blocks');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // no timeout: it never returns
});
