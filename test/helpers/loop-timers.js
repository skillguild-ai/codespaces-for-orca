// Whether the timers of a loop (the news, the watch) keep a process alive: the first one, and the one that
// the loop sets after a pass. Each is asked by `hasRef()` in a process of its own. The pass is driven by hand:
// no time goes by, and nothing waits for a timer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { noted } from './waiting.js';

/**
 * `start` is module code that imports the loop and starts it with `everyMs`. Gives { first, next }: what
 * `hasRef()` said of the first timer, and of the one set at the end of the first pass, and that the process
 * then ended by itself with code 0.
 */
export async function timersOf(t, { start, everyMs, what }) {
  const code = `
    const made = [];
    let second;
    const secondSet = new Promise((resolve) => (second = resolve));
    const realTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (work, ms, ...rest) => {
      const timer = realTimeout(work, ms, ...rest);
      if (ms === ${everyMs}) {
        made.push({ timer, work });
        if (made.length === 2) second();
      }
      return timer;
    };
    const tell = (said) => process.stdout.write(JSON.stringify(said) + '\\n');
    ${start}
    const [first] = made;
    tell({ first: first ? first.timer.hasRef() : 'no timer' });
    if (first) {
      clearTimeout(first.timer);
      first.work(); // the first pass, now
      // A loop that sets no next timer leaves nothing to do: the process then ends, and the test sees one line.
      secondSet.then(() => tell({ next: made[1].timer.hasRef() }));
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
  let [out, errors] = ['', ''];
  const lines = () => out.split('\n').slice(0, -1).map((line) => JSON.parse(line));
  let heard;
  const twoLines = new Promise((resolve) => (heard = resolve));
  child.stdout.setEncoding('utf8').on('data', (text) => {
    out += text;
    if (lines().length >= 2) heard();
  });
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  const ended = new Promise((resolve, reject) => child.once('error', reject).once('close', (status, signal) => resolve({ status, signal })));
  ended.catch(() => {});
  t.after(async () => {
    child.kill('SIGKILL');
    await ended.catch(() => {});
  });

  // Both lines come from a loop that works, and so does the end; a timer that keeps the process alive does not stop the lines.
  await noted(Promise.race([twoLines, ended]), `the two answers of hasRef() from a process with ${what}`);
  const said = Object.assign({}, ...lines());
  assert.equal(said.first, false, `the first timer of ${what} keeps no process alive (hasRef() is false)${errors && `\n${errors}`}`);
  assert.ok('next' in said, `${what} sets its next timer after the first pass${errors && `\n${errors}`}`);
  assert.equal(said.next, false, `the timer of ${what} that comes after the first pass keeps no process alive (hasRef() is false)`);
  // Now nothing keeps it: it ends by itself.
  assert.deepEqual(await noted(ended, `the end of a process with ${what} and nothing else`), { status: 0, signal: null }, errors);
  return said;
}
