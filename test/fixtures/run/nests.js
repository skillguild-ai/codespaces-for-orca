// A test file that does what test/run.js's own tests do: it starts an inner run of test/run.js with runs.js, in
// a process group of its own, here of blocks-with-member.js, and waits for its end, which never comes. The
// marks of both go into FIXTURE_MARKS of the outer run. With FIXTURE_HOLD_MARK (a named pipe that the test holds),
// it marks nests.json only once the test lets it go, by a byte or by being gone: so a test can stop it
// while the inner run is up and the test does not know it yet.
import { test } from 'node:test';
import { noted } from '../../helpers/waiting.js';
import { holdStopWork, letGo } from './hold-stop.js';
import { mark } from './mark.js';
import { fixture, start } from './runs.js';

test('nests.js waits for an inner run whose test blocks', async (t) => {
  holdStopWork(); // first, before the inner run arms its kill
  const inner = await start(t, { args: [fixture('blocks-with-member.js')], marks: process.env.FIXTURE_MARKS, output: 'file' });
  await inner.marked('blocks-with-member');
  const ending = inner.end(); // its wait is noted now, before the mark lets the test stop the run
  if (process.env.FIXTURE_HOLD_MARK) await noted(letGo(process.env.FIXTURE_HOLD_MARK), 'nests.js to be let go before it tells the inner run');
  mark('nests', { inner: inner.run.pid });
  await ending;
});
