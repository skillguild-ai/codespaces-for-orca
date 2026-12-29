// Issue 4, task 4.2, second half: the sign-ins of the agent tools on a Codespace (specs/connection,
// "Signing in is the person's act"; design, "Sign-ins on the Codespace"). Seam: `signIns`, `openSignIn`
// and `tryAgent` of `createCore(...)`. `gh` and `orca` are stand-ins that refuse what is not expected,
// also a flag, and the connection is a small program with a fixed answer; the last tests send the real
// script to a real bash. What matters most: as few sign-ins as possible. No terminal is opened for a
// tool that is signed in, whose state is not known, or whose terminal is open, and never two at once.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import {
  answerWith, assertNothingPrivate, fakeToken, idOf, LABELS, makeScriptPlace, makeSignInsWorld, PRIVATE, programOf, SCRIPT, TOOLS,
} from './helpers/sign-ins-place.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import { server, sshHost } from './helpers/notice-place.js';
import { allBytesIn, assertNothingOf, elsewhere, everythingIn, failsWith, HOUR, isAlive, lockRefused, MINUTE, settledOf, until } from './helpers/world.js';
import { assertTimes } from './helpers/texts.js';

const test = it;
const COMMANDS = {
  claude: 'orca account add --agent claude',
  codex: 'orca account add --agent codex',
  antigravity: programOf('antigravity'),
  copilot: `${programOf('copilot')} login`,
};
const flag = (argv, name) => argv[argv.indexOf(name) + 1];
/** The three calls, each for a tool, with other options than the usual ones. */
const CALLS = {
  signIns: (place, options) => place.signIns(options),
  openSignIn: (place, options) => place.open('claude', options),
  tryAgent: (place, options) => place.tryAgent('claude', options),
};
function assertSays(text, ...words) {
  assertTimes(text);
  assert.equal(typeof text, 'string', 'there is a text');
  for (const word of words) assert.match(text, word);
}
/** No terminal was opened and no agent started. */
function assertNothingDone(place, name) {
  assert.deepEqual([place.creates(), place.launches()], [[], []], name);
}
/**
 * `work` waits when another call holds what it needs, the lock of the record. Waits until it waits for that lock, or
 * has ended, as one that does harm would. Called right after `work` began: a lock is asked for only after a step on
 * the disk.
 */
async function meanwhile(t, { world, one }, work) {
  const waits = lockRefused(t, path.join(world.recordsDir, `${one.id}.lock`));
  const ended = settledOf(work);
  await until(() => waits() || ended(), 'it to wait for the lock of the record, or to end');
}
/** What came of a call beside another one: a status, or 'refused' with an error for a person. */
const outcome = (work) => work.then(({ status }) => status, async (error) => {
  await failsWith(Promise.reject(error), error?.code);
  return 'refused';
});

describe('signIns: what is told', { concurrency: 6 }, () => {
  test('all four, each with its state, and nothing else is done', async (t) => {
    const place = await makeSignInsWorld(t);
    const before = await place.record();
    const states = {
      claude: ['in', { account: 'id-1', selected: false, reason: 'not-selected' }], codex: 'unknown', antigravity: 'absent', copilot: 'in',
    };
    const said = await place.signIns({ connection: place.connection(answerWith(states)) });

    assert.deepEqual(Object.keys(said).sort(), ['id', 'name', 'text', 'tools']);
    assert.deepEqual([said.id, said.name], [place.one.id, place.one.name]);
    assert.ok(Array.isArray(said.tools));
    assert.deepEqual(said.tools.toSorted((a, b) => TOOLS.indexOf(a.tool) - TOOLS.indexOf(b.tool)), [
      { tool: 'claude', label: 'Claude Code', installed: true, signedIn: true, how: 'asked', account: 'id-1', selected: false, reason: 'not-selected' },
      { tool: 'codex', label: 'Codex', installed: true, signedIn: null, how: null, account: null, selected: null, reason: 'timed-out' },
      { tool: 'antigravity', label: 'Antigravity', installed: false, signedIn: false, how: null, account: null, selected: null, reason: null },
      { tool: 'copilot', label: 'GitHub Copilot', installed: true, signedIn: true, how: 'file', account: null, selected: null, reason: null },
    ]);
    assertNothingDone(place);
    assert.deepEqual(await place.record(), before);
  });

  test('the text has a line for each tool, says "stored", and that an agent can be started as a check', async (t) => {
    const place = await makeSignInsWorld(t);
    const lineOf = (text, tool) => {
      const found = text.split('\n').find((line) => line.includes(LABELS[tool]));
      assert.ok(found, `a line for ${tool} in: ${text}`);
      return found;
    };
    place.tools({ claude: 'in', codex: 'out', antigravity: 'unknown', copilot: 'absent' });
    const { text } = await place.signIns();
    assert.equal(new Set(TOOLS.map((tool) => lineOf(text, tool))).size, 4, 'each has a line of its own');
    assertSays(text, /stored/i, /agent/i, /start/i);
    assertSays(lineOf(text, 'codex'), /\bnot?\b/i);
    assertSays(lineOf(text, 'antigravity'), /\b(not|cannot|unknown)\b/i);
    assertSays(lineOf(text, 'copilot'), /\b(not|missing)\b/i);
    const middle = ['claude', 'codex', 'antigravity', 'copilot'].map((tool) => lineOf(text, tool).replaceAll(LABELS[tool], ''));
    assert.equal(new Set(middle).size, 4, 'signed in, not signed in, not known and not there are four things');

    place.tools({ antigravity: ['in', { how: 'file' }] });
    const byFile = lineOf((await place.signIns()).text, 'antigravity');
    assertSays(byFile, /\bfile\b/i);
    place.tools();
    assert.notEqual(lineOf((await place.signIns()).text, 'antigravity'), byFile, 'the tool itself said it');

    place.tools({ codex: 'out', antigravity: ['out', { how: 'file' }], copilot: 'out' });
    const none = (await place.signIns()).text;
    for (const tool of ['antigravity', 'copilot']) {
      assertSays(lineOf(none, tool), /no sign-in found in its file/i);
      assert.doesNotMatch(lineOf(none, tool), /not signed in/i);
    }
    assertSays(lineOf(none, 'codex'), /not signed in/i);
  });

  test('the script goes to the standard input, the arguments to no shell, and lines before the last are a greeting', async (t) => {
    const place = await makeSignInsWorld(t);
    const words = ['two words', '$(touch ran)', "it's", '', '; exit 3', '-s'];
    const to = place.connection(`Welcome!\n${JSON.stringify(answerWith({ claude: 'in' }))}\n${JSON.stringify(answerWith({ claude: 'out' }))}\n`);
    const { tools } = await place.signIns({ connection: [...to, ...words] });
    assert.equal(tools.find(({ tool }) => tool === 'claude').signedIn, false);
    assert.deepEqual(to.arguments(), words);
    assert.ok(to.input().includes(fs.readFileSync(SCRIPT, 'utf8')), 'the whole script was sent');
  });

  test('what does not belong into the answer reaches nobody', async (t) => {
    const place = await makeSignInsWorld(t);
    const { address, name, link, token } = PRIVATE;
    for (const more of [{ email: address, name, link, token }, { reason: `${address} ${link} ${token}` }]) {
      place.tools({ claude: ['unknown', more] });
      for (const [method, call] of Object.entries(CALLS)) {
        const said = await call(place).then((answer) => inspect(answer, { depth: null }), everythingIn);
        assertNothingPrivate(said, method);
      }
    }
    assertNothingPrivate(allBytesIn(place.world.recordsDir), 'the records');
    assertNothingDone(place);
  });
});

