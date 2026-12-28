// node owner.js <shell>
// The owner of a run that start() of test/fixtures/run/runs.js starts: `/bin/sh -c <shell>`, with FIXTURE_MARKS as its
// marks. Once start() has given the run, it marks owner.json with its pid and the run's, and stays until it is killed,
// or until its test is gone (lifetime.js).
import { test } from 'node:test';
import { start } from '../run/runs.js';
import { endsWithItsTest, markAs } from './lifetime.js';

endsWithItsTest();
test('owns a run', async (t) => {
  const it = await start(t, { shell: process.argv[2], marks: process.env.FIXTURE_MARKS });
  markAs('owner', { run: it.run.pid });
  await new Promise(() => {}); // stays: the read of the lifetime keeps this process
});
