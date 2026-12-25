// Issue 7, task 7.2: `codespaces_look` says when a Codespace does not stay on by itself (spec time-and-cost,
// "Staying on does not work"). Seam: the real program bin/server.js over its standard input and output, with
// stand-ins for `gh`, `orca` and `ssh`. When `notKept` is written has its own tests (core-staying-on).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { makeServerPlace, tells, test } from './helpers/server-place.js';

const ADVICE = 'Leave this computer on and connected while agents work there.';
const NOT_KEPT = { notKept: { at: '2026-12-22T16:40:00.000Z', lastCallAt: '2026-12-22T16:39:00Z' } };
const lookAt = async (place) => tells(await place.ranger('codespaces_look', { codespace: place.ours.name }), place.ours.name);
const withAdvice = (text) => text.split('\n').filter((line) => line.includes(ADVICE));

describe('codespaces_look, for one that does not stay on by itself', { concurrency: 4 }, () => {
  test('on: one line says so, with what to do', async (t) => {
    const place = await makeServerPlace(t, { record: NOT_KEPT });
    const lines = withAdvice(await lookAt(place));
    assert.equal(lines.length, 1);
    assert.match(lines[0].replace(ADVICE, ''), /\w+ \w+ \w+/, 'what is the matter, and not the advice alone');
  });

  test('no such line when nothing is known of it, or when it is off', async (t) => {
    assert.deepEqual(withAdvice(await lookAt(await makeServerPlace(t))), []);
    const off = await makeServerPlace(t, { record: { power: 'off', ...NOT_KEPT } });
    off.world.turnOff(off.ours.name);
    assert.deepEqual(withAdvice(await lookAt(off)), []);
  });
});
