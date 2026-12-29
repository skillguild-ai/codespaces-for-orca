// Issue 12, the rule that no test leaves anything behind: a process group that `startOwned` of template-place.js
// starts ends with the test that started it, at a stop of the run, once that test process is gone with no stop
// work at all (killed alone), and at `done`. Its command runs only with a guard (guardsOf). Seam: the fixture
// fixtures/stop/owned-group.js, run by `node test/run.js` in a group of its own (helpers/stopped-run.js). The member
// in the group is member.js, whose owner is this test process: it ends with its group, not with the fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { askMember, endsAlone, isThere, killAlone, startRun } from './helpers/stopped-run.js';
import { endsWithTheRun } from './helpers/waiting.js';
import { atEnd, until } from './helpers/world.js';

/** Starts the fixture with `how`, and gives its mark; what it started ends with this test, whatever happens. */
async function owned(t, how) {
  const run = await startRun(t, 'owned-group.js', { FIXTURE_GROUP: how });
  const found = await run.marked('owned');
  endsWithTheRun(t, found.group, atEnd);
  for (const guard of found.guards) endsAlone(t, guard);
  assert.ok(found.guards.length >= 1, `the command of the group ${found.group} runs, and has a guard: ${found.guards}`);
  return { run, ...found };
}

/** Whether the member, which leads the group, still lives: it answers SIGUSR2 while it lives, and only then. */
async function memberLives(run, group) {
  const answer = path.join(run.marks, 'group.alive');
  askMember(group);
  await until(() => fs.existsSync(answer) || !isThere(group), `the member ${group} to answer, or to be gone`);
  return fs.existsSync(answer);
}

test('the group of startOwned ends with the test that started it', async (t) => {
  const { run, group } = await owned(t, 'end');
  await run.marked('ended'); // its test is over, with all its end work
  assert.ok(!(await memberLives(run, group)), `the group ${group} lives on after the end of its test`);
  await run.end();
});

test('the group of startOwned ends at a stop of the run', async (t) => {
  const { run, group } = await owned(t, 'stop');
  run.stop();
  const ended = await run.end();
  assert.equal(ended.code, 128 + os.constants.signals.SIGTERM, `the run ends as a stopped one\n${run.shown()}`);
  assert.ok(!(await memberLives(run, group)), `the group ${group} lives on after a stop of the run`);
});

test('the group of startOwned ends once the test process that started it is gone, killed alone with no stop work', async (t) => {
  const { run, pid, group, guards } = await owned(t, 'killed');
  await killAlone(pid, 'the test process of owned-group.js');
  // Here only the guards end the group, once they see their pipe end, and each exits only after its kill: so the
  // group is asked only once they are all gone, however late they come.
  await until(() => !guards.some(isThere), `the guards ${guards} of the group ${group} to end, after their kill of it`);
  assert.ok(!(await memberLives(run, group)), `the group ${group} lives on, though the test process ${pid} that started it is gone`);
  await run.end({ blocked: true });
});

test('done of startOwned ends the group at once', async (t) => {
  const { run, group, answered } = await owned(t, 'done');
  assert.equal(answered, false, `the member ${group} still answered after done`);
  await run.end();
});
