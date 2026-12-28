// node member.js <marks folder> <name> [<owner pid>]
// Stands in for a program that a script under test runs directly, so that it is a member of the script's
// process group, and stays. The first one marks <name>.json with its pid, its parent (the script) and its owner.
// On SIGUSR2 it writes "alive" into <name>.alive, so that a test can tell a living member from a dead one.
// With an owner, the test process that started the script: it ends by itself once that process is gone, also
// when that one was killed alone and ran no stop work. It answers SIGUSR2 only after it found its owner there.
import fs from 'node:fs';
import path from 'node:path';

const [marks, name, ownerArgument] = process.argv.slice(2);
const owner = ownerArgument ? Number(ownerArgument) : null;
/** Whether the owner is still there; with no owner, always. A zombie counts until its parent reaps it. */
function ownerLives() {
  if (owner === null) return true;
  try {
    process.kill(owner, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM'; // there, as another user
  }
}

process.on('SIGUSR2', () => {
  if (!ownerLives()) process.exit(0);
  fs.appendFileSync(path.join(marks, `${name}.alive`), `alive ${process.pid}\n`);
});
const file = path.join(marks, `${name}.json`);
if (!fs.existsSync(file)) {
  fs.writeFileSync(`${file}.${process.pid}.part`, JSON.stringify({ pid: process.pid, ppid: process.ppid, owner }));
  fs.renameSync(`${file}.${process.pid}.part`, file);
}
// Keeps the process while its owner lives. The look comes again and again; it decides nothing.
setInterval(() => {
  if (!ownerLives()) process.exit(0);
}, 20);
