// node member.js <marks folder> <name>
// Stands in for a program that a script under test runs directly, so that it is a member of the script's
// process group, and never ends. The first one marks <name>.json with its pid and its parent, the script.
// On SIGUSR2 it writes "alive" into <name>.alive, so that a test can tell a living member from a dead one.
import fs from 'node:fs';
import path from 'node:path';

const [marks, name] = process.argv.slice(2);
process.on('SIGUSR2', () => fs.appendFileSync(path.join(marks, `${name}.alive`), `alive ${process.pid}\n`));
const file = path.join(marks, `${name}.json`);
if (!fs.existsSync(file)) {
  fs.writeFileSync(`${file}.${process.pid}.part`, JSON.stringify({ pid: process.pid, ppid: process.ppid }));
  fs.renameSync(`${file}.${process.pid}.part`, file);
}
setInterval(() => {}, 2 ** 30); // keeps the process; decides nothing
