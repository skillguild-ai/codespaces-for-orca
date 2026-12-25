// Issue 5, task 5.5: git signs in to the person's other repositories with the token that they stored,
// and nothing that worked without it gets worse. Seam: template/image/git-sign-in.sh as a process of
// its own, called as git calls a credential helper, and once the real git with the settings that
// start.sh wrote. GitHub is a stand-in for curl (helpers/git-sign-in-place.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { answerIn, attributes, HERE, makeSignInPlace, MINE, OTHER, OWN, putCurl, runWith, secretsText, TERMINAL } from './helpers/git-sign-in-place.js';
import { makeCodespace } from './helpers/template-place.js';

const test = (name, work) => it(name, { timeout: 180_000 }, work);
const NOTHING = { answer: null, questions: [] };
const seen = ({ answer, questions }) => ({ answer, questions });

/** The answer has a name and this password, and no more. */
function assertGives(got, password, what) {
  assert.equal(got.answer?.password, password, what);
  assert.deepEqual(Object.keys(got.answer).sort(), ['password', 'username'], what);
  assert.ok(got.answer.username.length > 0, `${what}: a name`);
}

describe('git-sign-in.sh get: which addresses it answers', { concurrency: 4 }, () => {
  test('another repository on github.com over https, however it is written', async (t) => {
    const place = await makeSignInPlace(t);
    for (const [path, more] of [
      [OTHER], [`${OTHER}.git`], ['Octo-Org/OTHER.git'], [`${OTHER}.git/info/lfs`], [`${OTHER}/info/refs`],
      [`${OTHER}/`], [`${OTHER}.git/info/lfs/objects/%7Bx%7D`], // the parts after the name are free
      [OTHER, { host: 'GitHub.COM' }], [OTHER, { protocol: 'HTTPS' }],
      [OTHER, { 'capability[]': 'authtype', 'wwwauth[]': 'Basic realm="GitHub"' }], // git sends more than we need
    ]) {
      const got = await place.get(path, {}, more);
      const what = JSON.stringify([path, more]);
      assertGives(got, MINE, what);
      assert.equal(got.questions[0], `push ${OTHER}`, what);
    }
    assertGives(await place.get('a.b_c-1/d.e_f-2.git'), MINE, 'all signs that a name can have');
  });

  test('everything else gets no answer, and GitHub is not asked', async (t) => {
    const place = await makeSignInPlace(t);
    assertGives(await place.get(OTHER), MINE, 'one that gets an answer');
    for (const [path, more] of [
      [OTHER, { protocol: 'http' }], [OTHER, { protocol: 'ssh' }],
      [OTHER, { host: 'gitlab.com' }], [OTHER, { host: 'gist.github.com' }], [OTHER, { host: 'github.com.example.com' }], [OTHER, { host: 'githubXcom' }], [OTHER, { host: 'github.com:8443' }],
      [undefined], [''], ['octo-org'], ['octo-org/'], ['octo-org/.git'], ['octo org/other'], ['octo-org/oth%65r'], ['octo-org/other?x'], ['octo-org/öther'], ['octo-org/other"'],
      // A part of only dots leads curl to another address than the one that was compared.
      ['octo-org/.'], ['octo-org/..'], ['octo-org/...'], ['../other'], ['./other'], ['octo-org/..git'], ['octo-org/...git'], [`${HERE}/../../${OTHER}`], [`${HERE}/./x`], [`${OTHER}.git/info/..`],
    ]) assert.deepEqual(seen(await place.get(path, {}, more)), NOTHING, JSON.stringify([path, more]));
  });

  test('the own repository gets the own token without a question, however it is written, and no other name counts as it', async (t) => {
    const place = await makeSignInPlace(t);
    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: 'Octo-Person/He.llo', OTHER_REPOS_TOKEN: MINE });
    for (const path of ['Octo-Person/He.llo', 'octo-person/HE.LLO.git', 'Octo-Person/He.llo.git/info/lfs']) {
      const got = await place.get(path);
      assertGives(got, OWN, path);
      assert.deepEqual(got.questions, [], path);
    }
    for (const path of ['Octo-Person/HeXllo', 'Octo-Person/He.llo2', 'Octo-Person/He', 'other/He.llo', 'He.llo/Octo-Person']) assertGives(await place.get(path), MINE, path);
  });

  test('store and erase do nothing, say nothing and ask nothing', async (t) => {
    const place = await makeSignInPlace(t);
    const before = fs.readFileSync(place.file, 'utf8');
    for (const word of ['store', 'erase']) {
      const { code, out, err, questions } = await place.helper(word, attributes({ protocol: 'https', host: 'github.com', path: OTHER, username: 'somebody', password: MINE }));
      assert.deepEqual([code, out, err, questions], [0, '', '', []], word);
    }
    assert.equal(fs.readFileSync(place.file, 'utf8'), before);
    assert.deepEqual([place.filesWith(['']), place.filesWith([MINE])], [[], []], 'no file is made');
  });
});

