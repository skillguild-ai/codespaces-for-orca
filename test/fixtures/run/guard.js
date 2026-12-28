// node guard.js <group>
// The guard of a run that runs.js started: a process of its own, outside the run's process group, whose input is
// a pipe that only the owner of the run holds. When that input ends without "done", the owner is gone, also by a
// kill that left it no stop work: then the guard kills the run's group, and ends. With "done" it ends and kills
// nothing. It marks guard-<group>.json in FIXTURE_MARKS, then says "armed": the run begins only after that.
import fs from 'node:fs';
import { mark } from './mark.js';

const group = Number(process.argv[2]);
let said = '';
const ends = () => {
  if (!said.includes('done\n')) {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {} // gone already
  }
  process.exit(0);
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  said += text;
  if (said.includes('done\n')) process.exit(0);
});
process.stdin.on('end', ends);
process.stdin.on('error', ends);
mark(`guard-${group}`, { group });
fs.writeSync(1, 'armed\n');
