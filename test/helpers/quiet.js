// Whether the work of this process is quiet: no work on a file is under way, and no program runs but those that a
// test holds on purpose. process.getActiveResourcesInfo() can leave out a read that waits for a thread of the pool,
// so each request on a file is counted here from its start to its end, as server-clock.js does in the tool server.
import { createHook } from 'node:async_hooks';
import { realPause } from './clock.js';
import { note } from './waiting.js';

const onFiles = new Set();
createHook({
  init(id, type) {
    if (type.startsWith('FSREQ')) onFiles.add(id);
  },
  after: (id) => void onFiles.delete(id),
  destroy: (id) => void onFiles.delete(id),
}).enable();

/** So many turns in a row with nothing real under way: between two steps of the same work there can be one. */
export const QUIET_TURNS = 20;

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * No request on a file is open, and at most `held` programs run, which the test holds on purpose. The close of a
 * FileHandle, as at the end of `fs.promises.readFile`, is a CloseReq of its own, as in untilAtRest (helpers/clock.js).
 */
export function isQuiet(held = 0) {
  const busy = process.getActiveResourcesInfo().filter((what) => ['ProcessWrap', 'FSReqCallback', 'FSReqPromise', 'CloseReq'].includes(what));
  return onFiles.size === 0 && busy.every((what) => what === 'ProcessWrap') && busy.length <= held;
}

/**
 * Waits, while the timers stand still, until the work is quiet (`isQuiet`) for QUIET_TURNS turns in a row, with `held`
 * programs held on purpose. A program that a tick started has ended by then, and written itself down; a file that it
 * read has been read. `unless` ends the wait at once, such as a call that is held although it should never have come.
 * With no deadline: see waiting.js.
 */
export async function untilQuiet(what, { held = () => 0, unless = () => false } = {}) {
  const done = note(what);
  try {
    for (let quiet = 0; quiet < QUIET_TURNS && !(await unless()); ) {
      await nextTurn();
      quiet = isQuiet(held()) ? quiet + 1 : 0;
      if (quiet === 0) await realPause(5); // the end of what is under way; it decides nothing
    }
  } finally {
    done();
  }
}