describe('git-sign-in.sh get: which token', { concurrency: 4 }, () => {
  const [PUSH, READ] = [`push ${OTHER}`, `read ${OTHER}`];
  for (const [what, table, password, asked] of [
    ['the own token may push', { [`${PUSH} ${OWN}`]: 200, [`${PUSH} ${MINE}`]: 200 }, OWN, [[PUSH, OWN]]],
    ["the person's token may push", { [`${PUSH} ${MINE}`]: 200, [`${READ} ${OWN}`]: 200 }, MINE, [[PUSH, OWN], [PUSH, MINE]]],
    ['nobody may push and the own token may read', { [READ]: 200 }, OWN, [[PUSH, OWN], [PUSH, MINE], [READ, OWN]]],
    ['no yes at all', {}, MINE, [[PUSH, OWN], [PUSH, MINE], [READ, OWN]]],
    ['only 200 is a yes', { [`${PUSH} ${OWN}`]: 301, [`${PUSH} ${MINE}`]: 204, [`${READ} ${OWN}`]: 500 }, MINE, [[PUSH, OWN], [PUSH, MINE], [READ, OWN]]],
    ['GitHub is not reached', { [PUSH]: 'down', [READ]: 'down' }, MINE, [[PUSH, OWN], [PUSH, MINE], [READ, OWN]]],
  ]) {
    test(`another repository, ${what}: ${password === OWN ? 'the own' : "the person's"} token, after ${asked.length} questions that have an end`, async (t) => {
      const place = await makeSignInPlace(t);
      place.gitHub(table);

      const got = await place.get(OTHER);

      assertGives(got, password, what);
      assert.deepEqual(got.asked.map((each) => [each.what, each.token]), asked);
      for (const each of got.asked) assert.ok(each.ends, `--max-time in ${each.words.join(' ')}`);
    });
  }

  test('without a token of the person, where the built-in helper cannot answer: the own token for what it may push or read, else nothing', async (t) => {
    const place = await makeSignInPlace(t);
    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE });
    const { GITHUB_TOKEN, GITHUB_SERVER_URL } = TERMINAL;
    for (const [what, table, password, asked] of [
      ['it may push', { [PUSH]: 200 }, OWN, [PUSH]],
      ['it may read', { [READ]: 200 }, OWN, [PUSH, READ]],
      ['neither', {}, null, [PUSH, READ]],
      ['GitHub is not reached', { [PUSH]: 'down', [READ]: 'down' }, null, [PUSH, READ]],
    ]) {
      place.gitHub(table);
      for (const env of [{}, { GITHUB_TOKEN }, { GITHUB_SERVER_URL }]) {
        const got = await place.get(OTHER, env);
        const where = `${what}, with ${JSON.stringify(Object.keys(env))}`;
        if (password) assertGives(got, password, where); else assert.equal(got.answer, null, where);
        assert.deepEqual(got.asked.map((each) => [each.what, each.token]), asked.map((each) => [each, OWN]), where);
      }
    }

    const own = await place.get(HERE);
    assertGives(own, OWN, 'the own repository');
    assert.deepEqual(own.questions, [], 'and no question for it');
    for (const path of [HERE, OTHER]) assert.deepEqual(seen(await place.get(path, TERMINAL)), NOTHING, `${path} in a terminal, where the built-in helper answers`);
  });

  test("curl does not read the person's own settings, and speaks only https", async (t) => {
    const place = await makeSignInPlace(t);
    const asked = [...(await place.get(OTHER)).asked, ...(await place.state()).questions];
    assert.deepEqual(asked.map((each) => each.what), [PUSH, PUSH, READ, 'user']);
    for (const { what, words } of asked) assert.deepEqual([words[0], words[words.indexOf('--proto') + 1]], ['-q', '=https'], what);
  });

  test('without an own token: nothing for the own repository, and another one gets the token of the person', async (t) => {
    const place = await makeSignInPlace(t);
    place.secrets({ GITHUB_REPOSITORY: HERE, OTHER_REPOS_TOKEN: MINE });
    assert.deepEqual(seen(await place.get(HERE)), NOTHING);
    const got = await place.get(OTHER);
    assertGives(got, MINE, 'another one');
    assert.ok(got.tokens.every((token) => token === MINE), 'no question without a token');

    place.secrets({ GITHUB_REPOSITORY: HERE });
    assert.deepEqual(seen(await place.get(OTHER)), NOTHING, 'no token at all');
  });

  test('the own token is left to the built-in helper when that one can answer, and only then', async (t) => {
    const place = await makeSignInPlace(t);
    place.gitHub({ [`${PUSH} ${OWN}`]: 200 });
    const { GITHUB_TOKEN, GITHUB_SERVER_URL } = TERMINAL;
    for (const path of [HERE, OTHER]) {
      assert.equal((await place.get(path, TERMINAL)).answer, null, `${path} in a terminal`);
      for (const env of [{}, { GITHUB_TOKEN }, { GITHUB_SERVER_URL }]) assertGives(await place.get(path, env), OWN, `${path} with ${Object.keys(env)}`);
    }

    place.gitHub({ [`${PUSH} ${MINE}`]: 200 });
    assertGives(await place.get(OTHER, TERMINAL), MINE, "in a terminal, where the person's token is the right one");
  });

  test("the environment's own token and own repository come before those of the file", async (t) => {
    const place = await makeSignInPlace(t);
    assertGives(await place.get(HERE, { GITHUB_TOKEN: 'made-up-newer' }), 'made-up-newer', 'the token');
    const got = await place.get(OTHER, { GITHUB_REPOSITORY: OTHER });
    assertGives(got, OWN, 'the repository');
    assert.deepEqual(got.questions, []);
    assertGives(await place.get(HERE, { GITHUB_REPOSITORY: OTHER }), MINE, 'that of the file is another one now');
  });
});

