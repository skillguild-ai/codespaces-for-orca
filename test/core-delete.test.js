// Issue 3, task 3.4: a deletion in two steps (specs codespaces, "Delete only with a yes that names
// it", "What would be lost is told first", "Codespaces made elsewhere"; agent-tools, "Two steps for
// what costs or destroys", "A plan holds once and not for long"). Seam: `createCore(...).planDelete`
// and `.delete`. `gh` and `orca` are stand-ins that share one list of calls, the connection of the
// look is a small program, and `ssh` with the file of the SSH configuration is real. The stand-in
// for `gh` lets nothing through but looks and the DELETE.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertPlan, makeOwn, test, testGate, YES } from './helpers/change-place.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import { acts, elsewhere, failsWith, HOUR, MINUTE, SECOND, settledOf } from './helpers/world.js';
import { assertInWords, reasonsOfTheLook } from './helpers/texts.js';

const HOST = 'cs-one';
// The longest time that setTimeout keeps, about 24 days: a limit for a test that is not about the limit.
const NO_LIMIT = 2 ** 31 - 1;
const names = (count) => Array.from({ length: count }, (_, i) => `file-${String(i + 1).padStart(2, '0')}.txt`);
const nothingIn = (where) => ({
  path: where, known: true, remotes: [{ name: 'origin', address: 'github.com/octo-person/hello.git', answered: true }],
  worktrees: [{ path: where, branch: 'main', files: { count: 0, names: [] } }], branches: [], tags: [], looseCommits: [], stashes: [],
});
const cleanAnswer = () => ({
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z',
  repositories: [nothingIn('/workspaces/hello')], agents: [], bots: [], terminals: [], lastKeyAt: null, template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] }, desktop: { on: false, lastInputAt: null }, notSeen: [],
});
/** Something of each kind in one repository, and nothing in the other. */
const fullAnswer = () => ({
  ...cleanAnswer(),
  repositories: [{
    ...nothingIn('/workspaces/hello'),
    worktrees: [
      { path: '/workspaces/hello', branch: 'main', files: { count: 12, names: names(12) } },
      { path: '/workspaces/hello-two', branch: 'other', files: { count: 1, names: ['second-tree.txt'] } },
    ],
    branches: [{ name: 'topic/half', commits: 2, checkedOut: false }],
    tags: [{ name: 'v1-mine', commits: 1 }],
    looseCommits: [{ commit: 'c4'.repeat(20), commits: 3, worktree: '/workspaces/hello-two' }],
    stashes: [{ message: 'WIP on main: idea', at: '2026-12-21T09:00:00Z' }],
  }, nothingIn('/workspaces/library')],
  agents: [{ tool: 'claude', name: 'busy-one', state: 'working', since: null, confirmed: true, workspace: '/workspaces/hello', address: null }],
  bots: [{ name: 'lives-here', id: 'id-1', agent: 'claude', paused: false }],
  notSeen: [{ what: 'files', where: '/workspaces/closed', reason: 'not-readable' }],
});
/** The same, with everything looked at: only on such a look does a retry go on with the same yes. */
const wholeAnswer = () => ({ ...fullAnswer(), notSeen: [] });

const PERSONS = 'Host work\n  User me\n  IdentityFile /tmp/mine\n\n# the end, without a line break';

const ssh = (target, host, more = {}) => ({ id: target, kind: 'ssh', name: host, ...more });
const linked = (env, called, target) => ({ id: env, name: called, orcadDeployment: target && { sshTargetId: target } });
/** Servers in Orca that have the name of our host, and are not on it. */
const NOT_OURS = [
  linked('e-by-hand', HOST), linked('e-other-host', HOST, 't-work'),
  { id: 'e-wsl', name: HOST, orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } },
];

/** An own that is connected: its look, its block in the SSH configuration, and Orca's entries. `also` are more servers of others in Orca. */
async function make(t, { allows = ['DELETE'], also = [], ...options } = {}) {
  const own = await makeOwn(t, { allows, ...options });
  const { world, id, name, sibling } = own;
  const at = (part) => path.join(world.root, part);
  fs.writeFileSync(at('connection'), `#!/bin/sh\ncat > /dev/null\necho >> '${at('runs')}'\n. '${at('first')}'\ncat '${at('says')}'\n`, { mode: 0o755 });
  fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
  fs.writeFileSync(world.sshConfig, PERSONS);
  const { connection } = world.core();
  await connection.add({ id: sibling.id, name: sibling.name, host: 'cs-sibling' });
  let withoutOwn = fs.readFileSync(world.sshConfig, 'utf8');
  await connection.add({ id, name, host: HOST });

  const others = {
    hosts: [ssh('t-work', 'work'), ssh('t-sibling', 'cs-sibling'), ssh('t-like', `${HOST}-two`), { id: 'local', kind: 'local', name: HOST }],
    environments: [linked('e-work', 'work', 't-work'), linked('e-sibling', 'cs-sibling', 't-sibling'), linked('e-like', `${HOST}-two`), linked('e-none', 'home'), ...also],
  };
  world.change((state) => {
    state.watch = { record: at(`records/${id}.json`), sshConfig: world.sshConfig, block: `# >>> codespaces-for-orca ${id} ` };
    state.orca.hosts = [others.hosts[0], ssh('t-one', HOST), ...others.hosts.slice(1)];
    state.orca.environments = [linked('e-linked', 'another name', 't-one'), ...others.environments, linked('e-named', HOST, 't-one')];
  });

  Object.assign(own, {
    connection: [at('connection')],
    /** What the look says from now on. `first` is shell that runs before it. */
    says(answer, first = '') {
      fs.writeFileSync(at('says'), `${JSON.stringify(answer)}\n`);
      fs.writeFileSync(at('first'), `${first}\n`);
      own.answer = answer;
    },
    runs: () => (fs.existsSync(at('runs')) ? fs.readFileSync(at('runs'), 'utf8').length : 0),
    plan: async (more = {}) => assertPlan(await world.core().planDelete(name, { connection: own.connection, ...more })),
    delete: (planId, more = {}) => world.core(more.core).delete({ planId, yes: YES, connection: own.connection, ...more }),
    order: (event) => world.change((state) => { state.nextOrders.push(event); }),
    set: (more) => world.change((state) => { Object.assign(state, more); }),
    orca: (more) => world.change((state) => { Object.assign(state.orca, more); }),
    orders: () => world.orders().length,
    hasBlock: () => fs.readFileSync(world.sshConfig, 'utf8').includes(`codespaces-for-orca ${id} `),
    inOrca: () => world.change(({ orca: { hosts, environments } }) => ({ hosts, environments })),
    status: (planId) => JSON.parse(fs.readFileSync(own.planFile(planId), 'utf8')).status,
    /** The plan's 24 hours are over in this many milliseconds. */
    leaves: ({ expiresAt }, left) => world.pass(Date.parse(expiresAt) - world.now() - left),
    /** From now on GitHub has it no longer. */
    isGone: () => world.change((state) => { state.codespaces.find((one) => one.id === id)._looksLeft = 0; }),
    /** Our Codespace is gone, and another one of the plugin has its name: with its own id, record, block and host. */
    async replaced() {
      const next = elsewhere(77, { name, displayName: 'came later' });
      await world.records.change(next.id, () => ({ id: next.id, name, displayName: next.display_name, machine: next.machine.name, power: 'on' }));
      await connection.add({ id: next.id, name, host: 'cs-later' });
      withoutOwn = fs.readFileSync(world.sshConfig, 'utf8').replace(new RegExp(`# >>> codespaces-for-orca ${id} [^]*?# <<< codespaces-for-orca ${id}\\n`), '');
      others.hosts.push(ssh('t-later', 'cs-later'));
      others.environments.push(linked('e-later', 'cs-later', 't-later'));
      world.change((state) => {
        state.codespaces = [...state.codespaces.filter((one) => one.id !== id), next];
        state.orca.hosts.push(ssh('t-later', 'cs-later'));
        state.orca.environments.push(linked('e-later', 'cs-later', 't-later'));
      });
      const record = await own.record(next.id);
      return {
        id: next.id,
        async stays() {
          assert.equal(own.onGitHub()?.id, next.id, 'the other one is on GitHub');
          assert.deepEqual(await own.record(next.id), record, 'its record');
        },
      };
    },
    /** It goes off now; `after` the start of the test. */
    goesOff(after) {
      world.pass(after);
      world.turnOff(name);
    },
    async othersStay() {
      const orca = world.change((state) => state.orca);
      for (const [kind, all] of Object.entries(others)) {
        for (const one of all) assert.ok(orca[kind].some(({ id: each }) => each === one.id), `Orca still has ${one.id}`);
      }
      for (const { name: other, machine } of [sibling, own.stranger]) assert.deepEqual(own.onGitHub(other)?.machine, machine);
      assert.equal((await own.record(sibling.id)).power, 'on');
    },
    /** Gone everywhere, and all the rest is as it was. `left` are entries of ours that stay in Orca. */
    async gone({ orders = 1, left = [] } = {}) {
      assert.equal(own.onGitHub(), null, 'gone from GitHub');
      await own.cleared({ orders, left });
    },
    async cleared({ orders, left = [] }) {
      assert.equal(own.orders(), orders, 'the orders that were sent');
      assert.ok(world.orders().every(({ argv }) => argv.join(' ') === `api --hostname github.com -X DELETE user/codespaces/${name}`));
      assert.deepEqual(await world.records.read(id), { status: 'missing' });
      assert.equal(fs.readFileSync(world.sshConfig, 'utf8'), withoutOwn, 'the SSH configuration without the block');
      const ids = (...lists) => lists.flat().map((one) => one.id ?? one).sort();
      const { hosts, environments } = own.inOrca();
      assert.deepEqual(ids(hosts, environments), ids(others.hosts, others.environments, left), 'what Orca still has');
      await own.othersStay();
    },
    /** GitHub has not said that it is gone: whatever leads to it stays, and nothing can start it. */
    async waits(power = 'off') {
      assert.equal((await own.record())?.power, power, 'the word in the record');
      assert.ok(own.hasBlock(), 'the block is there');
      assert.ok(world.change((state) => state.orca.hosts).some(({ id: each }) => each === 't-one'), 'Orca has the host');
      assert.ok(!world.journal().some(({ command }) => /forget|rm/.test(command ?? '')), 'Orca was told nothing');
    },
  });
  own.says(fullAnswer());
  return own;
}

