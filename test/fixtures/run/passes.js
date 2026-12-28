// A test file that passes. Its name has letters beyond ASCII, so that a change of the bytes shows.
import { test } from 'node:test';
import { mark } from './mark.js';

test('the passing fixture ran: größe ✓ 中文', () => {
  mark('passes');
});
