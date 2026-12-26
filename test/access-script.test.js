// Issue 5, task 5.5: the script that looks from a Codespace whether git may read and push another
// repository with the person's token, and why not. Seam: core/access.sh on the standard input of bash,
// behind its two variables, and the JSON object in its last line. git is the real one, and "GitHub" a
// folder or a small server on this computer (helpers/access-place.js). Every run also checks that
// nothing changed in the home folder and on "GitHub", that there was no clone or fetch, that no
// temporary folder is left and that no program was left running.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeAccessPlace, NOBODY, serverThat } from './helpers/access-place.js';
import { isAlive } from './helpers/world.js';

// A run in which something hangs takes as long as the script waits.
const test = (name, work) => it(name, { timeout: 240_000 }, work);
const NOT_FOUND = { status: 404, body: 'Repository not found.\n' };
const says = (word) => `echo ${word}`;
const print = (...lines) => lines.map((line) => `printf '%s\\n' '${line.replaceAll("'", "'\\''")}' >&2`).join('\n');

/** These fields of the answer are so. */
function assertTold(answer, expected, name) {
  assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, answer[key]])), expected, `${name}: ${JSON.stringify(answer)}`);
}

describe('the access: reading and pushing work', { concurrency: 3 }, () => {
  test('both are tried and told, whatever helper is there, and an empty repository is no fault', async (t) => {
    const place = await makeAccessPlace(t);
    for (const [name, helpers, empty] of [
      ['no helper', [], false],
      ['another helper', ['store'], false],
      ['ours, which does not like the token', [place.helper(says('not-valid'))], false],
      ['an empty repository', [], true],
    ]) {
      await place.repository({ empty });
      place.settings({ helpers });
      const answer = await place.run();
      assertTold(answer, { read: true, push: true, reason: null, said: null }, name);
      const commands = answer.asked.map(([command]) => command);
      assert.ok(commands.includes('ls-remote') && commands.includes('push'), `${name}: ${commands}`);
      assert.ok(answer.used.length > 0, `${name}: it pushed from a repository of its own`);
    }
  });

  test('the push is tried on a branch that nobody has: another name each time, never by force', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository({ branches: ['codespaces-for-orca-check'] });
    place.settings();
    const branches = [];
    for (const time of ['the first time', 'the second time']) {
      const { pushes, ...answer } = await place.run();
      assertTold(answer, { read: true, push: true, reason: null, said: null }, time);
      assert.equal(pushes.length, 1, time);
      const [words] = pushes;
      assert.deepEqual(words.filter((word) => /^--force|^-[a-z]*f|^\+|:\+/.test(word)), [], `${time}: never by force`);
      const [, branch] = /:(?:refs\/heads\/)?([\w./-]+)$/.exec(words.at(-1)) ?? assert.fail(`the branch of the push: ${words}`);
      branches.push(branch);
    }
    assert.ok(!branches.includes('codespaces-for-orca-check'), `not the one that is there: ${branches}`);
    assert.notEqual(branches[0], branches[1]);
  });

  test("the person's hooks, signing of commits and missing name do not get in the way", async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    const ran = place.at('ran');
    for (const hook of ['pre-push', 'pre-commit', 'commit-msg']) place.program(place.at('hooks', hook), `echo ${hook} >> '${ran}'; exit 1`);
    const signs = place.program(place.at('signs'), `echo signs >> '${ran}'; exit 1`);
    place.settings({ more: ['[core]', `\thooksPath = "${place.at('hooks')}"`, '[commit]', '\tgpgSign = true', '[gpg]', `\tprogram = "${signs}"`, '[user]', '\tuseConfigOnly = true'] });

    assertTold(await place.run(), { read: true, push: true, reason: null, said: null }, 'with these settings');
    assert.ok(!fs.existsSync(ran), 'neither a hook nor the program that signs ran');
  });
});

