// Tests of the stand-in for `sleep` of helpers/own-sleep.js, through its interface: watchOwnSleep(folder, hanging,
// notes) gives run(spawn), calls() and assertNone(script). While a script is being started, the stand-in waits as
// long as the runs file has a "starting" line. Here the creator, the process that called watchOwnSleep, dies inside
// spawn(), so that line stays: a stand-in that it started must still end, once its creator is gone.
//
// The stand-in finds `grep` first in a folder of this test, where a grep notes each look for "starting" and then
// runs the real one. So the test can tell a stand-in that still waits from one that ended, by events: once the
// creator is gone, at most one look can still be under way; two more looks mean that the wait goes on without it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const CREATOR = fileURLToPath(new URL('./fixtures/own-sleep/dies-in-spawn.js', import.meta.url));
const GREP = ['/usr/bin/grep', '/bin/grep'].find((file) => fs.existsSync(file));
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
const linesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);

/** Whether a process is there: false when it is gone, or left only as a zombie that macOS will not signal. */
function isThere(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EPERM') return false;
    throw error;
  }
}

test('a stand-in sleep that waits for a start ends once its creator is gone, also when that one died inside spawn()', async (t) => {
  const root = fs.realpathSync(await temporaryFolder(t));
  const at = (...names) => path.join(root, ...names);
  const [folder, greps, notes] = [at('bin'), at('greps'), at('notes')];
  for (const each of [folder, greps, notes]) fs.mkdirSync(each);
  const looks = at('looks');
  const mark = at('stand-in');
  // The grep of the stand-in. It notes a look for "starting", and it ends the stand-in, its parent, once this test
  // process is gone: so a stand-in that waits for ever still ends after a hard kill of this test.
  fs.writeFileSync(path.join(greps, 'grep'), `#!/bin/sh
case " $* " in *" starting "*) echo look >> ${quoted(looks)} ;; esac
kill -0 ${process.pid} 2>/dev/null || { kill -s KILL "$PPID"; exit 2; }
exec ${quoted(GREP)} "$@"
`, { mode: 0o755 });

  // The creator is in the group of this test, so a stop of the run reaches it too; it kills itself in any case.
  const creator = spawn(process.execPath, [CREATOR, folder, at('hanging'), notes, `${greps}:${folder}:/usr/bin:/bin`, mark], { stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  creator.stderr.setEncoding('utf8').on('data', (text) => (said += text));
  // The stand-in, once its pid is known: ended at a stop of the run and at the end of the test.
  const endStandIn = () => {
    if (!fs.existsSync(mark)) return;
    try {
      process.kill(Number(fs.readFileSync(mark, 'utf8')), 'SIGKILL');
    } catch {} // it is gone
  };
  const disarm = onStop(endStandIn);
  atEnd(t, () => {
    disarm();
    endStandIn();
  });

  const [code, signal] = await noted(new Promise((resolve) => creator.once('close', (...ended) => resolve(ended))), 'the end of the creator');
  assert.deepEqual([code, signal], [null, 'SIGKILL'], `the creator killed itself inside spawn(): ${said}`);
  const runs = path.join(notes, 'own sleep runs');
  assert.deepEqual(linesOf(runs), ['starting'], 'the runs file still says that a start is under way');
  assert.ok(fs.existsSync(mark), 'the creator started the stand-in before it died');
  const standIn = Number(fs.readFileSync(mark, 'utf8'));

  // The creator is gone now. A look that began before may still end; two more mean that the stand-in waits on.
  const before = linesOf(looks).length;
  await until(() => !isThere(standIn) || linesOf(looks).length >= before + 2, `the stand-in ${standIn} to end, or to look for "starting" twice more`);
  const after = linesOf(looks).length - before;
  assert.ok(after < 2, `the stand-in ${standIn} still waits for a start whose creator is gone: ${after} more looks for "starting" since`);
  assert.ok(!isThere(standIn), `the stand-in ${standIn} has ended`);
});
