// The timers of node:test, also for a module that took `setTimeout` from node:timers or
// node:timers/promises by name. Only the test moves them on; `setImmediate` stays real.
// node:test leaves `AbortSignal.timeout` alone, so here it becomes one that goes by the same timers.
import { syncBuiltinESMExports } from 'node:module';

const realTimeout = setTimeout;
/** Real time, also while the timers stand still. */
export const realPause = (ms) => new Promise((resolve) => realTimeout(resolve, ms));

/** What this process has under way that ends by itself: programs, files, and timers that are not `unref`. */
const underWay = () => process.getActiveResourcesInfo().filter((what) => ['ProcessWrap', 'FSReqCallback', 'FSReqPromise', 'Timeout'].includes(what));
export const programRuns = () => underWay().includes('ProcessWrap');

/**
 * Waits until nothing is under way in this process any more, so that nothing that a test began goes on in
 * the next one. `meanwhile` runs again and again until then.
 */
export async function untilAtRest(meanwhile = () => {}) {
  const giveUpAt = Date.now() + 60_000;
  // Between two steps of the same work there can be a turn with nothing in it.
  for (let quiet = 0; quiet < 20; ) {
    await new Promise((resolve) => setImmediate(resolve));
    const busy = underWay();
    quiet = busy.length > 0 ? 0 : quiet + 1;
    if (busy.length === 0) continue;
    if (Date.now() > giveUpAt) throw new Error(`After a minute this is still under way: ${busy}`);
    await realPause(10);
    meanwhile();
  }
}

export function stopTimers(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  // How often a timer of so many milliseconds was set: a loop that sets its next one has ended its pass.
  const counts = new Map();
  const standing = globalThis.setTimeout;
  globalThis.setTimeout = (work, ms, ...rest) => {
    counts.set(ms, (counts.get(ms) ?? 0) + 1);
    return standing(work, ms, ...rest);
  };
  syncBuiltinESMExports();
  const signals = t.mock.method(AbortSignal, 'timeout', (ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms).unref();
    return controller.signal;
  });
  const letGo = () => {
    signals.mock.restore();
    t.mock.timers.reset();
    syncBuiltinESMExports();
  };
  t.after(letGo);
  return { tick: (ms) => t.mock.timers.tick(ms), letGo, timesSet: (ms) => counts.get(ms) ?? 0 };
}

/** Lets all go on that waits for no timer and no other process. */
export async function settle() {
  for (let turn = 0; turn < 30; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}