describe("git-sign-in.sh get: where the person's token comes from", { concurrency: 4 }, () => {
  const [OLD, SECOND] = ['made-up-old', 'made-up-second'];
  /** The own token and repository are in the environment here. Without a token of the person, the own one is the answer: it may read. */
  const env = { GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE };
  const cases = {
    'OTHER_REPOS_TOKEN of the file': [{ OTHER_REPOS_TOKEN: MINE }, {}, MINE],
    'it comes before GH_TOKEN': [{ GH_TOKEN: SECOND, OTHER_REPOS_TOKEN: MINE }, {}, MINE],
    'GH_TOKEN when it is not there': [{ GH_TOKEN: SECOND }, {}, SECOND],
    'GH_TOKEN when it is empty': [{ OTHER_REPOS_TOKEN: '', GH_TOKEN: SECOND }, {}, SECOND],
    'GH_TOKEN when it is only white space': [{ OTHER_REPOS_TOKEN: ' \r\n', GH_TOKEN: SECOND }, {}, SECOND],
    'the last one when it is there twice': [[['OTHER_REPOS_TOKEN', OLD], ['GH_TOKEN', SECOND], ['OTHER_REPOS_TOKEN', MINE]], {}, MINE],
    'the last one also when that is empty': [[['OTHER_REPOS_TOKEN', OLD], ['OTHER_REPOS_TOKEN', '']], {}, OWN],
    'a last line without an end': [secretsText({ OTHER_REPOS_TOKEN: MINE }).trimEnd(), {}, MINE],
    'a line without "=" is none: the good one before it counts': [`${secretsText({ OTHER_REPOS_TOKEN: MINE })}OTHER_REPOS_TOKEN\n`, {}, MINE],
    'a line without "=" alone': ['OTHER_REPOS_TOKEN\nGH_TOKEN\n', {}, OWN],
    'base64 that ends with an error': [secretsText({ OTHER_REPOS_TOKEN: OLD }).replace('\n', '!!\n'), {}, OWN],
    'names that only look like it do not count': [{ MY_OTHER_REPOS_TOKEN: OLD, OTHER_REPOS_TOKEN_2: OLD, MY_GH_TOKEN: OLD }, {}, OWN],
    'a changed one counts against an old environment': [{ OTHER_REPOS_TOKEN: MINE }, { OTHER_REPOS_TOKEN: OLD, GH_TOKEN: OLD }, MINE],
    'a deleted one does not come back from an old environment': [{ UNRELATED: 'x' }, { OTHER_REPOS_TOKEN: OLD, GH_TOKEN: OLD }, OWN],
    'an empty file decides too': ['', { OTHER_REPOS_TOKEN: OLD }, OWN],
    'no file: the environment': [null, { OTHER_REPOS_TOKEN: MINE, GH_TOKEN: SECOND }, MINE],
    'no file: GH_TOKEN of the environment': [null, { GH_TOKEN: SECOND }, SECOND],
    'no file and nothing in the environment': [null, {}, OWN],
  };

  test('the file decides alone, and the environment only when there is no file', async (t) => {
    const place = await makeSignInPlace(t);
    place.saysTheFirstPart();
    const push = `push ${OTHER}`;
    place.gitHub({ [`${push} ${MINE}`]: 200, [`${push} ${OLD}`]: 200, [`${push} ${SECOND}`]: 200, [`read ${OTHER} ${OWN}`]: 200 });
    for (const [what, [values, more, expected]] of Object.entries(cases)) {
      place.secrets(values);
      assertGives(await place.get(OTHER, { ...env, ...more }), expected, what);
    }
  });

  test('a file that cannot be read is like none', async (t) => {
    if (process.getuid() === 0) return t.skip('root reads everything');
    const place = await makeSignInPlace(t);
    fs.chmodSync(place.file, 0o000);
    assertGives(await place.get(OTHER, { ...env, OTHER_REPOS_TOKEN: SECOND }), SECOND, 'the environment');
  });

  test('white space around and in a token is taken out', async (t) => {
    const place = await makeSignInPlace(t);
    const torn = (token) => ` ${token.slice(0, 9)}\r\n\t${token.slice(9)} \n`;
    place.secrets({ GITHUB_TOKEN: torn(OWN), GITHUB_REPOSITORY: HERE, OTHER_REPOS_TOKEN: torn(MINE) });
    const got = await place.get(OTHER);
    assertGives(got, MINE, 'the token of the person');
    assert.deepEqual(got.tokens, [OWN, MINE, OWN], 'and so GitHub gets them');
    assertGives(await place.get(HERE), OWN, 'the own one');

    place.secrets(null);
    assertGives(await place.get(OTHER, { ...env, OTHER_REPOS_TOKEN: torn(MINE) }), MINE, 'of the environment');
  });

  test('the file is data: nothing in it runs, and lines that are none do not matter', async (t) => {
    const place = await makeSignInPlace(t);
    const ran = place.at('ran');
    const commands = [`$(touch ${ran})`, `\`touch ${ran}\``, `"; touch ${ran}; "`, `a[$(touch ${ran})]`];
    place.secrets([
      ...commands.map((command) => `OTHER_REPOS_TOKEN=${command}\n${command}\n${command}=eA==\nGH_TOKEN=x; touch ${ran}\n`),
      `touch ${ran}\n`, '\n', 'no value\n', '=eA==\n', 'BROKEN=%%%\n', `PATH=${Buffer.from('/nowhere').toString('base64')}\n`,
      secretsText({ GITHUB_TOKEN: OWN, OTHER_REPOS_TOKEN: MINE }),
    ].join(''));
    assertGives(await place.get(OTHER), MINE, 'the good lines count');

    const written = `made-up-$(touch\${IFS}${ran})\`touch\${IFS}${ran}\``;
    place.secrets({ OTHER_REPOS_TOKEN: written });
    assertGives(await place.get(OTHER), written, 'a value is given as it is');
    assert.ok(!fs.existsSync(ran), 'nothing ran');
  });
});