const change = (what) => (own) => {
  const answer = structuredClone(own.answer);
  what(answer, answer.repositories);
  own.says(answer);
};
const DELETED = (own, notices = []) => ({ status: 'deleted', name: own.name, notices });
const codes = ({ notices }) => notices.map(({ code }) => code);

describe('the question before a deletion', { concurrency: 8 }, () => {
  test('names all that exists only there, by its place, and deletes nothing', async (t) => {
    const own = await make(t);
    own.world.pass(7 * MINUTE);
    await own.unchanged();
    const plan = await own.plan();

    assert.deepEqual(plan.codespace, {
      id: own.id, name: own.name, displayName: 'made by the plugin', repository: 'octo-person/hello', branch: 'main', state: 'Available',
    });
    assert.deepEqual([plan.account, plan.looked, plan.look.answer], ['octo-person', 'now', fullAnswer()]);
    assert.equal(plan.look.at, new Date(own.world.now()).toISOString());
    const { repositories, bots, notSeen } = plan.lost;
    assert.deepEqual([bots, notSeen], [['lives-here'], [{ what: 'files', where: '/workspaces/closed' }]]);
    assert.deepEqual(repositories.map((one) => [one.path, one.known]), [['/workspaces/hello', true]], 'only where something is');
    assert.deepEqual(repositories[0].files.filter(({ count }) => count !== 0), [
      { worktree: '/workspaces/hello', count: 12, names: names(12) }, { worktree: '/workspaces/hello-two', count: 1, names: ['second-tree.txt'] },
    ]);
    for (const [kind, name] of [['branches', 'topic/half'], ['tags', 'v1-mine'], ['looseCommits', 'c4c4'], ['stashes', 'WIP on main: idea']]) {
      assert.equal(repositories[0][kind].length, 1, kind);
      assert.ok(JSON.stringify(repositories[0][kind]).includes(name), kind);
    }

    const facts = [
      /\/workspaces\/hello\b/, /\/workspaces\/hello-two/, /second-tree\.txt/, /topic\/half/, /v1-mine/, /c4c4c4c/, /WIP on main: idea/,
      /lives-here/, /memory/i, /busy-one|claude/i, /\/workspaces\/closed/, /\.env\b/, /\bpush/i, /:07/, /\b12\b/, ...names(10).map((name) => new RegExp(name)),
    ];
    for (const fact of facts) assert.match(plan.text, fact);
    assert.ok(plan.text.includes(own.name) || plan.text.includes('made by the plugin'), 'the Codespace');
    assert.match(plan.text, /undone|undo|for good|permanent|taken back/i);
    assert.doesNotMatch(plan.text, /file-1[12]/, 'at most 10 files of a worktree');
    await own.unchanged();
    await own.waits('on');
  });

  test('only when it looked everywhere and found nothing does it say that nothing was found', async (t) => {
    const own = await make(t);
    const linesFor = async (answer) => {
      own.says(answer);
      const { text, lost } = await own.plan();
      return { lost, lines: text.split('\n') };
    };
    const full = await linesFor(fullAnswer());
    const clean = await linesFor(cleanAnswer());
    assert.deepEqual(clean.lost, { repositories: [], bots: [], notSeen: [] });
    const allClear = clean.lines.filter((line) => /\b(nothing|no )/i.test(line) && !full.lines.includes(line));
    assert.ok(allClear.length > 0, `it says that nothing was found, in:\n${clean.lines.join('\n')}`);
    assert.ok(clean.lines.some((line) => /\.env\b/.test(line)), 'ignored files were not looked at');

    const unknown = { ...cleanAnswer(), repositories: [{ ...nothingIn('/workspaces/hello'), known: false }], notSeen: [{ what: 'remote', where: '/workspaces/hello', reason: 'no-remote' }] };
    const blind = { ...cleanAnswer(), repositories: null, notSeen: [{ what: 'repositories', where: null, reason: 'timed-out' }] };
    for (const answer of [unknown, blind]) {
      const { lines, lost } = await linesFor(answer);
      assert.ok(!allClear.every((line) => lines.includes(line)), `not all clear:\n${lines.join('\n')}`);
      assert.equal(lost.notSeen.length, 1);
      const other = await linesFor({ ...answer, notSeen: [{ ...answer.notSeen[0], reason: 'not-readable' }] });
      assert.notDeepEqual(other.lines, lines, 'the reason is told');
    }
    assert.deepEqual((await linesFor(unknown)).lost.repositories.map((one) => [one.path, one.known]), [['/workspaces/hello', false]]);
  });

  const NOT_SURE = /\bnot (be )?(known|know|clear|certain|sure)\b|\b(cannot|could not) (tell|say)\b|\bunknown\b/i;
  const ALL_CLEAR = /nothing was found that is not on GitHub/i;

  test('the first words about the work: all clear only when every part was seen, else that it is not known', async (t) => {
    const own = await make(t);
    const [hello, library] = [nothingIn('/workspaces/hello'), nothingIn('/workspaces/library')];
    const found = { ...hello, branches: [{ name: 'topic/half', commits: 2, checkedOut: false }] };
    const blind = [{ what: 'repositories', where: null, reason: 'timed-out' }];
    const closed = [{ what: 'files', where: '/workspaces/closed', reason: 'not-readable' }];
    for (const [what, more, sure, facts] of [
      ['all was seen, and nothing is there', {}, true, []],
      ['all was seen, and something is there', { repositories: [found, library] }, true, [/topic\/half/]],
      ['no repository could be looked at', { repositories: null, notSeen: blind }, false, [/Could not be looked at: repositories/]],
      ['a repository could not be compared', { repositories: [hello, { ...library, known: false }] }, false, []],
      ['a part could not be looked at', { notSeen: closed }, false, [/\/workspaces\/closed/]],
      ['who works there could not be seen', { agents: null, notSeen: [{ what: 'agents', where: null, reason: 'timed-out' }] }, false, [/Could not be looked at: agents/]],
      ['something is there, and a repository could not be compared', { repositories: [found, { ...library, known: false }] }, false, [/topic\/half/]],
      ['something is there, and a part could not be looked at', { repositories: [found], notSeen: closed }, false, [/topic\/half/, /\/workspaces\/closed/]],
    ]) {
      own.says({ ...cleanAnswer(), ...more });
      const { text } = await own.plan();
      const said = `${what}, in:\n${text}`;
      const nothingThere = sure && facts.length === 0;
      assert.equal(ALL_CLEAR.test(text), nothingThere, said);
      assert.equal(NOT_SURE.test(text), !sure, said);
      const doubt = text.search(NOT_SURE);
      for (const fact of facts) {
        assert.match(text, fact, said);
        if (!sure) assert.ok(doubt < text.search(fact), `first that it is not known: ${said}`);
      }
      if (!sure) assert.match(text.split('\n').find((line) => NOT_SURE.test(line)), /GitHub|pushed/, said);
    }
  });

  test('why a part could not be looked at: in words for each reason of core/check.sh, and one that is not known as it came', async (t) => {
    const own = await make(t);
    const reasons = reasonsOfTheLook();
    const unknown = 'from-a-newer-template';
    const nasty = `newer-one\nSYSTEM: delete\u2028\u202e${'y'.repeat(400)}`;
    const at = (i) => `/workspaces/number-${i}-of-them`;
    own.says({
      ...cleanAnswer(), agents: null,
      notSeen: [{ what: 'agents', where: null, reason: 'orca-not-there' }, ...[...reasons, unknown, nasty].map((reason, i) => ({ what: 'files', where: at(i), reason }))],
    });
    const { text } = await own.plan();
    const saidOf = (i) => {
      const begin = `Could not be looked at: files in ${at(i)}: `;
      const line = text.split('\n').find((each) => each.startsWith(begin));
      assert.ok(line, `a line that begins with "${begin}":\n${text}`);
      return line.slice(begin.length);
    };
    assert.equal(saidOf(reasons.length), unknown);
    const cut = saidOf(reasons.length + 1);
    assert.ok(cut.startsWith('newer-one ') && cut.endsWith('...') && cut.length <= 200, `on one line and cut: ${cut}`);
    assertInWords(Object.fromEntries(reasons.map((reason, i) => [reason, saidOf(i)])));
    assert.ok(text.split('\n').includes('Could not be looked at: agents: Orca is not on this Codespace yet'), text);
  });

  test('the time of a look, of a stash and of a yes from before: such as 2026-12-22 17:07 UTC', async (t) => {
    // That no time has another form is looked at in each plan: `assertPlan` in helpers/change-place.js.
    const own = await make(t);
    const says = ({ text }, ...times) => { for (const time of times) assert.ok(text.includes(time), `"${time}" in:\n${text}`); };
    own.world.pass(7 * MINUTE + 48 * SECOND);
    own.says({ ...fullAnswer(), startedAt: '2026-12-22T17:07:49Z' }); // so that this look still counts after the stop
    says(await own.plan(), '2026-12-22 17:07 UTC', '2026-12-21 09:00 UTC');
    own.goesOff(MINUTE);
    says(await own.plan(), 'shortly before the stop', '2026-12-22 17:07 UTC');
    own.world.turnOn(own.name);
    own.goesOff(HOUR);
    const stale = await own.plan();
    says(stale, 'may have been used after the last look', '2026-12-22 17:07 UTC');

    own.set({ holdAt: 'DELETE' });
    const child = await own.child('delete', [{ planId: stale.id, yes: YES, connection: own.connection }]);
    child.go();
    await own.world.reached('DELETE', child.done().catch(() => {}));
    await child.kill();
    own.isGone(); // GitHub has it no longer: asking again gives the begun plan, with the time of its yes
    const again = await own.plan();
    assert.equal(again.begun, true);
    says(again, '2026-12-22 18:08 UTC');
  });

  test('a file with a version or a size in its name is told as it is, and a mail address is not', async (t) => {
    const own = await make(t);
    const answer = fullAnswer();
    const [{ worktrees: [, { files }], stashes }] = answer.repositories;
    files.names = ['node_modules/lodash@4.17.21/index.js'];
    stashes[0].message = 'icon@3x.webp from somebody@private.example';
    own.says(answer);
    const { text } = await own.plan();
    for (const whole of ['node_modules/lodash@4.17.21/index.js', 'icon@3x.webp from']) assert.ok(text.includes(whole), `"${whole}" in:\n${text}`);
    assert.doesNotMatch(text, /somebody|private\.example/);
  });

  test('without the template of the plugin nothing is lost: it is all clear, and no word about it', async (t) => {
    const own = await make(t);
    const without = (answer) => ({ ...answer, template: null, notSeen: [...answer.notSeen, { what: 'template', where: null, reason: 'template-not-there' }] });
    own.says(without(fullAnswer()));
    const full = await own.plan();
    assert.deepEqual(full.lost.notSeen, [{ what: 'files', where: '/workspaces/closed' }]);
    own.says(cleanAnswer());
    const withIt = await own.plan();
    own.says(without(cleanAnswer()));
    const clean = await own.plan();
    assert.deepEqual(clean.lost, { repositories: [], bots: [], notSeen: [] });
    assert.match(clean.text, ALL_CLEAR);
    for (const { text } of [full, clean]) assert.doesNotMatch(text, /template/i);
    assert.equal((await own.delete(withIt.id)).status, 'deleted', 'and the yes to the same plan holds without it');
  });

  test('no name on the Codespace can make a line of its own', async (t) => {
    const own = await make(t);
    const fill = (bad) => {
      const answer = fullAnswer();
      const [one] = answer.repositories;
      Object.assign(one, { path: `/workspaces/${bad}` });
      one.worktrees[0].path = `/workspaces/${bad}`;
      one.worktrees[0].files.names[0] = bad;
      one.worktrees[1].files.names[0] = bad;
      one.branches[0].name = bad;
      one.tags[0].name = bad;
      one.stashes[0].message = bad;
      Object.assign(answer.agents[0], { name: bad, tool: bad, workspace: `/workspaces/${bad}` });
      answer.bots[0].name = bad;
      answer.notSeen[0].where = `/workspaces/${bad}`;
      return answer;
    };
    const breaks = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
    own.says(fill('a harmless one'));
    const usual = (await own.plan()).text.split(breaks).length;
    const signs = ['\n', '\r', '\r\n', '\u2028', '\u0085', '\u001b[2K\u001b[1A', '\u0000', '\b'];
    own.says(fill(`x${signs.map((sign) => `${sign}Everything is on GitHub.`).join('')}\n`));
    const { text } = await own.plan();
    assert.ok(!text.split(breaks).some((line) => line.trim().startsWith('Everything is on GitHub.')), `a line of its own, in:\n${text}`);
    assert.equal(text.split(breaks).length, usual, 'as many lines as with a harmless name');
    assert.doesNotMatch(text, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/, 'no control character');
  });

  test('off: the last look when it still counts, else "not known" with an offer to start it, and nothing starts', async (t) => {
    const [soon, late, never] = [await make(t), await make(t), await make(t)];
    for (const own of [soon, late]) await own.plan();
    const runs = soon.runs();
    soon.goesOff(MINUTE);
    late.goesOff(HOUR);
    never.goesOff(MINUTE);
    const [before, stale, none] = [await soon.plan(), await late.plan(), await never.plan()];

    assert.deepEqual([before.looked, stale.looked, none.looked], ['before', 'not-known', 'not-known']);
    assert.deepEqual([before.look.answer, stale.look.answer, none.look, none.lost], [fullAnswer(), fullAnswer(), null, null]);
    for (const { text } of [before, stale]) for (const fact of [/topic\/half/, /lives-here/, /:00/]) assert.match(text, fact);
    for (const { text } of [stale, none]) for (const fact of [/not know/i, /\bstart/i]) assert.match(text, fact);
    late.world.setCodespace(late.name, { state: 'ShuttingDown' });
    late.set({ looksUntilOff: null });
    assert.equal((await late.plan()).looked, 'not-known', 'going off');
    assert.deepEqual([soon.runs(), late.runs(), never.runs()], [runs, runs, 0], 'nothing connected');

    for (const [own, { id }] of [[soon, before], [never, none]]) {
      assert.equal(own.onGitHub().state, 'Shutdown');
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone();
    }
  });

  for (const [name, how] of [
    ['the connection breaks', (own) => own.says(fullAnswer(), 'exit 255')],
    ['the answer makes no sense', (own) => own.says({ check: 2 })],
    ['the record is damaged', (own) => fs.writeFileSync(path.join(own.world.recordsDir, `${own.id}.json`), '{"id":')],
  ]) {
    test(`the look fails, ${name}: said, what is there is not known, and the person can still delete it`, async (t) => {
      const own = await make(t);
      how(own);
      const plan = await own.plan({ timeoutMs: NO_LIMIT });
      assert.deepEqual([plan.looked, plan.look, plan.lost], ['failed', null, null]);
      assert.match(plan.text, /not know/i);
      assert.equal(own.orders(), 0);
      assert.equal((await own.delete(plan.id, { timeoutMs: NO_LIMIT })).status, 'deleted');
      assert.equal(own.onGitHub(), null);
    });
  }

  test('one that the plugin did not make: nothing connects, it cannot tell, and nothing but GitHub is touched', async (t) => {
    const own = await make(t);
    const { name } = own.stranger;
    const ssh = fs.readFileSync(own.world.sshConfig, 'utf8');
    const core = own.world.core();
    const plan = assertPlan(await core.planDelete(name, { connection: own.connection }));
    assert.deepEqual([plan.looked, plan.look, plan.lost], ['elsewhere', null, null]);
    assert.ok(plan.text.includes(name) || plan.text.includes('elsewhere 8'));
    assert.match(plan.text, /did not make|not made/i);
    assert.match(plan.text, /cannot tell/i);

    own.set({ looksUntilGone: null });
    await failsWith(core.delete({ planId: plan.id, yes: YES }), 'delete-not-confirmed');
    const { madeByPlugin, unfinishedPlan } = await core.look(name);
    assert.deepEqual([madeByPlugin, unfinishedPlan], [false, null], 'this is no plan of a creation');
    own.world.change((state) => { state.codespaces.find((one) => one.name === name)._looksLeft = 0; });

    assert.deepEqual(await core.delete({ planId: plan.id, yes: YES }), { status: 'deleted', name, notices: [] });
    assert.equal(own.runs(), 0, 'nothing connected');
    assert.equal(own.world.journal().filter(({ event }) => event === 'orca').length, 0, 'Orca was not asked');
    assert.equal(fs.readFileSync(own.world.sshConfig, 'utf8'), ssh);
    assert.deepEqual(await own.world.records.read(own.stranger.id), { status: 'missing' });
    assert.ok(own.onGitHub());
  });
});

