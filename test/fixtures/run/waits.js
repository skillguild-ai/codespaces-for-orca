// A test file that waits through `until` of world.js for what never comes. One wait before it has
// ended, so it must not be told.
import { test } from 'node:test';
import { note } from '../../helpers/waiting.js';
import { until } from '../../helpers/world.js';
import { mark } from './mark.js';

test('waits.js waits for what never comes', async () => {
  note('a wait of waits.js that has ended')();
  await until(() => {
    mark('waits'); // the wait is open: `until` noted it before it asked the first time
    return false;
  }, 'the open wait of waits.js');
});
