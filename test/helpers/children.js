// The child processes that this process starts, so that a test can see what was started and what still
// runs, and can end it. Every way of starting one in node:child_process (spawn, execFile, exec, fork, also
// a function made from them by name or with promisify before) goes through ChildProcess.prototype.spawn,
// so that is where it looks. spawnSync and execFileSync do not, and are not seen.
import { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { runToEnd } from './waiting.js';

/**
 * From now on, notes each child process that this process starts and that gets a pid. Gives
 * { started, alive, reap, stop }. With `t`, stop() runs when the test ends.
 */
export function trackChildren(t) {
  const seen = [];
  let on = true;
  const standing = ChildProcess.prototype.spawn;
  function spawn(options, ...rest) {
    const result = standing.call(this, options, ...rest);
    if (on && this.pid !== undefined) {
      const entry = { child: this, pid: this.pid, file: options?.file, args: options?.args?.slice(1) ?? [], exited: false };
      seen.push(entry);
      this.once('exit', () => (entry.exited = true));
    }
    return result;
  }
  ChildProcess.prototype.spawn = spawn;
  const describe = ({ pid, file, args }) => ({ pid, file, args });
  const tracker = {
    started: () => seen.map(describe),
    alive: () => seen.filter((entry) => !entry.exited).map(describe),
    /** Ends with SIGKILL each one that still runs, and resolves when all of them have ended. */
    async reap() {
      const left = seen.filter((entry) => !entry.exited);
      await Promise.all(left.map(async (entry) => {
        const ended = entry.child.exitCode !== null || entry.child.signalCode !== null ? null : once(entry.child, 'exit');
        try {
          entry.child.kill('SIGKILL');
        } catch {} // it is gone
        await ended;
        entry.exited = true;
      }));
    },
    stop() {
      on = false;
      if (ChildProcess.prototype.spawn === spawn) ChildProcess.prototype.spawn = standing;
    },
  };
  t?.after(() => tracker.stop());
  return tracker;
}

/**
 * The processes that run now with `folder` in their command line, of any parent: such as stand-ins of `gh` and `orca`
 * from there, which a test started and which may not have written themselves down yet. Gives their pids.
 */
export async function runningFrom(folder) {
  const { status, stdout, stderr } = await runToEnd('/usr/bin/pgrep', ['-f', folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')]);
  if (status === 1) return []; // none
  if (status !== 0) throw new Error(`pgrep failed (${status}): ${stderr}`);
  return stdout.trim().split('\n').map(Number);
}
