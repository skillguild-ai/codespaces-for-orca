// A member of the process group of a run, started by blocks-with-member.js. It writes into the named pipe
// FIXTURE_FIFO, which the test reads: "ready" once it answers, "alive" on SIGUSR2. When it is gone, the pipe
// ends, so that a test can tell a living member from a dead one without a timer. It stays until killed.
import fs from 'node:fs';

const fd = fs.openSync(process.env.FIXTURE_FIFO, 'w'); // waits until the test reads
process.on('SIGUSR2', () => fs.writeSync(fd, 'alive\n'));
fs.writeSync(fd, 'ready\n');
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
