// What `npm test` runs: `node --test` with the same files and the same output, and its exit code. It adds
// one thing. A run that is stopped from outside (SIGTERM from the limit around the whole run, or SIGINT from
// Ctrl-C, both sent to the whole process group) is a hang, not a failed check. Once the runner has ended,
// this prints what each test process still waited for: helpers/waiting.js keeps those notes in files in
// the folder that this gives them. A test process cannot print them itself, because its output goes
// through the runner, which ends at the same time.
//
//   node test/run.js [arguments of node --test]    without arguments: node --test "test/**/*.test.js"
//
// `npm test` names the files itself, so that options after `npm test --` keep the same files.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const given = process.argv.slice(2);
const notes = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'codespaces-for-orca-notes-'));
const runner = spawn(process.execPath, ['--test', ...(given.length > 0 ? given : ['test/**/*.test.js'])], {
  stdio: 'inherit',
  env: { ...process.env, CODESPACES_FOR_ORCA_NOTES: notes },
});

let stoppedBy = null;
for (const signal of ['SIGTERM', 'SIGINT']) {
  // The runner gets the same signal from its process group. This one waits for it to end.
  process.on(signal, () => {
    stoppedBy ??= signal;
  });
}

/** Whether the process with this pid still runs: there, and not a zombie that its parent has not reaped yet. */
function lives(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return false; // EPERM: it is there, as another user
  }
  try {
    const state = process.platform === 'linux'
      ? fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '')[0]
      : spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()[0];
    return state !== undefined && state !== 'Z';
  } catch {
    return true; // its state cannot be read: it counts as there
  }
}

/**
 * Each test process's notes: an array of texts in <pid>.json. A held stand-in's note, held-<pid>.json, counts only
 * while that process lives: one killed while it stood holds nothing any more. One that the stop let go renames its
 * note to kept-<pid>.json first, which counts. That rename can come while this reads, so both names are tried.
 */
function stillWaitingFor() {
  const read = (name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(notes, name), 'utf8'));
    } catch {
      return null; // not there: its process removed or renamed it just then
    }
  };
  const lines = [];
  const seen = new Set();
  for (const name of fs.readdirSync(notes).filter((each) => each.endsWith('.json')).sort()) {
    const stand = /^(held|kept)-(\d+)\.json$/.exec(name);
    let texts;
    if (!stand) texts = read(name);
    else if (!seen.has(stand[2])) {
      seen.add(stand[2]);
      // kept first: once it is there, the held one is gone for good.
      texts = read(`kept-${stand[2]}.json`) ?? (lives(Number(stand[2])) ? read(`held-${stand[2]}.json`) : null);
      texts ??= read(`kept-${stand[2]}.json`); // renamed while this read
    }
    for (const text of texts ?? []) lines.push(`still waiting for: ${text}`);
  }
  return lines;
}

/**
 * Removes the notes folder, writes `text` on the error output, and exits with `code` once it is written: a pipe
 * that is read slowly gets the whole report. A reader that went away ends the wait too.
 */
let ending = false;
function end(code, text = '') {
  if (ending) return; // 'error' and 'close' can both come
  ending = true;
  // At a stop the runner can end before its test processes: one may still write its notes file while the folder
  // goes, which makes a removal fail with ENOTEMPTY. It is tried again; what is written after that finds no
  // folder, and waiting.js lets it be. A folder that stays is told, and never changes the exit code.
  try {
    fs.rmSync(notes, { recursive: true, force: true, maxRetries: 20 });
  } catch (error) {
    text += `run.js: the notes folder ${notes} could not be removed: ${error.message}\n`;
  }
  if (text === '') process.exit(code);
  process.stderr.on('error', () => process.exit(code));
  process.stderr.write(text, () => process.exit(code));
}

runner.once('error', (error) => end(1, `run.js: node --test did not start: ${error.message}\n`));
runner.once('close', (code, signal) => {
  if (!stoppedBy) {
    end(signal ? 128 + os.constants.signals[signal] : code);
    return;
  }
  const lines = stillWaitingFor();
  const report = lines.length > 0 ? `\nThe run was stopped (${stoppedBy}) while a test still waited. That is a hang, not a failed check.\n${lines.join('\n')}\n` : '';
  end(128 + os.constants.signals[stoppedBy], report);
});
