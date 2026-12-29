// Issue 3, task 3.3: one look at a Codespace over a connection that the caller gives (specs
// codespaces, "What would be lost is told first", "Looking does not wake", "Codespaces made
// elsewhere"; time-and-cost, "No stop in doubt"). Seam: `createCore(...).check(name, options)`.
// `gh` is the stand-in with its small GitHub, and the connection is a small program that leaves a
// mark when it runs and gives a fixed answer. The tests "with the real script" send it to a real bash,
// but the last, which reads the seconds that the core puts in front of it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makePlace, SCRIPT } from './helpers/check-place.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import {
  allBytesIn, assertNothingOf, elsewhere, failsWith, gitHubTime, HOUR, isAlive, madeUpToken, makeWorld, MINUTE, SECOND,
  settledOf, TOKEN_KINDS, until,
} from './helpers/world.js';

const test = it;
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/** What the script could say, with something in every list. */
const goodAnswer = () => ({
  check: 1,
  startedAt: '2026-12-22T17:00:01Z',
  endedAt: '2026-12-22T17:00:04Z',
  repositories: [{
    path: '/workspaces/hello',
    known: true,
    remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
    worktrees: [
      { path: '/workspaces/hello', branch: 'main', files: { count: 1, names: ['文件 "one".txt'] } },
      { path: '/workspaces/other', branch: null, files: null },
    ],
    branches: [{ name: 'topic', commits: 2, checkedOut: false }],
    tags: [{ name: 'v1', commits: 1 }],
    looseCommits: [{ commit: '12'.repeat(20), commits: 1, worktree: '/workspaces/other' }],
    stashes: [{ message: 'WIP on main: half', at: '2026-12-21T09:00:00Z' }, { message: 'old', at: null }],
  }],
  agents: [
    { tool: 'claude', name: null, state: 'working', since: '2026-12-22T16:00:00Z', confirmed: true, workspace: '/workspaces/hello', address: 'orca_session_id:1' },
    { tool: 'codex', name: 'codex', state: 'unknown', since: null, confirmed: false, workspace: '/workspaces/hello', address: 'term_1' },
  ],
  bots: [{ name: 'lives here', id: 'id-1', agent: 'claude', paused: false }],
  terminals: [
    { device: '/dev/pts/0', lastReadAt: '2026-12-22T16:50:00Z', orca: true, address: 'term_1', agent: true, tool: 'codex', program: null },
    { device: '/dev/pts/1', lastReadAt: '2026-12-22T16:55:00Z', orca: null, address: null, agent: null, tool: null, program: null },
    { device: '/dev/pts/2', lastReadAt: '2026-12-22T16:45:00Z', orca: true, address: 'term_2', agent: false, tool: null, program: true },
  ],
  lastKeyAt: '2026-12-22T16:50:00Z',
  template: {
    stayOnUntil: '2026-12-22T21:00:00Z',
    noProgramSince: '2026-12-22T16:30:00Z',
    keeperLog: ['2026-12-22T16:59:00Z keeper starts', '2026-12-22T17:00:00Z call ok; agents: working=1; stay on until 2026-12-22T21:00:00Z'],
    notes: [
      { what: 'codex', state: 'failed', since: '2026-12-22T16:59:30Z', text: 'the maker does not answer' },
      { what: 'own', state: 'running', since: '2026-12-22T16:59:40Z', text: '' },
    ],
  },
  desktop: { on: true, lastInputAt: '2026-12-22T16:40:00Z' },
  notSeen: [
    { what: 'files', where: '/workspaces/other', reason: 'not-readable' },
    { what: 'agents', where: null, reason: 'list-shortened' },
  ],
});