describe('the access: why it does not work', { concurrency: 3 }, () => {
  test('GitHub is not reached: that is told, and no helper is blamed for it', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    const busy = await serverThat(t, { status: 503, body: 'No server is available.\n' });
    const NOT_REACHED = { push: false, reason: 'not-reached' };
    for (const [name, address, instead] of [
      ['nobody answers at the address', NOBODY],
      ['HTTP 503', busy],
      ['HTTP 500', await serverThat(t, { status: 500 })],
      ['the host has no address', NOBODY, print("fatal: unable to access 'https://github.com/octo-person/other/': Could not resolve host: github.com")],
    ]) {
      place.gitHubIs(address);
      for (const command of ['ls-remote', 'push']) place.doesInstead(command, instead ? `${instead}\nexit 128` : null);
      place.settings();
      assertTold(await place.run(), { read: false, ...NOT_REACHED }, `${name}, without a helper`);
      place.settings({ helpers: [place.helper(says('not-valid'))] });
      assertTold(await place.run(), { read: false, ...NOT_REACHED }, `${name}, with ours`);
    }
    for (const command of ['ls-remote', 'push']) place.doesInstead(command, null);
    place.gitHubIs(busy, place.folder);
    assertTold(await place.run(), { read: true, ...NOT_REACHED }, 'HTTP 503 only when it pushes');
  });

  test('which helper git has for github.com', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    const ours = place.helper(says('valid'));
    const [closed, folder] = [place.at('closed', 'git-sign-in.sh'), place.at('folder', 'git-sign-in.sh')];
    fs.mkdirSync(folder, { recursive: true });
    place.program(closed, says('valid'));
    fs.chmodSync(closed, 0o644);
    for (const [name, helpers, reason] of [
      ['ours', [ours], 'not-allowed'],
      ['ours behind an empty one, which takes away those before', ['', ours], 'not-allowed'],
      ['ours before another one', [ours, 'store'], 'not-allowed'],
      ['another one before ours', ['store', ours], 'other-helper'],
      ['only another one', ['store'], 'other-helper'],
      ['one whose name only ends like ours', [place.helper(says('valid'), 'my-git-sign-in.sh')], 'other-helper'],
      ['none', [], 'no-helper'],
      // An empty entry that the person wrote takes GitHub's own away: start.sh then writes nothing (issue 56).
      ['only an empty one', [''], 'other-helper'],
      ['ours is named and is not there', [place.at('gone', 'git-sign-in.sh')], 'no-helper'],
      ['ours is named and is no program', [closed], 'no-helper'],
      ['ours is named and is a folder', [folder], 'no-helper'],
    ]) {
      place.settings({ helpers });
      assertTold(await place.run(), { read: false, push: false, reason, said: 'Repository not found.' }, name);
    }
    // A helper line without a value is empty too.
    place.settings({ more: ['\thelper'] });
    assertTold(await place.run(), { read: false, push: false, reason: 'other-helper', said: 'Repository not found.' }, 'a helper line without a value');
  });

  test('an empty entry takes away the helpers before it, as in git', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    const ours = place.helper(says('not-valid'));
    for (const [helpers, reason] of [
      [['store', '', ours], 'not-valid'],
      [['', ours, 'store'], 'not-valid'],
      // The helpers that git would ask end with an empty entry that the person wrote: a sign-in of their own (issue 56).
      [[ours, ''], 'other-helper'],
      [['store', ''], 'other-helper'],
      [[ours, '', 'store'], 'other-helper'],
    ]) {
      place.settings({ helpers });
      assertTold(await place.run(), { read: false, push: false, reason }, JSON.stringify(helpers));
    }
  });

  test('the helpers count in the order of the settings, also those for the address with a slash at its end and those of an included file', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    const ours = place.helper(says('not-valid'));
    const [plain, slash] = ['https://github.com', 'https://github.com/'].map((address) => (helper) => [`[credential "${address}"]`, `\thelper = "${helper}"`]);
    const included = (...lines) => {
      fs.writeFileSync(place.at('included'), `${lines.join('\n')}\n`);
      return ['[include]', `\tpath = "${place.at('included')}"`];
    };
    for (const [name, more, reason] of [
      ['with the slash: only another one', slash('store'), 'other-helper'],
      ['with the slash: only ours', slash(ours), 'not-valid'],
      ['with the slash: another one before ours', [...slash('store'), ...plain(ours)], 'other-helper'],
      ['with the slash: another one after ours', [...plain(ours), ...slash('store')], 'not-valid'],
      ['with the slash: an empty one after ours', [...plain(ours), ...slash('')], 'other-helper'],
      ['included: another one before ours', [...included(...slash('store')), ...plain(ours)], 'other-helper'],
      ['included: another one after ours', [...plain(ours), ...included(...plain('store'))], 'not-valid'],
      ['ours again after ours, for the helper that was there', [...plain(ours), ...plain(`${ours} theirs 'store'`)], 'not-valid'],
    ]) {
      place.settings({ more });
      assertTold(await place.run(), { read: false, push: false, reason }, name);
    }
  });

  test('our helper is asked for the state of the token, and its word is the reason', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    for (const [name, body, reason] of [
      ['no token', says('no-token'), 'no-token'],
      ['a token that GitHub does not take', says('not-valid'), 'not-valid'],
      ['a good token', says('valid'), 'not-allowed'],
      ['it could not find out', says('not-reached'), 'not-reached'],
      ['a word that nobody knows', says('perhaps'), 'not-reached'],
      ['no word', 'exit 0', 'not-reached'],
      ['an error', 'exit 1', 'not-reached'],
    ]) {
      place.settings({ helpers: [place.helper(body)] });
      assertTold(await place.run(), { read: false, push: false, reason }, name);
      assert.deepEqual([...new Set(place.helperAsked())], ['state'], `${name}: how it was asked`);
    }
  });

  // Issue 56, part 1: the helper of the template says "not known" when GitHub gave no clear answer about the
  // token. That is not the same as "GitHub was not reached".
  test('our helper does not know the state of the token: the reason is not-known, not not-reached', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    place.settings({ helpers: [place.helper(says('not-known'))] });
    assertTold(await place.run(), { read: false, push: false, reason: 'not-known', said: 'Repository not found.' }, 'it does not know');
    assert.deepEqual([...new Set(place.helperAsked())], ['state'], 'how it was asked');
  });

  // Issue 56, part 1: template/start.sh writes nothing for github.com when the person has a sign-in of their
  // own there, in any of these forms (its function sign_in). Then the plugin's helper is not used, and a
  // rebuild does not change that: the reason is other-helper, never no-helper.
  test('a sign-in of the person for github.com in another form than for https://github.com: other-helper, as start.sh sees it', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    const ours = place.helper(says('valid'));
    const section = (address, helper = 'store') => [`[credential "${address}"]`, `\thelper = "${helper}"`];
    for (const [name, helpers, more, reason] of [
      ['for github.com, without https://', [], section('github.com'), 'other-helper'],
      ['for a user at github.com', [], section('https://octo-person@github.com'), 'other-helper'],
      ['for a path on github.com', [], section('https://github.com/octo-person/other'), 'other-helper'],
      ['for a path on github.com, without https://', [], section('github.com/octo-person'), 'other-helper'],
      ['an empty helper for all addresses, which takes away the one of GitHub', [], ['[credential]', '\thelper ='], 'other-helper'],
      ['ours for https://github.com, and another for a user at github.com', [ours], section('https://octo-person@github.com'), 'other-helper'],
      ['ours for https://github.com, and another for a path on github.com', [ours], section('https://github.com/octo-person/other'), 'other-helper'],
      ['ours for https://github.com, and an empty one for all addresses', [ours], ['[credential]', '\thelper ='], 'other-helper'],
      // What start.sh does not step back for stays as it was.
      ['only a sign-in for another host', [], [...section('https://gitlab.example.com'), ...section('https://notgithub.com')], 'no-helper'],
      ['only a helper for all addresses, which start.sh takes along behind ours', [], ['[credential]', '\thelper = cache'], 'no-helper'],
      ['ours, and another for another host', [ours], section('https://gitlab.example.com'), 'not-allowed'],
      ['ours, and a helper for all addresses', [ours], ['[credential]', '\thelper = cache'], 'not-allowed'],
    ]) {
      place.settings({ helpers, more });
      assertTold(await place.run(), { read: false, push: false, reason, said: 'Repository not found.' }, name);
    }
  });

  // Issue 56: only the person's own settings say that they have a sign-in of their own, as in start.sh. What the
  // system's settings have for github.com is not theirs.
  test('a helper for github.com that stands only in the settings of the system counts for nothing', async (t) => {
    const place = await makeAccessPlace(t);
    place.gitHubIs(await serverThat(t, NOT_FOUND));
    fs.appendFileSync(place.at('settings of the system'), [
      '[credential "github.com"]', '\thelper = store',
      '[credential "https://octo-person@github.com"]', '\thelper = store',
      '[credential "https://github.com/octo-person/other"]', '\thelper = store',
      '',
    ].join('\n'));
    place.settings();
    assertTold(await place.run(), { read: false, push: false, reason: 'no-helper', said: 'Repository not found.' }, 'no helper of the person');
    place.settings({ helpers: [place.helper(says('valid'))] });
    assertTold(await place.run(), { read: false, push: false, reason: 'not-allowed', said: 'Repository not found.' }, 'ours in the settings of the person');
    assert.deepEqual([...new Set(place.helperAsked())], ['state'], 'ours was asked');
  });

  test('reading works and pushing is refused: told apart, with the words of the push', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    place.gitHubIs(await serverThat(t, { status: 403, body: 'Permission to octo-person/other.git denied to octo-person.\n' }), place.folder);
    place.settings({ helpers: [place.helper(says('valid'))] });
    assertTold(await place.run(), {
      read: true, push: false, reason: 'not-allowed', said: 'Permission to octo-person/other.git denied to octo-person.',
    }, 'HTTP 403 only when it pushes');
  });

  test('reading is refused and pushing works: told apart, with a reason and the words of the reading', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    place.gitHubIs(place.folder, await serverThat(t, NOT_FOUND));
    place.settings({ helpers: [place.helper(says('valid'))] });
    assertTold(await place.run(), { read: false, push: true, reason: 'not-allowed', said: 'Repository not found.' }, 'HTTP 404 only when it reads');
  });

  test('what git said: the lines from GitHub, else the first fatal one, of the reading when that failed', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    place.settings({ helpers: [place.helper(says('valid'))] });
    const refused = print('remote: Refused when it pushes.', 'fatal: the push ended');
    for (const [name, reading, said] of [
      ['lines from GitHub', print('warning: something else', 'remote: Write access not granted.', 'remote: Ask the owner.', 'fatal: the reading ended'), 'Write access not granted. Ask the owner.'],
      ['none from GitHub', print('warning: something else', 'fatal: the first one', 'fatal: the second one'), 'the first one'],
      ['neither', print('warning: something else'), null],
      ['the reading works', null, 'Refused when it pushes.'],
    ]) {
      place.doesInstead('ls-remote', reading && `${reading}\nexit 128`);
      place.doesInstead('push', `${refused}\nexit 128`);
      assertTold(await place.run(), { read: reading === null, push: false, reason: 'not-allowed', said }, name);
    }
  });
});