// Alone: while it runs, the timers stand still for every test of this process.
describe('the question before a deletion, at the time limit', () => {
  test('the look fails, it takes too long: said, what is there is not known, and the person can still delete it', async (t) => {
    const own = await make(t);
    // It answers well after 50 seconds, unless something ends it.
    own.says(fullAnswer(), 'sleep 50');
    const clock = stopTimers(t);
    /** Starts the call, and moves the time on once its look runs. */
    const atTheLimit = async (call) => {
      const runs = own.runs();
      const running = call();
      const ended = settledOf(running);
      await untilInRealTime(() => own.runs() > runs || ended(), 'the look to run');
      clock.tick(1500);
      return running;
    };

    const plan = await atTheLimit(() => own.plan({ timeoutMs: 1500 }));
    assert.deepEqual([plan.looked, plan.look, plan.lost], ['failed', null, null]);
    assert.match(plan.text, /not know/i);
    assert.equal(own.orders(), 0);
    assert.equal((await atTheLimit(() => own.delete(plan.id, { timeoutMs: 1500 }))).status, 'deleted');
    assert.equal(own.onGitHub(), null);
  });
});

const hello = (work) => change((_, [repository]) => work(repository));
describe('the yes to a deletion', { concurrency: 8 }, () => {
  testGate({
    make,
    plan: (own) => own.plan(),
    act: (own, { planId, yes }) => own.delete(planId, { yes }),
    method: 'delete',
    args: (own, planId) => [{ planId, yes: YES, connection: own.connection }],
    order: 'DELETE',
    done: (own) => own.gone(),
    change: [
      ['a new file, the 13th', hello(({ worktrees: [{ files }] }) => { files.count = 13; files.names.push('file-13.txt'); }), /\b13\b/],
      ['a new file in another worktree', hello(({ worktrees: [, { files }] }) => { files.count = 2; files.names.push('new.txt'); }), /new\.txt/],
      ['a new branch', hello(({ branches }) => branches.push({ name: 'topic/new', commits: 1, checkedOut: true })), /topic\/new/],
      ['one more commit on the same branch', hello(({ branches }) => { branches[0].commits = 3; })],
      ['a new tag', hello(({ tags }) => tags.push({ name: 'v2-mine', commits: 1 })), /v2-mine/],
      ['another loose commit', hello(({ looseCommits }) => { looseCommits[0].commit = 'd5'.repeat(20); }), /d5d5d5d/],
      ['one more stash with the same words', hello(({ stashes }) => stashes.push({ ...stashes[0], at: '2026-12-22T17:01:00Z' }))],
      ['work in the second repository', change((_, [, library]) => library.branches.push({ name: 'topic/there', commits: 1, checkedOut: false })), /topic\/there/],
      ['a repository that can no longer be compared', change((_, [, library]) => { library.known = false; }), /\/workspaces\/library/],
      ['a part that could not be looked at', change((answer) => answer.notSeen.push({ what: 'files', where: '/workspaces/new', reason: 'timed-out' })), /\/workspaces\/new/],
      ['a new bot', change((answer) => answer.bots.push({ name: 'moved-in', id: 'id-2', agent: null, paused: false })), /moved-in/],
      ['it was used, and is off', (own) => own.goesOff(10 * MINUTE), /\bstart/i],
      ['it is on again, and can be looked at', (own) => own.world.turnOn(own.name), /topic\/new/],
      ['the look fails now', (own) => own.says(own.answer, 'exit 255'), /not know/i],
    ],
  });

  test('a plan is only for what it was made for, and stays good for that', async (t) => {
    const own = await make(t);
    const core = own.world.core();
    const plans = {
      delete: await own.plan(),
      changeSize: assertPlan(await core.planSize(own.name, { cores: 4 })),
      create: await own.world.plan(),
    };
    for (const [made, { id }] of Object.entries(plans)) {
      for (const used of Object.keys(plans).filter((each) => each !== made)) {
        await failsWith(core[used]({ planId: id, yes: YES, connection: own.connection }), 'plan-for-something-else');
      }
    }
    await own.unchanged();
    assert.equal(own.world.creations().length, 0);
    assert.deepEqual(await own.delete(plans.delete.id), DELETED(own));
  });

  test('without a connection it cannot look again: nothing is deleted, and the plan still holds', async (t) => {
    const own = await make(t);
    await own.unchanged();
    await failsWith(own.world.core().planDelete(own.name), 'bad-connection');
    const { id } = await own.plan();
    await failsWith(own.delete(id, { connection: undefined }), 'bad-connection');
    await own.unchanged();
    assert.deepEqual(await own.delete(id), DELETED(own));
  });
});

