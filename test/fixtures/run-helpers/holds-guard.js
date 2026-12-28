// node --import <this file> ...: in a guard of test/fixtures/run/guard.js, and only there, this holds the guard before
// any of its own work: it marks guard-held.json in FIXTURE_MARKS with the guard's group, and waits in a blocking read
// of the named pipe FIXTURE_GUARD_HOLD for a byte, or for the end of its only writer, the test (also by a kill).
// Every other program of node that gets this file does nothing more.
import fs from 'node:fs';
import path from 'node:path';

if (path.basename(process.argv[1] ?? '') === 'guard.js') {
  const pipe = process.env.FIXTURE_GUARD_HOLD;
  const both = fs.openSync(pipe, 'r+');
  const held = fs.openSync(pipe, fs.constants.O_RDONLY);
  fs.closeSync(both);
  const file = path.join(process.env.FIXTURE_MARKS, 'guard-held.json');
  fs.writeFileSync(`${file}.part`, JSON.stringify({ pid: process.pid, group: Number(process.argv[2]) }));
  fs.renameSync(`${file}.part`, file);
  fs.readSync(held, Buffer.alloc(1));
  fs.closeSync(held);
}
