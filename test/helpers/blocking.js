// What a program under test did that blocks it as a whole, seen from outside it: helpers/blocking-probe.js
// is loaded into it and writes it down. A program that blocks in such a call would else be a silent hang,
// and only the guard of the run could stop it (helpers/waiting.js).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PROBE = new URL('./blocking-probe.js', import.meta.url).href;

/**
 * A probe whose notes go into `folder`, which the program under test does not look at. `named` are the
 * programs that it may run with a sync call, by the path that it gives. Gives { args, vars, env, events, assertNone }:
 * `args` with `vars` for a node that the test starts itself, `env` for one that a script starts.
 */
export function blockingProbe(folder, { named = [] } = {}) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `blocking-${process.pid}-${Math.random().toString(36).slice(2)}.jsonl`);
  const events = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const vars = { CODESPACES_TEST_BLOCKING: file, CODESPACES_TEST_BLOCKING_NAMED: named.join('\n') };
  return {
    args: [`--import=${PROBE}`],
    vars,
    env: { ...vars, NODE_OPTIONS: `--import=${PROBE}` },
    /** What the probe wrote: { pid, event: 'blocked' | 'start' | 'end', what }. */
    events,
    /** Fails when `who` made a call that blocks it, and names the call. */
    assertNone(who) {
      const blocked = events().filter(({ event }) => event === 'blocked').map(({ what }) => what);
      assert.deepEqual(blocked, [], `${who} made a call that blocks it as a whole: ${blocked.join('; ')}`);
    },
  };
}
