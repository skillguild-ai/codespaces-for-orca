// Issue 7, task 7.1: the settings with the tools (spec time-and-cost, "The person can change the settings",
// "Stay on for a given time"). Seam: the real program bin/server.js over its standard input and output, with
// stand-ins for `gh`, `orca` and `ssh`. The size as a plan is in server-steps.test.js, another bot in
// server-who.test.js.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeServerPlace, refuses, tells, test } from './helpers/server-place.js';
import { FOUR_CORES } from './helpers/world.js';

const NAMES = ['stopAfterMinutes', 'programsCount', 'stayOnUntil', 'tellBeforeEndMinutes'];
const FOR_NEW = ['cores', 'idleMinutes', 'retentionDays'];
const defaultsFile = ({ world }) => path.join(world.recordsDir, 'settings', 'defaults.json');

describe('codespace_change', { concurrency: 4 }, () => {
  test('shows the settings of one Codespace, and the defaults for new ones', async (t) => {
    const place = await makeServerPlace(t, { record: { settings: { stopAfterMinutes: 77 } } });
    const before = await place.all();
    const text = tells(await place.ranger('codespace_change', { codespace: place.ours.name }), ...NAMES);
    assert.match(text, /stopAfterMinutes\W+77\b/);
    assert.match(text, /tellBeforeEndMinutes\W+30\b/);
    assert.match(tells(await place.ranger('codespace_change'), 'programsCount', ...FOR_NEW), /stopAfterMinutes\W+30\b/);
    assert.deepEqual(await place.all(), before);
  });

  test('changes one Codespace and not the defaults, and the other way round', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stopAfterMinutes: 120, tellBeforeEndMinutes: 45 } }), /\b120\b/, /0\.18/);
    const { settings } = await place.record();
    assert.deepEqual([settings.stopAfterMinutes, settings.tellBeforeEndMinutes], [120, 45]);
    assert.ok(!fs.existsSync(defaultsFile(place)));

    tells(await place.ranger('codespace_change', { settings: { cores: 4, idleMinutes: 60 } }));
    assert.deepEqual(place.kept('settings', 'defaults.json'), { cores: 4, idleMinutes: 60 });
    assert.deepEqual((await place.record()).settings, settings);
    assert.match(tells(await place.ranger('codespace_change')), /cores\W+4\b/);
  });

  test('"never": the price per hour, until when it can now run, and that GitHub stops it after 12 hours all the same', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stopAfterMinutes: 'never' } }), /0\.18/, /\b12 hours/, /2026-12-23[T ]05:00/);
    assert.equal((await place.record()).settings.stopAfterMinutes, 'never');
  });

  test('a time to stay on: for one that exists, up to 12 hours; not for new ones', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stayOnUntil: '2026-12-22T20:00:00Z' } }), /2026-12-22[T ]20:00/, /0\.18/);
    assert.equal((await place.record()).settings.stayOnUntil, '2026-12-22T20:00:00Z');
    refuses(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stayOnUntil: '2026-12-23T13:00:00Z' } }), /GitHub/, /\b12 hours/);
    refuses(await place.ranger('codespace_change', { settings: { stayOnUntil: '2026-12-22T20:00:00Z' } }), /\bstays? on\b|stayOnUntil/);
    assert.equal((await place.record()).settings.stayOnUntil, '2026-12-22T20:00:00Z');
    assert.ok(!fs.existsSync(defaultsFile(place)));
  });

  // What fails begins when the new setting stands in the record. So this knows nothing of the calls before.
  const TIMES = 99;
  const failsOnceSaved = (place, trouble, has) =>
    place.world.trouble({ status: 503, message: 'Service Unavailable', ...trouble, times: TIMES, once: { file: path.join(place.world.recordsDir, `${place.ours.id}.json`), has } });
  /** How many calls met the trouble. */
  const met = ({ world }) => world.change(({ trouble: [{ times }] }) => TIMES - times);

  for (const [name, settings, has, says] of [
    ['to "never"', { stopAfterMinutes: 'never' }, '"stopAfterMinutes": "never"', [/\bnever\b/, /0\.18/, /2026-12-23[T ]05:00/]],
    ['of when its bot is told', { tellBeforeEndMinutes: 45 }, '"tellBeforeEndMinutes": 45', [/tellBeforeEndMinutes\W+45\b/]],
  ]) {
    test(`a change ${name} that is saved is told as saved: nothing is asked of GitHub after it, so it may be away from then on`, async (t) => {
      const place = await makeServerPlace(t);
      failsOnceSaved(place, { kind: 'network' }, has);
      tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings }), place.ours.name, /\bchanged\b/, ...says);
      const [[key, value]] = Object.entries(settings);
      assert.equal((await place.record()).settings[key], value);
      assert.equal(met(place), 0, 'GitHub was asked again');
    });
  }

  test('a change of one that is stopped: no question after it either, and no time at which GitHub ends it', async (t) => {
    const place = await makeServerPlace(t, { record: { power: 'off', on: undefined } });
    place.world.turnOff(place.ours.name);
    failsOnceSaved(place, { kind: 'http' }, '"stopAfterMinutes": "never"');
    const text = tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stopAfterMinutes: 'never' } }), /\b12 hours/, /0\.18/);
    assert.doesNotMatch(text, /2026-12-23/);
    assert.equal(met(place), 0, 'GitHub was asked again');
  });

  for (const kind of ['network', 'http', 'signed-out']) {
    test(`a time to stay on, which the Codespace itself has to learn too: when GitHub fails from the save on (${kind}), it is told as saved`, async (t) => {
      const place = await makeServerPlace(t);
      const stayOnUntil = '2026-12-22T20:00:00Z';
      failsOnceSaved(place, { kind }, stayOnUntil);
      tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stayOnUntil } }), /\bchanged\b/, /2026-12-22[T ]20:00/, /0\.18/);
      assert.equal((await place.record()).settings.stayOnUntil, stayOnUntil);
    });
  }

  test('another size waits for the next start: an hour costs that of the one that runs, and the warning is for the dearer one', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger('codespaces_look'));
    place.world.setCodespace(place.ours.name, { machine: FOUR_CORES });
    tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings: { stopAfterMinutes: 'never' } }),
      'Each hour costs 0.18 US dollars.', 'can cost about 8.64 US dollars with 4 cores', /^- cores: 4$/m);
  });

  test('the time to stay on: a value to pass on in the list and in the example of a refusal, and in a sentence as every time', async (t) => {
    // That no other time has the form with T and Z is looked at in each answer: `assertFit` in helpers/server-place.js.
    const place = await makeServerPlace(t);
    const set = (stayOnUntil) => place.ranger('codespace_change', { codespace: place.ours.name, settings: { stayOnUntil } });
    const answer = tells(await set('2026-12-22T20:00:00Z'), /^- stayOnUntil: 2026-12-22T20:00:00Z$/m);
    assert.match(answer.replace(/^- stayOnUntil.*$/m, ''), /2026-12-22 20:00 UTC/);
    const text = refuses(await set('2026-12-22T16:00:00Z'));
    const [example] = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/.exec(text) ?? assert.fail(`an example in:\n${text}`);
    tells(await set(example), `- stayOnUntil: ${example}`);
  });

  test('a wrong setting, one that GitHub sets only at the creation, and more than one thing in a call: refused, and nothing is changed', async (t) => {
    const place = await makeServerPlace(t);
    const before = await place.all();
    const [settings, cores, bot] = [{ stopAfterMinutes: 60 }, 4, 'Scout'];
    for (const args of [
      { settings: { idleMinutes: 60 } }, { settings: { retentionDays: 5 } }, { settings: { cores: 4 } },
      { settings: { stopAfterMinutes: 4 } }, { settings: { stopAfterMinutes: 'soon' } }, { settings: { publicPorts: true } },
      { settings, cores }, { settings, bot }, { cores, bot }, { settings, cores, bot },
    ]) refuses(await place.ranger('codespace_change', { codespace: place.ours.name, ...args }));
    for (const args of [{ cores }, { bot }]) refuses(await place.ranger('codespace_change', args)); // of which Codespace?
    assert.deepEqual(await place.all(), before);
    tells(await place.ranger('codespace_change', { codespace: place.ours.name, settings }));
    assert.equal((await place.record()).settings.stopAfterMinutes, 60);
  });
});