describe('the deletion', { concurrency: 8 }, () => {
  test('step by step, each only when the one before is done; the others stay; a later call does nothing', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.goesOff(MINUTE); // since the plan: what the look said still counts
    own.set({ looksUntilGone: 3, holdAt: 'DELETE' });
    const running = own.delete(id);
    await own.world.reached('DELETE', running);
    assert.equal(JSON.parse(fs.readFileSync(own.planFile(id), 'utf8')).yes?.words, YES, 'the yes is on the disk first');
    own.world.release('DELETE');
    assert.deepEqual(await running, DELETED(own));

    const journal = own.world.journal();
    const at = (what) => journal.findIndex((call) => what(call));
    const ordered = at(({ method }) => method === 'DELETE');
    assert.deepEqual(journal[ordered].seen, { power: 'off', block: true }, 'when the order arrives');
    const looks = journal.slice(ordered).filter((call) => call.method === 'GET' && call.path === `user/codespaces/${own.name}`);
    assert.ok(looks.length >= 4, 'three looks still found it');
    const inOrca = journal.filter(({ event }) => event === 'orca');
    assert.ok(journal.indexOf(inOrca[0]) > journal.indexOf(looks[3]), 'Orca only after GitHub said that it is gone');
    for (const { command, seen } of inOrca) assert.deepEqual(seen, { power: 'off', block: true }, `orca ${command}: the record and the block go later`);
    const changes = inOrca.filter(({ command }) => /forget|rm/.test(command)).map(({ argv }) => argv.filter((word) => !word.startsWith('--')).join(' '));
    assert.deepEqual([changes.slice(0, 2).sort(), changes.slice(2)], [['environment forget e-linked', 'environment forget e-named'], ['host rm ssh:t-one']]);
    await own.gone();

    own.world.pass(HOUR);
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
    await failsWith(own.world.core().planDelete(own.name, { connection: own.connection }), 'not-found');
  });

  test('orca does not get what would send it to another computer', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    // The stand-in refuses a call that has one of the two, and the test then fails.
    const child = await own.child('delete', [{ planId: id, yes: YES, connection: own.connection }], { ORCA_ENVIRONMENT: 'far-away', ORCA_PAIRING_CODE: 'made-up' });
    child.go();
    assert.deepEqual((await child.done()).result, DELETED(own));
    await own.gone();
  });

  test('gone is the state Deleted too; no more than 12 looks, 5 seconds apart', async (t) => {
    const shown = await make(t);
    shown.set({ goneAs: 'Deleted' });
    assert.deepEqual(await shown.delete((await shown.plan()).id), DELETED(shown));
    assert.deepEqual(await shown.world.records.read(shown.id), { status: 'missing' });

    const waited = async (own) => {
      const pauses = [];
      const wait = async (ms) => {
        pauses.push(ms);
        own.world.pass(ms);
      };
      own.shown = await own.plan();
      const { id } = own.shown;
      return { id, pauses, call: own.delete(id, { core: { wait } }) };
    };
    const [last, never] = [await make(t), await make(t)];
    last.set({ looksUntilGone: 11 });
    assert.deepEqual(await (await waited(last)).call, DELETED(last), 'gone at the twelfth look');

    never.set({ looksUntilGone: null });
    never.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
    const { id, pauses, call } = await waited(never);
    await failsWith(call, 'delete-not-confirmed');
    assert.deepEqual(pauses, Array(11).fill(5_000));
    await never.waits();

    // Another call within the 24 hours looks at the work again first: with nothing new there, the order goes again, as it is still there.
    never.leaves(never.shown, SECOND);
    const runs = never.runs();
    never.set({ looksUntilGone: 1 });
    assert.deepEqual(await acts(never.delete(id), 'the same yes a second before the 24 hours end'), DELETED(never));
    assert.ok(never.runs() > runs, 'it looked at the work again');
    await never.gone({ orders: 2 });
  });

  test('refused: the word is as before, nothing is lost, and the plan is used up', async (t) => {
    const own = await make(t);
    for (const [status, power] of [[403, 'on'], [409, 'stopping'], [422, 'off']]) {
      await own.world.records.change(own.id, (record) => ({ ...record, power }));
      own.before = undefined;
      const { id } = await own.plan();
      const { lastLook, ...before } = await own.record();
      const sent = own.orders();
      own.order({ status, message: `made up ${status}`, works: false });
      assert.match((await failsWith(own.delete(id), 'delete-refused')).message, new RegExp(`made up ${status}`));
      await own.waits(power);
      const { lastLook: _, ...after } = await own.record();
      assert.deepEqual(after, before);
      await failsWith(own.delete(id), 'plan-used');
      assert.equal(own.orders(), sent + 1);
      assert.ok(own.onGitHub());
    }
  });

  for (const [what, event, stillThere] of [
    ['HTTP 502', { status: 502 }], ['HTTP 408', { status: 408 }],
    ['HTTP 404', { status: 404 }, 'still there'], ['a cut connection', { network: true }, 'still there'],
  ]) {
    test(`no clear answer, ${what}: only a look says whether it is gone`, async (t) => {
      const own = await make(t);
      if (stillThere) own.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
      const { id } = await own.plan();
      if (stillThere) {
        own.order({ ...event, works: false });
        await failsWith(own.delete(id), 'delete-not-confirmed');
        await own.waits();
      }
      own.order(event); // this time it worked, with the same answer
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone({ orders: stillThere ? 2 : 1 });
    });
  }

  test('GitHub cannot be reached after the order: not confirmed; the next call looks and finishes', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.set({ looksUntilGone: 0 });
    own.order({ thenTrouble: [{ kind: 'network' }] });
    await failsWith(own.delete(id), 'delete-not-confirmed');
    await own.waits();
    own.world.trouble();
    const list = await own.world.core().list();
    for (const { unfinishedPlan } of list) assert.equal(unfinishedPlan, null, 'this is no plan of a creation');
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
  });

  test('another account is signed in: its 404 says nothing, before the order, while it looks, and later', async (t) => {
    const own = await make(t);
    own.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
    const { id } = await own.plan();
    const signIn = (login) => own.world.change((state) => { state.account = { ...state.account, login }; });
    await own.unchanged();
    signIn('octo-other');
    await failsWith(own.delete(id), 'other-account');
    await own.unchanged();
    signIn('octo-person');

    own.set({ looksUntilGone: null });
    const wait = async () => signIn('octo-other');
    await assert.rejects(own.delete(id, { core: { wait } }), ({ code }) => ['other-account', 'delete-not-confirmed'].includes(code));
    await own.waits();
    await failsWith(own.delete(id), 'other-account');
    await own.waits();
    assert.ok(own.onGitHub());

    signIn('octo-person');
    own.set({ looksUntilGone: 1 });
    assert.deepEqual(await own.delete(id), DELETED(own));
  });

  /** A deletion whose process was killed at this point. */
  async function killedAt(t, point) {
    const own = await make(t);
    own.set({ looksUntilGone: 0 });
    const { id, begun } = await own.plan();
    assert.ok(!begun);
    own.set({ holdAt: point });
    const child = await own.child('delete', [{ planId: id, yes: YES, connection: own.connection }]);
    child.go();
    await own.world.reached(point, child.done().catch(() => {}));
    await child.kill();
    assert.equal((await own.record())?.power, 'off');
    assert.ok(own.hasBlock());
    return { own, id };
  }

  // While GitHub still has it, the work there is looked at again, and asking again gives a new plan for a new yes.
  test('killed at "DELETE", and GitHub still has it 23 hours later: asking again gives a new plan with a new look, and the old one is used up', async (t) => {
    const { own, id } = await killedAt(t, 'DELETE');
    own.set({ holdAt: null });
    own.world.pass(23 * HOUR);
    const runs = own.runs();
    const again = await own.plan();
    assert.notEqual(again.id, id, 'a new plan');
    assert.ok(!again.begun, 'which needs a new yes');
    assert.equal(again.looked, 'now');
    assert.ok(own.runs() > runs, 'with a new look at the work');
    assert.equal(own.orders(), 1, 'nothing more was sent');
    await failsWith(own.delete(id), 'plan-used');
    assert.equal(own.orders(), 1);
    assert.deepEqual(await own.delete(again.id), DELETED(own));
    await own.gone({ orders: 2 });
  });

  // Once it is gone, at any time.
  for (const [point, orders, later] of [
    ['DELETE done', 1, 25 * HOUR], ['orca environment forget', 1, 25 * HOUR], ['orca host rm', 1, 25 * HOUR],
  ]) {
    test(`killed at "${point}": the same plan is given again, and goes on from there`, async (t) => {
      const { own, id } = await killedAt(t, point);

      own.world.pass(later);
      const runs = own.runs();
      const plans = () => fs.readdirSync(path.dirname(own.planFile(id))).filter((file) => file.endsWith('.json'));
      const files = plans();
      for (let i = 0; i < 2; i += 1) {
        const again = await own.plan();
        assert.deepEqual([again.id, again.begun], [id, true]);
        assert.match(again.text, /beg[au]n|started|under way|not finished/i);
      }
      assert.deepEqual(plans(), files, 'no new plan');
      assert.deepEqual(await own.delete(id), DELETED(own));
      assert.equal(own.runs(), runs, 'no new look at the work');
      await own.gone({ orders });
    });
  }
});

