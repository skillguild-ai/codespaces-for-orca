// A test file (FIXTURE_GROUP) that starts member.js through `startOwned` of template-place.js, as a process group of
// its own, and marks owned.json with that group (`group`, the pid of the member, which the command keeps) and its
// guards (`guards`, from guardsOf). The member's owner is the test that started this run (FIXTURE_OWNER): so it
// does not end with this process by itself, only with its group. Then:
// - end: this test ends, and with it the group; once all of it is over, ended.json is marked;
// - stop, killed: this process stays, until the run is stopped or this process is killed;
// - done: `done` of startOwned ends the group; the member is asked whether it lives (SIGUSR2), and owned.json
//   tells whether it answered (`answered`).
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { guardsOf, makeTemplatePlace } from '../../helpers/template-place.js';
import { until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';
import { endsWithItsOwner } from './owner.js';

endsWithItsOwner();
const how = process.env.FIXTURE_GROUP;
const marks = process.env.FIXTURE_MARKS;
const MEMBER = fileURLToPath(new URL('./member.js', import.meta.url));
const stays = () => new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
const isThere = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

after(() => mark('ended')); // after the test and all its end work

test(`owned-group.js: a group of startOwned, ${how}`, async (t) => {
  if (!['end', 'stop', 'killed', 'done'].includes(how)) throw new Error(`FIXTURE_GROUP is end, stop, killed or done, not ${how}`);
  const place = await makeTemplatePlace(t);
  const { child, done } = place.startOwned(process.execPath, [MEMBER, marks, 'group', process.env.FIXTURE_OWNER]);
  const group = child.pid;
  const member = path.join(marks, 'group.json');
  await until(() => fs.existsSync(member), 'the member of the owned group to mark');
  const guards = await guardsOf(group);
  if (how === 'done') {
    done();
    const answer = path.join(marks, 'group.alive');
    try {
      process.kill(group, 'SIGUSR2');
    } catch {} // gone already
    await until(() => fs.existsSync(answer) || !isThere(group), `the member ${group} to answer, or to be gone`);
    mark('owned', { group, guards, answered: fs.existsSync(answer) });
    return;
  }
  mark('owned', { group, guards });
  if (how === 'end') return;
  return stays();
});
