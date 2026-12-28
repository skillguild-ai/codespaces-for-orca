// A test file whose `start.sh own` never ends: the own commands become member.js (test/fixtures/stop), which stays,
// in the process group that `place.ends` of template-place.js started. So the test waits for ever, until the run is
// stopped. member.js marks own.json in FIXTURE_MARKS with its pid when it is there.
//
// FIXTURE_LIFETIME is the path of a named pipe whose only writer is the test that started this run, and that nobody
// writes into. When that test is gone, also after a SIGKILL that ran no stop work, the pipe ends, and this process
// stops itself (SIGTERM), so that its stop work ends the group of start.sh own, and the run ends. Before anything
// else, it opens its pipes for reading, and then marks fixture.json with its own pid.
//
// With FIXTURE_HOLD_STOP, the path of another named pipe whose only writer is that test: the stop work of this process
// waits at its start, before the cleanup of the place, for a byte from that pipe, or for its end. It marks held.json
// when it waits there and released.json when it goes on, with `how`: "let go" for a byte, "its test is gone" for the
// end. So the test can hold that work until the run around it has ended, and a test that is gone cannot hold it.
//
// The own commands do not get this pid as the owner of member.js: the guard of `launch` is what ends their group once
// this process is killed with no stop work, and the test of that would pass without the guard if member.js ended too.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeCodespace } from '../../helpers/template-place.js';
import { onStop } from '../../helpers/waiting.js';

const MEMBER = fileURLToPath(new URL('../stop/member.js', import.meta.url));
const marks = process.env.FIXTURE_MARKS;
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const markAs = (name, more = {}) => {
  fs.writeFileSync(path.join(marks, `${name}.json.part`), JSON.stringify({ pid: process.pid, ...more }));
  fs.renameSync(path.join(marks, `${name}.json.part`), path.join(marks, `${name}.json`));
};

/**
 * The end of a named pipe for reading, with reads that wait. An open for reading waits for a writer; the open for both,
 * closed at once, is that writer, so that this does not wait when the test is gone already. Then the test's end is
 * the only one, and a read ends on a byte or once that end is gone, also when it was gone before.
 */
function readEnd(pipe) {
  const both = fs.openSync(pipe, 'r+');
  try {
    return fs.openSync(pipe, fs.constants.O_RDONLY);
  } finally {
    fs.closeSync(both);
  }
}

// The read waits in a thread of node, not in this one, until the test is gone. The hold reads its own pipe, so this
// read takes no byte of it.
const lifetime = readEnd(process.env.FIXTURE_LIFETIME);
const held = process.env.FIXTURE_HOLD_STOP ? readEnd(process.env.FIXTURE_HOLD_STOP) : null;
fs.read(lifetime, Buffer.alloc(1), 0, 1, null, () => process.kill(process.pid, 'SIGTERM'));
markAs('fixture');

// Registered before the place exists, so it runs first of all stop work. Only the test writes into the pipe, and its
// end ends the read: no time decides when it goes on.
if (held !== null) {
  onStop(() => {
    markAs('held');
    const read = fs.readSync(held, Buffer.alloc(1));
    markAs('released', { how: read === 0 ? 'its test is gone' : 'let go' });
  });
}

test('start.sh own never ends', async (t) => {
  const place = await makeCodespace(t);
  await place.makeHome(); // the notes folder, without which start.sh own runs nothing
  place.own(`exec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} own`);
  await place.ends('bash', [place.script('start.sh'), 'own']);
});
