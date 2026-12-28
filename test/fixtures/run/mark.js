// For the fixtures of test/run.test.js: a test file marks, in the folder FIXTURE_MARKS, that it has come
// to a point, and what it saw there. The test waits for the mark instead of for a time.
import fs from 'node:fs';
import path from 'node:path';

/** Writes <name>.json once, whole: the test never reads half a mark. */
export function mark(name, more = {}) {
  const file = path.join(process.env.FIXTURE_MARKS, `${name}.json`);
  if (fs.existsSync(file)) return;
  const notes = process.env.CODESPACES_FOR_ORCA_NOTES ?? null;
  const seen = {
    pid: process.pid,
    ppid: process.ppid,
    notes,
    notesExist: notes !== null && fs.existsSync(notes),
    ...more,
  };
  fs.writeFileSync(`${file}.part`, JSON.stringify(seen));
  fs.renameSync(`${file}.part`, file);
}
