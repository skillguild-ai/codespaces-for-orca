// What `npm test` runs: `node --test` with the same files and the same output, and its exit code. It adds
// one thing. A run that is stopped from outside (SIGTERM from the limit around the whole run, or SIGINT from
// Ctrl-C, both sent to the whole process group) is a hang, not a failed check. Once the runner has ended,
// this prints what each test process still waited for: helpers/waiting.js keeps those notes in files in
// the folder that this gives them. A test process cannot print them itself, because its output goes
// through the runner, which ends at the same time.
//
//   node test/run.js [arguments of node --test]    without arguments: node --test "test/**/*.test.js"
import { spawn } from 'node:child_process';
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

/** Each test process's notes: an array of texts in <pid>.json. */
function stillWaitingFor() {
  const lines = [];
  for (const name of fs.readdirSync(notes).filter((each) => each.endsWith('.json')).sort()) {
    try {
      for (const text of JSON.parse(fs.readFileSync(path.join(notes, name), 'utf8'))) lines.push(`still waiting for: ${text}`);
    } catch {} // not readable: its process removed it just then, when its waits had ended
  }
  return lines;
}

function end(code) {
  // At a stop the runner can end before its test processes: one may still write its notes file while the folder
  // goes, which makes a removal fail with ENOTEMPTY. It is tried again; what is written after that finds no
  // folder, and waiting.js lets it be. A folder that stays is told, and never changes the exit code.
  try {
    fs.rmSync(notes, { recursive: true, force: true, maxRetries: 20 });
  } catch (error) {
    process.stderr.write(`run.js: the notes folder ${notes} could not be removed: ${error.message}\n`);
  }
  process.exit(code);
}

runner.once('error', (error) => {
  process.stderr.write(`run.js: node --test did not start: ${error.message}\n`);
  end(1);
});
runner.once('close', (code, signal) => {
  if (stoppedBy) {
    const lines = stillWaitingFor();
    if (lines.length > 0) {
      process.stderr.write(`\nThe run was stopped (${stoppedBy}) while a test still waited. That is a hang, not a failed check.\n${lines.join('\n')}\n`);
    }
    end(128 + os.constants.signals[stoppedBy]);
  }
  end(signal ? 128 + os.constants.signals[signal] : code);
});
