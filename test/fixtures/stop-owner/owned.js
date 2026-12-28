// node owned.js <folder>
// Stands for a run that calls endsWithItsOwner() of fixtures/stop/owner.js, for test/stop-owner.test.js. First it
// starts fifo-member.js (fixtures/run), which answers into the named pipe FIXTURE_FIFO, as a member of its own process
// group. Then it calls endsWithItsOwner(), and marks owned.json in <folder> with what ownerLives() gave and with the
// error that the call threw, if any. Then it stays, until it is stopped or killed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { endsWithItsOwner, ownerLives } from '../stop/owner.js';

const folder = process.argv[2];
const MEMBER = fileURLToPath(new URL('../run/fifo-member.js', import.meta.url));
spawn(process.execPath, [MEMBER], { stdio: 'ignore' }); // not detached: a member of this group
let threw = null;
try {
  endsWithItsOwner();
} catch (error) {
  threw = `${error.name}: ${error.message}`;
}
let lives;
try {
  lives = ownerLives();
} catch (error) {
  lives = `threw ${error.name}: ${error.message}`;
}
const file = path.join(folder, 'owned.json');
fs.writeFileSync(`${file}.part`, JSON.stringify({ pid: process.pid, lives, threw }));
fs.renameSync(`${file}.part`, file);
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
