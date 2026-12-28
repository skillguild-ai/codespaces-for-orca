// Loaded with --import into a program under test (helpers/blocking.js), before its own code. A call that
// blocks the whole program, and that a test outside cannot see while it lasts, is written down and refused
// with an error: Atomics.wait, and spawnSync, execFileSync and execSync of a program that the test did not
// name. A sync call that the test named is written down when it starts and when it ends, so that the test
// sees both. It works in the first program of the run only: the programs that this one starts inherit the
// options, and leave everything as it is.
import { appendFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';

const file = process.env.CODESPACES_TEST_BLOCKING;
if (file && !process.env.CODESPACES_TEST_BLOCKING_TAKEN) {
  process.env.CODESPACES_TEST_BLOCKING_TAKEN = String(process.pid);
  const named = (process.env.CODESPACES_TEST_BLOCKING_NAMED ?? '').split('\n').filter(Boolean);
  const write = (entry) => appendFileSync(file, `${JSON.stringify({ pid: process.pid, ...entry })}\n`);
  const refuse = (what) => {
    write({ event: 'blocked', what });
    throw new Error(`blocking probe of the tests: ${what} would block this program, and nobody could see it`);
  };

  Atomics.wait = function wait() {
    refuse('Atomics.wait');
  };
  const childProcess = createRequire(import.meta.url)('node:child_process');
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const real = childProcess[name];
    childProcess[name] = function probed(command, ...rest) {
      const args = Array.isArray(rest[0]) ? rest[0].map(String) : [];
      const what = [name, command, ...args].join(' ');
      if (!named.includes(command)) refuse(what);
      write({ event: 'start', what });
      try {
        return real.call(this, command, ...rest);
      } finally {
        write({ event: 'end', what });
      }
    };
  }
  syncBuiltinESMExports();
}
