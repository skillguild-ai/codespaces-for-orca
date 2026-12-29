// Issue 5, task 5.5: whether a Codespace may read and push another repository, looked at before a worker
// relies on it. Seam: `createCore(...).checkAccess(name, repository, options)`. `gh` is a stand-in that
// refuses what is not expected, and the connection a small program with a fixed answer; the last tests
// send the real script to a real bash. What matters most: a Codespace that is off is not started, and
// what stands in the text is the true reason, without a token or an address of somebody.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { makeAccessPlace, REPOSITORY, SCRIPT, serverThat } from './helpers/access-place.js';
import { everyFile } from './helpers/check-place.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import { assertNothingPrivate, fakeToken, makeSignInsWorld, PRIVATE } from './helpers/sign-ins-place.js';
import { assertNothingOf, elsewhere, everythingIn, failsWith, isAlive, settledOf, until } from './helpers/world.js';

const test = it;
const REASONS = ['not-reached', 'no-helper', 'other-helper', 'no-token', 'not-valid', 'not-allowed'];
/** What the script could say. */
const WORKS = { access: 1, read: true, push: true, reason: null, said: null };
const fails = (reason, more = {}) => ({ access: 1, read: false, push: false, reason, said: 'Repository not found.', ...more });

async function makeAccessWorld(t) {
  const place = await makeSignInsWorld(t);
  const { world, one, connection } = place;
  const checkAccess = async (repository, options, name = one.name) => {
    const core = world.core();
    assert.equal(typeof core.checkAccess, 'function', 'the function checkAccess() of the core is missing');
    return core.checkAccess(name, repository, options);
  };
  return {
    world, one, connection, checkAccess, record: place.record,
    /** The answer of the core when the script says this. */
    told: (said, repository = REPOSITORY) => checkAccess(repository, { connection: connection(said) }),
  };
}

