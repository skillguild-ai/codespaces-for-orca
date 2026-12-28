// node hold.js <named pipe>
// The hold of hold-stop.js: it ends once a byte comes into the pipe, or once no writer of it is left (the test
// that would let it go is gone, also by a kill). A worker thread waits in a blocking read, because a watch of
// the event loop does not see the end of a named pipe on macOS. It marks stop-holding.json with its pid once it
// holds. On SIGUSR2 it looks first: a byte, or no writer left, ends it; else it marks stop-still-held.json.
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import { openToWait } from './hold-stop.js';
import { mark } from './mark.js';

const fifo = process.argv[2];
const waiting = openToWait(fifo);
const looking = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
const worker = new Worker(`require('node:fs').readSync(${waiting}, Buffer.alloc(1)); require('node:worker_threads').parentPort.postMessage('go');`, { eval: true });
worker.on('message', () => process.exit(0));
process.on('SIGUSR2', () => {
  try {
    fs.readSync(looking, Buffer.alloc(1)); // 1: let go; 0: no writer is left
    process.exit(0);
  } catch (error) {
    if (error.code !== 'EAGAIN') throw error; // EAGAIN: a writer is there, and has not let go
  }
  mark('stop-still-held');
});
mark('stop-holding');