describe('git-sign-in.sh: the token and its state', { concurrency: 4 }, () => {
  test('a token is in no word of a program, in no file and nowhere in the output but in the line of the password', async (t) => {
    const place = await makeSignInPlace(t);
    const words = place.listens(['awk', 'base64', 'cat', 'cut', 'env', 'expr', 'grep', 'head', 'jq', 'mktemp', 'openssl', 'perl', 'python3', 'sed', 'sort', 'tail', 'tee', 'tr', 'xargs']);
    const secrets = [OWN, MINE, ...[OWN, MINE].map((token) => Buffer.from(token).toString('base64'))];
    const runs = [];
    for (const env of [{}, TERMINAL, { ...TERMINAL, OTHER_REPOS_TOKEN: MINE }]) runs.push(await place.get(OTHER, env), await place.get(HERE, env), await place.helper('state', '', env));
    runs.push(await place.helper('store', attributes({ protocol: 'https', host: 'github.com', path: OTHER, username: 'x', password: MINE })));

    const asked = runs.flatMap((each) => each.asked);
    assert.ok(asked.some((each) => each.token === MINE) && asked.some((each) => each.token === OWN), 'GitHub got both');
    secrets.push(...asked.flatMap((each) => each.words64));
    const texts = { 'the words of curl': asked.map((each) => each.words.join(' ')).join('\n'), 'the words of other programs': words() };
    runs.forEach(({ out, err }, i) => {
      texts[`stderr of run ${i + 1}`] = err;
      texts[`stdout of run ${i + 1}`] = out.replace(/^password=.*$/gm, '');
    });
    for (const [where, text] of Object.entries(texts)) for (const secret of secrets) assert.ok(!text.includes(secret), `a token in ${where}`);
    assert.deepEqual(asked.flatMap((each) => each.open), [], 'files while it asks');
    assert.deepEqual(place.filesWith(secrets), [], 'files at the end');
  });

  test('state says in one word how the token of the person is', async (t) => {
    const place = await makeSignInPlace(t);
    for (const [answer, word] of [[200, 'valid'], [401, 'not-valid'], [403, 'not-known'], [404, 'not-known'], [500, 'not-known'], [301, 'not-known'], ['down', 'not-known']]) {
      place.gitHub({ [`user ${MINE}`]: answer, user: answer === 200 ? 401 : 200 });
      const state = await place.state(TERMINAL);
      assert.equal(state.word, word, String(answer));
      assert.deepEqual(state.questions.map((each) => [each.what, each.token, each.ends]), [['user', MINE, true]], 'one question with an end');
    }

    place.secrets({ GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE });
    const none = await place.state({ ...TERMINAL, OTHER_REPOS_TOKEN: MINE });
    assert.deepEqual([none.word, none.questions], ['no-token', []], 'deleted, and still in the environment');
  });

  test('state: a token with a sign that no token has is not valid, and GitHub is not asked', async (t) => {
    const place = await makeSignInPlace(t);
    place.gitHub({ user: 200 });
    for (const token of ['made"up', 'made\\up', 'made-up', 'mäde_up', 'made_up"\nurl = "https://example.com']) {
      place.secrets({ OTHER_REPOS_TOKEN: token });
      const { word, questions } = await place.state();
      assert.deepEqual([word, questions], ['not-valid', []], JSON.stringify(token));
    }
    place.secrets({ OTHER_REPOS_TOKEN: 'Made_up\r\n_1\n' });
    const { word, questions } = await place.state();
    assert.deepEqual([word, questions.map((each) => each.token)], ['valid', ['Made_up_1']], 'a line end is taken out as before');
  });
});

