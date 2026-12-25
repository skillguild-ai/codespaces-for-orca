// Issue 4, task 4.3: the agents on one Codespace, as Orca on this computer knows them (spec
// time-and-cost, "No work, so it stops", "Stopped stays stopped"). Seam: `openOrca(...).agents(host)`.
// `orca` is a stand-in that knows the four questions for it and refuses any other.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openOrca } from '../core/orca.js';
import { failsWith, makeWorld } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 60_000 }, work);
const HOST = 'cs-one';
const raw = (more) => ({ agentType: 'claude', address: 'orca_session_id:1', state: 'working', stateStartedAt: Date.parse('2026-12-22T17:00:00Z'), ...more });

/** One in a workspace that the sidebar hides, as only `orca agent list` gives it. */
const hidden = (more) => ({ kind: 'terminal', paneKey: 'pane-hidden', agent: 'claude', title: 'in a hidden place', state: 'working', ...more });

/** Orca with our host behind another one, whose server has the name of our host. */
async function make(t, agents = [raw()], unseen = []) {
  const world = await makeWorld(t);
  world.orcaHas('cs-other', [raw({ conversationName: 'of another host' })]);
  world.orcaHas(HOST, agents, unseen);
  const orca = (change) => world.change((state) => { change(state.orca); });
  orca(({ hosts, environments }) => {
    environments[0].name = HOST;
    hosts.push({ id: 'local', kind: 'local', name: HOST });
  });
  return { orca, agents: () => openOrca(world.childOptions.orca).agents(HOST) };
}

describe('the agents of one host', { concurrency: 6 }, () => {
  test('one for each agent in every workspace of the server that is linked to the host, in the words of check', async (t) => {
    const { orca, agents } = await make(t, [
      raw({ conversationName: 'the talk', displayName: 'not this one' }),
      raw({ agentType: 'codex', address: 'term_2', displayName: 'shown', state: 'waiting', stateStartedAt: Date.parse('2026-12-22T16:59:59.999Z') }),
    ]);
    orca(({ worktrees }) => worktrees[`e-${HOST}`].worktrees.push({ path: '/workspaces/empty', agents: [] }, {
      path: '/workspaces/other',
      agents: [
        raw({ address: 'term_3', state: 'blocked', stateStartedAt: null, restoredUnconfirmed: true }),
        raw({ address: 'term_4', state: 'done', restoredUnconfirmed: false }),
        raw({ address: 'term_5', state: 'a new word' }),
      ],
    }));
    const since = '2026-12-22T17:00:00Z';
    assert.deepEqual(await agents(), [
      { address: 'orca_session_id:1', tool: 'claude', name: 'the talk', state: 'working', since, confirmed: true },
      { address: 'term_2', tool: 'codex', name: 'shown', state: 'waiting', since: '2026-12-22T16:59:59Z', confirmed: true },
      { address: 'term_3', tool: 'claude', name: null, state: 'blocked', since: null, confirmed: false },
      { address: 'term_4', tool: 'claude', name: null, state: 'done', since, confirmed: true },
      { address: 'term_5', tool: 'claude', name: null, state: 'unknown', since, confirmed: true },
    ]);
  });

  test('one in a workspace that the sidebar hides is told too, and nobody is told twice', async (t) => {
    const { agents } = await make(t, [raw({ state: 'waiting' })], [
      hidden(), hidden({ paneKey: 'pane-other', agent: 'codex', title: null, state: 'a new word' }),
    ]);
    assert.deepEqual(await agents(), [
      { address: 'orca_session_id:1', tool: 'claude', name: null, state: 'waiting', since: '2026-12-22T17:00:00Z', confirmed: true },
      { address: null, tool: 'claude', name: 'in a hidden place', state: 'working', since: null, confirmed: null },
      { address: null, tool: 'codex', name: null, state: 'unknown', since: null, confirmed: null },
    ]);
  });

  test('no agent there is an answer, and not an error', async (t) => {
    const { agents } = await make(t, []);
    assert.deepEqual(await agents(), []);
  });

  test('one list is cut off or gives no good answer: what is left counts only when it shows somebody at work', async (t) => {
    const server = `e-${HOST}`;
    const [shownWorks, hiddenWorks] = ['orca_session_id:1', 'in a hidden place'];
    // `agent list` has the shown ones too, with a title and without an address.
    const byTitle = { [shownWorks]: 'the title of its terminal', [hiddenWorks]: hiddenWorks };
    const byAddress = { [shownWorks]: shownWorks };
    const both = { ...byAddress, [hiddenWorks]: hiddenWorks };
    for (const [name, breaks, left] of [
      ['worktree ps is cut off', ({ worktrees }) => { worktrees[server].truncated = true; }, both],
      ['agent list is cut off', ({ agents }) => { agents[server].truncated = true; }, both],
      ['worktree ps fails', (orca) => { orca.fails = 'worktree ps'; }, byTitle],
      ['agent list fails', (orca) => { orca.fails = 'agent list'; }, byAddress],
      ['worktree ps has no list', ({ says }) => { says['worktree ps'] = '{"ok":true,"result":{}}'; }, byTitle],
      ['agent list has no list', ({ says }) => { says['agent list'] = '{"ok":true,"result":{}}'; }, byAddress],
    ]) {
      for (const works of [shownWorks, hiddenWorks, null]) {
        const state = (who) => ({ state: who === works ? 'working' : 'waiting' });
        const { orca, agents } = await make(t, [raw(state(shownWorks))], [hidden(state(hiddenWorks))]);
        orca(breaks);
        const said = `${name}, at work: ${works}`;
        if (left[works]) {
          const atWork = (await agents())?.filter((one) => one.state === 'working').map(({ address, name: title }) => address ?? title);
          assert.deepEqual(atWork, [left[works]], said);
        } else {
          await failsWith(agents(), 'orca-failed').catch((error) => {
            error.message = `${said}: ${error.message}`;
            throw error;
          });
        }
      }
    }
  });

  test('not known is an error and never "no agents": the host or its server is missing or not clear, or Orca gives no good answer', async (t) => {
    const good = (result) => JSON.stringify({ ok: true, result });
    for (const [name, breaks] of [
      ['Orca does not run, so it leaves the host out', (orca) => { orca.running = false; }],
      ['no host', ({ hosts }) => { hosts.splice(1, 1); }],
      ['two hosts', ({ hosts }) => { hosts.push({ id: 't-two', kind: 'ssh', name: HOST }); }],
      ['no server, but one with this name', ({ environments }) => { environments.splice(1, 1); }],
      ['two servers', ({ environments }) => { environments.push({ ...environments[1], id: 'e-two' }); }],
      ...['host list', 'environment list'].flatMap((command) => [
        [`${command}: an error`, (orca) => { orca.fails = command; }],
        [`${command}: no JSON`, ({ says }) => { says[command] = 'Orca says hello\n'; }],
        [`${command}: no list`, ({ says }) => { says[command] = good({ something: 'else' }); }],
      ]),
      // Nobody is at work in what is left of these.
      ['a workspace without a list of agents', ({ says, agents }) => {
        says['worktree ps'] = good({ worktrees: [{ path: '/workspaces/x' }] });
        agents[`e-${HOST}`].agents = [];
      }],
    ]) {
      const { orca, agents } = await make(t);
      orca(breaks);
      await failsWith(agents(), 'orca-failed').catch((error) => {
        error.message = `${name}: ${error.message}`;
        throw error;
      });
    }
  });
});