describe('the sign-ins: what is refused, before anything connects', { concurrency: 6 }, () => {
  test('a connection that is not a list of texts', async (t) => {
    const place = await makeSignInsWorld(t);
    for (const call of Object.values(CALLS)) {
      for (const connection of [undefined, null, 'ssh my-host', [], {}, ['ssh', 7], [['ssh']]]) await failsWith(call(place, { connection }), 'bad-connection');
    }
    assertNothingDone(place);
  });

  test('a Codespace that is not Available is not started', async (t) => {
    const place = await makeSignInsWorld(t);
    place.world.change((state) => { state.looksUntilOff = null; });
    for (const state of ['Shutdown', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'a new word']) {
      place.world.setCodespace(place.one.name, { state });
      for (const call of Object.values(CALLS)) await failsWith(call(place), 'codespace-off');
      assert.equal(place.world.onGitHub()[0].state, state, 'it stays as it is');
    }
    assert.ok(!place.usual.ran(), 'nothing connected');
    assertNothingDone(place);
  });

  test('one that the plugin did not make, and one with a damaged record', async (t) => {
    const place = await makeSignInsWorld(t);
    const { world, one, usual } = place;
    const stranger = elsewhere(1);
    world.change((state) => { state.codespaces.push(stranger); });
    fs.writeFileSync(one.file, '{"id":');
    for (const method of Object.keys(CALLS)) {
      await failsWith(world.core()[method](stranger.name, { tool: 'claude', connection: usual }), 'not-made-here');
      await failsWith(CALLS[method](place), 'record-unreadable');
    }
    assert.ok(!usual.ran());
    assert.equal(fs.readFileSync(one.file, 'utf8'), '{"id":');
    assert.deepEqual(await world.records.read(stranger.id), { status: 'missing' });
    assertNothingDone(place);
  });
});

describe('the sign-ins: the script gives no answer', { concurrency: 6 }, () => {
  test('it cannot be started, or ends with an error, also after a good answer', async (t) => {
    const place = await makeSignInsWorld(t);
    const token = fakeToken('gho_');
    for (const call of Object.values(CALLS)) {
      await failsWith(call(place, { connection: [path.join(place.world.root, 'no such program')] }), 'sign-ins-failed');
      await failsWith(call(place, { connection: place.connection(answerWith(), { end: 'exit 255' }) }), 'sign-ins-failed');
      const error = await failsWith(call(place, { connection: place.connection('', { end: `echo "jq is not there ${token}" >&2; exit 1` }) }), 'sign-ins-failed');
      assert.match(error.message, /jq/, 'it says what is missing');
      assertNothingOf(token, everythingIn(error), 'the error');
    }
    assertNothingDone(place);
  });

  test('an answer of another form is refused', async (t) => {
    const place = await makeSignInsWorld(t);
    const good = JSON.stringify(answerWith());
    const without = (field) => {
      const answer = answerWith();
      delete answer.tools.claude[field];
      return answer;
    };
    const bad = {
      nothing: '', 'only a greeting': 'Welcome!\n', 'half an answer': good.slice(0, -20), 'something after it': `${good}\nlogout\n`,
      null: 'null\n', 'a list': '[]\n', 'an empty object': '{}\n', 'another version': { ...answerWith(), signIns: 2 },
      'no tools': { signIns: 1 }, 'tools that are null': { signIns: 1, tools: null },
      ...Object.fromEntries(TOOLS.map((tool) => [`no ${tool}`, { signIns: 1, tools: { ...answerWith().tools, [tool]: undefined } }])),
      'a tool that is null': { signIns: 1, tools: { ...answerWith().tools, codex: null } },
      ...Object.fromEntries(['program', 'signedIn', 'how', 'account', 'selected', 'reason'].map((field) => [`no ${field}`, without(field)])),
      ...Object.fromEntries(Object.entries({
        '"signed in" as a word': { signedIn: 'yes' }, 'a program that is a number': { program: 7 }, 'an account that is a number': { account: 7 },
        '"selected" as a word': { selected: 'yes' }, 'a "how" that nobody knows': { how: 'guessed' },
        'not told, and no reason': { signedIn: null, how: null, account: null, selected: null, reason: null },
      }).map(([name, more]) => [name, answerWith({ claude: ['in', more] })])),
    };
    for (const [name, said] of Object.entries(bad)) {
      const connection = place.connection(said);
      for (const call of name === 'nothing' ? Object.values(CALLS) : [CALLS.signIns]) {
        await failsWith(call(place, { connection }), 'sign-ins-bad-answer').catch((error) => {
          error.message = `${name}: ${error.message}`;
          throw error;
        });
      }
    }
    assertNothingDone(place);
  });
});

