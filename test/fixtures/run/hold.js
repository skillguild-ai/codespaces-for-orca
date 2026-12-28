// node hold.js <named pipe>
// The hold of hold-stop.js: it ends once a byte comes into the pipe, or once no writer of it is left (the test
// that would let it go is gone, also by a kill). Only this thread reads the pipe, and never waits in a read: a look
// reads without waiting, again and again and on SIGUSR2. A byte, or the end (no writer left), ends the hold; EAGAIN
// means that a writer is there and has not let go. A second reader that waited in a read could take the end from a
// look on macOS, and then hold for ever. The watch of the event loop does not see the end of a named pipe on macOS,
// so it is not used either. It marks stop-holding.json with its pid once it holds. On SIGUSR2 it looks at once, and
// marks stop-still-held.json when it still holds.
import fs from 'node:fs';
import { mark } from './mark.js';

const fifo = process.argv[2];
const looking = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); // waits for no writer

/** One look: ends this process when it is let go or no writer is left. Gives true when it still holds. */
function holds() {
  try {
    fs.readSync(looking, Buffer.alloc(1)); // 1: let go; 0: no writer is left
  } catch (error) {
    if (error.code === 'EAGAIN') return true; // a writer is there, and has not let go
    throw error;
  }
  process.exit(0);
}

setInterval(holds, 20); // the look comes again and again; it decides nothing
process.on('SIGUSR2', () => {
  if (holds()) mark('stop-still-held');
});
mark('stop-holding');