/** A Codespace that the plugin made and that is on. The clock stands on a whole second, as GitHub's times do. */
async function makeOwn(t) {
  const { name, id, ...codespace } = elsewhere(7, { displayName: 'made by the plugin' });
  const world = await makeWorld(t, { codespaces: [{ id, name, ...codespace }] });
  // The record is what says that the plugin made it.
  await world.records.change(id, () => ({ id, name, power: 'on', mine: { kept: ['as it is'] } }));

  let count = 0;
  /** A connection that prints a text, by default a good answer. `sh` runs before it, `end` after it. */
  const connection = (said = goodAnswer(), { sh = '', end = '' } = {}) => {
    count += 1;
    const at = (part) => path.join(world.root, `connection-${count}-${part}`);
    fs.writeFileSync(at('says'), typeof said === 'string' ? said : `${JSON.stringify(said)}\n`);
    fs.writeFileSync(at('program'), `#!/bin/sh
printf '%s\\0' "$@" > ${quoted(at('arguments'))}
: > ${quoted(at('ran'))}
cat > ${quoted(at('input'))}
${sh}
cat ${quoted(at('says'))}
${end}
`, { mode: 0o755 });
    return Object.assign([at('program')], {
      ran: () => fs.existsSync(at('ran')),
      input: () => fs.readFileSync(at('input'), 'utf8'),
      arguments: () => fs.readFileSync(at('arguments'), 'utf8').split('\0').slice(0, -1),
    });
  };
  const own = {
    world, name, id, connection,
    check: (to, options = {}) => world.core().check(name, { connection: to, ...options }),
    record: async () => (await world.records.read(id)).record,
    /** A good look, so that there is a last one. Gives what check() said. */
    async looked() {
      const answer = await own.check(connection());
      assert.equal(answer?.lookedNow, true, `check() looks at a Codespace that is on, got ${JSON.stringify(answer)}`);
      return answer;
    },
  };
  return own;
}

