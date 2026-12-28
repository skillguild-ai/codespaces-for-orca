// A test file that waits with three notes, two of them large: its stop report is far larger than a pipe holds.
import { test } from 'node:test';
import { note } from '../../helpers/waiting.js';
import { until } from '../../helpers/world.js';
import { mark } from './mark.js';

const FIRST = `a large note of big-notes.js: ${'a'.repeat(300_000)} the end of the first`;
const SECOND = `a second large note of big-notes.js: ${'b'.repeat(300_000)} the end of the second`;
const LAST = 'the last note of big-notes.js';

test('big-notes.js waits with several notes, two of them large', async () => {
  note(FIRST);
  note(SECOND);
  await until(() => {
    mark('big-notes');
    return false;
  }, LAST);
});