describe('checkAccess: what is told', { concurrency: 6 }, () => {
  test('the answer of the script with the repository and a text, and nothing is written', async (t) => {
    const place = await makeAccessWorld(t);
    const [files, record] = [everyFile(place.world.recordsDir), await place.record()];
    const asked = place.world.journal().length;
    for (const said of [WORKS, fails('not-allowed'), fails('no-token', { read: true, said: null }), fails('not-allowed', { push: true })]) {
      const { text, ...answer } = await place.told(said);
      const { read, push, reason } = said;
      assert.deepEqual(answer, { id: place.one.id, name: place.one.name, repository: REPOSITORY, read, push, reason });
      assert.match(text, /\w+ \w+/);
    }
    assert.deepEqual(await place.record(), record);
    assert.deepEqual(everyFile(place.world.recordsDir), files, 'no file of the plugin is changed');
    for (const { event, kind, method } of place.world.journal().slice(asked)) assert.deepEqual([event, kind, method], ['call', 'api', 'GET'], 'GitHub was only asked');
  });

  test('the script gets its time and the repository, in each form in which that may be written', async (t) => {
    const place = await makeAccessWorld(t);
    for (const [written, repository] of [
      ['octo-person/other', 'octo-person/other'],
      ['octo-person/other.git', 'octo-person/other'],
      ['https://github.com/octo-person/other', 'octo-person/other'],
      ['https://github.com/octo-person/other.git', 'octo-person/other'],
      ['Octo_1/a.b_c-D', 'Octo_1/a.b_c-D'],
      ['octo-org/.github', 'octo-org/.github'],
    ]) {
      const to = place.connection(`Welcome!\n${JSON.stringify(fails('no-token'))}\n${JSON.stringify(WORKS)}\n`);
      const words = ['two words', '$(touch ran)', "it's", '', '-s'];
      const answer = await place.checkAccess(written, { connection: [...to, ...words], timeoutMs: 60_000 });
      assert.deepEqual([answer.repository, answer.read], [repository, true], `${written}: the last line counts`);
      assert.deepEqual(to.arguments(), words);

      const [before, after] = to.input().split(fs.readFileSync(SCRIPT, 'utf8'));
      assert.notEqual(after, undefined, 'the whole script was sent');
      const variables = execFileSync('/bin/bash', ['-c', `${before}\nprintf '%s\\n' "$ACCESS_REPOSITORY" "$ACCESS_SECONDS"`], { encoding: 'utf8' });
      const [named, seconds] = variables.split('\n');
      assert.equal(named, repository);
      assert.match(seconds, /^\d+$/);
      assert.ok(seconds > 0 && seconds < 60, `the script ends before the connection is ended, after ${seconds} seconds`);
    }
  });

  test('both work: how git and gh are used there, and that a protected branch was not tried', async (t) => {
    const place = await makeAccessWorld(t);
    const { text } = await place.told(WORKS);
    for (const words of [REPOSITORY, 'GH_TOKEN="$OTHER_REPOS_TOKEN"']) assert.ok(text.includes(words), text);
    for (const words of [/\bread/i, /\bpush/i, /\bgit\b/, /\bgh\b/, /\bprotected\b/i]) assert.match(text, words);
  });

  test('each reason has a text of its own with what the person can do', async (t) => {
    const place = await makeAccessWorld(t);
    const texts = {};
    for (const [reason, ...words] of [
      ['no-helper', /\bhelper\b/i, /\brebuild\b/i, /\btemplate\b/i],
      ['other-helper', /\b(?:another|other)\b/i, /github\.com/, /\bsettings?\b/i],
      ['no-token', /\bOTHER_REPOS_TOKEN\b/],
      ['not-valid', /\btoken\b/i, /\b(?:mistyped|typed)\b/i, /\b(?:over|expired|ended)\b/i, /\b(?:taken back|revoked)\b/i],
      ['not-allowed', /\binclud/i, /\bcontents\b/i, /\bwrite\b/i, /\borgani[sz]ation\b/i, /\bapproved?\b/i, /\bname\b/i],
      ['not-reached', /\breach/i, /\btoken\b/i],
    ]) {
      const { text } = await place.told(fails(reason, { said: null }));
      for (const word of [new RegExp(REPOSITORY), /\bread/i, /\bpush/i, ...words]) assert.match(text, word, reason);
      assert.ok(!text.includes('GH_TOKEN='), `${reason}: not told as if it worked`);
      const onlyPush = (await place.told(fails(reason, { read: true, said: null }))).text;
      assert.notEqual(onlyPush, text, `${reason}: that reading works is told`);
      texts[reason] = text;
    }
    assert.deepEqual(Object.keys(texts), REASONS.slice(1).concat(REASONS[0]));
    assert.equal(new Set(Object.values(texts)).size, REASONS.length);
  });

  // Issue 56, part 1: "not known" stays "not known", with words of its own.
  test('not known: the answer is taken, and its text says that GitHub did not say whether it takes the token, not that it was not reached', async (t) => {
    const place = await makeAccessWorld(t);
    const notReached = (await place.told(fails('not-reached', { said: null }))).text;
    for (const read of [false, true]) {
      const { text, ...answer } = await place.told(fails('not-known', { read, said: null }));
      assert.deepEqual([answer.read, answer.push, answer.reason], [read, false, 'not-known'], 'the answer is that of the script');
      for (const word of [new RegExp(REPOSITORY), /\bread/i, /\bpush/i, /\bGitHub\b/, /\btoken\b/i, /\b(?:say|says|said|tell|tells|told)\b/i]) assert.match(text, word, `read ${read}`);
      assert.notEqual(text, notReached);
      const [, reachedWhy] = notReached.split('\n');
      assert.ok(!text.includes(reachedWhy), `not the words for not-reached, "${reachedWhy}":\n${text}`);
      assert.doesNotMatch(text, /\bnot (?:been )?reached\b/i, 'GitHub was reached');
      assert.ok(!text.includes('GH_TOKEN='), 'not told as if it worked');
    }
    const { text } = await place.told(fails('not-known', { said: 'Ask-first the-owner' }));
    assert.match(text, /Ask-first the-owner/, 'what came back is shown as for the other reasons');
  });

  test('no helper: before the rebuild it is told what that deletes, and that work in ~/orca must be pushed first when that is no link yet', async (t) => {
    const place = await makeAccessWorld(t);
    for (const read of [false, true]) {
      const { text } = await place.told(fails('no-helper', { read, said: null }));
      for (const words of [
        /\brebuild\b/i, /\b(?:delet|remov|los[est])\w*/i, /\bhome folder\b/i, /\bkept\b/i,
        /~\/orca(?![\w-])/, /\blink\b/i, /\bpush(?:ed)?\b[^.]*\b(?:first|before)\b|\b(?:first|before)\b[^.]*\bpush/i,
      ]) assert.match(text, words);
    }
  });

  test('the own repository of the Codespace, in large or small letters: its own sign-in is what works or is refused, and no token is named', async (t) => {
    const place = await makeAccessWorld(t);
    const own = place.one.repository;
    for (const repository of [own, own.toUpperCase()]) {
      const works = await place.told(WORKS, repository);
      assert.deepEqual([works.read, works.push, works.reason], [true, true, null]);
      for (const words of [/\bgit\b/, /\bgh\b/, /\bas always\b/i]) assert.match(works.text, words);
      assert.ok(!works.text.includes('GH_TOKEN'), works.text);

      for (const reason of ['no-token', 'not-valid', 'not-allowed']) {
        for (const read of [false, true]) {
          const { text, ...answer } = await place.told(fails(reason, { read }), repository);
          assert.deepEqual([answer.read, answer.push, answer.reason], [read, false, reason], 'the answer is that of the script');
          for (const words of [/\bGitHub\b[^.]*\brefuse/, /\bown sign-in\b/i]) assert.match(text, words, reason);
          assert.doesNotMatch(text, /token/i, reason);
        }
      }
      // Issue 56: GitHub did not say whether it takes the sign-in. That is no matter of the token for others either.
      for (const read of [false, true]) {
        const { text, ...answer } = await place.told(fails('not-known', { read }), repository);
        assert.deepEqual([answer.read, answer.push, answer.reason], [read, false, 'not-known'], 'the answer is that of the script');
        assert.ok(!text.includes('OTHER_REPOS_TOKEN') && !text.includes('GH_TOKEN'), `no token for other repositories is named:\n${text}`);
        assert.doesNotMatch(text, /token/i, 'not-known');
      }
    }
  });

  test('what GitHub said stands in the text in one line, short, and without a token, link or address', async (t) => {
    const place = await makeAccessWorld(t);
    const { token, link, address } = PRIVATE;
    for (const reason of REASONS) {
      const { text } = await place.told(fails(reason, { said: `Ask-first\nthe-owner\r\nof it: ${token} ${link} ${address} and-the-end` }));
      const line = text.split(/[\r\n]/).find((each) => each.includes('Ask-first'));
      for (const word of ['the-owner', 'of it', 'and-the-end']) assert.ok(line?.includes(word), `${reason}, "${word}": ${text}`);
      assertNothingPrivate(text, `the text for ${reason}`);
    }

    const { text } = await place.told(fails('not-allowed', { said: 'zebra '.repeat(200) }));
    const zebras = text.match(/zebra/g)?.length ?? 0;
    assert.ok(zebras >= 40 && zebras <= 50, `300 characters are 50 of them, got ${zebras}`);
    // One token at every place where the cut could go through it.
    const tokens = await place.told(fails('not-allowed', { said: `${'zebra '.repeat(46)}${token} ${token}` }));
    assertNothingOf(token, JSON.stringify(tokens), 'the answer');
  });
});

