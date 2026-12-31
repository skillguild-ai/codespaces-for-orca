// Loaded into the tool server before its own code (node --import): the clock of the small GitHub, which
// the test can move, stands in for the clock of the computer. `Date`, the timers of node:timers and
// node:timers/promises and `AbortSignal.timeout` go by it. The program itself knows nothing of this.
//
// This clock goes on as the real one does. Beside that it moves when the test says so. And while the
// test lets the time fly (the file "time flies"), a wait is skipped: when the server does nothing but wait
// for a timer, no program that it started and no work on a file is under way, the clock jumps there. It does
// so only after some looks in a row in which nothing at all happened: server-clock.test.js.
import { createHook, executionAsyncId } from 'node:async_hooks';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import timers from 'node:timers';
import promises from 'node:timers/promises';
import { promisify } from 'node:util';
import { filesIn } from './github-files.js';

const files = filesIn(new URL(import.meta.url).searchParams.get('folder'));
const now = () => files.now().getTime();
const { setInterval: realInterval } = globalThis;
const LOOK_MS = 5;
const IDLE_LOOKS = 4; // so many in a row after the last thing that happened, before a jump

globalThis.Date = class Date extends globalThis.Date {
  constructor(...given) {
    super(...(given.length > 0 ? given : [now()]));
  }
  static now() {
    return now();
  }
};

const pending = new Set();
class Timer {
  constructor(work, ms, again) {
    this.ms = Math.max(1, Number(ms) || 0);
    Object.assign(this, { work, again, isRef: true });
    this.refresh();
  }
  refresh() {
    this.at = now() + this.ms;
    pending.add(this);
    keepAlive();
    return this;
  }
  ref() {
    this.isRef = true;
    keepAlive();
    return this;
  }
  unref() {
    this.isRef = false;
    keepAlive();
    return this;
  }
  hasRef() {
    return this.isRef;
  }
  close() {
    pending.delete(this);
    keepAlive();
    return this;
  }
  [Symbol.dispose]() {
    this.close();
  }
}

// Node 26 does not list a readFile in getActiveResourcesInfo(), so the work on files is counted here: it is
// under way from its `init` to its `after`. And whatever happens, such as a new line on the standard input,
// is noted: Node tells of each callback that it runs.
const onFiles = new Set();
let happened = false;
let lookId = null;
createHook({
  init(id, type) {
    if (type.startsWith('FSREQ')) onFiles.add(id);
    happened = true;
  },
  before(id) {
    if (id !== lookId) happened = true;
  },
  after: (id) => void onFiles.delete(id),
  destroy: (id) => void onFiles.delete(id),
}).enable();
// Track spawned child processes until `close` fires: once a child exits, `ProcessWrap` can disappear while its
// stdout/stderr pipes are still open (e.g. a descendant inherited them), before `child.on('close')` runs.
const openChildren = new Set();
const realSpawn = childProcess.spawn;
childProcess.spawn = function spawn(...given) {
  const child = realSpawn.apply(this, given);
  if (!child.pid) return child;
  let closed = false;
  const done = () => {
    closed = true;
    openChildren.delete(child);
  };
  const realRef = child.ref?.bind(child);
  const realUnref = child.unref?.bind(child);
  if (realRef && realUnref) {
    child.ref = () => {
      if (!closed) openChildren.add(child);
      return realRef();
    };
    child.unref = () => {
      openChildren.delete(child);
      return realUnref();
    };
  }
  openChildren.add(child);
  child.once('close', done);
  return child;
};

const isIdle = () =>
  onFiles.size === 0 &&
  openChildren.size === 0 &&
  !process.getActiveResourcesInfo().some((what) => /Req|ProcessWrap|WriteWrap|Immediate/.test(what));

const LOOK_OBSERVER = Symbol.for('codespaces-for-orca.server-clock.onLook');

let idle = 0;
const looking = realInterval(() => {
  lookId = executionAsyncId();
  const at = now();
  const due = [...pending].filter((timer) => timer.at <= at).sort((one, other) => one.at - other.at);
  for (const timer of due) {
    if (!pending.has(timer)) continue; // one before it took it away
    if (timer.again) timer.refresh();
    else timer.close();
    timer.work();
  }
  const wasHappened = happened;
  const wasIdle = isIdle();
  idle = due.length === 0 && !wasHappened && wasIdle ? idle + 1 : 0;
  happened = false;
  // What does not keep the server alive, or comes again and again, is nothing that somebody waits for.
  const waits = [...pending].filter((timer) => timer.isRef && !timer.again).map((timer) => timer.at - at);
  const jumped = idle >= IDLE_LOOKS && waits.length > 0 && files.marked('time flies');
  if (jumped) {
    idle = 0;
    files.advance(Math.max(0, Math.min(...waits)));
  }
  const observe = globalThis[LOOK_OBSERVER];
  if (observe) {
    observe({
      due: due.length,
      happened: wasHappened,
      onFiles: onFiles.size,
      isIdle: wasIdle,
      hasProcessWrap: process.getActiveResourcesInfo().includes('ProcessWrap'),
      idle,
      jumped,
      at,
    });
  }
}, LOOK_MS);
// While the test lets the time fly only up to an answer (the file "time flies until an answer"), the next thing that the
// server writes ends the flight before it is written: the clock then stands where it was when that answer went out.
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (...given) => {
  if (files.marked('time flies until an answer')) {
    files.unmark('time flies until an answer');
    files.unmark('time flies');
  }
  return write(...given);
};
function keepAlive() {
  if ([...pending].some((timer) => timer.isRef)) looking.ref();
  else looking.unref();
}
keepAlive();

const later = (ms, value, { signal, ref = true } = {}) =>
  new Promise((resolve, reject) => {
    const stop = () => reject(Object.assign(new Error('The operation was aborted', { cause: signal.reason }), { name: 'AbortError', code: 'ABORT_ERR' }));
    if (signal?.aborted) return stop();
    const timer = new Timer(() => {
      signal?.removeEventListener('abort', aborted);
      resolve(value);
    }, ms);
    function aborted() {
      timer.close();
      stop();
    }
    signal?.addEventListener('abort', aborted, { once: true });
    if (!ref) timer.unref();
  });
const setTimeout = (work, ms, ...given) => new Timer(() => work(...given), ms);
setTimeout[promisify.custom] = later;
const setInterval = (work, ms, ...given) => new Timer(() => work(...given), ms, true);
const { clearTimeout: realClear } = globalThis;
const clear = (timer) => (timer instanceof Timer ? void timer.close() : realClear(timer));

const ours = { setTimeout, setInterval, clearTimeout: clear, clearInterval: clear };
Object.assign(globalThis, ours);
Object.assign(timers, ours);
promises.setTimeout = later;
syncBuiltinESMExports();
AbortSignal.timeout = (ms) => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms).unref();
  return controller.signal;
};