// Several at a time, since most of the time goes into starting programs. Each has its own world.
describe('check: a Codespace that is on', { concurrency: 6 }, () => {
  test('gives the answer of the script with the time when the look began, and keeps both in the record', async (t) => {
    const { world, name, id, connection, check, record } = await makeOwn(t);
    const before = await record();
    const began = world.now();
    // An hour passes while the script runs.
    const clock = path.join(world.childOptions.github, 'clock');
    // Written beside and renamed, so that a reader at that moment never sees half a number.
    const to = connection(goodAnswer(), { sh: `printf ${began + HOUR} > ${quoted(`${clock}.new`)} && mv ${quoted(`${clock}.new`)} ${quoted(clock)}` });

    const answer = await check(to);

    const look = { at: new Date(began).toISOString(), lastUsedAt: world.onGitHub()[0].last_used_at, answer: goodAnswer() };
    assert.match(look.lastUsedAt, /-05:00$/, 'as GitHub writes it');
    assert.deepEqual(answer, { id, name, state: 'Available', lookedNow: true, look, upToDate: 'yes', kept: true });
    assert.deepEqual(await record(), { ...before, lastLook: look }, 'the rest of the record stays');
    assert.deepEqual(before.mine, { kept: ['as it is'] });
  });

  test('GitHub is asked for the state before anything connects, and only asked', async (t) => {
    const { world, name, connection, check } = await makeOwn(t);
    const calls = path.join(world.childOptions.github, 'calls.jsonl');
    const asked = path.join(world.root, 'asked before');
    const already = world.calls().length;

    const answer = await check(connection(goodAnswer(), { sh: `cp ${quoted(calls)} ${quoted(asked)}` }));
    assert.equal(answer?.lookedNow, true);

    const before = fs.readFileSync(asked, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      .filter((line) => line.event === 'call').slice(already);
    assert.ok(before.some((call) => call.path.startsWith('user/codespaces')), `asked for ${name} first: ${JSON.stringify(before)}`);
    for (const call of world.calls().slice(already)) assert.equal(`${call.kind} ${call.method}`, 'api GET');
  });

  test('the script goes to the standard input, and the arguments reach the program without a shell', async (t) => {
    const { world, connection, check } = await makeOwn(t);
    const words = ['two words', '$(touch ran)', '`touch ran`', "it's", '"', '*', '', '; exit 3', '-s'];
    const to = connection();

    const answer = await check([...to, ...words]);

    assert.equal(answer?.lookedNow, true);
    assert.deepEqual(to.arguments(), words);
    assert.ok(to.input().includes(fs.readFileSync(SCRIPT, 'utf8')), 'the whole script was sent');
    assert.ok(!fs.existsSync(path.join(world.root, 'ran')) && !fs.existsSync('ran'));
  });

  test('lines before the last one are a greeting, also when one of them is JSON', async (t) => {
    const { connection, check } = await makeOwn(t);
    const greeting = `Welcome!\n\n{"check":1}\n${JSON.stringify({ ...goodAnswer(), agents: [] })}\n`;

    const answer = await check(connection(`${greeting}${JSON.stringify(goodAnswer())}\n`));

    assert.deepEqual(answer?.look?.answer, goodAnswer());
  });

  test('parts that could not be looked at stay null, never an empty list', async (t) => {
    const { connection, check, record } = await makeOwn(t);
    const blind = {
      ...goodAnswer(), repositories: null, agents: null, bots: null, terminals: null, lastKeyAt: null, template: null, desktop: null,
      notSeen: ['repositories', 'agents', 'bots', 'terminals', 'template', 'desktop'].map((what) => ({ what, where: null, reason: 'timed-out' })),
    };

    const answer = await check(connection(blind));

    assert.deepEqual(answer?.look?.answer, blind);
    assert.deepEqual((await record()).lastLook.answer, blind);
  });

  test('an answer in which nothing at all could be looked at is taken, with its reason', async (t) => {
    const { connection, check } = await makeOwn(t);
    const nothing = {
      ...goodAnswer(), repositories: null, agents: null, bots: null, terminals: null, lastKeyAt: null, template: null, desktop: null,
      notSeen: [{ what: 'everything', where: null, reason: 'no-jq' }],
    };

    const answer = await check(connection(nothing));

    assert.deepEqual(answer?.look?.answer, nothing);
  });

  test('a template without a set time, a log, a note or a time without programs is taken as it is', async (t) => {
    const { connection, check } = await makeOwn(t);
    const quiet = { ...goodAnswer(), template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] } };

    const answer = await check(connection(quiet));

    assert.deepEqual(answer?.look?.answer, quiet);
  });

  test('a desktop that runs or not, with or without a last input, is taken as it is and kept', async (t) => {
    const { connection, check, record } = await makeOwn(t);
    for (const on of [true, false]) {
      for (const lastInputAt of [null, '2026-12-22T16:40:00Z']) {
        const answer = await check(connection({ ...goodAnswer(), desktop: { on, lastInputAt } }));
        assert.deepEqual(answer?.look?.answer.desktop, { on, lastInputAt });
        assert.deepEqual((await record()).lastLook.answer.desktop, { on, lastInputAt });
      }
    }
    // While another shape is refused. The other ones stand with the bad answers below.
    await failsWith(check(connection({ ...goodAnswer(), desktop: 'on' })), 'check-bad-answer');
  });

  test('an agent of which Orca does not say everything is taken as it is', async (t) => {
    const { connection, check, record } = await makeOwn(t);
    const said = goodAnswer();
    said.agents.push({ tool: 'claude', name: null, state: 'working', since: null, confirmed: null, workspace: null, address: null });

    const answer = await check(connection(said));

    assert.deepEqual(answer?.look?.answer, said);
    assert.deepEqual((await record()).lastLook.answer, said);
  });

  test('a long answer with signs of more than one byte arrives whole', async (t) => {
    const { connection, check } = await makeOwn(t);
    const long = goodAnswer();
    long.repositories[0].branches = Array.from({ length: 5000 }, (_, i) => ({ name: `文件/ß/${i}`, commits: i + 1, checkedOut: false }));

    const answer = await check(connection(long));

    assert.deepEqual(answer?.look?.answer, long);
  });

  test('a token in the answer is neither in what check() gives nor in the record', async (t) => {
    const { world, connection, check, record } = await makeOwn(t);
    const tokens = TOKEN_KINDS.map(madeUpToken);
    const talkative = goodAnswer();
    talkative.repositories[0].branches = tokens.map((token) => ({ name: `topic-${token}`, commits: 1, checkedOut: false }));
    talkative.repositories[0].stashes[0].message = tokens.join(' ');
    talkative.agents[0].name = `use ${tokens[0]}`;
    talkative.template.keeperLog = tokens.map((token) => `call failed (${token})`);
    talkative.template.notes[0].text = tokens.join('\n');

    const answer = await check(connection(talkative));

    assert.equal(answer?.look?.answer.repositories[0].branches.length, tokens.length, 'the branches are still told');
    assert.equal((await record()).lastLook.answer.repositories[0].branches.length, tokens.length);
    assertNothingOf(tokens, JSON.stringify(answer), 'the answer');
    assertNothingOf(tokens, allBytesIn(world.recordsDir), 'the records');
  });

  test('a new look takes the place of the last one', async (t) => {
    const { world, connection, check, record, looked } = await makeOwn(t);
    await looked();
    world.pass(HOUR);
    const at = new Date(world.now()).toISOString();

    await check(connection({ ...goodAnswer(), bots: [] }));

    const { last_used_at: lastUsedAt } = world.onGitHub()[0];
    assert.deepEqual((await record()).lastLook, { at, lastUsedAt, answer: { ...goodAnswer(), bots: [] } });
  });

  it('a record that cannot be written: the look is given all the same, and it says that it was not kept', { skip: process.getuid() === 0 && 'root writes everywhere' }, async (t) => {
    const { world, connection, check, record, looked } = await makeOwn(t);
    const { look: last } = await looked();
    fs.chmodSync(world.recordsDir, 0o500);
    let answer;
    try {
      answer = await check(connection({ ...goodAnswer(), bots: [] }));
    } finally {
      fs.chmodSync(world.recordsDir, 0o700);
    }

    assert.deepEqual([answer.lookedNow, answer.upToDate, answer.kept], [true, 'yes', false]);
    assert.deepEqual(answer.look.answer.bots, []);
    assert.deepEqual((await record()).lastLook, last, 'the record is as it was');
  });
});

