// A test file that stays, but waits for nothing through the helpers: its one wait has ended.
import { test } from 'node:test';
import { note } from '../../helpers/waiting.js';
import { mark } from './mark.js';

test('idle.js stays without a wait of the helpers', async () => {
  note('a wait of idle.js that has ended')();
  mark('idle');
  await new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
});
