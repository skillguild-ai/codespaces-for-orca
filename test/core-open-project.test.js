// Issue 7, task 7.2: a click in the panel shows the project of a Codespace in Orca (specs agent-tools, "A
// small panel", "Clear errors"). Seam: `createCore(...).openProject(name)`. `orca` is the stand-in, a real
// program: any other command or flag than those of the contract fails the test, and so does a change on GitHub.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { makeNoticePlace, server } from './helpers/notice-place.js';
import { elsewhere, everythingIn, failsWith } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 60_000 }, work);
const ENVIRONMENT = 'env-cs-one';
const SERVER = 'Server Of One';
const PATH = '/workspaces/Hello-World.js';
/** As `orca terminal list` gives one. `ptyId` and `handle` are two names, and only the handle can be switched to. */
const terminal = (number, more = {}) => ({
  handle: `term_${number}`, ptyId: `pty_${number}`, title: 'zsh', worktreePath: PATH, connected: true, writable: true, ...more,
});
const LISTS = ['environment list', 'host list'];
const LOOK = ['terminal list', '--environment', ENVIRONMENT, '--limit', '10000'];
const CREATE = ['terminal create', '--environment', ENVIRONMENT, '--worktree', `path:${PATH}`, '--title', 'Project'];
const switchTo = (handle) => ['terminal switch', '--terminal', handle, '--environment', ENVIRONMENT];

/** One Codespace that is on and connected. `record` is noted in its record, `orca` changes what Orca has. */
async function make(t, { record = {}, orca = {} } = {}) {
  const place = await makeNoticePlace(t);
  const { world, all: [one] } = place;
  await place.note(one, { connected: { at: '2026-12-22T16:00:00.000Z', path: PATH, server: ENVIRONMENT, name: SERVER }, ...record });
  place.orca({ environments: [server('cs-one', { name: SERVER })], ...orca });
  const noted = place.text(one);
  return {
    ...place, one, noted,
    open: (name = one.name) => world.core().openProject(name),
    /** The calls of orca: first the two lists, in either order, then [command, flags...]. */
    orcaCalls() {
      const calls = world.journal().filter(({ event }) => event === 'orca').map(({ command, argv }) => [command, ...argv.slice(2).filter((word) => word !== '--json')]);
      const lists = calls.slice(0, 2).map(([command]) => command).sort();
      return [...lists, ...calls.slice(2)];
    },
    unchanged: () => assert.equal(place.text(one), noted, 'the record is as it was'),
  };
}

/** One sentence that says where to click, with a name that the person finds in Orca, and nothing of what Orca said. */
async function isNotShown(promise) {
  const error = await failsWith(promise, 'project-not-shown');
  assert.match(error.next, /cs-one|Server Of One/, 'the name in Orca');
  assert.match(error.next, /Orca/);
  assert.doesNotMatch(error.next.trim(), /[.!?]\s+\S/, 'one sentence');
  assert.doesNotMatch(everythingIn(error), /private\.example/, 'no mail address');
  return error;
}