describe('a record that is deleted meanwhile is not made again', { concurrency: 3 }, () => {
  test('check: the answer is given, and it says that it was not kept', async (t) => {
    const { world, id, connection, check } = await makeOwn(t);
    const file = path.join(world.recordsDir, `${id}.json`);

    const answer = await check(connection(goodAnswer(), { sh: `rm ${quoted(file)}` }));

    assert.deepEqual([answer?.lookedNow, answer?.kept, answer?.look?.answer], [true, false, goodAnswer()]);
    assert.ok(!fs.existsSync(file));
  });

  for (const how of ['look', 'list']) {
    test(`${how}: the Codespace is told, and no record is written`, async (t) => {
      const { world, name, id } = await makeOwn(t);
      const file = path.join(world.recordsDir, `${id}.json`);
      // The plugin asks for the time after it has read the record and before it notes what it saw:
      // the only moment between the two that a test can reach.
      let asked = 0;
      const now = () => {
        asked += 1;
        fs.rmSync(file, { force: true });
        return new Date(world.now());
      };

      const said = await world.core({ now })[how](...(how === 'look' ? [name] : []));

      assert.equal([said].flat()[0]?.name, name);
      assert.ok(asked > 0, 'the record was deleted on the way');
      assert.ok(!fs.existsSync(file));
    });
  }
});