// Alone: while it runs, the timers stand still for every test of this process.
describe('the sign-ins: the script gives no answer, at the time limit', () => {
  test('the time limit ends the connection and what it started', async (t) => {
    const place = await makeSignInsWorld(t);
    const clock = stopTimers(t);
    for (const [method, call] of Object.entries(CALLS)) {
      const [pids, alone] = [path.join(place.world.root, `pids of ${method}`), path.join(place.world.root, `${method} ended by itself`)];
      // Its child ends by itself after 50 seconds, and says so.
      const connection = place.connection(answerWith(), { sh: `trap '' TERM HUP; { sleep 50; : > '${alone}'; } & echo "$$ $!" > '${pids}.new'; mv '${pids}.new' '${pids}'; wait` });
      const asking = call(place, { connection, timeoutMs: 3000 });
      const ended = settledOf(asking);
      await untilInRealTime(() => fs.existsSync(pids) || ended(), `${method}: the connection to start its child`);
      clock.tick(3000);
      await failsWith(asking, 'sign-ins-timed-out');
      for (const pid of fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)) {
        await untilInRealTime(() => !isAlive(pid), `${method}: the connection and its child to be ended`);
      }
      assert.equal(fs.existsSync(alone), false, `${method}: the limit ended the child, it did not end by itself`);
    }
    assertNothingDone(place);
  });
});

