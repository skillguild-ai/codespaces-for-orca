// The timers of node:test, also for a module that took `setTimeout` from node:timers or
// node:timers/promises by name. Only the test moves them on; `setImmediate` stays real.
// node:test leaves `AbortSignal.timeout` alone, so here it becomes one that goes by the same timers.
import { syncBuiltinESMExports } from 'node:module';
import { note } from './waiting.js';

const realTimeout = setTimeout;
/** Real time, also while the timers stand still. */
export const realPause = (ms) => new Promise((resolve) => realTimeout(resolve, ms));

/**
 * Waits for a condition, also while the timers stand still: real time goes by between two looks, and the time of
 * the test stays where it is. With no deadline: see waiting.js.
 */
export async function untilInRealTime(condition, what) {
  const done = note(what);
  try {
    while (!(await condition())) await realPause(5);
  } finally {
    done();
  }
}

/**
 * What this process has under way that ends by itself: programs, files, and timers that are not `unref`. The close
 * of a FileHandle, as at the end of `fs.promises.readFile`, is a CloseReq of its own.
 */
const underWay = () => process.getActiveResourcesInfo().filter((what) => ['ProcessWrap', 'FSReqCallback', 'FSReqPromise', 'CloseReq', 'Timeout'].includes(what));
export const programRuns = () => underWay().includes('ProcessWrap');

/**
 * Waits until nothing is under way in this process any more, so that nothing that a test began goes on in
 * the next one. `meanwhile` runs again and again until then. With no deadline: see waiting.js.
 */
export async function untilAtRest(meanwhile = () => {}) {
  let busy = [];
  const done = note(() => `nothing to be under way in this process any more; under way: ${busy}`);
  try {
    // Between two steps of the same work there can be a turn with nothing in it.
    for (let quiet = 0; quiet < 20; ) {
      await new Promise((resolve) => setImmediate(resolve));
      busy = underWay();
      quiet = busy.length > 0 ? 0 : quiet + 1;
      if (busy.length === 0) continue;
      await realPause(10);
      meanwhile();
    }
  } finally {
    done();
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