describe('check: a Codespace that is not on', { concurrency: 6 }, () => {
  test('in every state but Available nothing connects, and the last look is given with its time', async (t) => {
    const { world, name, connection, check, looked, record } = await makeOwn(t);
    const { look } = await looked();
    const before = await record();
    world.change((state) => {
      state.looksUntilOff = null;
    });
    const to = connection();
    const states = [
      'Shutdown', 'Archived', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'Unknown', 'Rebuilding', 'a new word',
    ];
    for (const state of states) {
      world.setCodespace(name, { state });
      const answer = await check(to);
      assert.deepEqual([answer?.state, answer?.lookedNow, answer?.look, answer?.kept], [state, false, look, true], state);
      assert.equal(world.onGitHub()[0].state, state, 'it stays as it is');
    }
    assert.ok(!to.ran(), 'nothing connected');
    assert.deepEqual((await record()).lastLook, before.lastLook);

    world.setCodespace(name, { state: 'Available' });
    await check(to);
    assert.ok(to.ran(), 'while it connects to one that is on');
  });

  test('never looked at: there is no look, and what is there is not known', async (t) => {
    const { world, name, connection, check } = await makeOwn(t);
    world.turnOff(name);

    const answer = await check(connection());

    assert.deepEqual([answer?.look, answer?.lookedNow, answer?.upToDate], [null, false, 'not-known']);
  });

  // The times count from here: the start of the script by the clock of the Codespace.
  const STARTED = Date.parse(goodAnswer().startedAt);
  const DAY = 1440; // minutes that GitHub keeps it, as in the one stop that was seen
  const stopped = (after, more = {}) => ({
    state: 'Shutdown',
    retention_period_minutes: DAY,
    retention_expires_at: gitHubTime(STARTED + after + DAY * MINUTE),
    ...more,
  });

  test('the last look counts only when it was not started again and stopped at most 5 minutes after the look', async (t) => {
    const { world, name, connection, check, looked } = await makeOwn(t);
    const { look } = await looked();
    const { last_used_at: used } = world.onGitHub()[0];
    const usedAt = Date.parse(used);
    const cases = [
      ['stopped when the script started', stopped(0), 'yes'],
      ['stopped a minute after it', stopped(MINUTE), 'yes'],
      ['stopped exactly 5 minutes after it', stopped(5 * MINUTE), 'yes'],
      ['stopped 5 minutes and a second after it', stopped(5 * MINUTE + SECOND), 'not-known'],
      ['stopped hours after it', stopped(3 * HOUR), 'not-known'],
      ['stopped a second before it', stopped(-SECOND), 'not-known'],
      ['started again a second later than the last time', stopped(MINUTE, { last_used_at: gitHubTime(usedAt + SECOND) }), 'not-known'],
      ['started again right after the look', stopped(MINUTE, { last_used_at: gitHubTime(STARTED + SECOND) }), 'not-known'],
      ['another start, before the look', stopped(MINUTE, { last_used_at: gitHubTime(STARTED - HOUR) }), 'not-known'],
      ['archived', stopped(MINUTE, { state: 'Archived' }), 'yes'],
      ['kept for 30 days', stopped(MINUTE, { retention_period_minutes: 43_200, retention_expires_at: gitHubTime(STARTED + MINUTE + 720 * HOUR) }), 'yes'],
      ['still shutting down', stopped(MINUTE, { state: 'ShuttingDown' }), 'not-known'],
      ['starting', stopped(MINUTE, { state: 'Starting' }), 'not-known'],
      ...['last_used_at', 'retention_expires_at', 'retention_period_minutes'].flatMap((field) => [
        [`${field} is null`, stopped(MINUTE, { [field]: null }), 'not-known'],
        [`${field} is no time`, stopped(MINUTE, { [field]: 'soon' }), 'not-known'],
        [`${field} is missing`, stopped(MINUTE, { [field]: undefined }), 'not-known'],
      ]),
    ];
    world.change((state) => {
      state.looksUntilOff = null;
    });
    const to = connection();
    for (const [what, codespace, expected] of cases) {
      world.setCodespace(name, { last_used_at: used, ...codespace });
      const answer = await check(to);
      assert.equal(answer?.upToDate, expected, what);
      assert.deepEqual(answer.look, look, 'the look is given in any case');
    }
    assert.ok(!to.ran());
  });

  test('the clock of the own computer plays no part, half an hour late or early', async (t) => {
    const { world, name, connection, check } = await makeOwn(t);
    for (const off of [-HOUR / 2, HOUR / 2]) {
      world.setCodespace(name, { state: 'Available' });
      world.pass(STARTED + off - world.now());
      const answer = await check(connection());
      assert.equal(Date.parse(answer?.look?.at), STARTED + off);

      world.setCodespace(name, stopped(MINUTE));
      assert.equal((await check(connection()))?.upToDate, 'yes', 'stopped a minute after the look, by the clock there');
      world.setCodespace(name, stopped(off + MINUTE));
      assert.equal((await check(connection()))?.upToDate, 'not-known', 'stopped a minute after the look, by the wrong clock');
    }
  });

  test('GitHub named no last use at the look: it does not count, also when it names none now', async (t) => {
    const { world, name, connection, check } = await makeOwn(t);
    for (const none of [null, undefined]) {
      world.setCodespace(name, { state: 'Available', last_used_at: none });
      const answer = await check(connection());
      assert.deepEqual([answer?.look?.lastUsedAt, answer?.upToDate], [null, 'yes']);

      world.setCodespace(name, stopped(MINUTE));
      assert.equal((await check(connection()))?.upToDate, 'not-known');
    }
  });
});