describe('openSignIn: no sign-in too many', { concurrency: 6 }, () => {
  test('a tool that is signed in: that is told, and no terminal is opened', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ codex: ['in', { selected: false, reason: 'not-selected' }], antigravity: ['in', { how: 'file' }] });
    for (const tool of TOOLS) {
      const { status, tool: told, text } = await place.open(tool);
      assert.deepEqual([status, told], ['signed-in', tool]);
      assertSays(text, new RegExp(LABELS[tool]));
    }
    assertNothingDone(place);
  });

  test('it is not known, not installed, or no tool of the four: refused, and no terminal is opened', async (t) => {
    const place = await makeSignInsWorld(t);
    for (const reason of ['timed-out', 'orca-not-there', 'orca-gave-no-answer', 'not-understood']) {
      place.tools(Object.fromEntries(TOOLS.map((tool) => [tool, ['unknown', { reason }]])));
      for (const tool of TOOLS) await failsWith(place.open(tool), 'sign-in-unknown');
    }
    place.tools(Object.fromEntries(TOOLS.map((tool) => [tool, 'absent'])));
    for (const tool of TOOLS) await failsWith(place.open(tool), 'tool-not-there');
    place.tools(Object.fromEntries(TOOLS.map((tool) => [tool, 'out'])));
    for (const tool of [undefined, null, '', 'Claude', 'agy', 'claude ', 'toString', '__proto__', ['claude'], 7]) await failsWith(place.open(tool), 'bad-tool');
    assertNothingDone(place);
  });

  test('the terminal of an earlier call still runs: it is named, and no other is opened', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out', codex: 'out' });
    assert.equal((await place.open('claude')).status, 'opened');
    const record = await place.record();
    const all = (change) => () => place.changeTerminals((list) => list.map((one) => ({ ...one, ...change })));
    const others = Array.from({ length: 300 }, (_, i) => ({ handle: `term_other-${i}`, ptyId: `pty-other-${i}`, title: 'other', connected: true }));
    for (const [name, change] of [
      ['as it was made', () => {}], ['with another title', all({ title: '✳ something of a program' })], ['without a word on its connection', all({ connected: undefined })],
      ["after a restart of Orca's server", () => place.restartServer()], ['behind 300 others', () => place.changeTerminals((list) => [...others, ...list])],
    ]) {
      change();
      place.world.pass(HOUR);
      const { status, tool, text } = await place.open('claude');
      assert.deepEqual([status, tool], ['open-already', 'claude'], name);
      assertSays(text, /\bclose\b/i, /again/i);
      assertNothingPrivate(text, 'the text');
    }
    assert.equal(place.creates().length, 1);
    assert.deepEqual((await place.record()).signIns, record.signIns, 'the time is that of the opening');
    assert.deepEqual([...new Set(place.lists().map((argv) => flag(argv, '--limit')))], ['10000']);

    assert.equal((await place.open('codex')).status, 'opened', 'another tool has a terminal of its own');
    assert.deepEqual(Object.keys((await place.record()).signIns).sort(), ['claude', 'codex']);
    place.tools({ claude: 'in' });
    assert.equal((await place.open('claude')).status, 'signed-in', 'also while its terminal is still open');
    assert.equal(place.creates().length, 2);
  });

  test('that terminal is gone or has ended: a new one is opened, and takes its place in the record', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out' });
    await place.open('claude');
    for (const [name, change] of [
      ['closed', () => []],
      ['closed, and a terminal of the person has its title', (list) => list.map((one) => ({ ...one, handle: 'term_of-the-person', ptyId: 'pty-of-the-person' }))],
      ['not connected', (list) => list.map((one) => ({ ...one, connected: false, ptyId: null }))],
      ['ended', (list) => list.map((one) => ({ ...one, exitCause: 'made-up-cause' }))],
    ]) {
      place.changeTerminals(change);
      place.world.pass(MINUTE);
      const count = place.creates().length;
      assert.equal((await place.open('claude')).status, 'opened', name);
      assert.equal(place.creates().length, count + 1, name);
      const newest = idOf(place.terminals().at(-1));
      assert.deepEqual((await place.record()).signIns, { claude: { terminal: newest, at: new Date(place.world.now()).toISOString() } }, name);
      assert.equal((await place.open('claude')).status, 'open-already', name);
    }
  });

  test('Orca names no ptyId for the terminal: its handle is what it is known by', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out' });
    const terminal = { handle: 'term_without-a-pty', title: 'Sign in: Claude Code', connected: true };
    place.orca({ says: { 'terminal create': JSON.stringify({ id: 'made-up', ok: true, result: { terminal } }) } });
    assert.equal((await place.open('claude')).status, 'opened');
    assert.equal((await place.record()).signIns.claude.terminal, terminal.handle);
    place.changeTerminals(() => [{ ...terminal, handle: 'term_another' }, { ...terminal, title: 'another title' }]);
    assert.equal((await place.open('claude')).status, 'open-already');
  });

  test('Orca does not give its list of terminals, or not all of it: refused, and no terminal is opened', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out' });
    await place.open('claude');
    const before = await place.record();
    const answer = (result) => ({ says: { 'terminal list': JSON.stringify({ id: 'made-up', ok: true, result }) } });
    for (const trouble of [{ fails: 'terminal list' }, { says: { 'terminal list': 'no JSON' } }, answer({}), answer(null), answer({ terminals: {} }),
      answer({ terminals: [], truncated: true }), answer({ terminals: place.terminals(), truncated: true })]) {
      place.orca({ fails: null, says: {}, ...trouble });
      await failsWith(place.open('claude'), 'orca-failed');
    }
    assert.equal(place.creates().length, 1);
    assert.deepEqual(await place.record(), before);
    place.orca({ fails: null, says: {} });
    assert.equal((await place.open('claude')).status, 'open-already');
  });

  for (const cores of ['with one core', 'with two']) {
    test(`two calls at the same time, ${cores}: one terminal`, async (t) => {
      const place = await makeSignInsWorld(t);
      place.tools({ claude: 'out' });
      const one = place.world.core();
      const open = () => (cores === 'with one core' ? one : place.world.core()).openSignIn(place.one.name, { tool: 'claude', connection: place.usual });
      const [first, second] = await Promise.all([outcome(open()), outcome(open())]);
      assert.equal(place.creates().length, 1);
      const others = [first, second].toSorted((a) => (a === 'opened' ? -1 : 1));
      assert.equal(others[0], 'opened');
      assert.ok(['open-already', 'refused'].includes(others[1]), others[1]);
      assert.equal((await place.record()).signIns.claude.terminal, idOf(place.terminals()[0]));
    });
  }

  for (const point of ['orca terminal create', 'orca terminal create done']) {
    test(`two calls from two processes, the second at "${point}" of the first: one terminal`, async (t) => {
      const place = await makeSignInsWorld(t);
      place.tools({ claude: 'out' });
      place.holdAt(point);
      // These two would send the question to the Orca of another computer: the stand-in refuses them.
      const child = await place.child('openSignIn', 'claude', { ORCA_ENVIRONMENT: 'made-up', ORCA_PAIRING_CODE: 'made-up' });
      await place.world.reached(point, child.done().catch(() => {}));
      const second = outcome(place.open('claude'));
      await meanwhile(t, place, second);
      place.world.release(point);
      const { result, error } = await child.done();
      assert.equal(error, undefined);
      assert.equal(result.status, 'opened');
      assert.ok(['open-already', 'refused'].includes(await second), await second);
      assert.equal(place.creates().length, 1);
      assert.equal((await place.open('claude')).status, 'open-already');
    });
  }

  test('two tools at the same time: each has its terminal, and both stand in the record', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out', codex: 'out' });
    const open = (tool) => place.open(tool).then(({ status }) => status);
    assert.deepEqual(await Promise.all([open('claude'), open('codex')]), ['opened', 'opened']);
    const ids = Object.fromEntries(place.terminals().map((one) => [one.title, idOf(one)]));
    const { signIns } = await place.record();
    assert.deepEqual([signIns.claude.terminal, signIns.codex.terminal], [ids['Sign in: Claude Code'], ids['Sign in: Codex']]);
  });

  test('a call was cut off after Orca made the terminal: once the person has signed in there, none is opened', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out', codex: 'out' });
    place.orca({ loses: 'terminal create' });
    await failsWith(place.open('claude'), 'orca-failed');
    place.orca({ loses: null });

    place.holdAt('orca terminal create done');
    const child = await place.child('openSignIn', 'codex');
    await place.world.reached('orca terminal create done', child.done().catch(() => {}));
    await child.kill();
    place.world.release('orca terminal create done');
    assert.equal(place.terminals().length, 2, 'both terminals are there');

    place.tools();
    for (const tool of ['claude', 'codex']) assert.equal((await place.open(tool)).status, 'signed-in', tool);
    assert.equal(place.creates().length, 2);
  });

  /** A terminal of the person that has the title of ours: it is running, and was there before. The other one has no ptyId. */
  const PERSONS = { handle: 'term_of-the-person', ptyId: 'pty-of-the-person', title: 'Sign in: Claude Code', connected: true };
  const WITHOUT_PTY = { handle: 'term_without-a-pty', title: 'Sign in: Claude Code', connected: true };
  /** Orca makes the terminal, but the call ends before it knows which. Gives what the terminal is known by. */
  async function cutOff(place, how) {
    const before = place.terminals().map(idOf);
    const at = new Date(place.world.now()).toISOString();
    if (how === 'the plugin was ended') {
      place.holdAt('orca terminal create done');
      const child = await place.child('openSignIn', 'claude');
      await place.world.reached('orca terminal create done', child.done().catch(() => {}));
      await child.kill();
      place.world.release('orca terminal create done');
    } else {
      place.orca({ loses: 'terminal create' });
      await failsWith(place.open('claude'), 'orca-failed');
      place.orca({ loses: null });
    }
    const made = place.terminals().map(idOf).filter((id) => !before.includes(id));
    assert.equal(made.length, 1, 'Orca made one');
    assert.deepEqual((await place.record()).signIns.claude, { others: before, at }, 'the attempt is noted, with the terminals from before');
    return made[0];
  }

  for (const [how, restart] of [['the plugin was ended', false], ["Orca's answer was lost", false], ["Orca's answer was lost", true]]) {
    test(`cut off after Orca made the terminal (${how}${restart ? ", and its server started anew" : ''}), still not signed in: that terminal is found again, and none is opened`, async (t) => {
      const place = await makeSignInsWorld(t);
      place.tools({ claude: 'out' });
      place.changeTerminals(() => (restart ? [PERSONS] : [PERSONS, WITHOUT_PTY]));
      const id = await cutOff(place, how);
      if (restart) place.restartServer();

      place.world.pass(MINUTE);
      const { status, tool, text } = await place.open('claude');
      assert.deepEqual([status, tool], ['open-already', 'claude']);
      assertSays(text, /\bclose\b/i, /again/i);
      assert.equal((await place.record()).signIns.claude.terminal, id, 'ours, and not the one of the person');

      // From now on the record tells, as for any other.
      place.changeTerminals((list) => list.map((one) => (idOf(one) === id ? { ...one, title: 'another title' } : one)));
      assert.equal((await place.open('claude')).status, 'open-already');
      assert.equal(place.creates().length, 1);
    });
  }

  test('cut off, and the terminal that was made has ended: a new one is opened, whoever else has its title', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out' });
    for (const [name, end] of [
      ['closed', () => []], ['not connected', (one) => [{ ...one, connected: false, ptyId: null }]], ['ended', (one) => [{ ...one, exitCause: 'made-up-cause' }]],
    ]) {
      place.changeTerminals(() => [PERSONS]);
      const id = await cutOff(place, "Orca's answer was lost");
      place.changeTerminals((list) => list.flatMap((one) => (idOf(one) === id ? end(one) : [one])));
      const count = place.creates().length;
      place.world.pass(MINUTE);
      assert.equal((await place.open('claude')).status, 'opened', name);
      assert.equal(place.creates().length, count + 1, name);
      const newest = idOf(place.terminals().at(-1));
      assert.deepEqual((await place.record()).signIns.claude, { terminal: newest, at: new Date(place.world.now()).toISOString() }, name);
      assert.equal((await place.open('claude')).status, 'open-already', name);
    }
  });

  test('none was made: neither a terminal from before nor a new one of another tool is taken for it', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out', codex: 'out' });
    place.changeTerminals(() => [PERSONS]);
    place.orca({ fails: 'terminal create' });
    await failsWith(place.open('claude'), 'orca-failed');
    place.orca({ fails: null });
    assert.equal((await place.open('codex')).status, 'opened');
    assert.equal((await place.open('claude')).status, 'opened');
    const newest = place.terminals().at(-1);
    assert.deepEqual([newest.title, (await place.record()).signIns.claude.terminal], ['Sign in: Claude Code', idOf(newest)]);
  });
});

