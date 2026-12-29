// The clock of the tests of the tool server (helpers/server-clock.js) skips a wait only when the program does
// nothing else. If it jumped too early, a call that has just begun would say "Under way for 45 seconds". The
// programs here have nothing of the plugin in them: a timer of 45 seconds, and what goes on beside it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { filesIn } from './helpers/github-files.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const test = it;
const LIMIT = 45_000;

/**
 * Runs a program under the clock, while the time flies. It writes "begun" itself, and "rang" when its timer of 45 seconds
 * is over; `sayAt(word)` writes the word with the time of its clock. With `clockRuns: false` the clock stands until
 * `letRun()`: then only a jump moves it.
 */
async function run(t, body, { clockRuns = true } = {}) {
  const root = await temporaryFolder(t);
  const files = filesIn(path.join(root, 'small github'));
  files.create({}, Date.parse('2026-12-22T17:00:00.000Z'));
  if (clockRuns) files.letClockRun();
  files.mark('time flies');
  const [program, slow] = [path.join(root, 'program.mjs'), path.join(root, 'slow')];
  execFileSync('/usr/bin/mkfifo', [slow]); // who reads it waits until somebody writes
  fs.writeFileSync(path.join(root, 'quick'), 'quick\n');
  fs.writeFileSync(program, `
import fs from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
const [slow, quick] = ${JSON.stringify([slow, path.join(root, 'quick')])};
const say = (word) => fs.writeSync(1, word + '\\n');
const sayAt = (word) => say(word + ' ' + Date.now());
const limit = () => setTimeout(() => say('rang'), ${LIMIT});
${body}
`);
  const clock = new URL('./helpers/server-clock.js', import.meta.url);
  clock.searchParams.set('folder', path.join(root, 'small github'));
  const child = spawn(process.execPath, ['--import', clock.href, program], { stdio: ['pipe', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.setEncoding('utf8').on('data', (text) => (said += text));
  child.stdin.on('error', () => {});
  const gone = new Promise((resolve) => child.once('close', resolve));
  atEnd(t, async () => {
    child.kill('SIGKILL');
    await gone;
  });
  const real = Date.now();
  const from = files.now().getTime();
  return {
    child, slow,
    says: (word) => until(() => said.includes(word), `the program says "${word}"`),
    has: (word) => said.includes(word),
    /** What it said, word by word. */
    said: () => said.split('\n').filter(Boolean).map((line) => line.split(' ')[0]),
    /** The time of its clock that it said with this word. */
    at: (word) => Number(said.split('\n').find((line) => line.startsWith(`${word} `))?.split(' ')[1]),
    /** The time of the clock now. */
    clock: () => files.now().getTime(),
    letRun: () => files.letClockRun(),
    /** How far the clock went beside the time that really passed. */
    jumped: () => files.now().getTime() - from - (Date.now() - real),
  };
}

describe('the clock of the tool server in the tests', { concurrency: 2 }, () => {
  test('a program that only waits: the wait is skipped', async (t) => {
    const one = await run(t, "limit(); say('begun');");
    await one.says('rang');
    assert.ok(one.jumped() > LIMIT / 2, `it jumped ${one.jumped()} ms`);
  });

  for (const [what, read] of [
    ['readFile of node:fs/promises', 'readFile(slow)'],
    ['readFile of node:fs', 'new Promise((resolve) => fs.readFile(slow, resolve))'],
  ]) {
    test(`one ${what} that takes long: no jump before its end, and one after it`, async (t) => {
      const one = await run(t, `limit(); const work = ${read}; sayAt('begun'); await work; sayAt('read');`, { clockRuns: false });
      await one.says('begun');
      const armed = one.at('begun');
      // At least a second of real time, in which the clock looks again and again. It stands: only a jump could move it.
      await pause(1_000);
      assert.deepEqual([one.has('read'), one.has('rang')], [false, false], 'no jump while a file was read');
      assert.equal(one.clock(), armed, 'the clock stood while the file was read');
      fs.writeFileSync(one.slow, 'now\n');
      await one.says('read');
      assert.equal(one.at('read'), armed, 'the clock stood up to the end of the read');
      one.letRun(); // so that the timer rings also without a jump, and nothing waits for ever
      await one.says('rang');
      assert.deepEqual(one.said(), ['begun', 'read', 'rang'], 'it rang after the end of the read');
    });
  }

  test('many of them, one after the other, after it stood idle for a while: no jump', async (t) => {
    const one = await run(t, `
process.stdin.once('data', async () => {
  limit();
  sayAt('begun');
  const end = performance.now() + 3_000;
  while (performance.now() < end) await readFile(quick, 'utf8');
  sayAt('read');
});
say('idle');`, { clockRuns: false });
    await one.says('idle');
    await pause(500); // at least so long that its last looks found nothing to do
    one.child.stdin.write('go\n');
    await one.says('read');
    assert.equal(one.at('read'), one.at('begun'), 'the clock stood while files were read');
    one.letRun(); // so that the timer rings also without a jump, and nothing waits for ever
    await one.says('rang');
    // A jump while it read would go to the timer, so it would ring before the reading is over.
    assert.deepEqual(one.said(), ['idle', 'begun', 'read', 'rang'], 'no jump while files were read');
  });
});
