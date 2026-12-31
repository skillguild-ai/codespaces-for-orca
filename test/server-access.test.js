// Issue 5, task 5.5, parts 3 and 4: the tool codespace_access, and a GitHub token that is pasted into any tool
// (specs codespaces, "Access to other repositories, explained", "Tokens stay out of sight", "Access is checked").
// Seam: the real program bin/server.js over its standard input and output, with stand-ins for `gh`, `orca` and
// `ssh`. What the check itself finds and says is in core-access.test.js and access-script.test.js; a token in a
// call that is wrong in form is in server-protocol.test.js. What matters most: a person who follows the answer
// gives the least rights, and a token never comes back out of a tool.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { everyFile } from './helpers/check-place.js';
import { COPY_PATH, makeServerPlace, planIn, refuses, REPOSITORY, tells, test, WORDS } from './helpers/server-place.js';
import { assertNothingOf, madeUpToken, SECOND, TOKEN_KINDS } from './helpers/world.js';

const OTHER = 'octo-person/other';
const LONG = `octo-person/${'long-name-'.repeat(10)}`;
const NEW_TOKEN = 'https://github.com/settings/personal-access-tokens/new';
const CLASSIC_TOKEN = 'https://github.com/settings/tokens/new';
const TOKENS_THERE = 'https://github.com/settings/personal-access-tokens';
const CLASSIC_THERE = 'https://github.com/settings/tokens';
const SECRETS_THERE = 'https://github.com/settings/codespaces';
const NOT_CHECKED = /\bnot (?:\w+ )?checked\b|\b(?:could|can) ?not (?:be )?check(?:ed)?\b/i;
const PULLS_NOT_TRIED = /\bpull requests?\b[^.\n]*\bnot (?:\w+ )?(?:tried|checked|tested)\b|\bnot (?:\w+ )?(?:tried|checked|tested)\b[^.\n]*\bpull requests?\b/i;
const NOT_KNOWN = /\bnot known\b|\bunknown\b/i;
const REPLACES_THE_LIST = /\breplac\w*\b[^.\n]*\blist\b|\blist\b[^.\n]*\breplac/i;
const SAME_OWNER = /\bsame (?:\w+ )?owner\b|\bowners?\b[^.\n]*\bsame\b/i;

/** What the script of the check says there (core/access.sh). */
const WORKS = { access: 1, read: true, push: true, reason: null, said: null };
const ONLY_READS = { ...WORKS, push: false, reason: 'not-allowed', said: 'Write access not granted.' };
const NO_TOKEN = { ...WORKS, read: false, push: false, reason: 'no-token' };

/** Ours is on and connected, and the check there says `says`. GitHub has some repositories more. */
async function makeAccessTools(t, { says = NO_TOKEN, ...options } = {}) {
  const place = await makeServerPlace(t, options);
  const { world, ours } = place;
  world.change(({ repositories }) => {
    const more = { [OTHER]: {}, [LONG]: {}, 'octo-org/tools': { ownerType: 'Organization' }, 'octo-org/open': { ownerType: 'Organization', private: false }, 'friend-person/shared': {}, 'friend-person/open': { private: false } };
    const like = repositories[OTHER];
    Object.entries(more).forEach(([name, change], i) => { repositories[name] = { ...like, id: 3001 + i, ...change }; });
  });
  world.lookSays(says);
  const ask = (args = {}, who = 'ranger') => place.call(who, 'codespace_access', { repository: OTHER, ...args });
  return {
    ...place, ask,
    /** The same about ours. */
    askOurs: (args, who) => ask({ codespace: ours.name, ...args }, who),
    /** `total`: so many GitHub counts, when it does not name them all. */
    hasSecretFor: (names, total = null) => world.change((state) => { Object.assign(state, { otherReposSecret: names, otherReposTotal: total }); }),
  };
}

// ---- What an answer holds

