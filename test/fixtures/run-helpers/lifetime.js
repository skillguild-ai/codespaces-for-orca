// For the fixtures of test/run-helpers.test.js. FIXTURE_LIFETIME is a named pipe whose only writer is the test that
// started this process, and that nobody writes into. A read of it waits in a thread of node, and ends once that test
// is gone, also after a kill that left it no stop work: then this process exits at once, with no stop work of its
// own, as one that was killed. The open for both, closed at once, is a writer for the open for reading, so that this
// does not wait when the test is gone already.
import fs from 'node:fs';
import path from 'node:path';

export function endsWithItsTest() {
  const pipe = process.env.FIXTURE_LIFETIME;
  const both = fs.openSync(pipe, 'r+');
  const lifetime = fs.openSync(pipe, fs.constants.O_RDONLY);
  fs.closeSync(both);
  fs.read(lifetime, Buffer.alloc(1), 0, 1, null, () => process.exit(0));
}

/** Writes <name>.json in FIXTURE_MARKS once, whole. */
export function markAs(name, more = {}) {
  const file = path.join(process.env.FIXTURE_MARKS, `${name}.json`);
  fs.writeFileSync(`${file}.part`, JSON.stringify({ pid: process.pid, ...more }));
  fs.renameSync(`${file}.part`, file);
}