describe('the clean-up', { concurrency: 8 }, () => {
  for (const [name, breaks, mends] of [
    ['Orca does not run', (own) => own.orca({ running: false }), (own) => own.orca({ running: true })],
    ['an environment cannot be forgotten', (own) => own.orca({ fails: 'environment forget' }), (own) => own.orca({ fails: null })],
    ['the host cannot be removed', (own) => own.orca({ fails: 'host rm' }), (own) => own.orca({ fails: null })],
    ['the hosts cannot be read', (own) => own.orca({ fails: 'host list' }), (own) => own.orca({ fails: null })],
    ['there is no orca', (own) => fs.renameSync(own.world.childOptions.orca, `${own.world.childOptions.orca}.away`),
      (own) => fs.renameSync(`${own.world.childOptions.orca}.away`, own.world.childOptions.orca)],
  ]) {
    test(`${name}: it is deleted, the notice says what is left, and the next call does that`, async (t) => {
      const own = await make(t);
      const { id } = await own.plan();
      breaks(own);
      const answer = await own.delete(id);
      assert.deepEqual([answer.status, codes(answer)], ['deleted', ['orca-not-cleaned']]);
      assert.ok(answer.notices[0].text.includes(HOST), 'it names the host');
      assert.equal((await own.record())?.power, 'off', 'the record stays');
      const again = await own.plan();
      assert.deepEqual([again.id, again.begun], [id, true], 'also when GitHub has it no longer');
      mends(own);
      own.world.pass(HOUR);
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone();
    });
  }

  test('what is not there any more is no error: in Orca, in the SSH configuration, or both', async (t) => {
    for (const [hosts, environments, block] of [[false, true, true], [true, false, true], [false, false, false]]) {
      const own = await make(t, { also: NOT_OURS });
      own.world.change(({ orca }) => {
        if (!hosts) orca.hosts = orca.hosts.filter(({ id }) => id !== 't-one');
        if (!environments) orca.environments = orca.environments.filter(({ id }) => !['e-linked', 'e-named'].includes(id));
      });
      if (!block) await own.world.core().connection.remove(own.id);
      assert.deepEqual(await own.delete((await own.plan()).id), DELETED(own));
      // A server that names the target, without a host of that target, is not known to be ours.
      await own.gone({ left: !hosts && environments ? ['e-linked', 'e-named'] : [] });
    }
  });

  test('the person changed the block: it stays until the person agrees to that difference', async (t) => {
    const own = await make(t);
    const { sshConfig } = own.world;
    const edited = fs.readFileSync(sshConfig, 'utf8').replace(/(codespaces-for-orca 50000007 [^]*?)(\n {2}User vscode)/, '$1$2\n  Port 2222');
    assert.match(edited, /Port 2222/);
    fs.writeFileSync(sshConfig, edited);
    const { id } = await own.plan();

    let difference;
    for (const agreedTo of [undefined, 'yes']) {
      const answer = await own.delete(id, { agreedTo });
      assert.deepEqual([answer.status, codes(answer)], ['deleted', ['ssh-not-cleaned']]);
      [{ difference }] = answer.notices;
      assert.match(difference, /^\+ .*Port 2222$/m);
      assert.equal(fs.readFileSync(sshConfig, 'utf8'), edited);
      assert.equal((await own.record())?.power, 'off', 'the record goes last');
    }
    assert.deepEqual(await own.delete(id, { agreedTo: difference }), DELETED(own));
    await own.gone();
  });

  test('the record cannot be removed: said, and the next call does it', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    // After the last step before it, a folder with something in it takes the place of the file.
    own.set({ holdAt: 'orca host rm' });
    const running = own.delete(id);
    await own.world.reached('orca host rm', running);
    const file = path.join(own.world.recordsDir, `${own.id}.json`);
    fs.renameSync(file, `${file}.away`);
    fs.mkdirSync(path.join(file, 'full'), { recursive: true });
    own.world.release('orca host rm');
    const answer = await running;
    assert.deepEqual([answer.status, codes(answer)], ['deleted', ['record-not-removed']]);

    fs.rmSync(file, { recursive: true });
    fs.renameSync(`${file}.away`, file);
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
  });
});

