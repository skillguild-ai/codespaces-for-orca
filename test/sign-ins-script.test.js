// Issue 4, task 4.2, second half: the script that asks the four agent tools on a Codespace whether they
// are signed in (specs/connection, "Signing in is the person's act"; design, "Sign-ins on the Codespace").
// Seam: core/sign-ins.sh on the standard input of bash, and the JSON object in its last line. `orca` and
// the tools are stand-ins (helpers/sign-ins-place.js). Every run also checks that only questions were
// asked, that nothing private is in the output, that no file in the home folder was changed, and that no
// program was left running. What matters most: no sign-in is taken for missing when it is there or when
// that is not known, and an active account that is signed in stays the active one.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fakeToken, makeScriptPlace, PRIVATE, TOOLS } from './helpers/sign-ins-place.js';
import { isAlive, until } from './helpers/world.js';

const test = it;
const NOT_THERE = { program: null, signedIn: false, how: null, account: null, selected: null, reason: null };
const WITH_ACCOUNTS = ['claude', 'codex'];
const select = (tool, id) => `account select --agent ${tool} --account ${id} --json`;

/** These fields of the tool are so; the others are not looked at. */
function assertTold(told, expected, name) {
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, told[key]])), expected, `${name}: ${JSON.stringify(told)}`);
}
const asked = (calls, name) => calls.filter((call) => call.name === name);

