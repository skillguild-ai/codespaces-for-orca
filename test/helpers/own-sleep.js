// Whether a script under test runs `sleep` itself. None of core/check.sh, core/access.sh, core/sign-ins.sh and
// template/image/git-sign-in.sh sleeps: a sleep of their own only holds them up, and with no deadline in the
// tests (waiting.js) such a hang would only be stopped from outside. So a stand-in for `sleep`, first in the
// PATH of the script, notes a call whose parent is the script itself, and returns at once, so that the test
// can say so. A stand-in of the test that hangs on purpose (`HANG` in check-place.js: its pid is in the list of
// pids before it becomes sleep) and a sleep of any other program get the real one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const REAL = ['/bin/sleep', '/usr/bin/sleep'].find((file) => fs.existsSync(file));
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

/**
 * Puts the stand-in into `folder`, which comes first in the PATH of the script. `hanging` is the file in which
 * the stand-ins that hang on purpose write their pid. Its own files go into `notes`, a folder outside the place,
 * so that a test that compares the files of the place sees none of them. Gives `run(spawn)`, which starts the
 * script with `spawn()` (it gives the child), and `assertNone(script)` for after its end.
 */
export function watchOwnSleep(folder, hanging, notes) {
  const [runs, own] = ['runs', 'calls'].map((name) => path.join(notes, `own sleep ${name}`));
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(runs, '');
  fs.rmSync(own, { force: true });
  // While a script is being started its pid is not known yet: "starting" stands for it, for a few instructions.
  // Only this process replaces it: once this process is gone, nobody will, and the stand-in ends.
  fs.writeFileSync(path.join(folder, 'sleep'), `#!/bin/sh
while kill -0 ${process.pid} 2>/dev/null && grep -qx starting ${quoted(runs)}; do :; done
kill -0 ${process.pid} 2>/dev/null || exit 0
if grep -qx "$PPID" ${quoted(runs)} && ! grep -qx "$$" ${quoted(hanging)} 2>/dev/null; then
  printf 'sleep %s\\n' "$*" >> ${quoted(own)}
  exit 0
fi
exec ${quoted(REAL)} "$@"
`, { mode: 0o755 });

  const change = (from, to) => {
    const lines = linesOf(runs);
    const at = lines.indexOf(from);
    if (at >= 0) lines.splice(at, 1, ...(to === null ? [] : [to]));
    fs.writeFileSync(`${runs}.new`, lines.map((line) => `${line}\n`).join(''));
    fs.renameSync(`${runs}.new`, runs);
  };

  return {
    /** Starts the script: `spawn()` gives the child. Gives the child, and `ended()` for when it has closed. */
    run(spawn) {
      fs.appendFileSync(runs, 'starting\n');
      let child;
      try {
        child = spawn();
      } finally {
        change('starting', child?.pid === undefined ? null : String(child.pid));
      }
      return { child, ended: () => change(String(child.pid), null) };
    },
    /** The calls of sleep by the script itself. */
    calls: () => linesOf(own),
    assertNone(script) {
      const calls = linesOf(own);
      assert.deepEqual(calls, [], `${script} ran sleep itself: ${calls.join('; ')}`);
    },
  };
}