describe('openSignIn: the terminal', { concurrency: 6 }, () => {
  for (const tool of TOOLS) {
    test(`${tool}: it is opened in the repository on the Codespace, noted, and the text says what to do`, async (t) => {
      const place = await makeSignInsWorld(t);
      const before = await place.record();
      place.tools({ [tool]: 'out' });
      place.world.pass(7 * MINUTE);
      const answer = await place.open(tool);

      assert.deepEqual([answer.status, answer.tool], ['opened', tool]);
      const [argv, ...more] = place.creates();
      assert.deepEqual(more, []);
      const { environment, path: where } = place.one;
      assert.deepEqual(
        ['--environment', '--worktree', '--title', '--command'].map((name) => flag(argv, name)),
        [environment, `path:${where}`, `Sign in: ${LABELS[tool]}`, COMMANDS[tool]],
      );
      assert.deepEqual(await place.record(), { ...before, signIns: { [tool]: { terminal: place.terminals()[0].ptyId, at: new Date(place.world.now()).toISOString() } } });
      assertSays(answer.text, new RegExp(`Sign in: ${LABELS[tool]}`), /browser/i, /\b(never|not)\b[^.]*\bchat\b/i);
      assert.equal(/has Orca use that account/.test(answer.text), ['claude', 'codex'].includes(tool), answer.text);
      if (tool === 'copilot') assertSays(answer.text, /Store token in plaintext config file\?/, /\by\b/, /every program|all programs|any program/i, /deleted/i);
      if (tool === 'antigravity') assertSays(answer.text, /\b(stays?|remains?|keeps?)\b/i, /\bclosed?\b/i);
      assertNothingPrivate(inspect(answer), 'the answer');
      assertNothingPrivate(allBytesIn(place.world.recordsDir), 'the records');
      assert.deepEqual(place.launches(), []);
    });
  }

  test("a program's path that a shell could read in another way is not used", async (t) => {
    const place = await makeSignInsWorld(t);
    for (const program of ['agy', './agy', '~/agy', '/home/x/my bin/agy', '/x/agy;id', '/x/$(id)', "/x/a'b", '/x/agy\n', '/x/a\nb', '/x/é', '/x/agy --help']) {
      for (const tool of ['antigravity', 'copilot']) {
        place.tools({ [tool]: ['out', { program }] });
        await failsWith(place.open(tool), 'sign-ins-bad-answer');
      }
    }
    assertNothingDone(place);
    place.tools({ copilot: ['out', { program: '/usr/local/share/nvm-1.2/lib_x/copilot' }] });
    await place.open('copilot');
    assert.equal(flag(place.creates()[0], '--command'), '/usr/local/share/nvm-1.2/lib_x/copilot login');
  });

  test('Orca refuses to make it: an error with its words, nothing is noted, and the next call opens one', async (t) => {
    const place = await makeSignInsWorld(t);
    place.tools({ claude: 'out' });
    place.orca({ fails: 'terminal create' });
    const error = await failsWith(place.open('claude'), 'orca-failed');
    assert.match(error.message, /made up by the test/);
    assert.equal((await place.record()).signIns?.claude?.terminal ?? null, null, 'no terminal is named');
    place.orca({ fails: null });
    assert.equal((await place.open('claude')).status, 'opened');
    assert.equal(place.terminals().length, 1);
  });

  test('what another part writes into the record meanwhile stays, and a record that goes away is not made again', async (t) => {
    const place = await makeSignInsWorld(t);
    const { world, one } = place;
    place.tools({ claude: 'out', codex: 'out' });
    place.holdAt('orca terminal create');
    const first = place.open('claude');
    await world.reached('orca terminal create', first);
    const change = world.records.change(one.id, (record) => ({ ...record, power: 'stopping', note: 'new' }));
    await meanwhile(t, place, change);
    world.release('orca terminal create');
    assert.equal((await first).status, 'opened');
    await change;
    const { power, note, signIns } = await place.record();
    assert.deepEqual([power, note, signIns.claude.terminal], ['stopping', 'new', idOf(place.terminals()[0])]);

    place.holdAt('orca terminal create done');
    const second = outcome(place.open('codex'));
    await world.reached('orca terminal create done', second);
    const removal = world.records.remove(one.id);
    await meanwhile(t, place, removal);
    world.release('orca terminal create done');
    await Promise.all([second, removal]);
    assert.equal(await place.record(), null);
  });
});

