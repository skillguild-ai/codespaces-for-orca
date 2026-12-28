// The leader of a detached process group. Its input is a lifetime pipe: when the test that holds the other end
// is gone, the input ends, and so does this process, whether it said "ready" or not. It answers "alive" on
// SIGUSR2, so that a test can tell a living process from one that was killed. It says "ready" once it
// answers, and stays until killed or until its input ends.
// With FIXTURE_MARKS it marks member-holding.json with its pid before "ready". With FIXTURE_HOLD_MEMBER=1 it
// never says "ready": it is held before that line. With FIXTURE_FIFO it answers into that named pipe too,
// for a test further out, which sees the pipe end when this process is gone.
import fs from 'node:fs';
import path from 'node:path';

process.stdin.on('end', () => process.exit(0));
process.stdin.resume();
const fifo = process.env.FIXTURE_FIFO ? fs.openSync(process.env.FIXTURE_FIFO, 'r+') : null; // read and write: the open waits for no reader, so a test that is gone holds nothing here
process.on('SIGUSR2', () => {
  // The end of the input may be there and not handled yet: then this process is as good as gone, and answers
  // nothing. A read finds it at once; while the input lives, there is nothing to read.
  try {
    if (fs.readSync(0, Buffer.alloc(1)) === 0) process.exit(0);
  } catch (error) {
    if (error.code !== 'EAGAIN') throw error;
  }
  // The named pipe first: the reader of the output may be gone, and a write there then fails.
  if (fifo !== null) fs.writeSync(fifo, 'alive\n');
  try {
    fs.writeSync(1, 'alive\n');
  } catch {} // nobody reads the output any more

});
if (process.env.FIXTURE_MARKS) {
  const file = path.join(process.env.FIXTURE_MARKS, 'member-holding.json');
  fs.writeFileSync(`${file}.part`, JSON.stringify({ pid: process.pid }));
  fs.renameSync(`${file}.part`, file);
}
if (process.env.FIXTURE_HOLD_MEMBER !== '1') fs.writeSync(1, 'ready\n');
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
