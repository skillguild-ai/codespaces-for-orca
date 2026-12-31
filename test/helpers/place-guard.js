// node place-guard.js guard-of-place <root>
// Watches a template place for a hard kill (SIGKILL) of its test process: when stdin ends without "done",
// marks said/stopped so any in-flight setsid/sudo exits before exec, then kills every tracked detached
// process group (said/pids) and leftover PID (said/left, said/hanging) in two passes.
import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[3];
if (!root) process.exit(0);

const said = path.join(root, 'said');
const stopped = path.join(said, 'stopped');
const pidsFile = path.join(said, 'pids');
const singleFiles = [path.join(said, 'left'), path.join(said, 'hanging')];

const readPids = (file) => {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .slice(0, -1)
      .filter((line) => /^[1-9]\d*$/.test(line))
      .map(Number)
      .filter((pid) => pid > 1 && pid !== process.pid);
  } catch {
    return [];
  }
};

const sweep = () => {
  for (const pgid of readPids(pidsFile)) {
    for (const target of [-pgid, pgid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {} // already gone
    }
  }
  for (const file of singleFiles) {
    for (const pid of readPids(file)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {} // already gone
    }
  }
};

let received = '';
let handled = false;
const onEnd = () => {
  if (handled) return;
  handled = true;
  if (received.includes('done\n')) process.exit(0);
  try {
    fs.writeFileSync(stopped, '');
  } catch {} // folder may already be gone
  sweep();
  setTimeout(() => {
    sweep();
    process.exit(0);
  }, 50);
};

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  received += chunk;
  if (received.includes('done\n')) process.exit(0);
});
process.stdin.on('end', onEnd);
process.stdin.on('error', onEnd);