describe('the script: accounts of Claude Code and Codex', { concurrency: 4 }, () => {
  for (const tool of WITH_ACCOUNTS) {
    const [id, other, third] = [`${tool}-1a`, `${tool}-2b`, `${tool}-3c`];

    test(`${tool}: an active account that is signed in is told and never changed`, async (t) => {
      const place = await makeScriptPlace(t);
      for (const [name, state, account] of [
        ['only the own sign-in of the tool', { system: 'in' }, 'system'],
        ['its own, beside a newer account', { system: 'in', accounts: [{ id, is: 'in', createdAt: 9 }] }, 'system'],
        ['an account, beside a newer one and the own one', { active: id, system: 'in', accounts: [{ id: other, is: 'in', createdAt: 9 }, { id, is: 'in', createdAt: 1 }] }, id],
        ['an account, beside one that is not signed in', { active: id, accounts: [{ id, is: 'in', createdAt: 1 }, { id: other, is: 'out', createdAt: 9 }] }, id],
        ['an account, beside one that needs a sign-in', { active: id, accounts: [{ id: other, needs: true, createdAt: 9 }, { id, is: 'in', createdAt: 1 }] }, id],
        ...(tool === 'claude' ? [['an account, while the own one gives no answer', { active: id, system: 'nothing', accounts: [{ id, is: 'in', createdAt: 1 }] }, id]] : []),
      ]) {
        place[tool](state);
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { program: path.join(place.at('tools'), tool), signedIn: true, how: 'asked', account, selected: true, reason: null }, name);
        assert.deepEqual(selects, [], name);
      }
    });

    test(`${tool}: the active one is not signed in, but another is: the newest of these is made the active one, once`, async (t) => {
      const place = await makeScriptPlace(t);
      const accounts = (...states) => [id, other, third].map((each, i) => ({ id: each, createdAt: [1797960000000, 1797990000000, 1797970000000][i], ...states[i] }));
      const [is, isNot, needs] = [{ is: 'in' }, { is: 'out' }, { needs: true }];
      for (const [name, state, account] of [
        ['after `orca account add`: the own one is active, and empty', { accounts: accounts(is).slice(0, 1) }, id],
        ['the newest is neither the first nor the last', { accounts: accounts(is, is, is) }, other],
        ['the newest is not signed in', { accounts: accounts(is, isNot, is) }, third],
        ['the newest needs a sign-in', { accounts: accounts(is, needs, is) }, third],
        ['the active one needs a sign-in', { active: other, accounts: accounts(is, needs, isNot) }, id],
        ['an account goes before the own sign-in', { active: other, system: 'in', accounts: accounts(is, isNot, isNot) }, id],
        ['only the own sign-in is there', { active: other, system: 'in', accounts: accounts(isNot, isNot, needs) }, 'system'],
      ]) {
        place[tool](state);
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { signedIn: true, how: 'asked', account, selected: true, reason: null }, name);
        assert.deepEqual(selects, [select(tool, account)], name);

        const again = await place.run();
        assertTold(again.tools[tool], { signedIn: true, account, selected: true }, `${name}, asked again`);
        assert.deepEqual(again.selects, [], `${name}: it is the active one now`);
      }
    });

    test(`${tool}: Orca does not make it the active one: signed in, but not selected`, async (t) => {
      const place = await makeScriptPlace(t);
      for (const how of ['nothing changes', 'fail', 'no JSON', 'no list', 'hang']) {
        place[tool]({ active: other, accounts: [{ id: other, is: 'out', createdAt: 5 }, { id, is: 'in', createdAt: 1 }], select: how });
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { signedIn: true, account: id, selected: false, reason: 'not-selected' }, how);
        assert.deepEqual(selects, [select(tool, id)], how);
      }
    });

    test(`${tool}: none is signed in`, async (t) => {
      const place = await makeScriptPlace(t);
      for (const state of [
        {},
        { accounts: [{ id, is: 'out', createdAt: 1 }] },
        { active: id, accounts: [{ id, is: 'out', createdAt: 1 }, { id: other, needs: true, createdAt: 2 }] },
        { active: id, accounts: [{ id, needs: true, createdAt: 1 }] },
      ]) {
        place[tool](state);
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { program: path.join(place.at('tools'), tool), signedIn: false, account: null }, JSON.stringify(state));
        assert.notEqual(tools[tool].selected, true);
        assert.deepEqual(selects, []);
      }
    });

    test(`${tool}: Orca is not there, or its list is of no use: not told, and nothing is selected`, async (t) => {
      const place = await makeScriptPlace(t);
      for (const [list, reason] of [
        ['fail', 'orca-gave-no-answer'], ['no JSON', 'not-understood'], ['no list', 'not-understood'], ['hang', 'timed-out'], [null, 'orca-not-there'],
      ]) {
        place[tool]({ system: 'in', list });
        if (!list) place.noOrca();
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { program: path.join(place.at('tools'), tool), signedIn: null, account: null, reason }, reason);
        assert.deepEqual(selects, []);
      }
    });

    test(`${tool}: each is asked in its own folder, the own one without the variable, also when the shell has set it`, async (t) => {
      const place = await makeScriptPlace(t);
      const own = path.join(place.home, "a folder of Orca's", id);
      const accounts = [{ id, is: 'out', createdAt: 1, ...(tool === 'claude' ? { home: own } : {}) }, { id: other, is: 'out', createdAt: 2 }];
      const folders = [tool === 'claude' ? own : place.ownFolder.codex(id), place.ownFolder[tool](other), 'unset'];
      const [question, field, env] = {
        claude: ['auth status', 'claudeFolder', { CLAUDE_CONFIG_DIR: '/of/the/shell', CLAUDE_CODE_OAUTH_TOKEN: PRIVATE.token }],
        codex: ['login status', 'codexFolder', { CODEX_HOME: '/of/the/shell' }],
      }[tool];
      for (const active of [null, id]) {
        place[tool]({ active, accounts });
        const { tools, calls } = await place.run({ env });
        assert.equal(tools[tool].signedIn, false);
        const questions = asked(calls, tool);
        assert.deepEqual([...new Set(questions.map(({ words }) => words))], [question]);
        assert.deepEqual([...new Set(questions.map((call) => call[field]))].sort(), folders.toSorted());
        // Orca takes the token away for an account of its own: with it, each account would look signed in.
        if (tool !== 'claude') continue;
        for (const call of questions) assert.equal(call.token, call[field] === 'unset' ? 'with a token' : '', JSON.stringify(call));
      }
    });
  }

  test('it is not known whether the active one is signed in: not told, and no other is put in its place', async (t) => {
    const place = await makeScriptPlace(t);
    const beside = { id: 'beside-it', is: 'in', createdAt: 9 };
    for (const [tool, is, reason] of [
      ['claude', 'no JSON', 'not-understood'], ['claude', 'another JSON', 'not-understood'], ['claude', 'nothing', 'not-understood'],
      ['claude', 'hang', 'timed-out'], ['codex', 'hang', 'timed-out'],
    ]) {
      const states = [{ active: 'active-one', system: 'in', accounts: [beside, { id: 'active-one', is, createdAt: 1 }] }, { system: is, accounts: [beside] }];
      for (const state of states) {
        place[tool](state);
        const { tools, selects } = await place.run();
        assertTold(tools[tool], { signedIn: null, account: null, reason }, `${tool}: ${is}`);
        assert.deepEqual(selects, []);
        place[tool]();
      }
    }

    for (const tool of WITH_ACCOUNTS) place[tool]({ active: 'not-in-the-list', system: 'in', accounts: [beside] });
    const { tools, selects } = await place.run();
    for (const tool of WITH_ACCOUNTS) assertTold(tools[tool], { signedIn: null, account: null, reason: 'not-understood' }, `${tool}: an active one that Orca does not list`);
    assert.deepEqual(selects, []);
  });

  test('only another account cannot be told: not told when none is signed in, else the one that is', async (t) => {
    const place = await makeScriptPlace(t);
    const accounts = [{ id: 'active-one', is: 'out', createdAt: 1 }, { id: 'not-told', is: 'no JSON', createdAt: 9 }];
    place.claude({ active: 'active-one', accounts });
    const first = await place.run();
    assertTold(first.tools.claude, { signedIn: null, account: null, reason: 'not-understood' }, 'none is signed in');
    assert.deepEqual(first.selects, []);

    place.claude({ active: 'active-one', accounts: [...accounts, { id: 'signed-in', is: 'in', createdAt: 5 }] });
    const second = await place.run();
    assertTold(second.tools.claude, { signedIn: true, account: 'signed-in', selected: true }, 'one is signed in');
    assert.deepEqual(second.selects, [select('claude', 'signed-in')]);

    // The own sign-in of the tool is such another one too.
    place.claude({ active: 'active-one', system: 'nothing', accounts: accounts.slice(0, 1) });
    const third = await place.run();
    assertTold(third.tools.claude, { signedIn: null, account: null, reason: 'not-understood' }, 'the own one cannot be told');
    assert.deepEqual(third.selects, []);
  });
});

