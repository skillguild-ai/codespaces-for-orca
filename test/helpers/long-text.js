// Gives one function of the core a long text, in a process of its own, since a function that takes too long
// lets nothing else in its process go on, such as a time limit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { text } from 'node:stream/consumers';
import { noted } from './waiting.js';

const SECONDS = 15;
/** Ends the process when all its threads together have computed for SECONDS: a thread of its own goes on when the function does not. */
const WATCH = `setInterval(() => { const { user, system } = process.cpuUsage(); if (user + system > ${SECONDS * 1e6}) process.kill(process.pid, 'SIGKILL'); }, 100);`;
const PROGRAM = `
  import { Worker } from 'node:worker_threads';
  import { text } from 'node:stream/consumers';
  new Worker(${JSON.stringify(WATCH)}, { eval: true }).unref();
  const [, file, name] = process.argv;
  const core = await import(file);
  process.stdout.write(JSON.stringify(core[name](await text(process.stdin))));
`;

/**
 * What `name` of core/<file> gives for the text. WATCH ends it after 15 seconds of computing: that is not
 * the time on the clock, so a busy computer makes no test red. One that sleeps is a hang (waiting.js).
 */
export async function answerFor(file, name, long) {
  const started = spawn(process.execPath, ['--input-type=module', '-e', PROGRAM, new URL(`../../core/${file}`, import.meta.url).href, name], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const ended = new Promise((resolve, reject) => started.on('error', reject).on('close', (code, signal) => resolve({ code, signal })));
  started.stdin.on('error', () => {}); // it can be dead already
  started.stdin.end(long);
  const [said, { code, signal }] = await noted(Promise.all([text(started.stdout), ended]), `the end of ${name} of core/${file} with ${long.length} characters`);
  assert.equal(signal, null, `${name} was not done with ${long.length} characters after ${SECONDS} seconds of computing`);
  assert.equal(code, 0, `${name} ended with an error`);
  return JSON.parse(said);
}
