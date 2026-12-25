// Issue 7, task 7.1: a Codespace without a bot, and one that the plugin did not make or has no good record of
// (specs bots, "The bot is gone"; codespaces, "Codespaces made elsewhere"; agent-tools, "Who may do what").
// Seam: the real program bin/server.js, one process for each chat that calls. `gh`, `orca` and `ssh` are stand-ins.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allRefused, FOR_ITS_BOT, makeServerPlace, planIn, refuses, SCOUT, tells, test, THE_BOT_ITSELF, WORDS } from './helpers/server-place.js';

describe('who may do what: no bot, or not of the plugin', { concurrency: 4 }, () => {
  for (const [what, record] of [['never had one', { bot: undefined }], ['is gone', { noBot: { at: '2026-12-22T16:00:00.000Z' } }]]) {
    test(`one of ours whose bot ${what}: no bot can do anything before one is named, and any bot may name one`, async (t) => {
      const place = await makeServerPlace(t, { record });
      const { name } = place.ours;
      const calls = FOR_ITS_BOT(name).filter(([, args]) => !args.bot);
      for (const who of ['scout', 'ranger']) await allRefused(place, who, calls, 'codespace_change');
      await allRefused(place, 'worker', [['codespace_change', { codespace: name, bot: 'Scout' }]], THE_BOT_ITSELF);

      tells(await place.scout('codespace_change', { codespace: name, bot: 'Scout' }), 'Scout');
      const { bot, noBot } = await place.record();
      assert.deepEqual([bot, noBot], [{ id: SCOUT.id, name: 'Scout' }, undefined]);
      tells(await place.scout('codespace_stop', { codespace: name }));
    });
  }

  for (const what of ['made elsewhere', 'with a damaged record']) {
    test(`one ${what}: any bot stops it and plans its deletion, and a worker or one that is not known does not`, async (t) => {
      const place = await makeServerPlace(t);
      const { name, id } = what === 'made elsewhere' ? place.other : place.ours;
      if (what !== 'made elsewhere') fs.writeFileSync(path.join(place.world.recordsDir, `${id}.json`), '{"id": 5');
      const calls = [['codespace_stop', { codespace: name }], ['codespace_delete', { codespace: name }]];
      for (const who of ['worker', 'nobody']) {
        for (const call of calls) refuses(await place.call(who, ...call));
      }
      assert.deepEqual(place.orders(), []);

      tells(await place.scout(...calls[0]));
      assert.equal(place.onGitHub(name).state, 'Shutdown');
      const plan = planIn(tells(await place.scout(...calls[1]), name));
      refuses(await place.worker('codespace_yes', { plan, words: WORDS }), THE_BOT_ITSELF);
      tells(await place.scout('codespace_yes', { plan, words: WORDS }));
      assert.equal(place.onGitHub(name), null);
      assert.deepEqual(place.orders(), ['stop', 'DELETE']);
    });
  }

  test('one made elsewhere is not started, not changed and not paired, whoever asks', async (t) => {
    const place = await makeServerPlace(t);
    const calls = FOR_ITS_BOT(place.other.name).filter(([tool]) => !['codespace_stop', 'codespace_delete'].includes(tool));
    await allRefused(place, 'ranger', calls);
  });
});