describe("git-sign-in.sh theirs: a helper that the person set for all addresses", { concurrency: 4 }, () => {
  const ANSWER = 'username=octo\npassword=made-up=theirs\npassword_expiry_utc=4102444800\n';
  /** A program that writes down its words and its input, and answers. `ran()` gives them, once. */
  async function withTheirs(t) {
    const place = await makeSignInPlace(t);
    const said = place.at('said', 'theirs');
    const text = `#!/bin/sh\nfor word; do echo "$word"; done > '${said}.words'\ncat > '${said}.input'\n[ "$FOR_STORE" ] || printf '${ANSWER}'\n`;
    for (const file of ['program', 'bin/git-credential-mine']) fs.writeFileSync(place.at(file), text, { mode: 0o755 });
    const ran = () => {
      if (!fs.existsSync(`${said}.words`)) return null;
      const [words, input] = ['words', 'input'].map((each) => fs.readFileSync(`${said}.${each}`, 'utf8').split('\n').filter(Boolean));
      for (const each of ['words', 'input']) fs.rmSync(`${said}.${each}`);
      return { words, input };
    };
    return { ...place, ran, program: place.at('program') };
  }
  const from = { protocol: 'https', host: 'github.com', path: `${OTHER}.git`, 'wwwauth[]': 'Basic realm="GitHub"' };
  /** All lines but the one of the path. */
  const without = (values) => Object.entries(values).filter(([name]) => name !== 'path').map(([name, value]) => `${name}=${value}`);

  test('it is run as git runs it, gets what git said without the path, and its answer goes back', async (t) => {
    const place = await withTheirs(t);
    for (const [entry, ...words] of [
      ['mine'], ['mine --timeout=5 "two words"', '--timeout=5', 'two words'],
      [place.program], [`${place.program} --file 'two words'`, '--file', 'two words'],
      [`!'${place.program}'`], [`!f() { '${place.program}' "it's" "$@"; }; f --all`, "it's", '--all'],
    ]) {
      const got = await place.helper(['theirs', entry, 'get'], attributes(from));
      assert.deepEqual(place.ran(), { words: [...words, 'get'], input: without(from) }, entry);
      assert.deepEqual([got.code, got.out, got.questions], [0, ANSWER, []], entry);
    }
  });

  test('store and erase reach it, but never with our name', async (t) => {
    const place = await withTheirs(t);
    for (const word of ['store', 'erase']) {
      for (const [username, runs] of [['octo', true], [undefined, true], ['x-access-token', false]]) {
        const input = { ...from, ...(username && { username }), password: MINE };
        const { code, out } = await place.helper(['theirs', 'mine', word], attributes(input), { FOR_STORE: '1' });
        assert.deepEqual([place.ran(), code, out], [runs ? { words: [word], input: without(input) } : null, 0, ''], `${word} with the name ${username}`);
      }
    }
    assert.deepEqual(place.filesWith([MINE]), [], 'and ours makes no file');
  });
});