describe('the script: Antigravity and GitHub Copilot', { concurrency: 4 }, () => {
  const [UNIFIED, OLDER] = ['antigravity-oauth-token-unified', 'antigravity-oauth-token'];

  test('antigravity: a version that can say it is asked, and its word goes before the file', async (t) => {
    const place = await makeScriptPlace(t);
    for (const files of [{}, { [UNIFIED]: 'made up' }]) {
      place.antigravity({ status: 0, files });
      const signedIn = await place.run();
      assertTold(signedIn.tools.antigravity, { program: path.join(place.at('tools'), 'agy'), signedIn: true, how: 'asked', account: null, reason: null }, 'exit code 0');
      assert.ok(asked(signedIn.calls, 'agy').some(({ words }) => words === 'login --status'));

      place.antigravity({ status: 1, files });
      assertTold((await place.run()).tools.antigravity, { signedIn: false, account: null }, 'exit code 1');

      for (const status of [2, 127, 134]) {
        place.antigravity({ status, files });
        assertTold((await place.run()).tools.antigravity, { signedIn: null, reason: 'not-understood' }, `exit code ${status}`);
      }
    }
    place.antigravity({ status: 0, helpOn: 1 });
    assertTold((await place.run()).tools.antigravity, { signedIn: true, how: 'asked' }, 'its help comes on standard output');
    place.antigravity({ status: 0, helpEnds: 2 });
    assertTold((await place.run()).tools.antigravity, { signedIn: true, how: 'asked' }, 'its help ends with an error, but names it');
  });

  test('antigravity: a version that cannot say it is not asked, since that could start a sign-in: the file tells', async (t) => {
    const place = await makeScriptPlace(t);
    const NOT_KNOWN = { signedIn: null, account: null, reason: 'not-understood' };
    for (const [files, expected, helpEnds = 0] of [
      [{ [UNIFIED]: 'made up' }, { signedIn: true, how: 'file', account: null, reason: null }],
      [{ [OLDER]: 'made up' }, { signedIn: true, how: 'file' }],
      [{ [UNIFIED]: '', [OLDER]: 'made up' }, { signedIn: true, how: 'file' }],
      [{}, { signedIn: false, how: 'file' }],
      [{ [UNIFIED]: '', [OLDER]: '' }, { signedIn: false }],
      [{ 'antigravity-oauth-token-of-something-else': 'made up' }, { signedIn: false }],
      // A broken one, or one that is half updated: that no file is there says nothing.
      [{}, NOT_KNOWN, 1], [{ [UNIFIED]: '' }, NOT_KNOWN, 127], [{ [OLDER]: 'made up' }, { signedIn: true, how: 'file' }, 1],
    ]) {
      place.antigravity({ files, helpEnds });
      const { tools, calls } = await place.run();
      assertTold(tools.antigravity, expected, JSON.stringify(files));
      assert.ok(asked(calls, 'agy').every(({ words }) => words === 'login --help'), JSON.stringify(calls));
    }
  });

  test('antigravity: one that returns 124 or 137 by itself is no timeout: what it started on purpose is left running', async (t) => {
    const place = await makeScriptPlace(t);
    for (const code of [124, 137]) {
      // Its help leaves a helper behind, such as an updater, with none of its streams, and ends at once with that code.
      const kept = place.kept(code);
      place.program(path.join(place.at('tools'), 'agy'), `case "$*" in
"login --help") ${kept.sh} ;;
*) echo "agy $*" >> '${place.at('tools.refused')}'; exit 64 ;;
esac`);

      // Real-clock path (same as a Codespace when CODESPACES_FOR_ORCA_CLOCK is empty) with the default budget.
      const { tools } = await place.run({ env: { CODESPACES_FOR_ORCA_CLOCK: '' } });

      const calls = place.timeout.calls();
      assert.ok(calls.length > 0 && calls.every((c) => !c.termed && !c.killed), `exit code ${code}: timeout did not fire`);
      assert.equal(place.timeout.readClock(), 0, `exit code ${code}: timeout did not advance clock`);
      assertTold(tools.antigravity, { signedIn: null, reason: 'timed-out' }, `exit code ${code}`);
      kept.assertAlive(1, `exit code ${code}: its help was asked`);
      kept.kill();
    }
  });

  test('copilot: something with the form of a GitHub token in its file is a sign-in, and it is never run', async (t) => {
    const place = await makeScriptPlace(t);
    const file = (token) => JSON.stringify({ logged_in_users: [{ host: 'https://github.com', login: 'somebody' }], tokens: { 'https://github.com:somebody': token } }, null, 2);
    for (const kind of ['gho_', 'ghu_', 'ghp_', 'github_pat_']) {
      place.copilot({ config: file(fakeToken(kind)) });
      const { tools, stdout, stderr } = await place.run();
      assertTold(tools.copilot, { program: path.join(place.at('tools'), 'copilot'), signedIn: true, how: 'file', account: null, reason: null }, kind);
      assert.ok(!`${stdout}${stderr}`.includes('AAAA'), 'no part of it is printed');
    }
    place.copilot({ config: `// Written by the tool: do not edit.\n${file(fakeToken('gho_'))}` });
    assertTold((await place.run()).tools.copilot, { signedIn: true, how: 'file' }, 'a file with a comment, which is no JSON');

    for (const config of [undefined, '', '{}', file('kept in the keychain'), file('gho_'), file('highs_and_lows_in_a_word_that_is_long_enough_for_one')]) {
      place.copilot({ config });
      assertTold((await place.run()).tools.copilot, { signedIn: false, account: null }, String(config));
    }
  });

  test('copilot: its file is looked for where Orca looks', async (t) => {
    const place = await makeScriptPlace(t);
    const token = fakeToken('gho_');
    // The script runs in the folder `at()`, so a path that is not absolute would lead to a file there too.
    const [own, xdg] = [place.at('a folder', 'of copilot'), place.at('a folder', 'of settings')];
    const [ownFile, xdgFile] = [path.join(own, 'config.json'), path.join(xdg, 'copilot/config.json')];
    for (const [name, env, signedIn, config, files] of [
      ['COPILOT_HOME', { COPILOT_HOME: own }, true, undefined, { [ownFile]: token }],
      ['COPILOT_HOME alone', { COPILOT_HOME: own, XDG_CONFIG_HOME: xdg }, false, token, { [ownFile]: '{}', [xdgFile]: token }],
      ['COPILOT_HOME that is not absolute', { COPILOT_HOME: 'near' }, false, undefined, { [place.at('near/config.json')]: token }],
      ['the same, and the usual file', { COPILOT_HOME: 'near' }, true, token, {}],
      ['only XDG_CONFIG_HOME', { XDG_CONFIG_HOME: xdg }, true, undefined, { [xdgFile]: token }],
      ['both, the usual one without a token', { XDG_CONFIG_HOME: xdg }, true, '{}', { [xdgFile]: token }],
      ['both, only the usual one with a token', { XDG_CONFIG_HOME: xdg }, true, token, { [xdgFile]: '{}' }],
      ['XDG_CONFIG_HOME that is not absolute', { XDG_CONFIG_HOME: 'near' }, false, undefined, { [place.at('near/copilot/config.json')]: token }],
    ]) {
      place.copilot({ config, files });
      assertTold((await place.run({ env })).tools.copilot, { signedIn, how: 'file' }, name);
    }
  });
});

