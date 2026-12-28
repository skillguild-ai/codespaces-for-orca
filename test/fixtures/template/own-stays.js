// A test file whose `start.sh own` never ends: the own commands become member.js (test/fixtures/stop), which stays,
// in the process group that `place.ends` of template-place.js started. So the test waits for ever, until the run is
// stopped. member.js marks own.json in FIXTURE_MARKS with its pid when it is there.
//
// It marks fixture.json with its own pid first. With FIXTURE_HOLD_STOP, the path of a named pipe: the stop work of
// this process waits at its start, before the cleanup of the place, until the test writes into that pipe. It marks
// held.json when it waits there and released.json when it goes on, so the test can hold that work until the run
// around it has ended.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeCodespace } from '../../helpers/template-place.js';
import { onStop } from '../../helpers/waiting.js';

const MEMBER = fileURLToPath(new URL('../stop/member.js', import.meta.url));
const marks = process.env.FIXTURE_MARKS;
const hold = process.env.FIXTURE_HOLD_STOP;
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const markAs = (name) => {
  fs.writeFileSync(path.join(marks, `${name}.json.part`), JSON.stringify({ pid: process.pid }));
  fs.renameSync(path.join(marks, `${name}.json.part`), path.join(marks, `${name}.json`));
};

markAs('fixture');
// Registered before the place exists, so it runs first of all stop work. The pipe is open for reading and writing,
// so a writer of the test always finds a reader while this waits, and the read waits for that writer's bytes: no time
// decides when it goes on.
if (hold) {
  onStop(() => {
    const pipe = fs.openSync(hold, 'r+');
    markAs('held');
    fs.readSync(pipe, Buffer.alloc(1));
    markAs('released');
  });
}

test('start.sh own never ends', async (t) => {
  const place = await makeCodespace(t);
  await place.makeHome(); // the notes folder, without which start.sh own runs nothing
  place.own(`exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} own`);
  await place.ends('bash', [place.script('start.sh'), 'own']);
});