describe('the access: how git is asked', { concurrency: 3 }, () => {
  test('GitHub wants a sign-in: nobody is asked for a password', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    const ran = place.at('ran');
    const askpass = place.program(place.at('askpass'), `echo "$*" >> '${ran}'; echo made-up-1`);
    const wantsSignIn = await serverThat(t, { status: 401, headers: { 'www-authenticate': 'Basic realm="GitHub"' } });
    place.settings({ helpers: [place.helper(says('no-token'))], more: ['[core]', `\taskPass = "${askpass}"`] });
    for (const [name, reading, read] of [['for reading too', wantsSignIn, false], ['only for pushing', place.folder, true]]) {
      place.gitHubIs(wantsSignIn, reading);
      const { asked, ...answer } = await place.run({ env: { GIT_ASKPASS: askpass, SSH_ASKPASS: askpass, DISPLAY: ':0' } });
      assertTold(answer, { read, push: false, reason: 'no-token' }, name);
      const prompts = asked.filter(([command]) => ['ls-remote', 'push'].includes(command)).map(([, prompt]) => prompt);
      assert.deepEqual([...new Set(prompts)], ['0'], `${name}: GIT_TERMINAL_PROMPT`);
    }
    assert.ok(!fs.existsSync(ran), 'the program that asks for a password did not run');
  });

  test('the language there is another one: git still speaks English', async (t) => {
    const place = await makeAccessPlace(t);
    place.settings();
    // It chooses its language as git does: the first of these that is set, and no other than English for "C".
    const speaks = `
case "\${LC_ALL:-\${LC_MESSAGES:-\${LANG:-C}}}" in
  C|POSIX) language=en ;;
  *) language=\${LANGUAGE:-\${LC_ALL:-\${LC_MESSAGES:-\${LANG}}}} ;;
esac
case "$language" in
  en*|C*) ${print("fatal: unable to access 'https://github.com/octo-person/other/': Could not resolve host: github.com")} ;;
  *) ${print('Schwerwiegend: Der Server wurde nicht gefunden')} ;;
esac
exit 128`;
    for (const command of ['ls-remote', 'push']) place.doesInstead(command, speaks);
    const { reason, said } = await place.run({ env: { LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8', LC_MESSAGES: 'de_DE.UTF-8', LANGUAGE: 'de' } });
    assert.equal(reason, 'not-reached');
    assert.match(said ?? '', /Could not resolve host/);
  });

  test('what hangs is ended, also when it does not want to, and the answer still comes', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    // It writes both process ids down, so that the check for programs left running sees them.
    const pids = place.at('pids');
    const stubborn = `trap '' TERM HUP INT; sleep 600 & echo "$$" >> '${pids}'; echo "$!" >> '${pids}'; while :; do sleep 1; done`;
    const silent = await serverThat(t, { hangs: true });
    const refuses = await serverThat(t, NOT_FOUND);
    for (const [name, { reading = place.folder, pushing = reading, git = [], helper = says('valid') }, read] of [
      ['GitHub never answers', { reading: silent }, false],
      ['git, for both', { git: ['ls-remote', 'push'] }, false],
      ['git, when it pushes', { git: ['push'] }, true],
      ['the helper', { reading: refuses, helper: place.HANG }, false],
      ['the helper, which does not want to end', { reading: refuses, helper: stubborn }, false],
    ]) {
      place.gitHubIs(pushing, reading);
      for (const command of ['ls-remote', 'push']) place.doesInstead(command, git.includes(command) ? stubborn : null);
      place.settings({ helpers: [place.helper(helper)] });
      assertTold(await place.run({ seconds: 20 }), { read, push: false, reason: 'not-reached' }, name);
    }
    assert.ok(place.hanging().length > 0, 'something hung');
  });

  test('a git that returns 124 or 137 by itself is no timeout: what it started on purpose is left running', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    place.settings();
    const kept = (code) => place.at(`kept by ${code}`);
    const keptPids = (code) => (fs.existsSync(kept(code)) ? fs.readFileSync(kept(code), 'utf8').split('\n').filter(Boolean).map(Number) : []);
    // Ended here at the end of the test, whatever happened.
    t.after(() => [124, 137].flatMap(keptPids).filter(isAlive).forEach((pid) => process.kill(pid, 'SIGKILL')));
    for (const code of [124, 137]) {
      // Both leave a helper behind, with none of its streams, and end at once with that code.
      for (const command of ['ls-remote', 'push']) {
        place.doesInstead(command, `sleep 30 </dev/null >/dev/null 2>&1 & echo "$!" >> '${kept(code)}'\nexit ${code}`);
      }

      assertTold(await place.run(), { read: false, push: false, reason: 'not-reached' }, `exit code ${code}`);
      const pids = keptPids(code);
      assert.equal(pids.length, 2, `exit code ${code}: both were tried`);
      assert.deepEqual(pids.filter((pid) => !isAlive(pid)), [], `exit code ${code}: what they started still runs`);
      pids.forEach((pid) => process.kill(pid, 'SIGKILL'));
    }
  });

  test('without git, jq or timeout there is no answer but an error that names what is missing', async (t) => {
    const place = await makeAccessPlace(t);
    await place.repository();
    place.settings();
    const tools = ['git', 'jq', 'timeout'];
    for (const missing of tools) {
      const without = place.pathWithout(missing);
      const PATH = missing === 'git' ? without : `${place.at('tools')}:${without}`;
      const { code, stdout, stderr } = await place.raw({ env: { PATH } });
      assert.notEqual(code, 0, missing);
      assert.ok(!stdout.includes('"access"'), stdout);
      assert.match(stderr, new RegExp(`\\b${missing}\\b`));
      for (const there of tools.filter((tool) => tool !== missing)) assert.doesNotMatch(stderr, new RegExp(`\\b${there}\\b`));
    }
    assertTold(await place.run(), { read: true, push: true }, 'and with all three it gives one');
  });
});