describe('the real git with the settings of start.sh', { concurrency: 2 }, () => {
  /** A Codespace after its start, with a stand-in for GitHub's own helper in the settings of the system. */
  async function withGit(t, secrets, before = () => {}) {
    const place = await makeCodespace(t);
    const { gitHub, asked } = putCurl(place.at('bin'), place.at('said-by-curl'));
    const builtIn = place.program(place.at('bin/built-in'), `
[ "$1" = get ] && [ -n "$GITHUB_TOKEN" ] || exit 0
echo username=the-built-in
echo "password=$GITHUB_TOKEN"`);
    place.write(place.at('etc/gitconfig'), `[credential]\n\thelper = ${builtIn}\n`);
    place.write(place.at('env-secrets'), secretsText(secrets));
    // Apple's git asks the key chain of this Mac first, a program beside git. It finds none in this folder.
    const programs = place.at('programs of git');
    fs.mkdirSync(programs);
    fs.symlinkSync(`${(await runWith('git', ['--exec-path'], { env: place.env })).out.trim()}/git-credential-store`, `${programs}/git-credential-store`);
    const git = (args, input, env) => runWith('git', args, {
      cwd: place.repo,
      env: { ...place.env, GIT_EXEC_PATH: programs, GIT_TERMINAL_PROMPT: '0', ORCA_TEMPLATE_SECRETS: place.at('env-secrets'), ...env },
      input,
    });
    await before(place);
    await place.startAndSettle();
    const fill = (wanted, env) => git(['credential', 'fill'], attributes({ protocol: 'https', host: 'github.com', ...wanted }), env);
    return { place, git, fill, gitHub, asked };
  }

  test("another repository gets the person's token; the own one and another host get what the built-in helper says", async (t) => {
    const { fill, gitHub } = await withGit(t, { GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE, OTHER_REPOS_TOKEN: MINE });
    gitHub({ [`push ${OTHER} ${MINE}`]: 200 });

    const other = await fill({ path: `${OTHER}.git` }, TERMINAL);
    assert.equal(answerIn(other.out)?.password, MINE, `git has the person's token for another repository, not ${JSON.stringify(answerIn(other.out))}`);

    for (const wanted of [{ path: `${HERE}.git` }, { host: 'git.example.com', path: `${OTHER}.git` }]) {
      const { username, password } = answerIn((await fill(wanted, TERMINAL)).out) ?? {};
      assert.deepEqual([username, password], ['the-built-in', OWN], JSON.stringify(wanted));
    }

    // As a program that Orca's server starts: the built-in helper has nothing to say.
    assert.equal(answerIn((await fill({ path: `${HERE}.git` })).out)?.password, OWN, 'without the environment of a terminal');
  });

  test('no token anywhere: git ends by itself with an error', async (t) => {
    const { fill } = await withGit(t, { OTHER_REPOS_TOKEN: MINE });
    assert.equal(answerIn((await fill({ path: `${OTHER}.git` })).out)?.password, MINE, 'with a token it has an answer');

    const { code, out } = await fill({ path: `${OTHER}.git` }, { ORCA_TEMPLATE_SECRETS: '/not/there' });
    assert.ok(code > 0, `it ended with ${code}`); // null: it had to be killed
    assert.doesNotMatch(out, /password/);
  });

  for (const when of ['before the first start', 'after it, and before the next one']) {
    test(`a person who set "store" for all addresses ${when} keeps their entry for github.com, and our token does not come into their file`, async (t) => {
      const theirs = `https://octo:made-up-theirs@github.com\n`;
      const setStore = (place) => {
        place.write(`${place.home}/.git-credentials`, theirs, { mode: 0o600 });
        fs.appendFileSync(`${place.home}/.gitconfig`, '[credential]\n\thelper = store\n');
      };
      const first = when === 'before the first start';
      const { place, git, fill } = await withGit(t, { GITHUB_TOKEN: OWN, GITHUB_REPOSITORY: HERE }, first ? setStore : undefined);
      if (!first) {
        setStore(place);
        await place.startAndSettle();
      }

      const other = answerIn((await fill({ path: `${OTHER}.git` })).out);
      assert.deepEqual([other?.username, other?.password], ['octo', 'made-up-theirs'], "where ours and GitHub's have nothing");

      const own = await fill({ path: `${HERE}.git` });
      assert.equal(answerIn(own.out)?.password, OWN, 'the own repository gets ours');
      const approved = await git(['credential', 'approve'], own.out);
      assert.equal(approved.code, 0, approved.err);
      assert.equal(fs.readFileSync(`${place.home}/.git-credentials`, 'utf8'), theirs);
    });
  }
});