describe('checkAccess: what is refused, before anything connects', { concurrency: 6 }, () => {
  test('what is not the name of a repository on GitHub: nobody is asked, and a token is not repeated', async (t) => {
    const place = await makeAccessWorld(t);
    const to = place.connection(WORKS);
    const asked = place.world.journal().length;
    for (const repository of [
      undefined, null, '', ' ', 7, {}, ['octo-person/other'], 'other', '/', 'octo-person/', '/other', 'octo-person/other/more',
      './other', '../other', 'octo-person/.', 'octo-person/..', 'octo-person/.git', 'https://github.com/', 'https://github.com/other', 'https://github.com/octo-person/..',
      'https://github.com/octo-person/other/tree/main', 'http://github.com/octo-person/other', 'https://example.com/octo-person/other', 'git@github.com:octo-person/other',
      'octo-person/other\n', '\nocto-person/other', 'octo-person/other\necho', "octo-person/other'", 'octo-person/"other"', 'octo-person/$(id)', 'octo-person/`id`',
      'octo-person/other more', ' octo-person/other', 'octo-person/other?x=1', 'octo-person/öther', 'octo-person/other;id', 'octo-person\\other',
    ]) {
      await failsWith(place.checkAccess(repository, { connection: to }), 'bad-repository').catch((error) => {
        error.message = `${JSON.stringify(repository)}: ${error.message}`;
        throw error;
      });
    }
    for (const kind of ['ghp_', 'github_pat_']) {
      const token = fakeToken(kind);
      for (const repository of [token, `https://${token}@github.com/octo-person/other`, `octo-person/other ${token}`]) {
        assertNothingOf(token, everythingIn(await failsWith(place.checkAccess(repository, { connection: to }), 'bad-repository')), 'the error');
      }
    }
    assert.equal(place.world.journal().length, asked, 'GitHub was asked nothing');
    assert.ok(!to.ran());
  });

  test('a GitHub token as the owner or the name, in the right form for one: refused, nobody is asked, and it is not repeated', async (t) => {
    const place = await makeAccessWorld(t);
    const to = place.connection(WORKS);
    const asked = place.world.journal().length;
    for (const token of ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_'].map((kind) => fakeToken(kind))) {
      for (const repository of [`octo-person/${token}`, `${token}/other`, `https://github.com/octo-person/${token}.git`]) {
        assertNothingOf(token, everythingIn(await failsWith(place.checkAccess(repository, { connection: to }), 'bad-repository')), 'the error');
      }
    }
    assert.equal(place.world.journal().length, asked, 'GitHub was asked nothing');
    assert.ok(!to.ran());
  });

  test('a connection that is not a list of texts', async (t) => {
    const place = await makeAccessWorld(t);
    for (const connection of [undefined, null, 'ssh my-host', [], {}, ['ssh', 7], [['ssh']]]) await failsWith(place.checkAccess(REPOSITORY, { connection }), 'bad-connection');
    await failsWith(place.checkAccess(REPOSITORY), 'bad-connection');
  });

  test('a Codespace that is not Available is not started', async (t) => {
    const place = await makeAccessWorld(t);
    const to = place.connection(WORKS);
    place.world.change((state) => { state.looksUntilOff = null; });
    for (const state of ['Shutdown', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'a new word']) {
      place.world.setCodespace(place.one.name, { state });
      await failsWith(place.checkAccess(REPOSITORY, { connection: to }), 'codespace-off');
      assert.equal(place.world.onGitHub()[0].state, state, 'it stays as it is');
    }
    assert.ok(!to.ran(), 'nothing connected');
  });

  test('one that the plugin did not make, and one with a damaged record', async (t) => {
    const place = await makeAccessWorld(t);
    const { world, one } = place;
    const to = place.connection(WORKS);
    const stranger = elsewhere(1);
    world.change((state) => { state.codespaces.push(stranger); });
    fs.writeFileSync(one.file, '{"id":');
    await failsWith(place.checkAccess(REPOSITORY, { connection: to }, stranger.name), 'not-made-here');
    await failsWith(place.checkAccess(REPOSITORY, { connection: to }), 'record-unreadable');
    assert.ok(!to.ran());
    assert.equal(fs.readFileSync(one.file, 'utf8'), '{"id":');
    assert.deepEqual(await world.records.read(stranger.id), { status: 'missing' });
  });
});