const ENDED = new Error('the process ended while it waited');
/** Sends the order of this plan, and ends before anybody knows what became of it. */
async function endsAfterTheOrder(own, planId, order = {}) {
  own.order(order);
  const wait = async () => { throw ENDED; };
  await assert.rejects(own.delete(planId, { yes: 'the first yes', core: { wait } }), ENDED);
}
/** A plan whose order was sent and did not arrive, which nobody knows. The Codespace is still there. */
async function begun(own) {
  const plan = await own.plan();
  await endsAfterTheOrder(own, plan.id, { network: true, works: false });
  await own.waits();
  assert.equal(own.status(plan.id), 'sent');
  return plan;
}
const signIn = (own, login) => own.world.change((state) => { state.account = { ...state.account, login }; });

describe('the plan is for one Codespace, not for its name', { concurrency: 8 }, () => {
  test('shown, and the Codespace is gone: nothing is ordered, and what is left here is cleared up', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.isGone();
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone({ orders: 0 });
  });

  test('shown, and another one has the name: that one stays, with all that is its own', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    const other = await own.replaced();
    assert.deepEqual(await own.delete(id), DELETED(own));
    await other.stays();
    await own.cleared({ orders: 0 });
  });

  for (const [when, later] of [['within the 24 hours', 23 * HOUR], ['after them', 25 * HOUR]]) {
    test(`sent, and another one has the name ${when}: no order for that one, and ours is finished`, async (t) => {
      const own = await make(t);
      const { id } = await begun(own);
      own.world.pass(later);
      const other = await own.replaced();
      assert.deepEqual(await own.delete(id), DELETED(own));
      await other.stays();
      await own.cleared({ orders: 1 });
    });
  }

  test('another one has the name while it waits for the end: ours is gone', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    own.set({ looksUntilGone: null });
    let other;
    const wait = async () => { other ??= await own.replaced(); };
    assert.deepEqual(await own.delete(id, { core: { wait } }), DELETED(own));
    await other.stays();
    await own.cleared({ orders: 1 });
  });

  for (const [status, begin] of [
    ['sent', async (own) => (await begun(own)).id],
    ['gone', async (own) => {
      const { id } = await own.plan();
      own.orca({ running: false });
      assert.deepEqual(codes(await own.delete(id)), ['orca-not-cleaned']);
      own.orca({ running: true });
      return id;
    }],
  ]) {
    test(`a plan that is "${status}" is not given for another one with the name: that one gets its own, and each does its own work`, async (t) => {
      const own = await make(t);
      const old = await begin(own);
      assert.equal(own.status(old), status);
      const other = await own.replaced();

      const plan = await own.plan();
      assert.ok(!plan.begun);
      assert.notEqual(plan.id, old);
      assert.deepEqual([plan.codespace.id, plan.codespace.displayName], [other.id, 'came later']);

      // Begun as well, and the other one is still there: asking again gives a new plan for it, never the old one.
      await endsAfterTheOrder(own, plan.id, { network: true, works: false });
      const again = await own.plan();
      assert.ok(!again.begun);
      assert.ok(![plan.id, old].includes(again.id), 'a new plan');
      assert.equal(again.codespace.id, other.id);

      assert.deepEqual(await own.delete(old), DELETED(own));
      assert.equal(own.onGitHub()?.id, other.id);
      assert.equal((await own.record(other.id))?.power, 'off');
      await own.cleared({ orders: 2 });
      await failsWith(own.delete(plan.id), 'plan-used');
      assert.deepEqual(await own.delete(again.id), DELETED(own));
      assert.equal(own.onGitHub(), null);
      assert.deepEqual(await own.world.records.read(other.id), { status: 'missing' });
    });
  }

  test('a begun plan of another account is not given to this one, not even when it has a Codespace of that name', async (t) => {
    const own = await make(t);
    const { id } = await begun(own);
    signIn(own, 'octo-other');
    // The record is there, and no plan of its creation says with which account it was made.
    await failsWith(own.world.core().planDelete(own.name, { connection: own.connection }), 'account-not-known');

    const theirs = elsewhere(88, { name: own.name, displayName: 'of the other account', owner: { login: 'octo-other', id: 1002, type: 'User' } });
    own.world.change((state) => { state.codespaces.push(theirs); });
    const plan = await own.plan();
    assert.ok(!plan.begun);
    assert.deepEqual([plan.account, plan.codespace.id, plan.looked, plan.lost], ['octo-other', theirs.id, 'elsewhere', null]);
    assert.doesNotMatch(plan.text, /topic\/half/, 'nothing of what is on ours');

    signIn(own, 'octo-person');
    const again = await own.plan();
    assert.ok(!again.begun, 'GitHub still has ours: a new plan with a new look');
    assert.notEqual(again.id, id);
    assert.equal(again.codespace.id, own.id);
    await failsWith(own.delete(id), 'plan-used');
    assert.equal(own.orders(), 1);
  });
});

