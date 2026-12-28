// For a fixture that owns groups and cleans them up at a stop: with FIXTURE_HOLD_STOP (a named pipe), the
// stop work of this process is held before any other work, until the test opens that pipe for writing. So a
// test can let the wrapper exit while the stop work still waits, and only then let it go. Call it before
// anything else arms a stop work, so that it runs first. It marks stop-held and stop-released.
import fs from 'node:fs';
import { onStop } from '../../helpers/waiting.js';
import { mark } from './mark.js';

export function holdStopWork() {
  const fifo = process.env.FIXTURE_HOLD_STOP;
  if (!fifo) return;
  onStop(() => {
    mark('stop-held');
    fs.closeSync(fs.openSync(fifo, 'r')); // blocks until the test opens the pipe for writing
    mark('stop-released');
  });
}

/** The test's side: lets the held stop work go, once it is held. */
export async function releaseStopWork(fifo) {
  const handle = await fs.promises.open(fifo, 'w'); // done when the stop work has opened it for reading
  await handle.close();
}