describe('check: what goes wrong', { concurrency: 6 }, () => {
  /** What `start` begins fails with this code, and the last look in the record is still the one from before. */
  async function failsAndKeeps(own, start, code) {
    const before = await own.record();
    assert.ok(before.lastLook, 'there is a last look');
    const error = await failsWith(start(), code);
    assert.deepEqual((await own.record()).lastLook, before.lastLook, 'the last look stays');
    return error;
  }

  test('a Codespace that the plugin did not make is not connected to, and gets no record', async (t) => {
    const { world, connection } = await makeOwn(t);
    const others = [elsewhere(1), elsewhere(2, { state: 'Shutdown' })];
    world.change((state) => {
      state.codespaces.push(...others);
    });
    const to = connection();

    for (const { name, id } of others) {
      await failsWith(world.core().check(name, { connection: to }), 'not-made-here');
      assert.deepEqual(await world.records.read(id), { status: 'missing' });
    }
    assert.ok(!to.ran());
  });

  test('a damaged record: nothing connects, and the file is not touched', async (t) => {
    const { world, id, connection, check } = await makeOwn(t);
    const file = path.join(world.recordsDir, `${id}.json`);
    fs.writeFileSync(file, '{"id":');
    const to = connection();

    await failsWith(check(to), 'record-unreadable');

    assert.ok(!to.ran());
    assert.equal(fs.readFileSync(file, 'utf8'), '{"id":');
  });

  test('GitHub does not know it, or does not answer: nothing connects', async (t) => {
    const { world, connection, check } = await makeOwn(t);
    const to = connection();

    await failsWith(world.core().check('not-there-x5v7wq9r', { connection: to }), 'not-found');
    world.trouble({ on: 'user/codespaces', kind: 'network' });
    await failsWith(check(to), 'gh-failed');

    assert.ok(!to.ran());
  });

  test('a connection that is not a list of texts is refused', async (t) => {
    const own = await makeOwn(t);
    await own.looked();
    for (const connection of [undefined, null, 'ssh my-host', [], {}, 7, ['ssh', 7], ['ssh', null], [['ssh']]]) {
      await failsAndKeeps(own, () => own.check(connection), 'bad-connection');
    }
    await failsAndKeeps(own, () => own.world.core().check(own.name), 'bad-connection');
  });

  test('the connection cannot be started, or ends with an error, also after a good answer', async (t) => {
    const own = await makeOwn(t);
    await own.looked();
    const token = madeUpToken('gho_');

    await failsAndKeeps(own, () => own.check([path.join(own.world.root, 'no such program')]), 'check-failed');
    await failsAndKeeps(own, () => own.check(own.connection(goodAnswer(), { end: 'exit 255' })), 'check-failed');
    // failsWith() looks for tokens in every part of the error.
    await failsAndKeeps(own, () => own.check(own.connection('', { end: `echo "refused: ${token}" >&2; exit 1` })), 'check-failed');
  });

  test('an answer that is no JSON, or not of the right shape, is refused and not kept', async (t) => {
    const own = await makeOwn(t);
    await own.looked();
    const changed = (change) => {
      const answer = goodAnswer();
      change(answer, answer.repositories[0]);
      return answer;
    };
    const without = (field) => changed((answer) => delete answer[field]);
    const bad = {
      'nothing': '',
      'only a greeting': 'Welcome!\n',
      'a token instead of an answer': `${madeUpToken('ghp_')}\n`,
      'half an answer': JSON.stringify(goodAnswer()).slice(0, -20),
      'something after the answer': `${JSON.stringify(goodAnswer())}\nlogout\n`,
      'null': 'null\n',
      'a list': '[]\n',
      'an empty object': '{}\n',
      'another version': changed((answer) => { answer.check = 2; }),
      ...Object.fromEntries(['startedAt', 'endedAt', 'repositories', 'agents', 'bots', 'terminals', 'lastKeyAt', 'template', 'desktop', 'notSeen']
        .map((field) => [`no ${field}`, without(field)])),
      'a start that is no time': changed((answer) => { answer.startedAt = 'today'; }),
      'repositories as a word': changed((answer) => { answer.repositories = 'none'; }),
      'a repository without its path': changed((_, repository) => { delete repository.path; }),
      'a repository without its branches': changed((_, repository) => { delete repository.branches; }),
      'branches that are null': changed((_, repository) => { repository.branches = null; }),
      '"known" as a word': changed((_, repository) => { repository.known = 'yes'; }),
      'commits as a word': changed((_, repository) => { repository.branches[0].commits = 'two'; }),
      'files as a list': changed((_, repository) => { repository.worktrees[0].files = []; }),
      'a file name that is a number': changed((_, repository) => { repository.worktrees[0].files.names = [7]; }),
      'a stash as a text': changed((_, repository) => { repository.stashes = ['WIP']; }),
      'a loose commit without its commit': changed((_, repository) => { delete repository.looseCommits[0].commit; }),
      'agents as an object': changed((answer) => { answer.agents = {}; }),
      'an agent without a state': changed((answer) => { delete answer.agents[0].state; }),
      'an agent in a state that nobody knows': changed((answer) => { answer.agents[0].state = 'asleep'; }),
      'an agent without a word on whether it is confirmed': changed((answer) => { delete answer.agents[0].confirmed; }),
      '"confirmed" as a word': changed((answer) => { answer.agents[0].confirmed = 'yes'; }),
      'a bot that is null': changed((answer) => { answer.bots = [null]; }),
      'a bot without a name': changed((answer) => { delete answer.bots[0].name; }),
      'a terminal without its time': changed((answer) => { delete answer.terminals[0].lastReadAt; }),
      'a terminal without a word on its program': changed((answer) => { delete answer.terminals[0].program; }),
      'the program of a terminal as a word': changed((answer) => { answer.terminals[2].program = 'yes'; }),
      'a last key that is a number': changed((answer) => { answer.lastKeyAt = 5; }),
      'a template as a list': changed((answer) => { answer.template = []; }),
      'an empty template': changed((answer) => { answer.template = {}; }),
      'a template without the time to stay on': changed((answer) => { delete answer.template.stayOnUntil; }),
      'a time to stay on that is a number': changed((answer) => { answer.template.stayOnUntil = 1797973200; }),
      'a template without the time since when no program runs': changed((answer) => { delete answer.template.noProgramSince; }),
      'a word for the time since when no program runs': changed((answer) => { answer.template.noProgramSince = 'no'; }),
      "the keeper's log as a text": changed((answer) => { answer.template.keeperLog = 'keeper starts'; }),
      "a line of the keeper's log that is null": changed((answer) => { answer.template.keeperLog = [null]; }),
      'notes that are null': changed((answer) => { answer.template.notes = null; }),
      'a note without its name': changed((answer) => { delete answer.template.notes[0].what; }),
      'a note in a state that nobody knows': changed((answer) => { answer.template.notes[0].state = 'done'; }),
      'a note without its time': changed((answer) => { answer.template.notes[0].since = null; }),
      'a note without its text': changed((answer) => { delete answer.template.notes[0].text; }),
      'a desktop as a list': changed((answer) => { answer.desktop = []; }),
      'a desktop as a word': changed((answer) => { answer.desktop = 'on'; }),
      'an empty desktop': changed((answer) => { answer.desktop = {}; }),
      'a desktop without a word on whether it runs': changed((answer) => { delete answer.desktop.on; }),
      'whether the desktop runs as a word': changed((answer) => { answer.desktop.on = 'yes'; }),
      'whether the desktop runs as null': changed((answer) => { answer.desktop.on = null; }),
      'a desktop without its last input': changed((answer) => { delete answer.desktop.lastInputAt; }),
      'a last input that is a number': changed((answer) => { answer.desktop.lastInputAt = 1797973200; }),
      'a last input that is no time': changed((answer) => { answer.desktop.lastInputAt = 'just now'; }),
      'something not seen without a reason': changed((answer) => { delete answer.notSeen[0].reason; }),
    };
    for (const [what, said] of Object.entries(bad)) {
      await failsAndKeeps(own, () => own.check(own.connection(said)), 'check-bad-answer').catch((error) => {
        error.message = `${what}: ${error.message}`;
        throw error;
      });
    }
  });
});

