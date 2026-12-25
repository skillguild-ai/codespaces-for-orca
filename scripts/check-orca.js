// Runs Orca's own checks of the plugin folder. `orca plugin check` starts the plugin's worker for real. So here
// it gets an empty home folder, and stand-ins for `gh`, `ssh` and `orca` that come first in the PATH, note
// each call and fail. A home folder alone would not do: ssh takes its configuration from the account, and gh
// can find its sign-in in the keychain. The steps work on a copy without test/, because `orca plugin test` runs
// every test that it finds, and those are for `npm test`.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('..', import.meta.url));
const LEFT_OUT = ['.git', '.orca', 'node_modules', 'test'];
const orca = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map((folder) => join(folder, 'orca')).find(canRun);
if (!orca) {
  console.error('The command orca was not found.');
  process.exit(1);
}

const root = mkdtempSync(join(realpathSync(tmpdir()), 'codespaces-for-orca-check-'));
const [home, bin, temp, calls, plugin] = ['home', 'bin', 'temp', 'calls', 'plugin'].map((name) => join(root, name));
[home, bin, temp].forEach((folder) => mkdirSync(folder));
cpSync(repository, plugin, { recursive: true, filter: (from) => !LEFT_OUT.includes(relative(repository, from)) });
for (const name of ['gh', 'ssh', 'orca']) {
  writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >>'${calls}'\nexit 1\n`, { mode: 0o755 });
}
const env = { ...process.env, HOME: home, TMPDIR: temp, PATH: [bin, process.env.PATH].join(delimiter), CODESPACES_FOR_ORCA_CHECK: '1' };

let failed = false;
try {
  for (const step of ['validate', 'check', 'test']) {
    const { status } = spawnSync(orca, ['plugin', step, plugin], { stdio: 'inherit', env });
    failed ||= status !== 0;
    if (failed) break;
  }
  if (existsSync(calls)) {
    console.error(`These calls came to the stand-ins, and no check may need them:\n${readFileSync(calls, 'utf8')}`);
    failed = true;
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

function canRun(file) {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
