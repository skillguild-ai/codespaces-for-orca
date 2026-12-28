// node arms-on-stop.js <armed | disarmed>
// Starts group-member.js as a detached process group, with its input on fd 4 (the lifetime pipe of the test)
// and its output on fd 3 of this process (a pipe of the test), and arms onStop to kill that group. "disarmed" takes that work back again. A second work
// stays armed in both, and a third is disarmed in both. Each work says on stdout that it ran. Then this
// process tells the group on stdout and stays until it is stopped.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { onStop } from '../../helpers/waiting.js';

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

fs.writeSync(1, `${JSON.stringify({ group })}\n`);
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
