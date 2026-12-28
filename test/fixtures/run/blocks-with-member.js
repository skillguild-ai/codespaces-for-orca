// A test file that starts fifo-member.js in its own process group, begins a wait and blocks for ever in a
// synchronous call.
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { note } from '../../helpers/waiting.js';
import { mark } from './mark.js';

const MEMBER = fileURLToPath(new URL('./fifo-member.js', import.meta.url));

test('blocks-with-member.js blocks while a member of its group stays', () => {
  const member = spawn(process.execPath, [MEMBER], { stdio: 'ignore' });
  note('blocks-with-member.js blocked in a synchronous call');
  mark('blocks-with-member', { member: member.pid });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // no timeout: it never returns
});
