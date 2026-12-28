// A test file that does what test/children.test.js does with arming.js: it starts arms-on-stop.js and waits
// until its member is ready (with FIXTURE_HOLD_MEMBER=1 that never comes), then it waits for the stop.
import { test } from 'node:test';
import { until } from '../../helpers/world.js';
import { holdStopWork } from '../run/hold-stop.js';
import { mark } from '../run/mark.js';
import { startArming } from './arming.js';

test('arms-nested.js arms a detached group and its member, and waits', async (t) => {
  holdStopWork(); // first, before the groups are armed
  const arming = await startArming(t, 'armed');
  await until(() => {
    mark('arms-nested', { group: arming.group }); // the wait is open: `until` noted it before it asked
    return false;
  }, 'the stop of arms-nested.js');
});
