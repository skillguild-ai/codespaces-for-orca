// What the tests wait for. A wait of the helpers has no deadline: it ends when its condition holds,
// so a slow or busy computer never turns a right answer into a failure. A test that would wait for ever
// is stopped by one limit around the whole run (the guard): a run stopped that way is a hang, not a
// failed check. So that a hang still says where it is, each wait notes here what it waits for.
//
// - When the process gets SIGTERM or SIGINT, it prints what it still waits for, before it ends.
// - `node --test` runs each file in a process of its own, and when the guard stops the run, that
//   process loses its output together with the runner. So a wait that has gone on for a minute is also
//   told at once on the error output, where the runner shows it. That is a message only: the wait goes on.
import fs from 'node:fs';

// The real timers, also while a test has stopped those of node:test (clock.js).
const realTimeout = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
/** After so long a wait is told while it goes on. It decides nothing. */
const TELL_AFTER_MS = 60_000;

const open = new Set();

const textOf = (what) => {
  try {
    return String(typeof what === 'function' ? what() : what);
  } catch (error) {
    return `(the note cannot be read: ${error.message})`;
  }
};
const tell = (text) => {
  try {
    fs.writeSync(2, text);
  } catch {} // nowhere to tell it
};

/** What is still waited for, one line each. */
export const stillWaitingFor = () => [...open].map((note) => `still waiting for: ${textOf(note.what)}`);

function onStop(signal) {
  if (open.size > 0) {
    tell(`\nThe run was stopped (${signal}) while a test still waited. That is a hang, not a failed check.\n${stillWaitingFor().join('\n')}\n`);
  }
  // With no other listener the signal would not end the process any more: then it ends as it would have.
  if (process.listenerCount(signal) === 1) {
    process.removeListener(signal, onStop);
    process.kill(process.pid, signal);
  }
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, onStop);
}

/** Notes that `what` (a text, or a function that gives one) is waited for, until the function it gives is called. */
export function note(what) {
  listen();
  const entry = { what };
  open.add(entry);
  const teller = realTimeout(() => {
    if (open.has(entry)) tell(`still waiting, after a minute, for: ${textOf(what)}\n`);
  }, TELL_AFTER_MS);
  teller.unref(); // it keeps no process alive and counts for nothing that is under way
  return () => {
    open.delete(entry);
    realClear(teller);
  };
}

/** The promise, with `what` noted as waited for until it is settled. */
export function noted(promise, what) {
  const done = note(what);
  return Promise.resolve(promise).finally(done);
}
