// For a fixture that owns groups and cleans them up at a stop: with FIXTURE_HOLD_STOP (a named pipe), the
// stop work of this process is held before any other work, until the test lets it go: by a byte into that pipe,
// or by being gone. So a test can let the wrapper exit while the stop work still waits, and only then let it go.
// The test holds the pipe open for writing from before the run starts (`holdsRelease`): its end, also by a kill
// that leaves it no stop work, lets the hold go too. The hold is hold.js, a child that the stop work waits for;
// it answers a probe (see there). Call holdStopWork before anything else arms a stop work, so that it runs
// first. It marks stop-held and stop-released.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { onStop } from '../../helpers/waiting.js';
import { mark } from './mark.js';

const HOLD = fileURLToPath(new URL('./hold.js', import.meta.url));

export function holdStopWork() {
  const fifo = process.env.FIXTURE_HOLD_STOP;
  if (!fifo) return;
  onStop(() => {
    mark('stop-held');
    spawnSync(process.execPath, [HOLD, fifo], { stdio: 'ignore' }); // ends once the test lets go, or is gone
    mark('stop-released');
  });
}

/**
 * A blocking read of the named pipe, opened without waiting for a writer: for a moment this process is a writer
 * itself, so the open returns at once; once that is closed, a read ends on a byte, or on the end of the last
 * writer, also of one that was gone before.
 */
export function openToWait(fifo) {
  const own = fs.openSync(fifo, 'r+');
  const waiting = fs.openSync(fifo, 'r');
  fs.closeSync(own);
  return waiting;
}

/** Waits, without blocking this process, until a byte comes into the named pipe, or no writer is left. */
export function letGo(fifo) {
  const waiting = openToWait(fifo);
  return new Promise((resolve) => fs.read(waiting, Buffer.alloc(1), 0, 1, null, () => resolve()));
}

/**
 * The test's side: holds the named pipe open for writing (and for reading, so that the open waits for nobody)
 * until the end of the test. `release()` lets a hold go.
 */
export function holdsRelease(t, fifo, atEnd) {
  const fd = fs.openSync(fifo, 'r+');
  let open = true;
  atEnd(t, () => {
    if (open) fs.closeSync(fd);
    open = false;
  });
  return {
    fd,
    release: () => fs.writeSync(fd, 'g'),
  };
}