// Alone: while it runs, the timers stand still for every test of this process.
describe('check: what goes wrong, at the time limit', () => {
  test('the time limit ends the connection and what it started', async (t) => {
    const own = await makeOwn(t);
    await own.looked();
    const before = await own.record();
    assert.ok(before.lastLook, 'there is a last look');
    const [pids, alone] = [path.join(own.world.root, 'pids'), path.join(own.world.root, 'ended by itself')];
    // Its child ends by itself after 50 seconds, and says so.
    const stubborn = own.connection(goodAnswer(), {
      sh: `trap '' TERM HUP; { sleep 50; : > ${quoted(alone)}; } & echo "$$ $!" > ${quoted(`${pids}.new`)}; mv ${quoted(`${pids}.new`)} ${quoted(pids)}; wait`,
    });
    const clock = stopTimers(t);

    const checking = own.check(stubborn, { timeoutMs: 3000 });
    const ended = settledOf(checking);
    await untilInRealTime(() => fs.existsSync(pids) || ended(), 'the connection to start its child');
    clock.tick(3000);
    await failsWith(checking, 'check-timed-out');

    assert.deepEqual((await own.record()).lastLook, before.lastLook, 'the last look stays');
    for (const pid of fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)) {
      await untilInRealTime(() => !isAlive(pid), 'the connection and its child to be ended');
    }
    assert.equal(fs.existsSync(alone), false, 'the limit ended the child, it did not end by itself');
  });
});

