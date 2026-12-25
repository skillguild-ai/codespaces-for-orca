// Issue 7, task 7.1: who may do what with the tools (specs agent-tools, "Who may do what"; bots, "Attached or
// standalone"). Seam: the real program bin/server.js, one process for each chat that calls: who calls comes
// only from Orca, by the id of the session in the environment. `gh`, `orca` and `ssh` are stand-ins.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  allRefused, FOR_ITS_BOT, makeServerPlace, planIn, refuses, REPOSITORY, SCOUT, tells, test, THE_BOT_ITSELF, WORDS,
} from './helpers/server-place.js';
import { RANGER } from './helpers/world.js';

const WHERE = '.devcontainer/devcontainer.json';
const LOOKS = (name) => [
  ['codespaces_look', {}], ['codespaces_look', { codespace: name }], ['codespace_template', { repository: REPOSITORY }],
  ['codespace_change', {}], ['codespace_change', { codespace: name }],
];
const NEW = ['codespace_new', { repository: REPOSITORY, kind: 'attached', bot: 'Ranger', devcontainerPath: WHERE }];
const FOR_ANY_BOT = [
  NEW, ['codespace_template', { repository: REPOSITORY, agentTools: ['claude'] }], ['codespace_change', { settings: { stopAfterMinutes: 60 } }],
];

describe('who may do what', { concurrency: 4 }, () => {
  test('looking: everybody, also a worker and one that is not known', async (t) => {
    const place = await makeServerPlace(t);
    const before = await place.all();
    for (const who of ['scout', 'worker', 'nobody', 'stranger']) {
      for (const call of LOOKS(place.ours.name)) tells(await place.call(who, ...call));
    }
    assert.deepEqual(await place.all(), before);
  });

  test('a worker changes nothing, not even with a plan of its bot: the bot itself has to do it', async (t) => {
    const place = await makeServerPlace(t);
    await allRefused(place, 'worker', [...FOR_ANY_BOT, ...FOR_ITS_BOT(place.ours.name)], THE_BOT_ITSELF);
    for (const call of [NEW, ['codespace_change', { codespace: place.ours.name, cores: 4 }], ['codespace_template', { repository: REPOSITORY, agentTools: [] }]]) {
      const plan = planIn(tells(await place.ranger(...call)));
      refuses(await place.worker('codespace_yes', { plan, words: WORDS }), THE_BOT_ITSELF);
    }
    assert.deepEqual(place.orders(), []);
  });

  test('one that is not known changes nothing: no session, or one that Orca does not know', async (t) => {
    const place = await makeServerPlace(t);
    for (const who of ['nobody', 'stranger']) await allRefused(place, who, [...FOR_ANY_BOT, ...FOR_ITS_BOT(place.ours.name)]);
    const plan = planIn(tells(await place.ranger(...NEW)));
    for (const who of ['nobody', 'stranger']) refuses(await place.call(who, 'codespace_yes', { plan, words: WORDS }));
    assert.deepEqual(place.orders(), []);
  });

  test('when Orca gives no clear answer, the paired bot is not known either; when it does again, it is', async (t) => {
    const place = await makeServerPlace(t);
    const self = { id: 'chat-1', title: 'one', self: true, closed: false, home: true };
    const says = (what) => place.orca({ says: { 'bot chats': typeof what === 'string' ? what : JSON.stringify({ ok: true, result: what }) } });
    const cases = {
      'it fails': () => place.orca({ fails: 'bot chats' }),
      'two rows are the caller': () => says({ bot: 'Ranger', chats: [self, { ...self, id: 'chat-2' }] }),
      'self is a word': () => says({ bot: 'Ranger', chats: [{ ...self, self: 'true' }] }),
      'no list': () => says({ bot: 'Ranger' }),
      'the list is an object': () => says({ bot: 'Ranger', chats: { 0: self } }),
      'no JSON': () => says('Welcome to Orca!\n'),
      'no result': () => says('{"ok":true}\n'),
    };
    for (const [what, happens] of Object.entries(cases)) {
      place.orca({ fails: null, says: {} });
      happens();
      try {
        await allRefused(place, 'ranger', [NEW, ['codespace_stop', { codespace: place.ours.name }]]);
      } catch (error) {
        error.message = `${what}: ${error.message}`;
        throw error;
      }
      tells(await place.ranger('codespaces_look'));
    }
    place.orca({ fails: null, says: {} });
    tells(await place.ranger('codespace_stop', { codespace: place.ours.name }));
  });

  test('another bot: refused for one of ours, and told that Ranger can; also with a plan of Ranger', async (t) => {
    const place = await makeServerPlace(t);
    await allRefused(place, 'scout', FOR_ITS_BOT(place.ours.name), 'Ranger');
    for (const call of [['codespace_delete', { codespace: place.ours.name }], ['codespace_change', { codespace: place.ours.name, cores: 4 }]]) {
      const plan = planIn(tells(await place.ranger(...call)));
      refuses(await place.scout('codespace_yes', { plan, words: WORDS }), 'Ranger');
    }
    assert.deepEqual(place.orders(), []);
  });

  test('any bot: a plan and its yes for another bot, the copy of the template, and the defaults', async (t) => {
    const place = await makeServerPlace(t);
    const [creation, copy, defaults] = FOR_ANY_BOT;
    const plan = planIn(tells(await place.scout(...creation), 'Ranger'));
    tells(await place.scout('codespace_yes', { plan, words: WORDS }));
    assert.deepEqual((await place.record(place.onGitHub(place.made()[0]).id)).bot, { id: RANGER.id, name: 'Ranger' });

    const files = planIn(tells(await place.scout(...copy)));
    tells(await place.scout('codespace_yes', { plan: files, words: WORDS }));
    assert.ok('.devcontainer/orca/agent-tools' in place.git.branch('main').files);

    tells(await place.scout(...defaults));
    assert.equal(place.kept('settings', 'defaults.json').stopAfterMinutes, 60);
  });

  test('its bot: each of its chats, and Orca is not asked for its list of bots', async (t) => {
    const place = await makeServerPlace(t);
    const { name } = place.ours;
    tells(await place.second('codespace_change', { codespace: name, settings: { stopAfterMinutes: 60 } }));
    assert.equal((await place.record()).settings.stopAfterMinutes, 60);
    planIn(tells(await place.second('codespace_change', { codespace: name, cores: 4 })));
    planIn(tells(await place.second('codespace_delete', { codespace: name })));
    tells(await place.second('codespace_stop', { codespace: name }));
    assert.equal(place.onGitHub().state, 'Shutdown');
    tells(await place.ranger('codespace_start', { codespace: name }));
    assert.deepEqual(place.orders(), ['stop', 'start']);
    assert.equal(place.onGitHub().state, 'Available');
    assert.deepEqual(place.asked('bot list'), [], 'a paired server that is away would hold it up');
  });

  test('another bot is named by the present one, and from then on only the new one can', async (t) => {
    const place = await makeServerPlace(t);
    const { name } = place.ours;
    tells(await place.ranger('codespace_change', { codespace: name, bot: 'Scout' }), 'Scout');
    assert.deepEqual((await place.record()).bot, { id: SCOUT.id, name: 'Scout' });
    refuses(await place.ranger('codespace_stop', { codespace: name }), 'Scout');
    tells(await place.scout('codespace_stop', { codespace: name }));
  });
});