const linksIn = (text) => (text.match(/https:\/\/[^\s<>"'`()[\]]+/g) ?? []).map((link) => link.replace(/[.,;:]+$/, ''));
/** Whether the text has this link, whole: one of its links is that one exactly. */
const hasLink = (text, link) => linksIn(text).some((each) => each === link);
/** The links to a page for a new token, in their order: [the page, what it fills in]. */
const tokenPages = (text) => [...new Set(linksIn(text).filter((link) => /\/new\b/.test(link)))].map((link) => {
  const [page, query] = link.split('?');
  const filled = [...new URLSearchParams(query)];
  assert.equal(new Set(filled.map(([name]) => name)).size, filled.length, `each field once: ${link}`);
  return [page, Object.fromEntries(filled)];
});
/** The same when there is only one. */
function tokenPage(text) {
  const [page, ...more] = tokenPages(text);
  assert.ok(page && more.length === 0, `one link to a page for a new token:\n${text}`);
  return page;
}
/** The repositories that the command names, as they stand there. The command is always in the one form that asks for the value. */
function reposOfCommand(text) {
  const found = [...text.matchAll(/gh secret set OTHER_REPOS_TOKEN --user --repos ((?:<[^<>\n]+>|[\w.,/-])+)/g)].map(([, repos]) => repos.replace(/[.,]+$/, ''));
  assert.equal(new Set(found).size, 1, `one command to store the token:\n${text}`);
  assert.equal(text.split('gh secret set OTHER_REPOS_TOKEN').length - 1, found.length, `the command in no other form:\n${text}`);
  for (const line of text.split('\n').filter((each) => each.includes('gh secret set'))) assert.doesNotMatch(line, /--body|\|\s*gh\b/, 'the value is typed at the prompt');
  return found[0];
}
/** The entries for a devcontainer file: each piece of JSON in the text that has `customizations`. */
function entriesIn(text) {
  const found = [];
  for (let from = text.indexOf('{'); from >= 0; from = text.indexOf('{', from + 1)) {
    for (let to = text.indexOf('}', from); to >= 0; to = text.indexOf('}', to + 1)) {
      try {
        const value = JSON.parse(text.slice(from, to + 1));
        if (value.customizations) found.push(value);
        from = to;
        break;
      } catch {
        // not yet its end, or no JSON
      }
    }
  }
  return found;
}
const entryFor = (repository, permissions) => ({ customizations: { codespaces: { repositories: { [repository]: { permissions } } } } });
const hasSteps = (text) => assert.ok(tokenPages(text).length > 0 && reposOfCommand(text).length > 0, `a page for a token and the command:\n${text}`);
function hasNoSteps(text) {
  assert.doesNotMatch(text, /github\.com\/settings\/|gh secret set/, 'no steps');
  assert.deepEqual(entriesIn(text), [], 'no entry');
}
const plain = (text) => text.replace(/\s+/g, ' ').toLowerCase();
/** The text of the check stands in the answer; gives where it ends there. */
async function hasCheck(place, text, repository = OTHER) {
  const check = await place.core().checkAccess(place.ours.name, repository, { connection: [path.join(place.world.root, 'ssh')] });
  const at = plain(text).indexOf(plain(check.text));
  assert.ok(at >= 0, `the text of the check, "${check.text}", in:\n${text}`);
  return at + plain(check.text).length;
}

describe('codespace_access: the check', { concurrency: 4 }, () => {
  test('one that is on and connected: what the check says, for the repository that was asked for; no steps when what was asked for works', async (t) => {
    const place = await makeAccessTools(t);
    for (const [what, says, args] of [['both work', WORKS, {}], ['only reading was asked for', ONLY_READS, { push: false }]]) {
      place.world.lookSays(says);
      const before = place.world.looks().length;
      const text = tells(await place.askOurs(args));
      assert.equal(place.world.looks().length, before + 1, `${what}: one connection; answer:\n${text}`);
      assert.match(place.world.lookInput(), /ACCESS_REPOSITORY=\S*octo-person\/other/, 'the check of access is what ran there');
      await hasCheck(place, text);
      hasNoSteps(text);
    }
  });

  test('pull requests were asked for, and reading and pushing work: no steps, and told that pull requests were not tried', async (t) => {
    const place = await makeAccessTools(t, { says: WORKS });
    const asked = tells(await place.askOurs({ pullRequests: true }), PULLS_NOT_TRIED);
    hasNoSteps(asked);
    await hasCheck(place, asked);
    assert.doesNotMatch(tells(await place.askOurs()), PULLS_NOT_TRIED, 'nobody asked for them');
  });

  test('something that was asked for does not work: the check first, then the steps', async (t) => {
    const place = await makeAccessTools(t);
    for (const [says, args] of [[NO_TOKEN, {}], [NO_TOKEN, { push: false }], [ONLY_READS, {}], [ONLY_READS, { push: true }]]) {
      place.world.lookSays(says);
      const text = tells(await place.askOurs(args));
      hasSteps(text);
      const end = await hasCheck(place, text);
      assert.ok(end <= plain(text).indexOf('https://github.com/settings/'), `the steps come after the check:\n${text}`);
    }
  });

  test('the own repository, in large or small letters: it reaches it by itself, no steps, and a check when it can', async (t) => {
    const place = await makeAccessTools(t, { says: WORKS });
    for (const repository of [REPOSITORY, 'Octo-Person/HELLO']) {
      const before = place.world.looks().length;
      const text = tells(await place.askOurs({ repository }), /\bby itself\b/i);
      hasNoSteps(text);
      assert.equal(place.world.looks().length, before + 1);
      await hasCheck(place, text, REPOSITORY);
    }
    place.world.turnOff(place.ours.name);
    const before = place.world.looks().length;
    hasNoSteps(tells(await place.askOurs({ repository: REPOSITORY }), /\bby itself\b/i));
    assert.equal(place.world.looks().length, before, 'nothing connected');
    assert.equal(place.onGitHub().state, 'Shutdown');
  });

  test('not checked, but led all the same: said so, with the reason and the steps', async (t) => {
    const noJson = (place) => fs.writeFileSync(path.join(place.world.root, 'look says'), 'Welcome to this computer!\n');
    const noConnection = (place) => fs.rmSync(path.join(place.world.root, 'look says'));
    for (const [what, why, looks, { options, prepare = () => {}, args = () => ({}) }] of [
      ['it is off', /\b(?:off|stopped|not on)\b/i, 0, { options: { record: { power: 'off' } }, prepare: (place) => place.world.turnOff(place.ours.name) }],
      ['no entry for SSH', /\bSSH\b/, 0, { options: { connected: false } }],
      ['not made by the plugin', /\bnot made by\b|\bdid not make\b/i, 0, { args: (place) => ({ codespace: place.other.name, repository: REPOSITORY }) }],
      ['an answer that is no JSON', /\banswer/i, 1, { prepare: noJson }],
      ['the connection fails', /\bconnect|\bfailed\b/i, 1, { prepare: noConnection }],
    ]) {
      const place = await makeAccessTools(t, options);
      prepare(place);
      const [state, orders] = [place.onGitHub().state, place.orders()];
      try {
        hasSteps(tells(await place.askOurs(args(place)), NOT_CHECKED, why));
        assert.equal(place.world.looks().length, looks, 'connections');
        assert.deepEqual([place.onGitHub().state, place.orders()], [state, orders], 'it is not started');
      } catch (error) {
        error.message = `${what}: ${error.message}`;
        throw error;
      }
    }
  });

  test('refused: no name of a repository, one that GitHub does not show while no Codespace is named, and a Codespace that GitHub does not know; nothing connects', async (t) => {
    const place = await makeAccessTools(t);
    for (const repository of ['other', 'octo-person/', 'octo-person/other/more', 'git@github.com:octo-person/other']) {
      refuses(await place.askOurs({ repository }));
      refuses(await place.ask({ repository }));
    }
    refuses(await place.ask({ repository: 'octo-person/not-there' }));
    refuses(await place.ask({ codespace: 'no-such-one' }), 'no-such-one');
    assert.deepEqual(place.world.looks(), []);
  });

  // Issue 56: only "not found" lets the check go on without this computer's view. Another failure of gh is told.
  test('gh fails in another way when it asks for the repository (HTTP 500 or 403), and a Codespace is named: refused, and nothing connects', async (t) => {
    for (const status of [500, 403]) {
      const place = await makeAccessTools(t);
      place.world.trouble({ kind: 'http', status, message: 'Made up by the test', on: `^GET repos/${OTHER}$`, times: 99 });
      try {
        refuses(await place.askOurs());
        assert.deepEqual(place.world.looks(), [], 'nothing connected');
      } catch (error) {
        error.message = `HTTP ${status}: ${error.message}`;
        throw error;
      }
    }
  });

  // Issue 56, part 1: the Codespace may well reach a repository that the gh of this computer cannot see.
  test('this computer does not see the repository, and a Codespace is named: the check there runs and is told, and the steps, which need what this computer sees, are not given', async (t) => {
    const place = await makeAccessTools(t);
    const repository = 'octo-person/not-there';
    // When all that was asked for works, no steps are needed, so their absence needs no reason.
    const WHY_NO_STEPS = [/\bthis computer\b/i, /\b(?:steps?|ways?)\b/i];
    for (const [what, says, why] of [['nothing works there', NO_TOKEN, WHY_NO_STEPS], ['only reading works there', ONLY_READS, WHY_NO_STEPS], ['both work there', WORKS, []]]) {
      place.world.lookSays(says);
      const before = place.world.looks().length;
      try {
        const text = tells(await place.askOurs({ repository }), repository, ...why);
        assert.equal(place.world.looks().length, before + 1, `one connection; answer:\n${text}`);
        assert.match(place.world.lookInput(), /ACCESS_REPOSITORY=\S*octo-person\/not-there/, 'the check of access is what ran there');
        await hasCheck(place, text, repository);
        hasNoSteps(text);
      } catch (error) {
        error.message = `${what}: ${error.message}`;
        throw error;
      }
    }
  });

  test('everybody may ask, also a worker and one that is not known, and nothing is changed', async (t) => {
    const place = await makeAccessTools(t);
    const before = [await place.record(), await place.all()];
    for (const who of ['scout', 'worker', 'nobody', 'stranger']) {
      hasSteps(tells(await place.askOurs({}, who)));
    }
    assert.deepEqual([await place.record(), await place.all()], before);
    for (const { kind, method } of place.world.calls()) assert.deepEqual([kind, method], ['api', 'GET'], 'GitHub was only asked');
    assert.ok(!fs.existsSync(path.join(place.world.recordsDir, 'plans')), 'no plan was made');
  });

  test('a check that takes long: after 45 seconds it is under way, and the same call joins it', async (t) => {
    const place = await makeAccessTools(t, { says: WORKS });
    place.world.holdLook();
    const call = ['ranger', 'codespace_access', { codespace: place.ours.name, repository: OTHER }, { fly: false }];
    const first = place.call(...call);
    await place.world.reached('look', first);
    place.world.pass(45 * SECOND);
    tells(await first, /\bunder way\b/i, 'codespace_access');
    const second = place.call(...call);
    place.world.release('look');
    const text = tells(await place.fly(() => second));
    assert.equal(place.world.looks().length, 1, 'it connected once');
    await hasCheck(place, text);
  });
});

describe('codespace_access: the entry in the devcontainer file', { concurrency: 4 }, () => {
  test('the same owner: the file, the entry with the least rights, and whom it reaches', async (t) => {
    const place = await makeAccessTools(t);
    for (const [args, permissions] of [
      [{}, { contents: 'write' }],
      [{ push: false }, { contents: 'read' }],
      [{ pullRequests: true }, { contents: 'write', pull_requests: 'write' }],
      [{ push: false, pullRequests: true }, { contents: 'read', pull_requests: 'write' }],
    ]) {
      const text = tells(await place.askOurs(args), SAME_OWNER, /\bbefore(?:hand)?\b/i, /\bapprov/i, /\bnext Codespace\b|\bnew Codespace\b/i, /\brebuil[dt]/i, REPOSITORY);
      assert.deepEqual(entriesIn(text), [entryFor(OTHER, permissions)]);
    }
    const [entry, ...more] = entriesIn(tells(await place.askOurs({ repository: 'Octo-Person/Other' })));
    assert.deepEqual([JSON.parse(JSON.stringify(entry ?? null).toLowerCase()), more], [entryFor(OTHER, { contents: 'write' }), []], 'large and small letters are the same');
  });

  test('the file is the one that the Codespace was made with, as GitHub says it, else that of the template', async (t) => {
    const place = await makeAccessTools(t);
    for (const [says, file] of [['.devcontainer/mine/devcontainer.json', '.devcontainer/mine/devcontainer.json'], [null, COPY_PATH]]) {
      place.world.setCodespace(place.ours.name, { devcontainer_path: says });
      const text = tells(await place.askOurs(), file);
      assert.deepEqual([...new Set(text.match(/[\w./-]*devcontainer\.json/g))], [file]);
    }
  });

  test('another owner: said that this way does not work, and no entry', async (t) => {
    const place = await makeAccessTools(t);
    for (const repository of ['octo-org/tools', 'friend-person/shared']) {
      const text = tells(await place.askOurs({ repository }), /devcontainer/i, SAME_OWNER);
      assert.deepEqual(entriesIn(text), []);
      hasSteps(text);
    }
  });

  test('no Codespace is named: both ways, the entry only when the owners are the same, and nothing connects', async (t) => {
    const place = await makeAccessTools(t);
    const text = tells(await place.ask(), SAME_OWNER, COPY_PATH);
    assert.deepEqual(entriesIn(text), [entryFor(OTHER, { contents: 'write' })]);
    assert.match(reposOfCommand(text), /^<.+>$/, 'a placeholder for the repository of the Codespace');
    tokenPage(text);
    assert.deepEqual(place.world.looks(), []);
  });
});

describe('codespace_access: the token', { concurrency: 4 }, () => {
  test('the link fills in the page with the least rights; the repository itself the person must choose', async (t) => {
    const place = await makeAccessTools(t);
    const asks = (target, contents = 'write', more = {}) => ({ target_name: target, expires_in: '30', contents, ...more });
    for (const [args, wanted] of [
      [{}, asks('octo-person')],
      [{ push: false }, asks('octo-person', 'read')],
      [{ pullRequests: true }, asks('octo-person', 'write', { pull_requests: 'write' })],
      [{ push: false, pullRequests: true }, asks('octo-person', 'read', { pull_requests: 'write' })],
      [{ repository: 'octo-org/tools' }, asks('octo-org')],
      [{ repository: LONG }, asks('octo-person')],
    ]) {
      const { repository = OTHER } = args;
      const text = tells(await place.askOurs(args), 'Only select repositories', repository);
      const isOrganization = repository.startsWith('octo-org/');
      const [[page, { name, description, ...rest }], ...others] = tokenPages(text);
      assert.equal(others.length, isOrganization ? 1 : 0, `links to other pages for a new token:\n${text}`);
      assert.deepEqual([page, rest], [NEW_TOKEN, wanted], JSON.stringify(args));
      assert.ok(name?.trim() && name.length <= 40, `GitHub takes a name of 1 to 40 characters: ${name}`);
      assert.match(description ?? '', /\w/);
      if (isOrganization) assert.match(text, /\borgani[sz]ation\b[^]*\bapprov|\bapprov[^]*\borgani[sz]ation\b/i, 'it may have to approve the token');
    }
  });

  test('the repository of another person: a classic token, and what it reaches', async (t) => {
    const place = await makeAccessTools(t);
    for (const [repository, scope] of [['friend-person/shared', 'repo'], ['friend-person/open', 'public_repo']]) {
      const text = tells(await place.askOurs({ repository }), /\bclassic\b/i, /\beverything\b/i);
      const [page, { description, ...rest }] = tokenPage(text);
      assert.deepEqual([page, rest], [CLASSIC_TOKEN, { scopes: scope }]);
      assert.match(description ?? '', /\w/);
      assert.equal(reposOfCommand(text), REPOSITORY);
    }
  });

  test('the repository of an organisation: after that link the one for a classic token, what it reaches, and that it can be forbidden', async (t) => {
    const place = await makeAccessTools(t);
    for (const [repository, scope] of [['octo-org/tools', 'repo'], ['octo-org/open', 'public_repo']]) {
      const text = tells(await place.askOurs({ repository }), /\bclassic\b/i, /\beverything\b/i, /\bforbid|\b(?:not|n't) allow|\bblock/i);
      const [[first], [second, { description, ...rest } = {}] = []] = tokenPages(text);
      assert.deepEqual([first, second, rest], [NEW_TOKEN, CLASSIC_TOKEN, { scopes: scope }]);
      assert.match(description ?? '', /\w/);
    }
  });

  test('the command for the repository of the Codespace, where it is typed, who can read the token, and what comes then', async (t) => {
    const place = await makeAccessTools(t);
    const text = tells(await place.askOurs(), /\bchang/i, /\bexist/i, /\bterminal\b/i, /\bcomputer\b/i, /\bchat\b/i, /\bevery program\b/i, /\bseconds\b/i, /\b(?:without a|no) restart\b/i, /\bnew terminal\b/i, 'codespace_access');
    assert.doesNotMatch(text, /\b(?:needs?|may need) a restart\b/i);
    assert.equal(reposOfCommand(text), REPOSITORY);
    assert.doesNotMatch(text, NOT_KNOWN, 'GitHub says that there is no secret yet');
    assert.ok(!hasLink(text, TOKENS_THERE), 'no word of a token that is there already');
  });

  test('a secret that is there: who gets it, that the token there can be changed, and a command that keeps them all', async (t) => {
    const place = await makeAccessTools(t);
    for (const [there, all, isAmong] of [
      [['octo-person/tools', 'octo-person/site'], ['octo-person/hello', 'octo-person/site', 'octo-person/tools'], false],
      [['octo-person/tools', 'Octo-Person/Hello'], ['octo-person/hello', 'octo-person/tools'], true],
    ]) {
      place.hasSecretFor(there);
      const text = tells(await place.askOurs(), ...there, /\btakes? the place\b|\breplaces?\b/i, REPLACES_THE_LIST);
      assert.ok(hasLink(text, TOKENS_THERE), `the page of the token that is there:\n${text}`);
      assert.equal(hasLink(text, SECRETS_THERE), !isAmong, `the page to add the Codespace's repository, only when it does not get the secret:\n${text}`);
      assert.deepEqual(reposOfCommand(text).toLowerCase().split(',').sort(), all);
    }
  });

  test('a secret is there, and the repository belongs to another person: only a classic token can reach it as well', async (t) => {
    const place = await makeAccessTools(t);
    place.hasSecretFor(['octo-person/tools']);
    const text = tells(await place.askOurs({ repository: 'friend-person/shared' }), 'octo-person/tools', /\bclassic\b[^\n]*\b(?:as well|too|also)\b|\balso\b[^\n]*\bclassic\b/i);
    assert.deepEqual(linksIn(text).filter((link) => link.startsWith(TOKENS_THERE)), [], 'a token of the other kind cannot be changed for it');
    assert.equal(tokenPage(text)[0], CLASSIC_TOKEN);
  });

  test('a secret that is there, and no Codespace is named: the command has all its repositories and then the placeholder', async (t) => {
    const place = await makeAccessTools(t);
    place.hasSecretFor(['octo-person/tools', 'octo-person/site']);
    assert.match(reposOfCommand(tells(await place.ask())), /^(?:octo-person\/tools,octo-person\/site|octo-person\/site,octo-person\/tools),<[^<>]+>$/);
  });

  test('who gets the secret is not known: said so, where to look, and a command that is not finished without the others', async (t) => {
    const place = await makeAccessTools(t);
    const [LIST, SECRETS] = ['^GET user/codespaces/secrets/OTHER_REPOS_TOKEN/repositories$', '^GET user/codespaces/secrets$'];
    const fails = (on, status) => ({ kind: 'http', status, message: 'Made up by the test', on, times: 99 });
    for (const [what, there, total, ...trouble] of [
      ['GitHub does not answer', ['octo-person/tools'], null, fails(LIST, 502)],
      ['it names fewer than it counts', ['octo-person/tools', 'octo-person/site'], 3],
      ['it shows no list (404), and no secrets at all (403)', null, null, fails(SECRETS, 403)],
      ['it shows no list (404), and no secrets at all (404)', null, null, fails(SECRETS, 404)],
    ]) {
      place.hasSecretFor(there, total);
      place.world.trouble(...trouble);
      try {
        const text = tells(await place.askOurs(), NOT_KNOWN, REPLACES_THE_LIST);
        hasSteps(text);
        assert.ok(hasLink(text, SECRETS_THERE), `the page to look at:\n${text}`);
        assert.match(reposOfCommand(text), /^octo-person\/hello,<[^<>]+>$/);
      } catch (error) {
        error.message = `${what}: ${error.message}`;
        throw error;
      }
    }
  });

  test('gh is not signed in, or lacks the right to Codespaces: refused with the command that helps, and no steps', async (t) => {
    const place = await makeAccessTools(t);
    for (const [happens, command] of [
      [() => place.world.change((state) => { state.scopes = ['gist', 'read:org', 'repo']; }), 'gh auth refresh -h github.com -s codespace'],
      [() => place.world.trouble({ kind: 'signed-out', times: 999 }), 'gh auth login'],
    ]) {
      happens();
      for (const repository of [OTHER, 'octo-org/tools']) {
        for (const ask of [place.ask, place.askOurs]) hasNoSteps(refuses(await ask({ repository }), command));
      }
    }
    assert.deepEqual(place.world.looks(), [], 'nothing connected');
  });
});

describe('a GitHub token that is pasted into a tool', { concurrency: 4 }, () => {
  /** Refused, without a piece of the token, and with the way that is right: both pages where one takes it back, in this order. */
  function isRefused(answer, token) {
    const text = refuses(answer, /\bchat\b/i, /\b(?:taken?|taking) (?:it )?back\b|\brevoke/i, 'gh secret set', 'codespace_access');
    assertNothingOf(token, text, `the answer of ${answer.tool}`);
    assert.deepEqual(linksIn(text).filter((link) => [TOKENS_THERE, CLASSIC_THERE].includes(link)), [TOKENS_THERE, CLASSIC_THERE], text);
  }
  /** Runs `work` and looks that no program ran and that no file of the person was made or changed. */
  async function touchesNothing(place, work) {
    const seen = () => [place.world.everyCall().length, everyFile(place.home)];
    const before = seen();
    await work();
    assert.deepEqual(seen(), before, 'neither gh nor orca nor ssh ran, and no file changed');
  }

  test('in each of the ten tools, at any depth: refused before anything, not repeated, and told where it belongs', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger('codespaces_look')); // the server is up
    const token = madeUpToken('ghp_');
    const [codespace, repository, kind, plan] = [place.ours.name, REPOSITORY, 'attached', '0123456789abcdef'];
    await touchesNothing(place, async () => {
      for (const [tool, args] of [
        ['codespaces_look', { codespace: token }],
        ['codespace_template', { repository, branch: token, agentTools: ['claude'] }],
        ['codespace_new', { repository, kind, settings: { stopAfterMinutes: token } }],
        ['codespace_new', { repository, kind, settings: { cores: [{ deep: `x ${token}` }] } }],
        ['codespace_yes', { plan, words: `yes, with "${token}", please` }],
        ['codespace_yes', { plan: token, words: WORDS }],
        ['codespace_start', { codespace, agreedTo: token }],
        ['codespace_stop', { codespace, despite: ['orca_session_id:1', `it is ${token}`] }],
        ['codespace_sign_in', { codespace: `${codespace} ${token}` }],
        ['codespace_change', { codespace, bot: token }],
        ['codespace_change', { settings: { stayOnUntil: token } }],
        ['codespace_delete', { codespace: token }],
        ['codespace_access', { repository: token }],
        ['codespace_access', { repository: `https://${token}@github.com/octo-person/other` }],
        ['codespace_access', { repository: OTHER, codespace: token }],
      ]) {
        isRefused(await place.ranger(tool, args), token);
      }
    });
  });

  test('each kind of token in the words of a yes: the plan stays as it was, and a right yes still carries it out', async (t) => {
    const place = await makeServerPlace(t);
    const plan = planIn(tells(await place.ranger('codespace_change', { codespace: place.ours.name, cores: 4 })));
    await touchesNothing(place, async () => {
      for (const kind of TOKEN_KINDS) {
        const token = madeUpToken(kind);
        isRefused(await place.ranger('codespace_yes', { plan, words: `yes, take ${token} for it` }), token);
      }
    });
    // Words that only look a little like a token go through.
    const words = 'yes, the highs_and_lows of ghp_short';
    tells(await place.ranger('codespace_yes', { plan, words }));
    assert.deepEqual(place.orders(), ['PATCH']);
    assert.ok(place.yeses(words).length > 0, 'the yes is kept in these words');
  });
});