describe('tryAgent: once, and only for a tool that is ready', { concurrency: 6 }, () => {
  for (const tool of TOOLS) {
    test(`${tool}: an agent is started without a prompt, and never again`, async (t) => {
      const place = await makeSignInsWorld(t);
      const before = await place.record();
      const at = new Date(place.world.now()).toISOString();
      const answer = await place.tryAgent(tool);

      assert.deepEqual([answer.status, answer.tool], ['started', tool]);
      assertSays(answer.text, new RegExp(LABELS[tool]));
      const [argv] = place.launches();
      assert.deepEqual(['--environment', '--agent', '--worktree'].map((name) => flag(argv, name)), [place.one.environment, tool, `path:${place.one.path}`]);
      const { agentTried, ...rest } = await place.record();
      assert.deepEqual(rest, before);
      assert.deepEqual([Object.keys(agentTried), agentTried[tool].at], [[tool], at]);

      // The record is enough for the answer, whether the Codespace is on or off: nothing connects, and Orca is not asked.
      place.world.pass(HOUR);
      const connection = place.connection(answerWith());
      const asked = () => place.world.journal().filter(({ event }) => event === 'orca').length;
      const count = asked();
      for (const state of ['Available', 'Shutdown']) {
        place.world.setCodespace(place.one.name, { state });
        const later = await place.tryAgent(tool, { connection });
        assert.deepEqual([connection.ran(), asked()], [false, count], state);
        assert.deepEqual([later.status, later.tool], ['tried-before', tool]);
        assertSays(later.text, new RegExp(`${at.slice(0, 16).replace('T', ' ')} UTC`), /start/i);
        assertNothingPrivate(inspect(later), 'the answer');
      }
      assert.equal((await place.record()).agentTried[tool].at, at, 'the time stays that of the try');
      assert.equal(place.launches().length, 1);
      assertNothingPrivate(inspect(answer), 'the answer');
      assertNothingPrivate(allBytesIn(place.world.recordsDir), 'the records');
      assert.deepEqual(place.creates(), []);
    });
  }

  test('not signed in, not told, or not selected: refused, nothing is started, and that was no try', async (t) => {
    const place = await makeSignInsWorld(t);
    for (const state of ['out', 'unknown', ['in', { selected: false, reason: 'not-selected' }]]) {
      place.tools({ claude: state });
      await failsWith(place.tryAgent('claude'), 'not-signed-in');
    }
    place.tools({ copilot: 'out' });
    await failsWith(place.tryAgent('copilot'), 'not-signed-in');
    await failsWith(place.tryAgent('agy'), 'bad-tool');
    assertNothingDone(place);
    place.tools();
    assert.equal((await place.tryAgent('claude')).status, 'started');
    assert.equal((await place.tryAgent('codex')).status, 'started', 'each tool has its own try');
    assert.equal(place.launches().length, 2);
  });

  test("the launch fails: not known whether an agent started, none of Orca's words but its code, and it is not tried again", async (t) => {
    const place = await makeSignInsWorld(t);
    const { world, one } = place;
    const { address, link, token } = PRIVATE;
    const words = `made up by the test: no room for ${address}, see ${link} or ${token}`;
    const [before, at] = [await place.record(), new Date(world.now()).toISOString()];
    let count = 0;
    for (const [trouble, code] of [
      [{ code: 'runtime_timeout' }, 'runtime_timeout'],
      ...['Somebody Private', 'Not_Small', 'with-a-hyphen', 'with_7', `of_${address}`, 'two_lines\nno_more', '', 90817, null].map((strange) => [{ code: strange }, null]),
      [{ fails: null, says: { 'agent launch': `no JSON, but ${words}` } }, null],
    ]) {
      const name = JSON.stringify(trouble.code ?? trouble);
      place.orca({ fails: 'agent launch', message: words, code: undefined, says: {}, ...trouble });
      const { status, tool, text } = await place.tryAgent('claude');
      assert.deepEqual([status, tool], ['not-known', 'claude'], name);
      assertSays(text, /not known/i, /\blook\b.*\bOrca\b/i);
      const later = await place.tryAgent('claude');
      assert.equal(later.status, 'tried-before', name);
      assertSays(later.text, /not known/i);

      if (code) assert.ok(text.includes(code), text);
      const said = text + later.text;
      assert.doesNotMatch(said, /made up|no room|no JSON/, name);
      if (!code && trouble.code) assert.ok(!said.includes(trouble.code), `${name} is left in: ${said}`);
      assertNothingPrivate(said + allBytesIn(world.recordsDir), 'the texts and the records');
      assert.deepEqual(await place.record(), { ...before, agentTried: { claude: { at } } }, name);
      count += 1;
      assert.equal(place.launches().length, count, name);
      // As if it had never been tried.
      await world.records.change(one.id, () => before);
    }
  });

  test('it is noted before the start, so a call that was cut off is not followed by a second start', async (t) => {
    const place = await makeSignInsWorld(t);
    place.holdAt('orca agent launch');
    const child = await place.child('tryAgent', 'claude');
    await place.world.reached('orca agent launch', child.done().catch(() => {}));
    const { agentTried } = await place.record();
    assert.equal(agentTried.claude.at, new Date(place.world.now()).toISOString());
    await child.kill();
    place.world.release('orca agent launch');
    const { status, text } = await place.tryAgent('claude');
    assert.equal(status, 'tried-before');
    assertSays(text, /\b(not|unknown)\b/i);

    // Here Orca started it, and its answer was lost.
    place.orca({ loses: 'agent launch' });
    assert.equal((await place.tryAgent('codex')).status, 'not-known');
    place.orca({ loses: null });
    assert.equal((await place.tryAgent('codex')).status, 'tried-before');
    assert.equal(place.launches().length, 2, 'one for each');
  });

  test('two calls at the same time: one start', async (t) => {
    const place = await makeSignInsWorld(t);
    place.holdAt('orca agent launch');
    const child = await place.child('tryAgent', 'claude');
    await place.world.reached('orca agent launch', child.done().catch(() => {}));
    const second = outcome(place.tryAgent('claude'));
    await meanwhile(t, place, second);
    place.world.release('orca agent launch');
    assert.equal((await child.done()).result?.status, 'started');
    assert.ok(['tried-before', 'refused'].includes(await second), await second);

    const codex = await Promise.all([1, 2].map(() => outcome(place.tryAgent('codex'))));
    assert.equal(codex.filter((status) => status === 'started').length, 1, String(codex));
    assert.equal(place.launches().length, 2, 'one for each tool');
  });
});