describe('checkAccess: the script gives no answer', { concurrency: 6 }, () => {
  test('it cannot be started, or ends with an error, also after a good answer', async (t) => {
    const place = await makeAccessWorld(t);
    const token = fakeToken('gho_');
    const failed = (connection) => failsWith(place.checkAccess(REPOSITORY, { connection }), 'access-failed');
    await failed([path.join(place.world.root, 'no such program')]);
    const answered = await failed(place.connection(fails('not-allowed', { said: 'words-of-the-answer' }), { end: 'exit 255' }));
    assert.ok(!everythingIn(answered).includes('words-of-the-answer'));
    const error = await failed(place.connection('', { end: `echo "jq is not there ${token}" >&2; exit 1` }));
    assert.match(error.message, /jq/, 'it says what is missing');
    assertNothingOf(token, everythingIn(error), 'the error');
  });

  test('an answer of another form is refused, and not repeated', async (t) => {
    const place = await makeAccessWorld(t);
    const SAID = 'words-of-the-answer';
    const good = fails('not-allowed', { said: SAID });
    const without = (field) => Object.fromEntries(Object.entries(good).filter(([name]) => name !== field));
    const bad = {
      nothing: '', 'only a greeting': `${SAID}\n`, 'half an answer': JSON.stringify(good).slice(0, -2), 'something after it': `${JSON.stringify(good)}\nlogout\n`,
      null: 'null\n', 'a list': '[]\n', 'an empty object': '{}\n', 'another version': { ...good, access: 2 },
      ...Object.fromEntries(Object.keys(good).map((field) => [`no ${field}`, without(field)])),
      'a reason that nobody knows': { ...good, reason: SAID }, 'a reason that is a list': { ...good, reason: ['not-allowed'] },
      '"read" as a word': { ...good, read: 'false' }, '"read" as null': { ...good, read: null }, '"push" as a number': { ...good, push: 0 },
      'both work, and a reason': { ...good, read: true, push: true },
      'pushing does not work, and no reason': { ...good, read: true, reason: null }, 'neither works, and no reason': { ...good, reason: null },
      'what was said is a list': { ...good, said: [SAID] }, 'what was said is a number': { ...good, said: 7 },
    };
    for (const [name, said] of Object.entries(bad)) {
      const error = await failsWith(place.told(said), 'access-bad-answer').catch((caught) => {
        caught.message = `${name}: ${caught.message}`;
        throw caught;
      });
      assert.ok(!everythingIn(error).includes(SAID), `${name}: the answer is not in the error`);
    }
  });
});