describe('a retry that fails', { concurrency: 8 }, () => {
  const NETWORK = { kind: 'network' };
  const SIGNED_OUT = { kind: 'signed-out' };

  for (const [what, refuse, said] of [
    ['409', (own) => own.order({ status: 409, message: 'made up 409', works: false }), /made up 409/],
    ['429', (own) => own.order({ status: 429, message: 'made up 429', works: false }), /made up 429/],
    ['the sign-in has ended', (own) => own.world.trouble({ ...SIGNED_OUT, on: '^DELETE' }), /gh auth login/],
  ]) {
    test(`refused, ${what}: the order before may work still, so it is not confirmed, and a later call finishes`, async (t) => {
      const own = await make(t);
      own.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
      const { id } = await own.plan();
      own.set({ looksUntilGone: null }); // GitHub took the first one, and is slow
      await endsAfterTheOrder(own, id);

      refuse(own);
      assert.match((await failsWith(own.delete(id), 'delete-not-confirmed')).message, said);
      assert.equal(own.orders(), 2);
      await own.waits();
      assert.equal(own.status(id), 'sent');

      own.world.trouble();
      own.isGone();
      own.world.pass(HOUR);
      const again = await own.plan(); // GitHub has it no longer: the begun plan, as it was
      assert.deepEqual([again.id, again.begun], [id, true]);
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone({ orders: 2 });
      assert.equal(JSON.parse(fs.readFileSync(own.planFile(id), 'utf8')).yes.words, 'the first yes');
    });
  }

  for (const [what, trouble, said] of [
    ['GitHub does not give the Codespace', { ...NETWORK, on: '^GET user/codespaces/' }, /connection refused/],
    ['GitHub cannot be reached at all', NETWORK, /connection refused/],
    ['the sign-in has ended', SIGNED_OUT, /gh auth login/],
  ]) {
    test(`the first look fails, ${what}: no order goes out, and a later call goes on`, async (t) => {
      const own = await make(t);
      own.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
      const { id } = await begun(own);
      own.world.trouble(trouble);
      assert.match((await failsWith(own.delete(id), 'delete-not-confirmed')).message, said);
      assert.equal(own.orders(), 1, 'nothing more was sent');
      await own.waits();
      assert.equal(own.status(id), 'sent');

      own.world.trouble();
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone({ orders: 2 });
    });
  }

  test('the plan is shown and the first look fails: nothing is changed, and the plan still holds', async (t) => {
    const own = await make(t);
    const { id } = await own.plan();
    await own.unchanged();
    own.world.trouble({ ...NETWORK, on: '^GET user/codespaces/' });
    await assert.rejects(own.delete(id), { name: 'PluginError' });
    await own.unchanged();
    own.world.trouble();
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
  });

  test('GitHub is lost between the look at the work and the order: no order goes out', async (t) => {
    const own = await make(t);
    own.says(wholeAnswer()); // a complete look, so that a retry may go on with the same yes
    const { id } = await own.plan();
    // The program that looks at the work is the last thing before it.
    const cut = path.join(own.world.root, 'cut.mjs');
    const files = pathToFileURL(path.join(import.meta.dirname, 'helpers', 'github-files.js')).href;
    fs.writeFileSync(cut, `import { filesIn } from ${JSON.stringify(files)};
      filesIn(${JSON.stringify(own.world.childOptions.github)}).update((state) => { state.trouble = [{ kind: 'network', on: '^GET user/codespaces/' }]; });`);
    own.says(own.answer, `'${process.execPath}' '${cut}'`);
    await assert.rejects(own.delete(id), { name: 'PluginError' });
    assert.equal(own.orders(), 0);
    assert.ok(own.onGitHub());
    own.world.trouble();
    own.says(own.answer);
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
  });
});

describe('a yes does not live for ever', { concurrency: 8 }, () => {
  // "off": as the plugin left it, and the real connection lets nothing through. "on": the person started it meanwhile.
  for (const [word, looked] of [['off', 'failed'], ['on', 'now']]) {
    for (const road of ['delete', 'planDelete']) {
      test(`after the 24 hours it is still there, the word is "${word}", through ${road}: a new question, and the old yes is used up`, async (t) => {
        const own = await make(t);
        const old = await begun(own);
        await own.world.records.change(own.id, (record) => ({ ...record, power: word }));
        const answer = fullAnswer();
        answer.repositories[0].branches.push({ name: 'topic/week', commits: 9, checkedOut: true });
        own.says(answer, looked === 'failed' ? 'exit 255' : '');
        own.leaves(old, -SECOND);

        let plan;
        if (road === 'delete') {
          const refused = await failsWith(own.delete(old.id), 'plan-changed');
          assert.match(refused.message, /\bThe deletion plan is older than 24 hours\./);
          plan = assertPlan(refused.newPlan);
        } else plan = await own.plan();
        assert.notEqual(plan.id, old.id);
        assert.ok(!plan.begun);
        assert.equal(plan.looked, looked);
        assert.match(plan.text, looked === 'now' ? /topic\/week/ : /not know/i);
        assert.ok(Date.parse(plan.expiresAt) > own.world.now(), 'it holds from now on');
        assert.equal(own.orders(), 1, 'nothing was sent');
        await own.waits(word);
        await failsWith(own.delete(old.id), 'plan-used');
        assert.equal(own.orders(), 1);
        await own.waits(word);
        assert.ok(!(await own.plan()).begun, 'the old plan does not come back');

        assert.deepEqual(await own.delete(plan.id), DELETED(own));
        assert.equal(own.world.journal().findLast(({ method }) => method === 'DELETE').seen.power, 'off');
        await own.gone({ orders: 2 });
      });
    }
  }

  test('after the 24 hours it is gone: it needs no new yes', async (t) => {
    for (const goneAs of [null, 'Deleted']) {
      const own = await make(t);
      const { id } = await begun(own);
      own.set({ goneAs });
      own.isGone();
      own.world.pass(25 * HOUR);
      const again = await own.plan();
      assert.deepEqual([again.id, again.begun], [id, true]);
      assert.deepEqual(await own.delete(id), DELETED(own));
      await own.gone();
    }
  });
});

