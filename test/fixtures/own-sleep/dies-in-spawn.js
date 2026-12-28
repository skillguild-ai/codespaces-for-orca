// node dies-in-spawn.js <folder> <hanging> <notes> <path> <mark>
// The creator of own-sleep.js: it calls watchOwnSleep(folder, hanging, notes), and inside the `spawn()` that it gives
// to `run`, it starts the stand-in `sleep 0` with this PATH, marks the stand-in's pid in <mark>, and kills itself
// (SIGKILL), before `run` can write the child's pid. So the runs file keeps its "starting" line. Nothing here waits.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { watchOwnSleep } from '../../helpers/own-sleep.js';

const [folder, hanging, notes, searchPath, mark] = process.argv.slice(2);
const watch = watchOwnSleep(folder, hanging, notes);
watch.run(() => {
  const child = spawn(path.join(folder, 'sleep'), ['0'], { stdio: 'ignore', env: { PATH: searchPath } });
  fs.writeFileSync(`${mark}.part`, String(child.pid));
  fs.renameSync(`${mark}.part`, mark);
  process.kill(process.pid, 'SIGKILL');
  return child;
});