describe('check: a part that is null must be named', { concurrency: 4 }, () => {
  for (const part of ['repositories', 'agents', 'bots', 'terminals', 'template', 'desktop']) {
    test(`${part} is null: refused when notSeen does not name it, taken when it does`, async (t) => {
      const own = await makeOwn(t);
      const { look } = await own.looked();
      const others = ['repositories', 'agents', 'bots', 'terminals', 'template', 'desktop', 'files'].filter((what) => what !== part);
      const blind = (names) => ({
        ...goodAnswer(), [part]: null, lastKeyAt: null, notSeen: names.map((what) => ({ what, where: null, reason: 'timed-out' })),
      });

      for (const names of [[], others]) {
        await failsWith(own.check(own.connection(blind(names))), 'check-bad-answer');
        assert.deepEqual((await own.record()).lastLook, look, 'the last look stays');
      }
      const answer = await own.check(own.connection(blind([part])));
      assert.equal(answer?.look?.answer[part], null);
      assert.equal(answer.lookedNow, true);
    });
  }
});

describe('check: with the real script', { concurrency: 2 }, () => {
  /** Real bash with the real script, in a temporary home folder. */
  async function withPlace(t) {
    const own = await makeOwn(t);
    const place = await makePlace(t);
    const { repo } = await place.cloned(path.join(place.home, 'hello'));
    await place.branch(repo, 'topic', 2);
    // Without arguments the script looks in the home folder, and in /workspaces when it is there.
    const bash = ['env', ...Object.entries(place.env).map(([name, value]) => `${name}=${value}`), 'bash', '-s'];
    const assertTold = (answer) => {
      const repository = answer?.look?.answer.repositories?.find((each) => each.path === repo);
      assert.deepEqual([repository?.known, repository?.branches], [true, [{ name: 'topic', commits: 2, checkedOut: false }]]);
    };
    return { own, place, bash, assertTold };
  }

  test('a branch that is only there is told and kept in the record', async (t) => {
    const { own, bash, assertTold } = await withPlace(t);

    const answer = await own.check(bash);

    assertTold(answer);
    assert.deepEqual((await own.record()).lastLook, answer.look);
  });

  test('the desktop is told, and its password is neither in the answer nor in the records', async (t) => {
    const { own, place, bash } = await withPlace(t);
    const password = 'q7RtZ2mK';
    const folder = path.join(place.home, '.local/state/orca-template/desktop');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'password'), `${password}\n`);

    const answer = await own.check(bash);

    assert.deepEqual(answer?.look?.answer.desktop, { on: false, lastInputAt: null });
    assert.ok(!JSON.stringify(answer).includes(password), 'not in the answer');
    assert.ok(!allBytesIn(own.world.recordsDir).includes(password), 'not in the records');
  });

  test('the script ends before the time limit of the connection, so that a part that hangs does not cost the rest', async (t) => {
    const { own, place, bash, assertTold } = await withPlace(t);
    const h = place.hang();
    place.orca({ agents: { sh: h.sh }, bots: { sh: h.sh } });

    // 20 seconds less than 28 are 8 for the script (share = 1).
    const running = own.check(bash, { timeoutMs: 28_000 });
    for (const [i, [firstWord, secondWord]] of [['worktree', 'ps'], ['agent', 'list'], ['bot', 'list']].entries()) {
      const call = await place.timeout.waitForCall(
        (c) => c.argv.includes(firstWord) && c.argv.includes(secondWord),
        `orca ${firstWord} ${secondWord}`,
        { while: running },
      );
      assert.equal(call.duration, 1, `${firstWord} ${secondWord} gets share = 8 / 5 = 1`);
      assert.equal(call.grace, 2, `${firstWord} ${secondWord}: timeout uses -k 2`);
      await h.waitReady(i + 1, { while: running });
      await place.timeout.expire(call);
    }

    const answer = await running;

    await h.assertEnded('hanging orca');
    const findCall = place.timeout.calls().find((c) => c.argv[0] === 'find');
    assert.equal(findCall?.duration, 5, 'find is clamped to the remaining 5s after three 1s orca timeouts');
    assertTold(answer);
    assert.deepEqual([answer.look.answer.agents, answer.look.answer.bots], [null, null]);
  });

  test('a short time limit still leaves the script 5 seconds', async (t) => {
    const own = await makeOwn(t);
    const to = own.connection();
    const answer = await own.check(to, { timeoutMs: 15_000 });

    assert.deepEqual(answer?.look?.answer, goodAnswer(), 'the answer is told');
    const [before, after] = to.input().split(fs.readFileSync(SCRIPT, 'utf8'));
    assert.notEqual(after, undefined, 'the whole script was sent');
    assert.equal(execFileSync('/bin/bash', ['-c', `${before}\nprintf '%s' "$CHECK_SECONDS"`], { encoding: 'utf8' }), '5');
  });
});