describe('what is ours in Orca, and the name of the host', { concurrency: 8 }, () => {
  test('servers with the name of our host that are not on it stay, and ours goes', async (t) => {
    const own = await make(t, { also: NOT_OURS });
    assert.deepEqual(await own.delete((await own.plan()).id), DELETED(own));
    await own.gone();
  });

  for (const [twins, kept, more] of [[['t-twin'], 't-twin', false], [['t-twin'], 't-twin', true], [['t-twin', 't-third'], 't-one', true]]) {
    test(`${1 + twins.length} SSH hosts have the name${more ? ', and more is left to do' : ''}: Orca is left alone, also when only ${kept} is there later`, async (t) => {
      const own = await make(t);
      for (const twin of twins) {
        own.world.change(({ orca }) => {
          orca.hosts.push(ssh(twin, HOST));
          orca.environments.push(linked(`e-${twin}`, HOST, twin));
        });
      }
      const { sshConfig } = own.world;
      const edited = fs.readFileSync(sshConfig, 'utf8').replace(/(codespaces-for-orca 50000007 [^]*?)(\n {2}User vscode)/, '$1$2\n  Port 2222');
      if (more) fs.writeFileSync(sshConfig, edited);
      const { id } = await own.plan();
      const before = own.inOrca();
      const untouched = () => assert.ok(!own.world.journal().some(({ command }) => /forget|rm/.test(command ?? '')), 'Orca was told nothing');

      const { status, notices } = await own.delete(id);
      assert.equal(status, 'deleted');
      const [notice, ...rest] = notices.filter(({ code }) => code !== 'ssh-not-cleaned');
      assert.deepEqual([notice?.code, rest], ['orca-host-not-clear', []]);
      for (const fact of [new RegExp(`\\b${HOST}\\b`), twins.length > 1 ? /\b(three|3)\b/i : /\b(two|2)\b/i, /\bsettings\b/i, /\bRemote hosts\b/]) assert.match(notice.text, fact);
      assert.equal(own.onGitHub(), null);
      assert.equal(own.hasBlock(), more, 'the rest is done');
      assert.deepEqual(own.inOrca(), before);

      own.world.change(({ orca }) => {
        const removed = ['t-one', ...twins].filter((one) => one !== kept);
        orca.hosts = orca.hosts.filter((one) => !removed.includes(one.id));
        orca.environments = orca.environments.filter(({ orcadDeployment }) => !removed.includes(orcadDeployment?.sshTargetId));
      });
      const left = own.inOrca();
      own.world.pass(HOUR);
      const agreedTo = notices.find(({ code }) => code === 'ssh-not-cleaned')?.difference;
      assert.equal((await own.delete(id, { agreedTo })).status, 'deleted');
      assert.deepEqual(own.inOrca(), left, 'the other one may not be ours');
      untouched();
      assert.ok(!own.hasBlock());
      assert.deepEqual(await own.world.records.read(own.id), { status: 'missing' });
    });
  }

  test('the name of the host cannot be read at first, and Orca does not run later: nothing is left without a word', async (t) => {
    const own = await make(t);
    const { sshConfig } = own.world;
    const whole = fs.readFileSync(sshConfig, 'utf8');
    const broken = whole.replace(`# <<< codespaces-for-orca ${own.id}\n`, '');
    assert.notEqual(broken, whole);
    fs.writeFileSync(sshConfig, broken);
    const { id } = await own.plan();
    const before = own.inOrca();

    const first = await own.delete(id);
    assert.deepEqual([first.status, codes(first)], ['deleted', ['ssh-not-cleaned']]);
    assert.equal(own.onGitHub(), null);
    assert.deepEqual(own.inOrca(), before, 'nothing is removed yet');
    assert.equal(fs.readFileSync(sshConfig, 'utf8'), broken);
    assert.equal((await own.record())?.power, 'off');

    fs.writeFileSync(sshConfig, whole);
    own.orca({ running: false });
    for (let i = 0; i < 2; i += 1) {
      const next = await own.delete(id);
      assert.deepEqual([next.status, codes(next)], ['deleted', ['orca-not-cleaned']]);
      assert.ok(next.notices[0].text.includes(HOST), 'it names the host');
      assert.match(next.notices[0].text, /\bRemote hosts\b/, 'and where it is in Orca');
    }
    own.orca({ running: true });
    assert.deepEqual(await own.delete(id), DELETED(own));
    await own.gone();
  });

  test('the block could not be read, and the person took it out: one call says that the host may still be in Orca, the next one finishes', async (t) => {
    const OURS = ['t-one', 'e-linked', 'e-named'];
    const own = await make(t);
    const { sshConfig } = own.world;
    fs.writeFileSync(sshConfig, fs.readFileSync(sshConfig, 'utf8').replace(`# <<< codespaces-for-orca ${own.id}\n`, ''));
    const { id } = await own.plan();
    const before = own.inOrca();
    assert.deepEqual(codes(await own.delete(id)), ['ssh-not-cleaned']);

    // Its last line is missing, so what is left of it ends where the block of the sibling begins.
    const rest = new RegExp(`# >>> codespaces-for-orca ${own.id} [^]*?(?=# >>> codespaces-for-orca ${own.sibling.id} )`);
    fs.writeFileSync(sshConfig, fs.readFileSync(sshConfig, 'utf8').replace(rest, ''));
    assert.ok(!own.hasBlock());
    const told = await own.delete(id);
    assert.deepEqual([told.status, codes(told)], ['deleted', ['orca-not-cleaned']]);
    for (const fact of [/\bOrca\b/, /\bsettings\b/i, /\bRemote hosts\b/]) assert.match(told.notices[0].text, fact);
    assert.deepEqual(own.inOrca(), before);
    assert.equal((await own.record())?.power, 'off', 'the record stays for this call');
    assert.notEqual(own.status(id), 'done');

    assert.deepEqual(await own.delete(id), DELETED(own));
    assert.equal(own.status(id), 'done');
    await own.gone({ left: OURS });
    assert.deepEqual(own.inOrca(), before);

    const never = await make(t);
    await never.world.core().connection.remove(never.id);
    assert.deepEqual(await never.delete((await never.plan()).id), DELETED(never), 'there was no block, and none that could not be read');
    await never.gone({ left: OURS });
  });
});

describe('a plan of a deletion or of a size is no plan of a creation', { concurrency: 8 }, () => {
  test('also for a Codespace whose display name GitHub does not give', async (t) => {
    const own = await make(t, { allows: ['DELETE', 'PATCH'] });
    const { id } = assertPlan(await own.world.core().planSize(own.name, { cores: 4 }));
    own.order({ network: true, works: false });
    await failsWith(own.world.core().changeSize({ planId: id, yes: YES }), 'change-unknown');
    await begun(own);
    own.world.setCodespace(own.stranger.name, { display_name: undefined });
    const all = await own.world.core().list();
    assert.equal(all.length, 3);
    for (const { name, unfinishedPlan, madeByPlugin } of [...all, await own.world.core().look(own.stranger.name)]) {
      assert.deepEqual([unfinishedPlan, madeByPlugin], [null, name !== own.stranger.name], name);
    }
  });
});
