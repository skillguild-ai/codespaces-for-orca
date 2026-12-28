// node releaser.js <named pipe>
// Holds the pipe for a hold of test/fixtures/run/hold.js with holdsRelease of hold-stop.js, marks releaser.json, and
// stays until it is killed, or until its test is gone (lifetime.js). It never lets go itself.
import { test } from 'node:test';
import { holdsRelease } from '../run/hold-stop.js';
import { atEnd } from '../../helpers/world.js';
import { endsWithItsTest, markAs } from './lifetime.js';

endsWithItsTest();
test('holds the release', async (t) => {
  holdsRelease(t, process.argv[2], atEnd);
  markAs('releaser');
  await new Promise(() => {}); // stays: the read of the lifetime keeps this process
});