describe('the script: all four', { concurrency: 4 }, () => {
  test('a tool that is not there is told as that, and not asked', async (t) => {
    const place = await makeScriptPlace(t);
    // Something of a former sign-in may still be there. A folder with the name of a program is none.
    for (const where of [null, 'folder']) {
      place.claude({ where, system: 'in' });
      place.codex({ where, active: 'an-account', accounts: [{ id: 'an-account', is: 'in', createdAt: 1 }] });
      place.antigravity({ where, files: { 'antigravity-oauth-token': 'made up' } });
      place.copilot({ where, config: JSON.stringify({ token: fakeToken('gho_') }) });
      const { tools, selects } = await place.run();
      for (const tool of TOOLS) assert.deepEqual(tools[tool], NOT_THERE, `${tool}: ${where}`);
      assert.deepEqual(selects, []);
    }

    // Without Orca too: that it is not there is known all the same.
    place.noOrca();
    assert.deepEqual((await place.run()).tools.claude, NOT_THERE);
  });

  test('the program is the one of the PATH, else the one in ~/.local/bin', async (t) => {
    const place = await makeScriptPlace(t);
    const folders = { path: place.at('tools'), both: place.at('tools'), local: path.join(place.home, '.local/bin') };
    for (const [where, folder] of Object.entries(folders)) {
      place.claude({ where, system: 'in' });
      place.codex({ where, system: 'in' });
      place.antigravity({ where, status: 0 });
      place.copilot({ where, config: fakeToken('gho_') });
      const { tools } = await place.run();
      for (const [tool, name] of [['claude', 'claude'], ['codex', 'codex'], ['antigravity', 'agy'], ['copilot', 'copilot']]) {
        assertTold(tools[tool], { program: path.join(folder, name), signedIn: true }, `${tool}, ${where}`);
      }
    }
  });

  test('one that hangs does not keep the others from answering, whichever it is, nor do all three', async (t) => {
    const place = await makeScriptPlace(t);
    const signedIn = () => {
      place.claude({ system: 'in' });
      place.codex({ system: 'in' });
      place.antigravity({ status: 0 });
      place.copilot({ config: fakeToken('gho_') });
    };
    const match = {
      claude: (c) => c.argv.includes('auth') && c.argv.includes('status'),
      codex: (c) => c.argv.includes('account') && c.argv.includes('list') && c.argv.includes('codex'),
      antigravity: (c) => c.argv.includes('login') && c.argv.includes('--status'),
    };
    for (const which of [['claude'], ['codex'], ['antigravity'], ['claude', 'codex', 'antigravity']]) {
      signedIn();
      const hanging = Object.fromEntries(which.map((tool) => [tool, place.hang()]));
      if (hanging.claude) place.claude({ system: { sh: hanging.claude.sh } });
      if (hanging.codex) place.codex({ list: { sh: hanging.codex.sh } });
      if (hanging.antigravity) place.antigravity({ status: { sh: hanging.antigravity.sh } });

      const running = place.run();
      // Wait for all hanging calls to be running simultaneously before expiring any of them (proves parallelism).
      const calls = [];
      for (const tool of which) {
        const call = await place.timeout.waitForCall(match[tool], `${tool} hanging check`, { while: running });
        await hanging[tool].waitReady(1, { while: running });
        assert.equal(call.duration, 15, `${tool} gets 15s`);
        assert.equal(call.grace, 2, `${tool}: timeout uses -k 2`);
        calls.push(call);
      }
      for (const call of calls) assert.ok(place.timeout.isActive(call), `call #${call.id} runs alongside the others`);
      for (const call of calls) await place.timeout.expire(call);

      const { tools } = await running;
      for (const tool of TOOLS) {
        assertTold(tools[tool], which.includes(tool) ? { signedIn: null, reason: 'timed-out' } : { signedIn: true, reason: null }, `${tool}, while ${which} hangs`);
      }
      for (const tool of which) await hanging[tool].assertEnded(`${tool} hanging check`);
    }
  });

  // Seen on a real Codespace: right after a start the tools update themselves, and give no answer for a while.
  test('no answer in time is never "not signed in", whichever question it was', async (t) => {
    const place = await makeScriptPlace(t);
    const NOT_TOLD = { signedIn: null, account: null, reason: 'timed-out' };
    const active = (is) => ({ id: 'active-one', is, createdAt: 1 });
    const other = (is) => ({ id: 'other-one', is, createdAt: 2 });
    for (const [name, claude, codex, antigravity] of [
      ['the active one of Claude Code, another one of Codex, the help of agy without a file',
        [active('hang'), other('out')], [active('out'), other('hang')], { help: 'hang' }],
      ['another one of Claude Code, the active one of Codex, half the help of agy with a file',
        [active('out'), other('hang')], [active('hang'), other('out')], { help: 'half', files: { 'antigravity-oauth-token': 'made up' } }],
    ]) {
      place.claude({ active: 'active-one', accounts: claude });
      place.codex({ active: 'active-one', accounts: codex });
      place.antigravity(antigravity);
      const { tools, selects } = await place.run();
      for (const tool of ['claude', 'codex', 'antigravity']) assertTold(tools[tool], NOT_TOLD, `${tool}: ${name}`);
      assertTold(tools.copilot, { signedIn: false }, 'copilot, which is not asked');
      assert.deepEqual(selects, [], name);
    }
  });

  test('a program that does not want to end is ended too, and what it started', async (t) => {
    const place = await makeScriptPlace(t);
    place.claude({ system: 'in' });
    const stubborn = place.stubborn();
    place.codex({ system: { sh: stubborn.sh } });

    const running = place.run();
    const call = await place.timeout.waitForCall(
      (c) => c.argv.includes('login') && c.argv.includes('status'),
      'stubborn codex login status',
      { while: running },
    );
    assert.equal(call.duration, 15, 'codex gets 15s');
    assert.equal(call.grace, 2, 'timeout uses -k 2');
    const proc = await stubborn.waitReady(1, { while: running });
    await place.timeout.expire(call);
    await proc.waitForTerm({ while: running });
    assert.ok(isAlive(proc.pid), 'stubborn codex ignored TERM');
    assert.ok(isAlive(proc.grandchildPid), 'stubborn codex grandchild still runs after TERM');
    await place.timeout.killAfterGrace(call);

    const { tools } = await running;
    assertTold(tools.codex, { signedIn: null, reason: 'timed-out' }, 'codex');
    assertTold(tools.claude, { signedIn: true }, 'claude');
    await stubborn.assertEnded('stubborn codex');
  });

  test('the whole-script time limit clamps each check and cuts off further checks when no time is left', async (t) => {
    const place = await makeScriptPlace(t);
    const [h1, h2, h3] = [place.hang(), place.hang(), place.hang()];
    place.claude({
      active: 'a1',
      accounts: [
        { id: 'a1', is: 'out', createdAt: 1 },
        { id: 'a2', is: { sh: h1.sh }, createdAt: 3 },
        { id: 'a3', is: { sh: h2.sh }, createdAt: 2 },
      ],
      system: { sh: h3.sh },
    });
    place.codex({ where: null });
    place.antigravity({ where: null });
    place.copilot({ where: null });

    const running = place.run({ env: { SIGN_INS_SECONDS: '20' } });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });
    const handled = new Set();
    const authCalls = [];
    const hangers = [null, h1, h2, h3];
    while (!settled) {
      const next = await until(() => {
        const call = place.timeout.calls().find((c) => c.argv.includes('auth') && c.argv.includes('status') && !handled.has(c.id));
        if (call) return call;
        return settled ? 'done' : null;
      }, 'next claude auth status call or end of core/sign-ins.sh');
      if (next === 'done') break;
      handled.add(next.id);
      authCalls.push(next);
      const hanger = hangers[authCalls.length - 1];
      if (hanger) {
        await hanger.waitReady(1, { while: running });
        await place.timeout.expire(next);
      }
    }

    const { tools } = await running;
    assertTold(tools.claude, { signedIn: null, account: null, reason: 'timed-out' }, 'claude');
    assert.equal(authCalls.length, 3, 'only a1, a2 and a3 ran; left < 1 stopped system from starting');
    assert.equal(authCalls[1].duration, 15, 'a2 gets 15s');
    assert.equal(authCalls[1].grace, 2, 'a2: timeout uses -k 2');
    assert.equal(authCalls[2].duration, 5, 'a3 is clamped to the remaining 5s of SIGN_INS_SECONDS=20');
    assert.equal(authCalls[2].grace, 2, 'a3: timeout uses -k 2');
    assert.equal(h3.count(), 0, 'system check was never started');
    await h1.assertEnded('a2 hanging check');
    await h2.assertEnded('a3 hanging check');
  });

  // Real-clock wait (lower bound only, zero upper bound): exercises core/sign-ins.sh's
  // real-clock whole-script deadline under a 1s limit; a slow start before a2 still passes
  // because the script cuts off a2 and a3 alike.
  test('real clock: further checks stop once the 1s whole-sign-ins limit passes', async (t) => {
    const place = await makeScriptPlace(t);
    const firstHang = place.hang();
    const secondHang = place.hang();
    place.claude({
      active: 'a1',
      accounts: [
        { id: 'a1', is: 'out', createdAt: 1 },
        { id: 'a2', is: { sh: firstHang.sh }, createdAt: 3 },
        { id: 'a3', is: { sh: secondHang.sh }, createdAt: 2 },
      ],
      system: 'out',
    });
    place.codex({ where: null });
    place.antigravity({ where: null });
    place.copilot({ where: null });

    const launchedAt = Date.now();
    const running = place.run({ env: { SIGN_INS_SECONDS: '1', CODESPACES_FOR_ORCA_CLOCK: '' } });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });

    const handled = new Set();
    const spuriousSecond = new Set();
    while (!settled) {
      const next = await until(() => {
        const call = place.timeout.calls().find(
          (c) => !handled.has(c.id) &&
            c.argv.includes('auth') &&
            c.argv.includes('status') &&
            c.argv.some((a) => a.includes('/a2/') || a.includes('/a3/')),
        );
        if (call) return call;
        return settled ? 'done' : null;
      }, 'claude a2 auth status, spurious a3 auth status, or end of core/sign-ins.sh');
      if (next === 'done') break;
      handled.add(next.id);
      if (next.argv.some((a) => a.includes('/a2/'))) {
        assert.equal(next.duration, 1, 'a2 is clamped to 1s under SIGN_INS_SECONDS=1');
        assert.equal(next.grace, 2, 'timeout uses -k 2');
        await firstHang.waitReady(1, { while: running });
        const callStartedAt = Date.now();
        await until(() => {
          assert.ok(!settled, 'core/sign-ins.sh ended before a2 was expired');
          const now = Date.now();
          return now - callStartedAt >= 1500 && now - launchedAt >= 1500;
        }, 'real clock to pass the 1s whole-sign-ins limit');
        await place.timeout.expire(next);
      } else {
        spuriousSecond.add(next.id);
        await place.timeout.expire(next);
      }
    }

    const { tools } = await running;

    assertTold(tools.claude, { signedIn: null, account: null, reason: 'timed-out' }, 'claude');
    assert.equal(spuriousSecond.size, 0, 'whole sign-ins budget exhausted: a3 must not start under timeout');
    assert.equal(secondHang.count(), 0, 'a3 was cut off by real-clock deadline');
    if (firstHang.count() > 0) await firstHang.assertEnded('hanging claude a2');
  });

  // Real-clock wait (lower bound only, no short whole-budget upper bound): exercises
  // core/sign-ins.sh's SECONDS/EPOCHREALTIME ran_out check and process-group kill using
  // the 1s per-call step seam with the default 3600s whole-sign-ins budget.
  test('real clock: a stubborn tool is ended with its grandchild after a 1s step timeout', async (t) => {
    const place = await makeScriptPlace(t);
    place.claude({ system: 'in' });
    const stubborn = place.stubborn();
    place.codex({ system: { sh: stubborn.sh } });

    const running = place.run({ env: { CODESPACES_FOR_ORCA_CLOCK: '', CODESPACES_FOR_ORCA_STEP_SECONDS: '1' } });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });

    const call = await place.timeout.waitForCall(
      (c) => c.argv.includes('login') && c.argv.includes('status'),
      'stubborn codex login status',
      { while: running },
    );
    assert.equal(call.duration, 1, 'codex gets 1s from CODESPACES_FOR_ORCA_STEP_SECONDS=1');
    assert.equal(call.grace, 2, 'timeout uses -k 2');
    const proc = await stubborn.waitReady(1, { while: running });
    const callStartedAt = Date.now();

    await until(() => {
      assert.ok(!settled, 'core/sign-ins.sh ended before codex was expired');
      return Date.now() - callStartedAt >= 1500;
    }, 'real clock to pass the 1s step limit');

    await place.timeout.expire(call);
    await proc.waitForTerm({ while: running });
    assert.ok(isAlive(proc.pid), 'stubborn codex ignored TERM');
    assert.ok(isAlive(proc.grandchildPid), 'stubborn codex grandchild still runs after TERM');
    await place.timeout.killAfterGrace(call);

    const { tools } = await running;

    assertTold(tools.codex, { signedIn: null, reason: 'timed-out' }, 'codex');
    assertTold(tools.claude, { signedIn: true }, 'claude');
    await stubborn.assertEnded('stubborn codex');
  });

  test('without jq or timeout there is no answer but an error that names what is missing', async (t) => {
    const place = await makeScriptPlace(t);
    place.claude({ system: 'in' });
    const names = ['claude', 'codex', 'agy', 'copilot', 'orca'];
    for (const [missing, there] of [['jq', 'timeout'], ['timeout', 'jq']]) {
      const { code, stdout, stderr, selects } = await place.raw({ path: `${place.at('tools')}:${place.pathWithout(missing, ...names)}` });
      assert.notEqual(code, 0);
      assert.ok(!stdout.includes('signIns'), stdout);
      assert.match(stderr, new RegExp(`\\b${missing}\\b`));
      assert.doesNotMatch(stderr, new RegExp(`\\b${there}\\b`));
      assert.deepEqual(selects, []);
    }
    assert.ok(fs.existsSync(place.at('tools', 'claude')));
    assert.equal((await place.run()).tools.claude.signedIn, true, 'and with both it gives one');
  });
});