describe('openProject', { concurrency: 6 }, () => {
  test('a terminal of the project is there: Orca switches to it by its handle, and opens no new one', async (t) => {
    const own = await make(t, {
      // It was connected anew: the server of the record is not there any more.
      record: { connected: { at: '2026-12-22T16:00:00.000Z', path: PATH, server: 'env-before', name: SERVER } },
      orca: { terminals: [
        terminal(1, { worktreePath: '/workspaces/other' }), terminal(2, { worktreePath: `${PATH}/deeper` }), terminal(3, { connected: false }), terminal(4), terminal(5, { worktreePath: undefined }),
      ] },
    });
    assert.deepEqual(await own.open(), { shown: true });
    assert.deepEqual(own.orcaCalls(), [...LISTS, LOOK, switchTo('term_4')]);
  });

  test('no terminal of the project, or only a dead one: an empty one is made there, and Orca switches to that', async (t) => {
    for (const terminals of [[], [terminal(1, { worktreePath: '/workspaces/other' }), terminal(2, { connected: false })]]) {
      const own = await make(t, { orca: { terminals } });
      assert.deepEqual(await own.open(), { shown: true });
      assert.deepEqual(own.orcaCalls(), [...LISTS, LOOK, CREATE, switchTo('term_made-up-1')]);
      own.unchanged();
    }
  });

  test('one that is off, or about to be, is not shown: Orca is not asked at all', async (t) => {
    const order = { id: 'a1b2c3d4e5f60718', want: 'stop', at: '2026-12-22T17:00:00.000Z', by: 'person', code: 'asked', text: 'Somebody asked for the stop.' };
    for (const record of [{ power: 'off' }, { power: 'stopping', order }, { power: 'on', order }, { power: 'off', connected: undefined }]) {
      const own = await make(t, { record });
      await failsWith(own.open(), 'codespace-off');
      assert.deepEqual(own.orcaCalls(), []);
    }
  });

  test('GitHub says now that it is not on, whatever the record says: it is not shown, and Orca is not asked', async (t) => {
    for (const state of ['Shutdown', 'ShuttingDown', 'Queued', 'Unavailable']) {
      const own = await make(t, { orca: { terminals: [terminal(1)] } });
      own.world.setCodespace(own.one.name, { state });
      await failsWith(own.open(), 'codespace-off');
      assert.deepEqual(own.orcaCalls(), [], state);
    }
  });

  test('one that the plugin did not make is refused', async (t) => {
    const own = await make(t);
    const stranger = elsewhere(8);
    own.world.change((state) => { state.codespaces.push(stranger); });
    await failsWith(own.open(stranger.name), 'not-made-here');
    assert.deepEqual(own.orcaCalls(), []);
  });

  test('Orca was never connected to it: it is not shown, and no terminal is made', async (t) => {
    const own = await make(t, { record: { connected: undefined } });
    await failsWith(own.open(), 'project-not-shown');
    assert.ok(!own.orcaCalls().some((call) => Array.isArray(call)), 'nothing but lists was asked');
  });

  const mail = 'made up: refused for somebody@private.example';
  test('whatever goes wrong in Orca: it is not said to be shown, and the person hears where to click', async (t) => {
    const answer = (result) => JSON.stringify({ ok: true, result });
    const focus = { handle: 'term_made-up-1', tabId: 'a', worktreeId: 'b' };
    await Promise.all([
      ['the list of hosts fails', { fails: { 'host list': mail } }],
      ['the list of servers fails', { fails: { 'environment list': mail } }],
      ['the server is not in Orca any more', { environments: [] }],
      ['there are two hosts of this name', { hosts: ['t-cs-one', 't-again'].map((id) => ({ id, kind: 'ssh', name: 'cs-one' })) }],
      ['the list of terminals fails', { fails: { 'terminal list': mail } }],
      ['the new terminal fails', { fails: { 'terminal create': mail } }],
      ['the new terminal has no handle', { says: { 'terminal create': answer({ terminal: { ptyId: 'pty_1' } }) } }],
      ['the switch fails', { fails: { 'terminal switch': mail } }, true],
      ['the switch says that Orca did not go there', { says: { 'terminal switch': answer({ focus: { ...focus, navigated: false } }) } }, true],
      ['the switch says something else', { says: { 'terminal switch': 'no JSON for somebody@private.example' } }, true],
    ].map(async ([what, orca, isSwitched = false]) => {
      const own = await make(t, { orca });
      try {
        await isNotShown(own.open());
        assert.equal(own.orcaCalls().some(([command]) => command === 'terminal switch'), isSwitched, 'a switch only to a terminal that is there');
        own.unchanged();
      } catch (error) {
        error.message = `${what}: ${error.message}`;
        throw error;
      }
    }));
  });

  test('an Orca that does not say whether it went there is believed', async (t) => {
    const own = await make(t, { orca: { terminals: [terminal(1)], says: { 'terminal switch': '{"ok":true,"result":{"focus":{"handle":"term_1","tabId":"a","worktreeId":"b"}}}' } } });
    assert.deepEqual(await own.open(), { shown: true });
  });
});