/** The two that do something on Orca's server of the Codespace: the state in which they do it, and what was done. */
const ON_THE_SERVER = {
  openSignIn: { state: 'out', ask: (place, tool, options) => place.open(tool, options), status: 'opened', done: (place) => place.creates() },
  tryAgent: { state: 'in', ask: (place, tool, options) => place.tryAgent(tool, options), status: 'started', done: (place) => place.launches() },
};
describe("the sign-ins: Orca's server of the Codespace", { concurrency: 4 }, () => {
  for (const [method, { state, ask, status, done }] of Object.entries(ON_THE_SERVER)) {
    const make = async (t, options) => {
      const place = await makeSignInsWorld(t, options);
      place.tools(Object.fromEntries(TOOLS.map((tool) => [tool, state])));
      const { file, host } = place.one;
      /** `signIns` only asks for the state of the tools: it works the same, and asks Orca nothing. */
      const stateIsTold = async (name) => {
        const asked = () => place.world.journal().filter(({ event }) => event === 'orca').length;
        const before = asked();
        assert.deepEqual((await place.signIns()).tools.map(({ signedIn }) => signedIn), TOOLS.map(() => state === 'in'), name);
        assert.equal(asked(), before, name);
      };
      return {
        place, host,
        async refused(tool, name) {
          const [text, count] = [fs.readFileSync(file, 'utf8'), done(place).length];
          await failsWith(ask(place, tool), 'not-connected-yet').catch((error) => {
            error.message = `${name}: ${error.message}`;
            throw error;
          });
          assert.equal(done(place).length, count, name);
          assert.equal(fs.readFileSync(file, 'utf8'), text, `${name}: nothing is changed in the record`);
          await stateIsTold(name);
        },
        async works(tool, id, name) {
          const count = done(place).length;
          assert.equal((await ask(place, tool)).status, status, name);
          assert.equal(done(place).length, count + 1, name);
          assert.equal(flag(done(place).at(-1), '--environment'), id, name);
          await stateIsTold(name);
        },
      };
    };

    test(`${method}: it is found by the one SSH host of our name; without it nothing is done, and that was no try`, async (t) => {
      const { place, host, refused, works } = await make(t, { connected: false });
      await refused('claude', 'the repository is not added yet');
      await place.connect();

      const [ours, second, other] = [sshHost(host), sshHost(host, { id: 't-second', connected: false, connectionStatus: 'disconnected' }), sshHost('cs-other')];
      const itsOwn = server(host);
      const onAnother = server(host, { orcadDeployment: { sshTargetId: other.id } });
      for (const [name, hosts, environments] of [
        ['two SSH hosts of our name', [ours, second], [itsOwn]],
        ['the same the other way round', [second, ours], [itsOwn]],
        ['no SSH host', [], [itsOwn]],
        ['only an SSH host of another name', [other], [onAnother]],
        ['no server', [ours], []],
        ['a server of our name on another host', [ours, other], [onAnother]],
        ['a server that the person paired by hand', [ours], [server(host, { orcadDeployment: undefined })]],
      ]) {
        place.orca({ hosts, environments });
        await refused('claude', name);
      }

      place.orca({ hosts: [{ ...ours, connected: false, connectionStatus: 'disconnected' }], environments: [itsOwn] });
      await works('claude', itsOwn.id, 'Orca says that the host is not connected');
      place.orca({
        hosts: [other, ours],
        environments: [server(host, { id: 'by-hand', orcadDeployment: undefined }), { ...onAnother, id: 'on-another' }, { ...itsOwn, name: 'another name' }],
      });
      await works('codex', itsOwn.id, 'the server on our host has another name');
    });

    test(`${method}: the server is not the one in the record: nothing is done until the record names it`, async (t) => {
      const { place, host, refused, works } = await make(t);
      place.orca({ environments: [server(host, { id: 'a-new-one' })] });
      await refused('claude', 'the record names another server');
      await place.connect({ server: undefined });
      await refused('claude', 'the record names none, as from an older version');

      // The record is read again when it is held: here `connected` goes out of it after the first look.
      const { file } = place.one;
      const { connected, ...without } = await place.record();
      const [gone, there] = [path.join(place.world.root, 'record without it'), fs.readFileSync(file, 'utf8')];
      fs.writeFileSync(gone, JSON.stringify(without));
      const connection = place.connection(answerWith({ claude: state }), { sh: `cp '${gone}' '${file}'` });
      await failsWith(ask(place, 'claude', { connection }), 'not-connected-yet');
      assert.ok(connection.ran());
      assertNothingDone(place);
      fs.writeFileSync(file, there);

      await place.connect({ server: 'a-new-one' });
      await works('claude', 'a-new-one', 'the record names it');
    });
  }
});

