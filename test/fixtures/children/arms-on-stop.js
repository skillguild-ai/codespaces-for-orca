// node arms-on-stop.js <armed | disarmed>
// Its fd 4 is the lifetime pipe of the test that started it: when that test is gone, also when it was killed
// and could do no stop work, that pipe ends, and so does this process. Its member has the same pipe.
// Starts group-member.js as a detached process group, with that pipe as its input and its output on fd 3 of
// this process (a pipe of the test), and arms onStop to kill that group. "disarmed" takes that work back
// again. A second work stays armed in both, and a third is disarmed in both. Each work says on stdout that it
// ran. Then this process tells the group on stdout and stays until it is stopped.
// It answers "runner alive" on SIGUSR2 into the named pipe FIXTURE_FIFO, when there is one; with
// FIXTURE_MARKS it marks runner.json with its pid.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onStop } from '../../helpers/waiting.js';

const lifetime = new net.Socket({ fd: 4, readable: true, writable: false });
lifetime.on('end', () => process.exit(0));
lifetime.on('error', () => process.exit(0));
lifetime.resume();
const fifo = process.env.FIXTURE_FIFO ? fs.openSync(process.env.FIXTURE_FIFO, 'r+') : null; // read and write: the open waits for no reader, so a test that is gone holds nothing here
process.on('SIGUSR2', () => {
  // The end of the lifetime pipe may be there and not handled yet: then this process is as good as gone, and answers
  // nothing. A read finds it at once; while the pipe lives, there is nothing to read.
  try {
    if (fs.readSync(4, Buffer.alloc(1)) === 0) process.exit(0);
  } catch (error) {
    if (error.code !== 'EAGAIN') throw error;
  }
  if (fifo !== null) fs.writeSync(fifo, 'runner alive\n');
});

const mode = process.argv[2];
const MEMBER = fileURLToPath(new URL('./group-member.js', import.meta.url));

const member = spawn(process.execPath, [MEMBER], { detached: true, stdio: [4, 3, 'inherit'] }); // input: the lifetime pipe of the test
const group = member.pid;

const disarmKill = onStop(() => {
  try {
    process.kill(-group, 'SIGKILL');
  } catch {} // already gone
  fs.writeSync(1, `work ran for ${group}\n`);
});
onStop(() => fs.writeSync(1, 'second work ran\n'));
const disarmThird = onStop(() => fs.writeSync(1, 'disarmed work ran\n'));
disarmThird();
if (mode === 'disarmed') disarmKill();

if (process.env.FIXTURE_MARKS) {
  const file = path.join(process.env.FIXTURE_MARKS, 'runner.json');
  fs.writeFileSync(`${file}.part`, JSON.stringify({ pid: process.pid, group }));
  fs.renameSync(`${file}.part`, file);
}
fs.writeSync(1, `${JSON.stringify({ group })}\n`);
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
