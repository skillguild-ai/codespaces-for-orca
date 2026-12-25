// Real terminals for the tests that look at them, by `script` of util-linux. Only for Linux.
//
// The keeper looks at all terminals of the computer, and test files run side by side. So each
// terminal of Orca that is opened here carries ELSEWHERE as its pane key; one that needs a pane key
// of its own takes ELSEWHERE as its address. A test that must not see the terminals of other files
// gives its own neither of the two, and lets its Orca name an agent with both: then all the others
// have an agent in them, whenever they come and go.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atEnd, temporaryFolder, until } from './world.js';

export const ELSEWHERE = 'of-another-test';
/** Linux shows the name of a process in brackets in the middle of a line. */
export const STRANGE_NAME = 'a\n) S 1 (b) ';
export const newAddress = () => `term_${randomUUID()}`;
/**
 * For `start`: while the program runs, or while the shell waits for it in the background, the
 * standard input of the shell is not its terminal.
 */
export const INPUT_ELSEWHERE = { before: 'exec 5<&0 </dev/null;', behind: '; exec 0<&5 5<&-' };
export const WAITS_WITH_INPUT_ELSEWHERE = { before: 'exec 5<&0 </dev/null;', behind: '& wait; exec 0<&5 5<&-' };

const quoted = (text) => `$'${text.replace(/[\\']/g, '\\$&').replaceAll('\n', '\\n')}'`;

/**
 * A terminal of Orca with this address and pane key, or, without an address, one of somebody else.
 * Its first process is `cat`, which reads what is typed, or `shell`: a bash that waits for
 * commands and gives each program a process group of its own. `beside` runs next to it.
 */
export async function openTerminal(t, address, { pane = ELSEWHERE, beside = '', shell = '' } = {}) {
  const folder = await temporaryFolder(t);
  const env = { ...process.env, SHELL: '/bin/sh', BESIDE: beside, FIRST: shell, HISTFILE: '' };
  delete env.ORCA_TERMINAL_HANDLE;
  delete env.ORCA_PANE_KEY;
  if (address) Object.assign(env, { ORCA_TERMINAL_HANDLE: address }, pane && { ORCA_PANE_KEY: pane });
  const child = spawn('script', ['-qfec', `
if [ -n "$BESIDE" ]; then "$BESIDE" -c "while :; do sleep 1; done" & fi
echo "first $$ $(tty)"
if [ -n "$FIRST" ]; then exec "$FIRST" --norc --noprofile -i; fi
exec cat`, '/dev/null'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
  atEnd(t, () => child.kill('SIGKILL'));
  child.stdin.on('error', () => {});
  let shown = '';
  child.stdout.setEncoding('utf8').on('data', (text) => (shown += text));
  const [, first, device] = await until(() => /first (\d+) (\/dev\/pts\/\d+)/.exec(shown), 'the terminal to say its name');

  // Everything in it is gone before the next test looks.
  atEnd(t, () => until(() => {
    const left = fs.readdirSync('/proc').filter((pid) => {
      try {
        const [state, , , session] = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
        return session === first && state !== 'Z';
      } catch {
        return false; // no process, or it ended meanwhile
      }
    });
    for (const pid of left) {
      try {
        process.kill(Number(pid), 'SIGKILL');
      } catch {} // it is gone
    }
    return left.length === 0;
  }, `the programs in ${device} to end`));

  let count = 0;
  const type = (text) => child.stdin.write(text);
  const happens = (file, what) => until(() => fs.existsSync(file), `${what} in ${device}, which shows: ${shown.slice(-500)}`);
  /** Waits until the shell itself takes a command. */
  const prompt = async () => {
    const mark = path.join(folder, `prompt-${(count += 1)}`);
    type(`: > ${quoted(mark)}\n`);
    await happens(mark, 'the shell to take a command');
  };
  /**
   * Types a command that runs a program, and waits until it runs. `before` and `behind` stand
   * around it, such as "exec" and "&". The program is a script. With `by`, a copy of bash with this
   * name runs it, as `node` runs the file of a tool: then its command line begins with these two.
   * Gives a function that ends it.
   */
  const start = async ({ name = 'program', by = '', before = '', behind = '' } = {}) => {
    const own = path.join(folder, `program-${(count += 1)}`);
    const [file, started, ended] = [path.join(own, name), `${own}-started`, `${own}-ended`];
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (by) fs.copyFileSync('/bin/bash', path.join(own, by));
    fs.writeFileSync(file, `#!/bin/sh\n: > '${started}'\nwhile [ ! -e '${ended}' ]; do sleep 0.1; done\n`, { mode: 0o755 });
    type(`${before} ${by && quoted(path.join(own, by))} ${quoted(file)} ${behind}\n`);
    await happens(started, 'the program to run');
    return async () => {
      fs.writeFileSync(ended, '');
      await prompt();
    };
  };
  /**
   * Ends the first process alone. What it left in the background lives on, and the terminal stays,
   * because `script`, which would close it, is stopped before.
   */
  const loseFirst = async () => {
    const stateOf = (pid) => {
      try {
        return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '')[0];
      } catch {
        return 'gone';
      }
    };
    child.kill('SIGSTOP');
    await until(() => stateOf(child.pid) === 'T', '`script` to stand still');
    process.kill(Number(first), 'SIGKILL');
    await until(() => ['Z', 'gone'].includes(stateOf(first)), `the first process of ${device} to end`);
    assert.ok(fs.existsSync(device), `${device} is still there`);
  };
  if (shell) await prompt();
  return { address, device, type, prompt, start, loseFirst };
}

/**
 * A process that leads a session of its own without a terminal, as after `setsid`, with Orca's names
 * for a terminal in its environment. `device` is the terminal of others that it has as its standard input.
 */
export function openApart(t, address, { pane = ELSEWHERE, device } = {}) {
  const env = { ...process.env, ORCA_TERMINAL_HANDLE: address };
  delete env.ORCA_PANE_KEY;
  if (pane) env.ORCA_PANE_KEY = pane;
  const input = device ? fs.openSync(device, fs.constants.O_RDONLY | fs.constants.O_NOCTTY) : 'ignore';
  const child = spawn('sleep', ['600'], { env, detached: true, stdio: [input, 'ignore', 'ignore'] });
  if (device) fs.closeSync(input);
  atEnd(t, () => child.kill('SIGKILL'));
}

/**
 * A bash whose environment nobody but root can read, as that of another user: Linux closes it for a
 * program that may be run and not read. For `shell`. It does not hold against root.
 */
export function closedShell(file) {
  fs.copyFileSync('/bin/bash', file);
  fs.chmodSync(file, 0o111);
  return file;
}
