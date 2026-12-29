// Issue 35: the place of the connection tests starts a script "as ssh starts it". ssh gives the
// script pipes without a name as its standard input and output; the helper gives a third pipe
// without a name for standard error, as its way to capture it. None of the three may be a named pipe
// (a FIFO that is a file): on macOS the reader of a named pipe can, rarely, miss the end of the
// stream after the last writer closed it, and the test then waits for ever. Such a race cannot be
// forced, so this looks at what the script really gets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace } from './helpers/connection-place.js';

/** Every named pipe below the folder, with its device and inode. Opens none of them. */
function namedPipesIn(folder) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // gone meanwhile
    }
    for (const entry of entries) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(at);
      else if (entry.isFIFO()) {
        try {
          const { dev, ino } = fs.lstatSync(at);
          found.push({ path: at, dev, ino });
        } catch {} // gone meanwhile
      }
    }
  };
  walk(folder);
  return found;
}

// Run by node from the stand-in: what fds 0, 1 and 2 are, and the named pipes that exist while the
// script runs. Only names from the environment, so that its command holds no path of the test.
const PROBE = `
const fs = require('node:fs');
const path = require('node:path');
const fds = [0, 1, 2].map((fd) => {
  const s = fs.fstatSync(fd);
  return { fd, dev: s.dev, ino: s.ino, isFIFO: s.isFIFO() };
});
const pipes = [];
const walk = (dir) => {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(at);
    else if (entry.isFIFO()) {
      try { const { dev, ino } = fs.lstatSync(at); pipes.push({ path: at, dev, ino }); } catch {}
    }
  }
};
walk(process.env.PROBE_ROOT);
fs.writeFileSync(process.env.PROBE_REPORT, JSON.stringify({ fds, pipes }) + '\\n');
`;

const STAND_IN = `"$PROBE_NODE" -e "$PROBE_CODE"
printf 'out-word\\n'
printf 'error-word\\n' >&2
`;

test('the script gets anonymous pipes as its standard streams, none of them a named pipe', async (t) => {
  const place = await makePlace(t);
  const script = path.join(place.root, 'probe-stand-in.sh');
  fs.writeFileSync(script, STAND_IN);
  const report = path.join(place.root, 'probe-report.json');

  const run = await place.start({
    script,
    env: { PROBE_NODE: process.execPath, PROBE_CODE: PROBE, PROBE_ROOT: place.root, PROBE_REPORT: report },
  });
  run.closeInput();
  const end = await run.ends('its report');

  assert.ok(fs.existsSync(report), `the stand-in wrote its report; it said: ${run.errors.trim() || 'nothing'}`);
  const { fds, pipes } = JSON.parse(fs.readFileSync(report, 'utf8'));
  const named = [...pipes, ...namedPipesIn(place.root)];

  assert.deepEqual(fds.map(({ fd }) => fd), [0, 1, 2], 'a look at each of fds 0, 1 and 2');
  for (const { fd, dev, ino, isFIFO } of fds) {
    assert.ok(isFIFO, `fd ${fd} of the script is a pipe`);
    const file = named.find((pipe) => pipe.dev === dev && pipe.ino === ino);
    assert.equal(file, undefined, `fd ${fd} of the script is the named pipe ${file?.path}, not a pipe without a name`);
  }

  assert.equal(end.code, 0, 'the exit code of the stand-in');
  assert.equal(run.out().toString('latin1'), 'out-word\n', 'what it wrote on standard output arrived');
  assert.match(run.errors, /^error-word$/m, 'what it wrote on standard error arrived');
  await run.leavesNothing();
});
