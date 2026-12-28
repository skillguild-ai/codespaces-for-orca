// A test file (FIXTURE_HELPER: check, access or sign-ins) whose script never ends: a program that the
// script runs itself, not under `timeout`, is member.js, which stays. So `look()` of check-place.js, or
// `raw()` of access-place.js or sign-ins-place.js, waits for ever, until the run is stopped.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { endsWithItsOwner } from './owner.js';

endsWithItsOwner();
const MEMBER = fileURLToPath(new URL('./member.js', import.meta.url));
const which = process.env.FIXTURE_HELPER;
const marks = process.env.FIXTURE_MARKS;
const quoted = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;
// The owner of member.js: the test that observes this run (FIXTURE_OBSERVER), which stays while it asks whether a
// member lives. So a member ends by itself only once that test is gone, and a stop that leaves it alive is seen.
// With FIXTURE_MEMBER_OWNER=self it is this process, for the test that kills this process alone.
const memberOwner = process.env.FIXTURE_MEMBER_OWNER === 'self' ? process.pid : Number(process.env.FIXTURE_OBSERVER) || process.pid;
/** `name`, first in the PATH of the script, becomes member.js, which ends once its owner is gone. */
const stays = (folder, name) =>
  fs.writeFileSync(path.join(folder, name), `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(MEMBER)} ${quoted(marks)} ${quoted(which)} ${memberOwner}\n`, { mode: 0o755 });

test(`${which}: the script never ends`, async (t) => {
  if (which === 'check') {
    const { makePlace } = await import('../../helpers/check-place.js');
    const place = await makePlace(t);
    stays(place.at('bin'), 'date'); // started=$(date +%s), before any part under timeout
    await place.look();
  } else if (which === 'access') {
    const { makeAccessPlace } = await import('../../helpers/access-place.js');
    const place = await makeAccessPlace(t);
    stays(place.at('tools'), 'mktemp'); // folder=$(mktemp -d), before any part under timeout
    await place.raw();
  } else if (which === 'sign-ins') {
    const { makeScriptPlace } = await import('../../helpers/sign-ins-place.js');
    const place = await makeScriptPlace(t);
    stays(place.at('tools'), 'jq'); // the jq at the end of the pipeline of main
    await place.raw();
  } else {
    throw new Error(`FIXTURE_HELPER is check, access or sign-ins, not ${which}`);
  }
});
