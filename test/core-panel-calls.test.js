// Issue 7, task 7.2: three small calls of the core for the panel (spec agent-tools, "A small panel"). Seam:
// `createCore(...)`, with `.showPassword(name)`, `.countOn()` and `.showPanel()`. `gh`, `orca` and `ssh` are
// the stand-ins, real programs. How the password is read there has its own tests (core-desktop).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeNoticePlace } from './helpers/notice-place.js';
import { allBytesIn, everythingIn, failsWith } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 60_000 }, work);
const PASSWORD = 'q7RtZ2mK';

describe('showPassword', () => {
  test('it finds the connection by itself, gives the password, and leaves it nowhere', async (t) => {
    const { world, all: [one] } = await makeNoticePlace(t);
    world.lookSays({ password: PASSWORD });
    assert.deepEqual(await world.core().showPassword(one.name), { name: one.name, password: PASSWORD });
    assert.deepEqual(world.looks(), ['cs-one bash -ls'], 'one connection, with the host of our entry');
    assert.ok(!allBytesIn(world.recordsDir).includes(PASSWORD), 'not in the records');
  });

  test('without an entry in the SSH configuration nothing connects; an error of the look has no password in it', async (t) => {
    const { world, all: [one] } = await makeNoticePlace(t);
    world.lookSays({ password: `${PASSWORD} and more` });
    assert.ok(!everythingIn(await failsWith(world.core().showPassword(one.name), 'desktop-bad-answer')).includes(PASSWORD));
    await world.core().connection.remove(one.id);
    await failsWith(world.core().showPassword(one.name), 'not-connected');
    assert.equal(world.looks().length, 1, 'only the first one connected');
  });
});

test('countOn: the records that say "on", without gh and orca, also beside a damaged one', async (t) => {
  const { world, all, note } = await makeNoticePlace(t, 3);
  const core = world.core();
  const counts = [await core.countOn()];
  await note(all[0], { power: 'stopping' });
  counts.push(await core.countOn());
  await note(all[1], { power: 'off' });
  fs.writeFileSync(all[2].file, '{"power": "on"');
  counts.push(await core.countOn());
  assert.deepEqual(counts, [3, 2, 0]);
  assert.deepEqual(world.journal(), []);
  assert.equal(await world.core({ recordsDir: `${world.recordsDir} not there` }).countOn(), 0, 'before the first record');
});

describe('showPanel', () => {
  const calls = (world) => world.journal().map(({ argv }) => argv.filter((word) => word !== '--json').join(' '));
  const plugin = (pluginKey, status) => ({ pluginKey, status, version: '1.0.0' });
  const OPEN = (key) => `plugin open ${key} --panel codespaces`;

  test('the one that runs is opened, also when the same plugin is there twice', async (t) => {
    const { world, orca } = await makeNoticePlace(t);
    orca({ plugins: [
      plugin('somebody.other', 'running'), plugin('somebody.my-codespaces-for-orca', 'running'),
      plugin('skillguild-ai.codespaces-for-orca', 'disabled'), plugin('local.codespaces-for-orca', 'running'),
    ] });
    await world.core().showPanel();
    assert.deepEqual(calls(world), ['plugin list', OPEN('local.codespaces-for-orca')]);
  });

  test('the list fails, the plugin is not in it, or the panel does not open: that is an error', async (t) => {
    const mine = [plugin('local.codespaces-for-orca', 'running')];
    for (const [orca, ...opened] of [
      [{ plugins: mine, fails: 'plugin list' }], [{ plugins: [plugin('somebody.other', 'running')] }], [{ plugins: mine, fails: 'plugin open' }, OPEN('local.codespaces-for-orca')],
    ]) {
      const place = await makeNoticePlace(t);
      place.orca(orca);
      await failsWith(place.world.core().showPanel(), 'orca-failed');
      assert.deepEqual(calls(place.world), ['plugin list', ...opened]);
    }
  });
});