// Alone: while it runs, the timers stand still for every test of this process.
describe('checkAccess: the script gives no answer, at the time limit', () => {
  test('the time limit ends the connection and what it started', async (t) => {
    const place = await makeAccessWorld(t);
    const [pids, alone] = [path.join(place.world.root, 'pids'), path.join(place.world.root, 'ended by itself')];
    // Its child ends by itself after 50 seconds, and says so.
    const connection = place.connection(WORKS, { sh: `trap '' TERM HUP; { sleep 50; : > '${alone}'; } & echo "$$ $!" > '${pids}.new'; mv '${pids}.new' '${pids}'; wait` });
    const clock = stopTimers(t);
    const checking = place.checkAccess(REPOSITORY, { connection, timeoutMs: 3000 });
    const ended = settledOf(checking);
    await untilInRealTime(() => fs.existsSync(pids) || ended(), 'the connection to start its child');
    clock.tick(3000);
    await failsWith(checking, 'access-timed-out');
    for (const pid of fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)) {
      await untilInRealTime(() => !isAlive(pid), 'the connection and its child to be ended');
    }
    assert.equal(fs.existsSync(alone), false, 'the limit ended the child, it did not end by itself');
  });
});

describe('checkAccess: with the real script', { concurrency: 3 }, () => {
  /** Real bash with the real script and the real git, in a temporary home folder. */
  async function withScript(t) {
    const place = await makeAccessWorld(t);
    const computer = await makeAccessPlace(t);
    const bash = () => ['/usr/bin/env', '-i', ...Object.entries(computer.env).map(([name, value]) => `${name}=${value}`), '/bin/bash', '-s'];
    return { computer, check: (options) => place.checkAccess(REPOSITORY, { connection: bash(), ...options }) };
  }

  test('what works and what does not arrives, with the words of GitHub', async (t) => {
    const { computer, check } = await withScript(t);
    await computer.repository();
    computer.settings();
    const works = await check();
    assert.deepEqual([works.read, works.push, works.reason], [true, true, null]);

    computer.gitHubIs(await serverThat(t, { status: 404, body: 'Repository not found.\n' }));
    computer.settings({ helpers: [computer.helper('echo valid')] });
    const refused = await check();
    assert.deepEqual([refused.read, refused.push, refused.reason], [false, false, 'not-allowed']);
    assert.ok(refused.text.includes('Repository not found'), refused.text);
  });

  test('git hangs: the script answers before the connection is ended', async (t) => {
    const { computer, check } = await withScript(t);
    computer.settings();
    for (const command of ['ls-remote', 'push']) computer.doesInstead(command, computer.HANG);
    const { read, push, reason } = await check({ timeoutMs: 60_000 });
    assert.deepEqual([read, push, reason], [false, false, 'not-reached']);
    await until(() => !computer.hanging().some(isAlive), 'git to be ended');
  });
});