describe('the sign-ins: with the real script', { concurrency: 3 }, () => {
  /** Real bash with the real script and stand-ins for the tools, in a temporary home folder. */
  async function withScript(t) {
    const place = await makeSignInsWorld(t);
    const computer = await makeScriptPlace(t);
    const bash = (env = {}) => ['/usr/bin/env', '-i', ...Object.entries({ ...computer.env, ...env }).map(([name, value]) => `${name}=${value}`), '/bin/bash', '-s'];
    const signedIn = async (connection) => Object.fromEntries((await place.signIns({ connection })).tools.map(({ tool, signedIn: is }) => [tool, is]));
    return { place, computer, bash, signedIn };
  }

  test('each state arrives, and the command for a sign-in has the path that the script found', async (t) => {
    const { place, computer, bash, signedIn } = await withScript(t);
    computer.claude({ active: 'an-id', accounts: [{ id: 'an-id', is: 'out', createdAt: 1 }, { id: 'the-other', is: 'in', createdAt: 2 }] });
    computer.codex({ where: null });
    computer.antigravity({ status: 0 });
    computer.copilot({ where: 'local' });
    assert.deepEqual(await signedIn(bash()), { claude: true, codex: false, antigravity: true, copilot: false });
    assert.equal((await place.open('claude', { connection: bash() })).status, 'signed-in');
    await failsWith(place.open('codex', { connection: bash() }), 'tool-not-there');
    assert.equal((await place.open('copilot', { connection: bash() })).status, 'opened');
    assert.equal(flag(place.creates()[0], '--command'), `${path.join(computer.home, '.local/bin/copilot')} login`);
    assert.equal(computer.refused(), '');
  });

  test('one that hangs: the script answers before the connection is ended', async (t) => {
    const { computer, bash, signedIn } = await withScript(t);
    computer.claude({ system: 'hang' });
    computer.codex({ system: 'in' });
    computer.antigravity({ status: 'hang' });
    assert.deepEqual(await signedIn(bash()), { claude: null, codex: true, antigravity: null, copilot: false });
    await until(() => !computer.hanging().some(isAlive), 'both to be ended');
  });

  test('without jq there: an error that names it', async (t) => {
    const { place, computer, bash } = await withScript(t);
    const PATH = computer.pathWithout('jq', 'claude', 'codex', 'agy', 'copilot', 'orca');
    const { message } = await failsWith(place.signIns({ connection: bash({ PATH }) }), 'sign-ins-failed');
    assert.match(message, /\bjq\b/);
  });
});
