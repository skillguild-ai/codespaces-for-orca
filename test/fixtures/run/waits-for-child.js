// A test file that waits for the end of a child process that is blocked and does not end on SIGTERM.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { noted } from '../../helpers/waiting.js';
import { mark } from './mark.js';

// It says "ready" once SIGTERM no longer ends it, then blocks for ever.
const BLOCKED = [
  "process.on('SIGTERM', () => {});",
  "require('node:fs').writeSync(1, 'ready\\n');",
  'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);',
].join(' ');

test('waits-for-child.js waits for a child process that is blocked', async () => {
  const child = spawn(process.execPath, ['-e', BLOCKED], { stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = noted(once(child, 'exit'), 'the end of the blocked child of waits-for-child.js');
  await noted(once(child.stdout, 'data'), 'the blocked child of waits-for-child.js to say that it is ready');
  mark('waits-for-child', { child: child.pid });
  await ended;
});
