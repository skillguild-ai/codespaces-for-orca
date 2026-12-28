// Issue 15: the panel said "On for 0 min" minutes after a start. This pins the path below the panel: after a
// start through the plugin, each overview tells a time on that goes on with the clock. Seam: `createCore(...).start`
// and `.overview`, with `gh` as the stand-in and its small GitHub, whose clock only the test moves.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { makeOwn, test } from './helpers/change-place.js';
import { MINUTE } from './helpers/world.js';

describe('the time on, minute by minute', () => {
  test('after a start through the plugin, the overview of each minute for 8 minutes is on one minute longer, from 0 on, never stuck', async (t) => {
    const own = await makeOwn(t, { allows: ['POST', 'start'] });
    const { world, id, name } = own;
    world.change((now) => { now.courses = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] }; });
    world.turnOff(name);
    await world.records.change(id, (current) => ({ ...current, power: 'off' }));

    const started = await world.core().start(name);
    assert.equal(started?.status, 'on', 'it was started');

    const answers = [];
    for (let minute = 0; minute <= 8; minute += 1) {
      if (minute > 0) world.pass(MINUTE);
      const { at, codespaces } = await world.core().overview();
      const one = codespaces.find((each) => each.name === name) ?? assert.fail(`${name} is in the overview`);
      answers.push({ at, state: one.state, since: one.since });
    }
    for (const { state, since } of answers) assert.deepEqual([state, typeof since], ['on', 'string'], 'on, since a known time');
    const [first, ...later] = answers;
    const onMs = ({ at, since }) => Date.parse(at) - Date.parse(since);
    assert.ok(onMs(first) >= 0 && onMs(first) < MINUTE, `on for less than a minute right after the start: ${onMs(first)} ms`);
    assert.deepEqual(later.map((answer) => answer.since), later.map(() => first.since), 'the start stays the same');
    assert.deepEqual(answers.map((answer) => Math.floor(onMs(answer) / MINUTE)), [0, 1, 2, 3, 4, 5, 6, 7, 8], 'whole minutes on');
    assert.deepEqual(answers.map((answer) => onMs(answer) - onMs(first)), answers.map((_, minute) => minute * MINUTE), 'one minute more each minute');
  });
});
