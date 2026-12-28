// A test file whose `start.sh own` never ends: the own commands become member.js (test/fixtures/stop), which stays,
// in the process group that `place.ends` of template-place.js started. So the test waits for ever, until the run is
// stopped. member.js marks own.json in FIXTURE_MARKS with its pid when it is there.
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeCodespace } from '../../helpers/template-place.js';

const MEMBER = fileURLToPath(new URL('../stop/member.js', import.meta.url));
const marks = process.env.FIXTURE_MARKS;
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

test('start.sh own never ends', async (t) => {
  const place = await makeCodespace(t);
  await place.makeHome(); // the notes folder, without which start.sh own runs nothing
  place.own(`exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} own`);
  await place.ends('bash', [place.script('start.sh'), 'own']);
});
