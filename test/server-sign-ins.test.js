// Issue 7, task 7.1: the sign-ins with the tools (specs connection, "Signing in is the person's act";
// agent-tools, "Who may do what"). Seam: the real program bin/server.js over its standard input and output,
// with stand-ins for `gh`, `orca` and `ssh`. The stand-in for `orca` puts a mail address into its answers,
// and helpers/server-place.js looks at each answer of a tool for it. Who is refused: server-who.test.js.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { HOST, lineWith, makeServerPlace, refuses, tells, test } from './helpers/server-place.js';
import { answerWith } from './helpers/sign-ins-place.js';

/** Ours is ready in Orca, and there Claude Code is signed in and Codex is not. */
async function makeReady(t) {
  const place = await makeServerPlace(t, { record: { connected: { at: '2026-12-22T17:00:00.000Z', path: '/workspaces/hello', server: `e-${HOST}` } } });
  place.world.lookSays(answerWith({ codex: 'out', antigravity: 'absent' }));
  return place;
}
const sign = (place, more = {}) => place.ranger('codespace_sign_in', { codespace: place.ours.name, ...more });
const opened = (place) => [place.asked('terminal create').length, place.asked('agent launch').length];

describe('codespace_sign_in', { concurrency: 4 }, () => {
  test('without a tool: the state of each, and nothing is opened', async (t) => {
    const place = await makeReady(t);
    const text = tells(await sign(place), 'GitHub Copilot');
    assert.doesNotMatch(lineWith(text, 'Claude Code'), /\bnot\b/);
    assert.match(lineWith(text, 'Codex'), /not signed in/);
    assert.match(lineWith(text, 'Antigravity'), /not installed/);
    assert.deepEqual(opened(place), [0, 0]);
  });

  test('with a tool that is not signed in: one terminal in Orca, and what the person does there; asked again, no second one', async (t) => {
    const place = await makeReady(t);
    tells(await sign(place, { tool: 'codex' }), 'Sign in: Codex', /\bbrowser\b/);
    assert.deepEqual(opened(place), [1, 0]);
    tells(await sign(place, { tool: 'codex' }), 'Sign in: Codex');
    assert.deepEqual(opened(place), [1, 0]);
  });

  test('with a tool that is signed in: said so, and nothing is opened', async (t) => {
    const place = await makeReady(t);
    tells(await sign(place, { tool: 'claude' }), 'Claude Code');
    assert.deepEqual(opened(place), [0, 0]);
  });

  test('tryAgent starts one agent, once; not without a tool, and not when the tool is not signed in', async (t) => {
    const place = await makeReady(t);
    refuses(await sign(place, { tryAgent: true }));
    refuses(await sign(place, { tool: 'codex', tryAgent: true }), 'Codex');
    assert.deepEqual(opened(place), [0, 0]);
    tells(await sign(place, { tool: 'claude', tryAgent: true }), 'Claude Code');
    tells(await sign(place, { tool: 'claude', tryAgent: true }));
    assert.deepEqual(opened(place), [0, 1]);
  });

  test('one that is stopped: refused, told that it has to be started, and nothing starts it by itself', async (t) => {
    const place = await makeReady(t);
    place.world.turnOff(place.ours.name);
    refuses(await sign(place, { tool: 'codex' }), /\bstart/i);
    assert.deepEqual([place.orders(), place.world.looks(), opened(place)], [[], [], [0, 0]]);
  });
});
