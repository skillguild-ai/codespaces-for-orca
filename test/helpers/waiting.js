// What the tests wait for. A wait of the helpers has no deadline: it ends when its condition holds,
// so a slow or busy computer never turns a right answer into a failure. A test that would wait for ever
// is stopped by one limit around the whole run (the guard): a run stopped that way is a hang, not a
// failed check. So that a hang still says where it is, each wait notes here what it waits for.
//
// - `npm test` runs test/run.js. It gives every test process a folder in CODESPACES_FOR_ORCA_NOTES, and
//   each process keeps its open notes in a file there, written before the wait goes on. When the run is
//   stopped, run.js prints them once the runner has ended. That works also for a test process that is
//   blocked, or that waits for a blocked child: what they wait for was written before.
// - Without that folder, as in a run of one file with plain `node`, the process prints its notes itself
//   when it gets SIGTERM or SIGINT, before it ends.
// - A wait that has gone on for a minute is also told at once on the error output. That is a message
//   only: the wait goes on.
import fs from 'node:fs';
import path from 'node:path';

// The real timers, also while a test has stopped those of node:test (clock.js).
const realTimeout = globalThis.setTimeout;
const realClear = globalThis.clearTimeout;
/** After so long a wait is told while it goes on. It decides nothing. */
const TELL_AFTER_MS = 60_000;

const NOTES = process.env.CODESPACES_FOR_ORCA_NOTES;
const notesFile = NOTES ? path.join(NOTES, `${process.pid}.json`) : null;

const open = new Set();
const atStop = new Set();
let stopped = false;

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

/** The open notes into their file: whole at every moment, and gone when nothing waits. A stop keeps what it found. */
function keep() {
  if (!notesFile || stopped) return;
  try {
    if (open.size === 0) {
      fs.rmSync(notesFile, { force: true });
    } else {
      const beside = `${notesFile}.new`;
      fs.writeFileSync(beside, JSON.stringify([...open].map((note) => textOf(note.what))));
      fs.renameSync(beside, notesFile);
    }
  } catch {} // the folder is gone: run.js has ended
}

function onSignal(signal) {
  if (!stopped) {
    keep(); // with the texts as they are now
    stopped = true;
    // Under run.js, run.js tells the notes, once the runner has ended.
    if (!notesFile && open.size > 0) {
      tell(`\nThe run was stopped (${signal}) while a test still waited. That is a hang, not a failed check.\n${stillWaitingFor().join('\n')}\n`);
    }
    for (const entry of [...atStop]) {
      atStop.delete(entry);
      try {
        entry.work();
      } catch {} // the next one still runs
    }
  }
  // With no other listener the signal would not end the process any more: then it ends as it would have.
  if (process.listenerCount(signal) === 1) {
    process.removeListener(signal, onSignal);
    process.kill(process.pid, signal);
  }
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, onSignal);
  process.on('exit', () => {
    if (notesFile && !stopped) fs.rmSync(notesFile, { force: true });
  });
}

/** Notes that `what` (a text, or a function that gives one) is waited for, until the function it gives is called. */
export function note(what) {
  listen();
  const entry = { what };
  open.add(entry);
  keep();
  const teller = realTimeout(() => {
    if (open.has(entry)) {
      tell(`still waiting, after a minute, for: ${textOf(what)}\n`);
      keep(); // the text of a function may have changed
    }
  }, TELL_AFTER_MS);
  teller.unref(); // it keeps no process alive and counts for nothing that is under way
  return () => {
    if (!open.delete(entry)) return;
    realClear(teller);
    keep();
  };
}

/** The promise, with `what` noted as waited for until it is settled. */
export function noted(promise, what) {
  const done = note(what);
  return Promise.resolve(promise).finally(done);
}

/**
 * Runs `work` once, synchronously, when this process gets SIGTERM or SIGINT, such as to end a process group that
 * a helper started. Gives the function that takes it back.
 */
export function onStop(work) {
  listen();
  const entry = { work };
  atStop.add(entry);
  return () => atStop.delete(entry);
}

/**
 * Ends the process group of `pid` at once: when the test is over (`t`), and when the run is stopped. Gives the
 * function that ends it now and takes both back, for when the group is done.
 */
export function endsWithTheRun(t, pid, atEnd) {
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {} // it is gone
  };
  const disarm = onStop(end);
  atEnd(t, end);
  return () => {
    disarm();
    end();
  };
}

/**
 * Waits, noted and with no deadline, until no process of the group `pgid` is left, a zombie of another parent
 * included (macOS answers EPERM for a group left only as one). For a group that ends by itself once it is stopped,
 * such as a test run whose test process still does its own stop work after its wrapper ended: a kill then would
 * cut that work short. A group that blocks on purpose never ends this way, and is killed instead.
 */
export function groupEnds(pgid, what) {
  const isThere = () => {
    try {
      process.kill(-pgid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      if (error.code === 'EPERM') return true;
      throw error;
    }
  };
  const gone = new Promise((resolve, reject) => {
    const look = () => {
      try {
        if (!isThere()) return resolve();
      } catch (error) {
        return reject(error);
      }
      realTimeout(look, 10); // the next look; it decides nothing
    };
    look();
  });
  return noted(gone, what);
}

/**
 * Runs a program to its end, as spawnSync did, but without blocking this process: a wait for it is noted, and
 * a stop still finds this process able to act. `input` is written and the input closed. Gives
 * { status, signal, stdout, stderr }.
 */
export async function runToEnd(command, args, { input = '', ...options } = {}) {
  const { spawn } = await import('node:child_process');
  const child = spawn(command, args, { ...options, stdio: 'pipe' });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => (said[name] += text));
  child.stdin.on('error', () => {}); // nobody has to read it
  child.stdin.end(input);
  const [status, signal] = await noted(
    new Promise((resolve, reject) => child.once('error', reject).once('close', (...ended) => resolve(ended))),
    `the end of ${[command, ...args].join(' ')}`,
  );
  return { status, signal, ...said };
}
