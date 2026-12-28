// The leader of a detached process group. It answers "alive" on SIGUSR2, so that a test can tell a
// living process from one that was killed. It says "ready" once it answers, and stays until killed.
import fs from 'node:fs';

process.on('SIGUSR2', () => fs.writeSync(1, 'alive\n'));
fs.writeSync(1, 'ready\n');
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
