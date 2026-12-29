// Issue 3, task 3.3: the script that looks at a Codespace (specs codespaces, "What would be lost
// is told first", and time-and-cost, "No stop in doubt"). Seam: core/check.sh on the standard
// input of bash, and the JSON object in its last line. The git repositories are real; only `orca`
// and `ssh` are stand-ins (helpers/check-place.js). What matters most: nothing that would be lost
// is missed, and what could not be looked at never looks like "nothing there".
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  agentList, agentOfOrca, agentsOfOrca, answerOfOrca, byName, byPath, everyFile, listedAgent, makePlace, notUsable, reasons, repositoryAt, withHidden,
} from './helpers/check-place.js';
import {
  closedShell, ELSEWHERE, INPUT_ELSEWHERE, newAddress, openApart, openTerminal, STRANGE_NAME, WAITS_WITH_INPUT_ELSEWHERE,
} from './helpers/terminals.js';
import { assertNothingOf, isAlive, madeUpToken, mixed, TOKEN_KINDS, until } from './helpers/world.js';

const test = it;
const linux = process.platform === 'linux';
const onLinux = (name, work) => it(name, { skip: !linux && 'only Linux has /proc and /dev/pts' }, work);
const isRoot = process.getuid() === 0;

const NO_FILES = { count: 0, names: [] };

/** The repository was compared with GitHub, and only this would be lost. */
function assertOnlyThere(repository, { branches = [], tags = [], looseCommits = [], stashes = [] }) {
  assert.equal(repository.known, true, `it was compared with GitHub: ${JSON.stringify(repository)}`);
  assert.deepEqual(byName(repository.branches), branches, 'branches');
  assert.deepEqual(byName(repository.tags), tags, 'tags');
  assert.deepEqual(repository.looseCommits, looseCommits, 'loose commits');
  assert.deepEqual(repository.stashes.map((stash) => stash.message), stashes, 'stashes');
}

/** It is told that this repository could not be compared, and why. */
function assertNotKnown(answer, repo, allowed) {
  const repository = repositoryAt(answer, repo);
  assert.equal(repository.known, false, 'it is not called known');
  const said = reasons(answer, 'commits', repo);
  assert.equal(said.length, 1, `notSeen names its commits: ${JSON.stringify(answer.notSeen)}`);
  assert.ok([allowed].flat().includes(said[0]), `the reason is ${allowed}, got ${said[0]}`);
  return repository;
}

// Several at a time: most of the time goes into starting programs. Each has its own computer.
describe('the script: commits that GitHub does not have', { concurrency: 6 }, () => {
  test('all is on GitHub: the repository is told with nothing to lose, and nothing is "not seen" there', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();

    const { answer } = await place.look();

    assert.deepEqual(answer.repositories, [{
      path: repo,
      known: true,
      remotes: [{ name: 'origin', address: 'github.com/o/r.git', answered: true }],
      worktrees: [{ path: repo, branch: 'main', files: NO_FILES }],
      branches: [],
      tags: [],
      looseCommits: [],
      stashes: [],
    }]);
    assert.deepEqual(answer.notSeen.filter((each) => each.where !== null), []);
    for (const time of [answer.startedAt, answer.endedAt]) assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
    assert.ok(Date.parse(answer.endedAt) >= Date.parse(answer.startedAt));
  });

  test('a branch that is checked out nowhere is told with the number of its commits', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic', 2);

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
  });

  test('the branch that is checked out is told as that', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    for (const name of ['a', 'b', 'c']) await place.commit(repo, name);

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'main', commits: 3, checkedOut: true }] });
  });

  test('a branch that was pushed is not told, and after one more commit it is told with that one', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'pushed', 2);
    await place.branch(repo, 'pushed-and-more', 2);
    await place.git(repo, 'push', '-q', 'origin', 'pushed', 'pushed-and-more');
    await place.git(repo, 'switch', '-q', 'pushed-and-more');
    await place.commit(repo, 'one-more');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'pushed-and-more', commits: 1, checkedOut: true }] });
  });

  test('a branch without a commit of its own is not told, also when it is behind', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'branch', 'same');
    await place.git(repo, 'branch', 'older', 'HEAD~1');
    await place.branch(repo, 'with-one');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'with-one', commits: 1, checkedOut: false }] });
  });

  test('a branch that was deleted on GitHub is told, although origin/topic is still in the repository', async (t) => {
    const place = await makePlace(t);
    const { repo, bare } = await place.cloned();
    await place.branch(repo, 'topic', 2);
    await place.git(repo, 'push', '-q', '-u', 'origin', 'topic');
    await place.git(bare, 'branch', '-q', '-D', 'topic');
    assert.equal(await place.git(repo, 'rev-parse', 'origin/topic'), await place.git(repo, 'rev-parse', 'topic'));

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
  });

  test('a branch that was rewritten on GitHub is told with the commits that are gone there', async (t) => {
    const place = await makePlace(t);
    const { repo, other } = await place.cloned();
    await place.branch(repo, 'topic', 2);
    await place.git(repo, 'push', '-q', '-u', 'origin', 'topic');
    await place.commit(other, 'instead');
    await place.git(other, 'push', '-q', '--force', 'origin', 'HEAD:topic');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
  });

  test('a squash-merged branch is not told while it is still the head of its pull request', async (t) => {
    const place = await makePlace(t);
    const { repo, bare } = await place.cloned();
    for (const name of ['merged', 'merged-and-more', 'no-pull-request']) await place.branch(repo, name, 2);
    await place.git(repo, 'push', '-q', 'origin', 'merged:refs/pull/7/head', 'merged-and-more:refs/pull/8/head');
    await place.git(repo, 'switch', '-q', 'merged-and-more');
    await place.commit(repo, 'after-the-merge');
    assert.equal(await place.git(bare, 'branch', '--format=%(refname:short)'), 'main');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {
      branches: [
        { name: 'merged-and-more', commits: 1, checkedOut: true },
        { name: 'no-pull-request', commits: 2, checkedOut: false },
      ],
    });
  });

  test('commits that GitHub has only under a tag are on GitHub', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'released', 2);
    await place.branch(repo, 'not-released', 1);
    await place.git(repo, 'push', '-q', 'origin', 'released:refs/tags/v1');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'not-released', commits: 1, checkedOut: false }] });
  });

  test('GitHub is ahead: nothing would be lost', async (t) => {
    const place = await makePlace(t);
    const { repo, other } = await place.cloned();
    // Both have this commit, but the clone never fetched: only a fresh look at GitHub shows it.
    await place.branch(repo, 'topic');
    await place.git(other, 'fetch', '-q', repo, 'topic');
    await place.git(other, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
    await place.commit(other, 'ahead');
    await place.git(other, 'push', '-q', 'origin', 'main');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {});
  });

  test('a branch with the same name as a tag that is on GitHub is still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'tag', 'v1');
    await place.git(repo, 'push', '-q', 'origin', 'v1');
    await place.branch(repo, 'v1', 2);

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'v1', commits: 2, checkedOut: false }] });
  });

  test('a detached HEAD: its commits are told as loose commits', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'switch', '-q', '--detach');
    await place.commit(repo, 'a');
    const head = await place.commit(repo, 'b');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { looseCommits: [{ commit: head, commits: 2, worktree: repo }] });
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: null, files: NO_FILES }]);
  });

  test('a detached HEAD on a commit that GitHub or a local branch has is no loose commit', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic', 2);
    await place.git(repo, 'worktree', 'add', '-q', '--detach', place.at('workspaces', 'on-topic'), 'topic');
    await place.git(repo, 'switch', '-q', '--detach', 'HEAD~1');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
  });

  test('tags: only those with commits that neither GitHub nor a local branch has', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'tag', 'on-main');
    await place.branch(repo, 'topic');
    await place.git(repo, 'tag', 'on-topic', 'topic');
    await place.git(repo, 'switch', '-q', '--detach');
    await place.commit(repo, 'a');
    await place.git(repo, 'tag', 'light');
    await place.commit(repo, 'b');
    await place.git(repo, 'tag', '-a', '-m', 'with a message', 'with-message');
    await place.git(repo, 'switch', '-q', 'main');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {
      branches: [{ name: 'topic', commits: 1, checkedOut: false }],
      tags: [{ name: 'light', commits: 1 }, { name: 'with-message', commits: 2 }],
    });
  });

  test('a shallow clone: old commits are not taken for new ones, and it stays shallow', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const repo = await place.clone(address, place.at('workspaces', 'shallow'), '--no-local', '--depth', '1');
    const shallow = fs.readFileSync(path.join(repo, '.git/shallow'), 'utf8');
    await place.git(repo, 'branch', 'nothing-new');
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.equal(fs.readFileSync(path.join(repo, '.git/shallow'), 'utf8'), shallow);
  });

  test('a clone of a single branch: another branch that is on GitHub is not told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned(undefined, '--single-branch');
    await place.branch(repo, 'pushed');
    await place.branch(repo, 'not-pushed');
    await place.git(repo, 'push', '-q', 'origin', 'pushed');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'not-pushed', commits: 1, checkedOut: false }] });
  });

  test('a repository without any commit is told with its new files', async (t) => {
    const place = await makePlace(t);
    const { bare, repo } = await place.cloned();
    await place.git(bare, 'update-ref', '-d', 'refs/heads/main');
    fs.rmSync(repo, { recursive: true });
    await place.clone('https://github.com/o/r.git', repo);
    fs.writeFileSync(path.join(repo, 'new'), '');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, {});
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: { count: 1, names: ['new'] } }]);
  });
});

describe('the script: a remote with much on it', { concurrency: 6 }, () => {
  test('a commit that GitHub has only under a tag with a message is on GitHub, also when the clone does not have the tag', async (t) => {
    const place = await makePlace(t);
    const { repo, other } = await place.cloned();
    await place.branch(repo, 'released', 2);
    await place.branch(repo, 'not-released');
    await place.git(other, 'fetch', '-q', repo, 'released');
    await place.git(other, 'tag', '-a', '-m', 'version 9', 'v9', 'FETCH_HEAD');
    await place.git(other, 'push', '-q', 'origin', 'v9');
    assert.equal(await place.git(repo, 'tag'), '', 'the clone does not have it');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'not-released', commits: 1, checkedOut: false }] });
  });

  test('a pushed branch whose name ends in } is on GitHub', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    for (const name of ['feat}', 'other}', 'x-{}']) await place.branch(repo, name);
    await place.git(repo, 'push', '-q', 'origin', 'feat}', 'x-{}');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'other}', commits: 1, checkedOut: false }] });
  });

  test('a remote with more than 12,000 refs that the clone does not have, and that is ahead', async (t) => {
    const place = await makePlace(t);
    const { repo, address, bare, other } = await place.cloned();
    const busy = await place.clone(address, place.at('workspaces', 'busy'));
    await place.branch(busy, 'topic', 2);
    await place.commit(other, 'ahead');
    await place.git(other, 'push', '-q', 'origin', 'main');
    // As GitHub keeps them: one refs/pull/N/head for each pull request.
    const lines = (await place.newCommits(bare, 12_500)).map((commit, i) => `${commit} refs/pull/${i + 1}/head`);
    fs.writeFileSync(path.join(bare, 'packed-refs'),
      `# pack-refs with: peeled fully-peeled sorted \n${lines.sort((a, b) => (a.slice(41) < b.slice(41) ? -1 : 1)).join('\n')}\n`);
    assert.equal((await place.git(bare, 'for-each-ref', '--format=x')).split('\n').length, 12_501);

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {});
    assertOnlyThere(repositoryAt(answer, busy), { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
    assert.deepEqual(answer.notSeen.filter((each) => each.where !== null), []);
  });

  test('a shallow clone of an old state, with GitHub far ahead: nothing would be lost', async (t) => {
    const place = await makePlace(t);
    const { address, bare } = await place.onGitHub();
    const repo = await place.clone(address, place.at('workspaces', 'shallow'), '--no-local', '--depth', '1');
    const commits = await place.newCommits(bare, 300, { inARow: true });
    await place.git(bare, 'update-ref', 'refs/heads/main', commits.at(-1));
    assert.equal(await place.git(bare, 'rev-list', '--count', 'main'), '302');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {});
    assert.deepEqual(answer.notSeen.filter((each) => each.where !== null), []);
  });

  test('a partial clone: the look brings no missing object by itself', async (t) => {
    const place = await makePlace(t);
    const { address, bare, other } = await place.onGitHub();
    await place.git(bare, 'config', 'uploadpack.allowFilter', 'true');
    await place.git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const repo = await place.clone(address, place.at('workspaces', 'partial'), '--no-local', '--filter=blob:none');
    await place.branch(repo, 'topic');
    const ahead = await place.commit(other, 'ahead');
    await place.git(other, 'push', '-q', 'origin', 'main', 'main:refs/pull/7/head');
    // git writes each program that it starts into this file. It fetches a missing object with a
    // `git fetch` that has this setting.
    const trace = place.at('trace');
    const BY_ITSELF = /fetch\.negotiationAlgorithm=noop/;

    const { answer } = await place.look({ env: { GIT_TRACE: trace } });

    assertOnlyThere(repositoryAt(answer, repo), { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    const during = fs.readFileSync(trace, 'utf8');
    assert.match(during, /fetch/, 'the look was written down');
    assert.doesNotMatch(during, BY_ITSELF);

    // The other way round: this is how it looks when git does it.
    const again = await place.clone(address, place.at('again'), '--no-local', '--filter=blob:none', '--no-checkout');
    await new Promise((resolve, reject) => {
      spawn('git', ['-C', again, 'cat-file', '-p', `${ahead}:ahead`], { env: { ...place.env, GIT_TRACE: trace }, stdio: 'ignore' })
        .once('error', reject).once('close', resolve);
    });
    assert.match(fs.readFileSync(trace, 'utf8'), BY_ITSELF);
  });
});

describe('the script: remotes, and what cannot be compared', { concurrency: 6 }, () => {
  test('two remotes on GitHub: what one of them has is not lost, and the rest is told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const fork = await place.onGitHub('fork');
    await place.git(repo, 'remote', 'add', 'fork', fork.address);
    await place.branch(repo, 'on-the-fork');
    await place.branch(repo, 'nowhere');
    await place.git(repo, 'push', '-q', 'fork', 'on-the-fork');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'nowhere', commits: 1, checkedOut: false }] });
    assert.deepEqual(byName(repository.remotes), [
      { name: 'fork', address: 'github.com/o/fork.git', answered: true },
      { name: 'origin', address: 'github.com/o/r.git', answered: true },
    ]);
  });

  test('two remotes and one is gone: not known, with the one that did not answer', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'remote', 'add', 'gone', 'https://github.com/o/gone.git');
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    const repository = assertNotKnown(answer, repo, ['remote-not-found', 'fetch-failed']);
    assert.deepEqual(byName(repository.remotes).map(({ name, answered }) => [name, answered]), [['gone', false], ['origin', true]]);
    assert.deepEqual(repository.branches, [{ name: 'topic', commits: 1, checkedOut: false }]);
  });

  test('a second remote in a folder of the same computer does not count as GitHub', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const backup = place.at('backup.git');
    await place.git(place.root, 'init', '-q', '--bare', backup);
    await place.git(repo, 'remote', 'add', 'backup', backup);
    await place.branch(repo, 'topic', 2);
    await place.git(repo, 'push', '-q', 'backup', 'topic');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 2, checkedOut: false }] });
    assert.deepEqual(byName(repository.remotes).map(({ name, answered }) => [name, answered]), [['backup', false], ['origin', true]]);
  });

  test('the only remote is on the same computer: not known, never clean', async (t) => {
    const place = await makePlace(t);
    const { bare } = await place.onGitHub();
    const plain = await place.clone(bare, place.at('workspaces', 'plain'));
    const asFile = await place.clone(`file://${bare}`, place.at('workspaces', 'file'));

    const { answer } = await place.look();

    for (const repo of [plain, asFile]) {
      const repository = assertNotKnown(answer, repo, 'remote-is-on-this-computer');
      assert.deepEqual(repository.remotes.map((remote) => remote.answered), [false]);
    }
  });

  test('localhost and the like are this computer, with every scheme', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const addresses = [
      'http://127.0.0.1:1/o/r.git', 'https://127.1.2.3/o/r.git', 'ssh://git@localhost/o/r.git', 'ssh://[::1]/o/r.git',
      'http://0.0.0.0:1/o/r.git', 'https://name:word@localhost:1/o/r.git', 'git@localhost:o/r.git',
    ];
    // Begins like them, but is another computer. The proxy of the tests lets nothing out.
    const others = ['https://localhost.example/o/r.git', 'https://127.0.0.1.example/o/r.git'];
    const make = (list, name) => Promise.all(list.map(async (written, i) => {
      const repo = await place.clone(address, place.at('workspaces', `${name}${i}`));
      await place.git(repo, 'remote', 'set-url', 'origin', written);
      return repo;
    }));
    const here = await make(addresses, 'here');
    const elsewhere = await make(others, 'elsewhere');

    const { answer } = await place.look();

    for (const [i, repo] of here.entries()) {
      assert.deepEqual(reasons(answer, 'commits', repo), ['remote-is-on-this-computer'], addresses[i]);
      assert.deepEqual(repositoryAt(answer, repo).remotes.map((remote) => remote.answered), [false]);
    }
    for (const [i, repo] of elsewhere.entries()) {
      assertNotKnown(answer, repo, ['fetch-failed', 'timed-out', 'remote-not-found']);
      assert.equal(repositoryAt(answer, repo).remotes[0].answered, false, others[i]);
    }
  });

  test('a second remote without an address: not known, although the other one answered', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'config', 'remote.broken.fetch', '+refs/heads/*:refs/remotes/broken/*');
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    const repository = assertNotKnown(answer, repo, 'not-readable');
    assert.deepEqual(byName(repository.remotes).map(({ name, answered }) => [name, answered]), [['broken', false], ['origin', true]]);
    assert.deepEqual(repository.branches, [{ name: 'topic', commits: 1, checkedOut: false }]);
  });

  test('ssh is told to ask nobody', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'remote', 'set-url', 'origin', 'ssh://git@github.com/o/r.git');
    const told = place.at('told to ssh');
    place.ssh(`echo "$*" >> '${told}'; exit 255`);

    const { answer } = await place.look();

    assertNotKnown(answer, repo, 'fetch-failed');
    for (const line of fs.readFileSync(told, 'utf8').trim().split('\n')) assert.match(line, /-o ?BatchMode=yes/);
  });

  test('no remote: not known, and all its commits are told', async (t) => {
    const place = await makePlace(t);
    const repo = place.at('workspaces', 'mine');
    await place.git(place.root, 'init', '-q', repo);
    await place.commit(repo, 'a');
    await place.commit(repo, 'b');
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    const repository = assertNotKnown(answer, repo, 'no-remote');
    assert.deepEqual(repository.remotes, []);
    assert.deepEqual(byName(repository.branches), [
      { name: 'main', commits: 2, checkedOut: true },
      { name: 'topic', commits: 3, checkedOut: false },
    ]);
  });

  test('the fetch fails: not known, and what the last fetch shows as new is still told', async (t) => {
    const place = await makePlace(t);
    const { repo, bare } = await place.cloned();
    await place.branch(repo, 'topic', 2);
    fs.renameSync(bare, `${bare}.away`);

    const { answer } = await place.look();

    const repository = assertNotKnown(answer, repo, ['remote-not-found', 'fetch-failed']);
    assert.deepEqual(repository.remotes, [{ name: 'origin', address: 'github.com/o/r.git', answered: false }]);
    assert.deepEqual(repository.branches, [{ name: 'topic', commits: 2, checkedOut: false }]);
  });

  test('GitHub refuses the key, or does not know the repository: each is told as that', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'remote', 'set-url', 'origin', 'git@github.com:o/r.git');
    // The words of GitHub and of OpenSSH.
    for (const [words, reason] of [
      ['git@github.com: Permission denied (publickey).', 'sign-in-refused'],
      ['ERROR: Repository not found.', 'remote-not-found'],
    ]) {
      place.ssh(`echo '${words}' >&2; exit 255`);
      const { answer } = await place.look();
      const repository = assertNotKnown(answer, repo, reason);
      assert.match(repository.remotes[0].address, /^github\.com[:/]o\/r\.git$/, 'no user name in the address');
    }
  });

  test('a remote that wants a password: nobody is asked, and it is told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const server = http.createServer((request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="private"' }).end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    await place.git(repo, 'config', '--global', `url.http://127.0.0.1:${server.address().port}/.insteadOf`, 'https://private.example/');
    await place.git(repo, 'remote', 'set-url', 'origin', 'https://private.example/o/r.git');
    const asked = place.at('asked');
    const ask = place.program(place.at('ask'), `echo "$*" >> '${asked}'; exec sleep 600`);

    const { answer } = await place.look({ env: { GIT_ASKPASS: ask, SSH_ASKPASS: ask, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: ':0' } });

    assertNotKnown(answer, repo, 'sign-in-refused');
    assert.ok(!fs.existsSync(asked), 'the program that asks for a password was not started');
  });

  test('a fetch that hangs is ended, and the other repositories are still told', async (t) => {
    const place = await makePlace(t);
    const { repo, address } = await place.cloned(place.at('workspaces', 'a hangs'));
    await place.branch(repo, 'topic');
    await place.git(repo, 'remote', 'set-url', 'origin', 'ssh://git@github.com/o/r.git');
    const good = await place.clone(address, place.at('workspaces', 'b good'));
    await place.branch(good, 'other');
    const h = place.hang();
    place.ssh(h.sh);

    const gitDir = path.join(repo, '.git');
    const running = place.look({ seconds: 10 });
    const call = await place.timeout.waitForCall(
      (c) => c.argv.includes('ls-remote') && c.argv.includes(gitDir),
      'ls-remote on the hanging repo',
      { while: running },
    );
    assert.equal(call.duration, 2, 'ls-remote gets share = 10 / 5 = 2');
    assert.equal(call.grace, 2, 'timeout uses -k 2');
    await h.waitReady(1, { while: running });
    await place.timeout.expire(call);

    const { answer } = await running;

    const repository = assertNotKnown(answer, repo, 'timed-out');
    assert.deepEqual(repository.branches, [{ name: 'topic', commits: 1, checkedOut: false }]);
    assertOnlyThere(repositoryAt(answer, good), { branches: [{ name: 'other', commits: 1, checkedOut: false }] });
    await h.assertEnded('hanging ssh');
    const afterCall = place.timeout.calls().find((c) => c.id > call.id && c.argv.includes('for-each-ref') && c.argv.includes(gitDir));
    assert.equal(afterCall?.duration, 8, 'remaining budget is clamped to 8s after the 2s ls-remote timeout');
  });

  test('no time left: every repository that was not compared is named, none is missing', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const repos = [];
    for (let i = 0; i < 8; i += 1) {
      const repo = await place.clone(address, place.at('workspaces', `r${i}`));
      await place.git(repo, 'remote', 'set-url', 'origin', 'ssh://git@github.com/o/r.git');
      repos.push(repo);
    }
    const h = place.hang();
    place.ssh(h.sh);

    const running = place.look({ seconds: 6 });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });
    const expired = new Set();
    const lsRemoteCalls = [];
    while (!settled) {
      const next = await until(() => {
        const call = place.timeout.calls().find((c) => c.argv.includes('ls-remote') && !expired.has(c.id));
        if (call) return call;
        return settled ? 'done' : null;
      }, 'next ls-remote call or end of core/check.sh');
      if (next === 'done') break;
      expired.add(next.id);
      lsRemoteCalls.push(next);
      assert.equal(next.duration, 1, 'ls-remote gets share = 6 / 5 = 1');
      assert.equal(next.grace, 2, 'timeout uses -k 2');
      await h.waitReady(lsRemoteCalls.length, { while: running });
      await place.timeout.expire(next);
    }

    const { answer } = await running;

    const findCall = place.timeout.calls().find((c) => c.argv[0] === 'find');
    assert.equal(findCall?.duration, 6, 'find is clamped to the 6s script budget');
    assert.equal(lsRemoteCalls.length, 6, 'left < 1 cuts off the remaining repos once the 6s budget runs out');
    for (const repo of repos) {
      const repository = answer.repositories?.find((each) => each.path === repo);
      assert.notEqual(repository?.known, true, `${repo} is not called known`);
      const said = [...reasons(answer, 'commits', repo), ...reasons(answer, 'repository', repo)];
      assert.deepEqual(said, ['timed-out'], `${repo} is named as not seen: ${JSON.stringify(answer.notSeen)}`);
    }
    await h.assertEnded('hanging ssh');
  });
});

describe('the script: checkouts, files and stashes', { concurrency: 6 }, () => {
  test('all worktrees of a repository are told, inside and outside the folder that is searched', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const inside = path.join(repo, '.worktrees', 'inside');
    const outside = place.at('elsewhere', 'outside');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', inside);
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'two', outside);
    await place.commit(outside, 'done');
    fs.writeFileSync(path.join(outside, 'open'), '');

    const { answer } = await place.look();

    assert.equal(answer.repositories.length, 1);
    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'two', commits: 1, checkedOut: true }] });
    assert.deepEqual(byPath(repository.worktrees), byPath([
      { path: repo, branch: 'main', files: NO_FILES },
      { path: inside, branch: 'one', files: NO_FILES },
      { path: outside, branch: 'two', files: { count: 1, names: ['open'] } },
    ]));
  });

  test('only a worktree is in the folder: its repository is found through it', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned(place.at('elsewhere'));
    await place.branch(repo, 'topic');
    const worktree = place.at('workspaces', 'wt');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', worktree);

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(byPath(repository.worktrees).map((each) => each.path), [repo, worktree].sort());
  });

  test('one repository is told once, however many folders lead to it', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const link = place.at('link');
    fs.symlinkSync(place.work, link);

    const { answer } = await place.look({ folders: [link, place.work, repo] });

    assert.deepEqual(answer.repositories.map((each) => each.path), [repo]);
  });

  test('a folder to search that is a symbolic link is searched, and the paths are the real ones', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic');
    const link = place.at('link');
    fs.symlinkSync(place.work, link);

    const { answer } = await place.look({ folders: [link] });

    assert.equal(answer.repositories.length, 1);
    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: NO_FILES }]);
    assert.deepEqual(answer.notSeen.filter((each) => each.where !== null), []);
  });

  // Issue 45: ~/orca is a link into the folder of the workspaces, and the home folder is searched too.
  describe('the folder of Orca, with the link ~/orca to it', { concurrency: 3 }, () => {
    /** o/r in the folder of the workspaces, and o/p as a project that Orca made. */
    async function withOrcaFolder(t) {
      const place = await makePlace(t);
      const { repo } = await place.cloned();
      const kept = path.join(place.work, '.orca-home/orca');
      const link = path.join(place.home, 'orca');
      fs.mkdirSync(kept, { recursive: true });
      fs.symlinkSync(kept, link);
      const project = await place.clone((await place.onGitHub('p')).address, path.join(kept, 'projects/p'));
      return { place, repo, kept, link, project };
    }

    /** Two commits that are only there, and a file that is not committed. */
    async function workIn(place, folder) {
      await place.commit(folder, 'one.txt');
      await place.commit(folder, 'two.txt');
      fs.writeFileSync(path.join(folder, 'open'), '');
    }
    const OPEN = { count: 1, names: ['open'] };

    test('a project and a workspace there are each told once, with their files and commits', async (t) => {
      const { place, repo, kept, link, project } = await withOrcaFolder(t);
      await workIn(place, project);
      const workspace = path.join(kept, 'workspaces/r/trial');
      await place.git(repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
      await workIn(place, workspace);

      for (const folders of [[place.work, place.home], [place.home, place.work], [place.home, place.work, link]]) {
        const { answer } = await place.look({ folders });

        assert.deepEqual(answer.repositories.map((each) => each.path).sort(), [repo, project].sort());
        const [ofProject, ofRepo] = [repositoryAt(answer, project), repositoryAt(answer, repo)];
        assertOnlyThere(ofProject, { branches: [{ name: 'main', commits: 2, checkedOut: true }] });
        assert.deepEqual(ofProject.worktrees, [{ path: project, branch: 'main', files: OPEN }]);
        assertOnlyThere(ofRepo, { branches: [{ name: 'trial', commits: 2, checkedOut: true }] });
        assert.deepEqual(byPath(ofRepo.worktrees), byPath([
          { path: repo, branch: 'main', files: NO_FILES },
          { path: workspace, branch: 'trial', files: OPEN },
        ]));
        assert.deepEqual(answer.notSeen.filter((each) => each.where !== null), []);
      }
    });

    // The second is a folder that was real when git wrote its path down, and is behind the link now.
    for (const [what, inGit] of [['made through the link', false], ['whose path in git goes through the link', true]]) {
      test(`a workspace ${what} is told once, with its files and commits`, async (t) => {
        const { place, repo, kept, link, project } = await withOrcaFolder(t);
        const [real, through] = [kept, link].map((folder) => path.join(folder, 'workspaces/r/trial'));
        await place.git(repo, 'worktree', 'add', '-q', '-b', 'trial', through);
        await workIn(place, through);
        if (inGit) fs.writeFileSync(path.join(repo, '.git/worktrees/trial/gitdir'), `${through}/.git\n`);

        const { answer } = await place.look({ folders: [place.work, place.home] });

        assert.deepEqual(answer.repositories.map((each) => each.path).sort(), [repo, project].sort());
        const repository = repositoryAt(answer, repo);
        assertOnlyThere(repository, { branches: [{ name: 'trial', commits: 2, checkedOut: true }] });
        const worktrees = repository.worktrees.map((each) => ({ ...each, path: fs.realpathSync(each.path) }));
        assert.deepEqual(byPath(worktrees), byPath([
          { path: repo, branch: 'main', files: NO_FILES },
          { path: real, branch: 'trial', files: OPEN },
        ]));
      });
    }
  });

  test('a linked checkout with a line break in its path is told with its files', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const strange = place.at('one\nworktree two');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', strange);
    fs.writeFileSync(path.join(strange, 'new'), '');

    const { answer } = await place.look();

    assert.deepEqual(byPath(repositoryAt(answer, repo).worktrees), byPath([
      { path: repo, branch: 'main', files: NO_FILES },
      { path: strange, branch: 'one', files: { count: 1, names: ['new'] } },
    ]));
  });

  test('a main checkout with a line break in its path is found through a linked one', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned(place.at('main\ncheckout'));
    await place.branch(repo, 'topic');
    fs.writeFileSync(path.join(repo, 'new'), '');
    const linked = place.at('workspaces', 'linked');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', linked);

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(byPath(repository.worktrees), byPath([
      { path: repo, branch: 'main', files: { count: 1, names: ['new'] } },
      { path: linked, branch: 'one', files: NO_FILES },
    ]));
  });

  // Issue 56, part 2: the git folders that were seen must not be kept as lines. A folder whose name is a line
  // break, with the path of another repository's git folder below it, would else hide that repository.
  test('a folder named with a line break, followed by the path of another repository, hides neither that repository nor its work', async (t) => {
    const place = await makePlace(t);
    const { repo: other } = await place.cloned(place.at('second', 'r'));
    await place.branch(other, 'topic');
    fs.writeFileSync(path.join(other, 'new'), '');
    // Its git folder is <first>/\n<other>/.git: as lines, "<first>/" and "<other>/.git".
    const strange = path.join(place.at('first'), `\n${other}`);
    fs.mkdirSync(strange, { recursive: true });
    await place.git(strange, 'init', '-q');
    await place.commit(strange, 'one.txt');

    for (const folders of [[place.at('first'), place.at('second')], [place.at('second'), place.at('first')]]) {
      const { answer } = await place.look({ folders });

      const where = folders.map((folder) => path.basename(folder)).join(' before ');
      assert.deepEqual(answer.repositories.map((each) => each.path).sort(), [other, strange].sort(), `${where}: both repositories`);
      const repository = repositoryAt(answer, other);
      assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
      assert.deepEqual(repository.worktrees, [{ path: other, branch: 'main', files: { count: 1, names: ['new'] } }], where);
    }
  });

  test('a detached checkout whose path ends in a space: its loose commit is told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const strange = place.at('ends in a space ');
    await place.git(repo, 'worktree', 'add', '-q', '--detach', strange);
    const head = await place.commit(strange, 'a');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { looseCommits: [{ commit: head, commits: 1, worktree: strange }] });
    assert.ok(repository.worktrees.some((each) => each.path === strange && each.branch === null));
  });

  test('a worktree whose folder was deleted: its loose commits are told, the worktree is not', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const gone = place.at('workspaces', 'gone');
    await place.git(repo, 'worktree', 'add', '-q', '--detach', gone);
    const head = await place.commit(gone, 'a');
    fs.rmSync(gone, { recursive: true });

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { looseCommits: [{ commit: head, commits: 1, worktree: gone }] });
    assert.deepEqual(repository.worktrees.map((each) => each.path), [repo]);
  });

  test('files: changed, staged, deleted and new ones, also in new folders, but not ignored ones', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const write = (name) => {
      fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
      fs.appendFileSync(path.join(repo, name), 'new\n');
    };
    write('third.txt');
    await place.commit(repo, 'third.txt');
    fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n');
    await place.git(repo, 'add', '.gitignore');
    await place.git(repo, 'commit', '-q', '-m', 'ignore');
    write('first.txt');
    fs.rmSync(path.join(repo, 'second.txt'));
    write('staged.txt');
    await place.git(repo, 'add', 'staged.txt');
    write('new folder/deep/one.txt');
    write('new folder/two.txt');
    write('ignored/three.txt');

    const { answer } = await place.look();

    const [{ files }] = repositoryAt(answer, repo).worktrees;
    assert.equal(files.count, 5);
    assert.deepEqual([...files.names].sort(), [
      'first.txt', 'new folder/deep/one.txt', 'new folder/two.txt', 'second.txt', 'staged.txt',
    ]);
  });

  test('files: strange names are told as they are, and none of them is run', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const names = [
      ' space at both ends ', '"double" and \'single\'', 'back\\slash', 'two\nlines', 'tab\there', '-n', '文件.txt', 'ß',
      '$(touch ran)', '`touch ran`', '; touch ran', '%s%n', '*',
    ];
    for (const name of names) fs.writeFileSync(path.join(repo, name), '');

    const { answer } = await place.look();

    const [{ files }] = repositoryAt(answer, repo).worktrees;
    assert.equal(files.count, names.length);
    assert.deepEqual([...files.names].sort(), [...names].sort());
    for (const folder of [repo, place.root, place.home]) assert.ok(!fs.existsSync(path.join(folder, 'ran')));
  });

  test('files: the number is whole, also when only the first 20 names are given; a rename counts as two', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.git(repo, 'mv', 'first.txt', 'renamed.txt');
    const { answer: before } = await place.look();
    for (let i = 0; i < 25; i += 1) fs.writeFileSync(path.join(repo, `new-${i}`), '');
    const { answer: after } = await place.look();

    const filesIn = (answer) => repositoryAt(answer, repo).worktrees[0].files;
    assert.equal(filesIn(before).count, 2);
    assert.equal(filesIn(after).count, 27);
    assert.equal(filesIn(after).names.length, 20);
  });

  test("the person's own settings of git hide nothing", async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    fs.appendFileSync(place.settings, [
      '[status]', '\tshowUntrackedFiles = no', '\tbranch = true', '\tshort = true', '\trelativePaths = false',
      '[color]', '\tui = always',
      '[log]', '\tshowSignature = true', '\tdecorate = full',
      '[core]', '\tquotePath = true', '\tpager = false',
      '[column]', '\tui = always',
      '',
    ].join('\n'));
    fs.writeFileSync(path.join(repo, '文件.txt'), '');
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: { count: 1, names: ['文件.txt'] } }]);
  });

  test('stashes are told with their message and time, also one made in another checkout', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const worktree = place.at('elsewhere');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', worktree);
    for (const [folder, message] of [[repo, 'half of "it"'], [worktree, 'from the other checkout']]) {
      fs.appendFileSync(path.join(folder, 'first.txt'), 'changed\n');
      await place.git(folder, 'stash', 'push', '-q', '-m', message);
    }
    const times = (await place.git(repo, 'stash', 'list', '--format=%ct')).split('\n').map((each) => Number(each) * 1000);

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    // git puts the newest first; the order is not promised.
    assert.deepEqual(repository.stashes.map((each) => each.message).sort(), ['On main: half of "it"', 'On one: from the other checkout']);
    assert.deepEqual(repository.stashes.map((each) => Date.parse(each.at)).sort(), times.sort());
    assert.deepEqual(byPath(repository.worktrees).map((each) => each.files), [NO_FILES, NO_FILES]);
  });

  for (const [how, spoil, skip] of [
    ['broken', (file) => fs.writeFileSync(file, 'not-a-sha\n'), false],
    ['not readable', (file) => fs.chmodSync(file, 0o000), isRoot && 'root reads everything'],
  ]) {
    it(`a list of stashes that is ${how} is named, never "no stashes"`, { skip }, async (t) => {
      const place = await makePlace(t);
      const { repo } = await place.cloned();
      await place.branch(repo, 'topic');
      fs.appendFileSync(path.join(repo, 'first.txt'), 'changed\n');
      await place.git(repo, 'stash', 'push', '-q', '-m', 'half done');
      spoil(path.join(repo, '.git/refs/stash'));

      const { answer } = await place.look();

      assert.deepEqual(reasons(answer, 'stashes', repo), ['not-readable']);
      assert.ok(repositoryAt(answer, repo).branches.some((branch) => branch.name === 'topic'), 'the branch is still told');
    });
  }

  test('a branch, a tag and a stash with strange names are told as they are, and nothing is run', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const name = 'it\'s/"文"/$(touch${IFS}ran);`touch${IFS}ran`&|%s';
    await place.git(repo, 'switch', '-q', '-c', name);
    await place.commit(repo, 'a');
    await place.git(repo, 'switch', '-q', '--detach');
    await place.commit(repo, 'b');
    await place.git(repo, 'tag', name);
    await place.git(repo, 'switch', '-q', 'main');
    fs.appendFileSync(path.join(repo, 'first.txt'), 'changed\n');
    await place.git(repo, 'stash', 'push', '-q', '-m', name);

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {
      branches: [{ name, commits: 1, checkedOut: false }],
      tags: [{ name, commits: 1 }],
      stashes: [`On main: ${name}`],
    });
    for (const folder of [repo, place.root, place.home]) assert.ok(!fs.existsSync(path.join(folder, 'ran')));
  });
});

describe('the script: where repositories hide, and what is broken', { concurrency: 6 }, () => {
  test('without arguments the home folder is searched, hidden folders and deep ones too', async (t) => {
    const place = await makePlace(t);
    const { repo, address } = await place.cloned(path.join(place.home, 'one'));
    const hidden = await place.clone(address, path.join(place.home, '.config/a/b/c/d/e/f/g/two'));
    await place.branch(hidden, 'topic');

    const { answer } = await place.look({ folders: [] });

    assertOnlyThere(repositoryAt(answer, repo), {});
    assertOnlyThere(repositoryAt(answer, hidden), { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
  });

  test('a repository inside another one is told on its own, also in a folder that the outer one ignores', async (t) => {
    const place = await makePlace(t);
    const { repo, address } = await place.cloned();
    const nested = await place.clone(address, path.join(repo, 'nested'));
    fs.writeFileSync(path.join(repo, '.git/info/exclude'), 'vendor/\n');
    const ignored = await place.clone(address, path.join(repo, 'vendor/ignored'));
    await place.branch(ignored, 'topic');
    fs.writeFileSync(path.join(nested, 'new'), '');

    const { answer } = await place.look();

    assert.equal(answer.repositories.length, 3);
    assert.deepEqual(repositoryAt(answer, repo).worktrees, [{ path: repo, branch: 'main', files: NO_FILES }]);
    assert.deepEqual(repositoryAt(answer, nested).worktrees, [{ path: nested, branch: 'main', files: { count: 1, names: ['new'] } }]);
    assertOnlyThere(repositoryAt(answer, ignored), { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
  });

  async function withSubmodule(place) {
    const { repo } = await place.cloned();
    const library = await place.onGitHub('library');
    await place.git(repo, 'submodule', '--quiet', 'add', library.address, 'library');
    await place.git(repo, 'commit', '-q', '-m', 'add the library');
    await place.git(repo, 'push', '-q', 'origin', 'main');
    return { repo, submodule: path.join(repo, 'library') };
  }

  test('a submodule is a repository of its own, under the path of its checkout', async (t) => {
    const place = await makePlace(t);
    const { repo, submodule } = await withSubmodule(place);
    await place.branch(submodule, 'fix', 2);
    fs.writeFileSync(path.join(submodule, 'new'), '');

    const { answer } = await place.look();

    assert.deepEqual(repositoryAt(answer, repo).worktrees, [{ path: repo, branch: 'main', files: NO_FILES }]);
    const repository = repositoryAt(answer, submodule);
    assertOnlyThere(repository, { branches: [{ name: 'fix', commits: 2, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, [{ path: submodule, branch: 'main', files: { count: 1, names: ['new'] } }]);
  });

  test('a submodule that points to another commit is a changed file of the outer repository, whatever is set', async (t) => {
    const place = await makePlace(t);
    const { repo, submodule } = await withSubmodule(place);
    await place.commit(submodule, 'moved-on');
    const { answer: plain } = await place.look();
    await place.git(repo, 'config', 'submodule.library.ignore', 'all');
    const { answer: ignoring } = await place.look();

    for (const answer of [plain, ignoring]) {
      assert.deepEqual(repositoryAt(answer, repo).worktrees, [{ path: repo, branch: 'main', files: { count: 1, names: ['library'] } }]);
    }
  });

  test('a submodule that was removed: git keeps its repository in .git/modules, and it is told', async (t) => {
    const place = await makePlace(t);
    const { repo, submodule } = await withSubmodule(place);
    await place.branch(submodule, 'fix', 2);
    await place.git(repo, 'submodule', '--quiet', 'deinit', '-f', 'library');
    await place.git(repo, 'rm', '-q', 'library');
    await place.git(repo, 'commit', '-q', '-m', 'without the library');
    await place.git(repo, 'push', '-q', 'origin', 'main');

    const { answer } = await place.look();

    assertOnlyThere(repositoryAt(answer, repo), {});
    const repository = repositoryAt(answer, path.join(repo, '.git/modules/library'));
    assertOnlyThere(repository, { branches: [{ name: 'fix', commits: 2, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, []);
  });

  test('a submodule whose checkout was deleted: its branch and the commits of its detached HEAD are told', async (t) => {
    const place = await makePlace(t);
    const { repo, submodule } = await withSubmodule(place);
    await place.branch(submodule, 'fix');
    await place.git(submodule, 'switch', '-q', '--detach');
    await place.commit(submodule, 'a');
    const head = await place.commit(submodule, 'b');
    fs.rmSync(submodule, { recursive: true });

    const { answer } = await place.look();

    const repository = repositoryAt(answer, path.join(repo, '.git/modules/library'));
    assert.equal(repository.known, true);
    assert.deepEqual(repository.branches, [{ name: 'fix', commits: 1, checkedOut: false }]);
    assert.deepEqual(repository.looseCommits.map(({ commit, commits }) => ({ commit, commits })), [{ commit: head, commits: 2 }]);
    assert.deepEqual(repository.worktrees, []);
    assert.equal(answer.repositories.length, 2, 'the submodule is told once');
  });

  /** The same, with a linked checkout that has a checkout of the submodule of its own. */
  async function withLinkedSubmodule(place, linked) {
    const { repo } = await withSubmodule(place);
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'linked', linked);
    await place.git(linked, 'submodule', '--quiet', 'update', '--init');
    return { repo, submodule: path.join(linked, 'library') };
  }

  test('a submodule of a linked checkout, its own checkout deleted: the unpushed branch is told', async (t) => {
    const place = await makePlace(t);
    const { repo, submodule } = await withLinkedSubmodule(place, place.at('workspaces', 'linked'));
    await place.git(submodule, 'switch', '-q', '-c', 'fix');
    await place.commit(submodule, 'a');
    fs.rmSync(submodule, { recursive: true });

    const { answer } = await place.look();

    const repository = repositoryAt(answer, path.join(repo, '.git/worktrees/linked/modules/library'));
    assert.equal(repository.known, true);
    assert.deepEqual(repository.branches.map(({ name, commits }) => [name, commits]), [['fix', 1]]);
    assert.deepEqual(repository.worktrees, []);
  });

  test('a submodule of a linked checkout outside the searched folders: its new file is told', async (t) => {
    const place = await makePlace(t);
    const { submodule } = await withLinkedSubmodule(place, place.at('outside'));
    fs.writeFileSync(path.join(submodule, 'new'), '');

    const { answer } = await place.look();

    assert.deepEqual(repositoryAt(answer, submodule).worktrees, [{ path: submodule, branch: null, files: { count: 1, names: ['new'] } }]);
  });

  test('a repository of its own in a checkout outside the searched folders stands among the new files of that', async (t) => {
    const place = await makePlace(t);
    const { repo, address } = await place.cloned();
    const outside = place.at('outside');
    await place.git(repo, 'worktree', 'add', '-q', '-b', 'one', outside);
    const nested = await place.clone(address, path.join(outside, 'nested'));
    await place.branch(nested, 'topic');

    const { answer } = await place.look();

    assert.deepEqual(byPath(repositoryAt(answer, repo).worktrees), byPath([
      { path: repo, branch: 'main', files: NO_FILES },
      { path: outside, branch: 'one', files: { count: 1, names: ['nested/'] } },
    ]));
  });

  test('a git folder apart from its checkout: one repository, under the path of the checkout', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const cloned = await place.clone(address, place.at('workspaces', 'cloned'), `--separate-git-dir=${place.at('workspaces', 'a-git-folder')}`);
    // `git init` moves the folder of a repository that is there already.
    const moved = await place.clone(address, place.at('workspaces', 'moved'));
    await place.git(moved, 'init', '-q', `--separate-git-dir=${place.at('workspaces', 'b-git-folder')}`);
    for (const repo of [cloned, moved]) {
      await place.branch(repo, 'topic');
      fs.writeFileSync(path.join(repo, 'new'), '');
    }

    const { answer } = await place.look();

    assert.deepEqual(answer.repositories.map((each) => each.path).sort(), [cloned, moved]);
    for (const repo of [cloned, moved]) {
      const repository = repositoryAt(answer, repo);
      assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
      assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: { count: 1, names: ['new'] } }]);
    }
  });

  test('a bare repository found before its linked checkout: the files of the checkout are told', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const bare = await place.clone(address, place.at('workspaces', 'shared.git'), '--bare');
    const outside = place.at('outside');
    await place.git(bare, 'worktree', 'add', '-q', '-b', 'one', outside);
    fs.writeFileSync(path.join(outside, 'new'), '');

    const { answer } = await place.look();

    assert.deepEqual(repositoryAt(answer, bare).worktrees, [{ path: outside, branch: 'one', files: { count: 1, names: ['new'] } }]);
  });

  it('a long answer with many branches and many closed folders is one whole JSON object', { skip: isRoot && 'root reads everything' }, async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'b');
    const commit = await place.git(repo, 'rev-parse', 'b');
    // Together more than a pipe takes at once.
    const names = Array.from({ length: 400 }, (_, i) => `${'long-'.repeat(40)}${i}`);
    const refs = path.join(repo, '.git/refs/heads');
    for (const name of names) fs.writeFileSync(path.join(refs, name), `${commit}\n`);
    assert.equal((await place.git(repo, 'branch', '--list', 'long-*')).split('\n').length, 400);
    const closed = Array.from({ length: 300 }, (_, i) => place.at('workspaces', `closed-${'x'.repeat(100)}-${i}`));
    for (const folder of closed) fs.mkdirSync(folder, { mode: 0o000 });
    try {
      const { answer } = await place.look();

      assert.deepEqual(repositoryAt(answer, repo).branches.map((each) => each.name).sort(), ['b', ...names].sort());
      const named = answer.notSeen.filter((each) => each.what === 'folder' && each.reason === 'not-readable').map((each) => each.where);
      assert.deepEqual(named.sort(), [...closed].sort());
    } finally {
      for (const folder of closed) fs.chmodSync(folder, 0o700);
    }
  });

  test('git older than 2.43: the repositories are not known, and the agents are still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    place.orca({ agents: agentsOfOrca([agentOfOrca()]) });
    for (const [version, isOld] of [['2.42.0', true], ['2.9.5', true], ['1.99.0', true], ['2.43.0', false], ['2.100.1', false], ['3.0.0', false]]) {
      place.insteadOfGit('version|--version|-v', `echo 'git version ${version}'; exit 0`);
      const { answer } = await place.look();
      assert.deepEqual(reasons(answer, 'repositories'), isOld ? ['git-too-old'] : [], version);
      assert.deepEqual(answer.repositories?.map((each) => each.path) ?? null, isOld ? null : [repo], version);
      assert.equal(answer.agents?.length, 1);
    }
  });

  test('a bare repository is told, with its worktrees and without', async (t) => {
    const place = await makePlace(t);
    const { address } = await place.onGitHub();
    const alone = await place.clone(address, place.at('workspaces', 'no ending'), '--bare');
    const shared = await place.clone(address, place.at('workspaces', 'shared.git'), '--bare');
    const worktree = place.at('workspaces', 'topic');
    await place.git(shared, 'worktree', 'add', '-q', '-b', 'topic', worktree);
    await place.commit(worktree, 'a');
    await place.git(alone, 'fetch', '-q', shared, 'topic:only-here');

    const { answer } = await place.look();

    assert.equal(answer.repositories.length, 2);
    assertOnlyThere(repositoryAt(answer, alone), { branches: [{ name: 'only-here', commits: 1, checkedOut: false }] });
    const repository = repositoryAt(answer, shared);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: true }] });
    assert.deepEqual(repository.worktrees, [{ path: worktree, branch: 'topic', files: NO_FILES }]);
  });

  test('a folder with spaces, quotes and signs of the shell in its name is searched like any other', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned(place.at('workspaces', 'it\'s "my" $(touch ran) 文\nfolder', 'r'));
    await place.branch(repo, 'topic');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: NO_FILES }]);
  });

  test('a .git that git cannot read is named, and the others are still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const rubbish = place.at('workspaces', 'a-rubbish');
    fs.mkdirSync(path.join(rubbish, '.git'), { recursive: true });
    fs.writeFileSync(path.join(rubbish, '.git/HEAD'), 'rubbish');
    const pointsNowhere = place.at('workspaces', 'b-points-nowhere');
    fs.mkdirSync(pointsNowhere);
    fs.writeFileSync(path.join(pointsNowhere, '.git'), `gitdir: ${place.at('gone/.git/worktrees/x')}\n`);

    const { answer } = await place.look();

    assert.deepEqual(answer.repositories.map((each) => each.path), [repo]);
    for (const broken of [rubbish, pointsNowhere]) assert.deepEqual(reasons(answer, 'repository', broken), ['not-readable']);
  });

  test('a broken .git inside a good repository is named, and not taken for the outer one', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic');
    // From the empty one git climbs up by itself and answers for the outer repository.
    const empty = path.join(repo, 'empty');
    fs.mkdirSync(path.join(empty, '.git'), { recursive: true });
    const pointsNowhere = path.join(repo, 'points-nowhere');
    fs.mkdirSync(pointsNowhere);
    fs.writeFileSync(path.join(pointsNowhere, '.git'), `gitdir: ${place.at('gone/.git/worktrees/x')}\n`);

    const { answer } = await place.look();

    for (const broken of [empty, pointsNowhere]) assert.deepEqual(reasons(answer, 'repository', broken), ['not-readable']);
    assert.deepEqual(answer.repositories.map((each) => each.path), [repo]);
    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: NO_FILES }]);
  });

  test('a branch whose commit is missing is never passed over in silence', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    fs.writeFileSync(path.join(repo, '.git/refs/heads/broken'), `${'12'.repeat(20)}\n`);

    const { answer } = await place.look();

    const repository = answer.repositories.find((each) => each.path === repo);
    const said = answer.notSeen.filter((each) => each.where === repo);
    assert.ok(said.length > 0 || repository?.branches.some((branch) => branch.name === 'broken'), JSON.stringify(answer));
    assert.ok(repository?.known !== true || repository.branches.length > 0, 'it is not called clean');
  });

  test('files that cannot be read are null and named, and the commits are still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic');
    fs.writeFileSync(path.join(repo, '.git/index'), 'rubbish');

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assert.deepEqual(repository.worktrees, [{ path: repo, branch: 'main', files: null }]);
    assert.deepEqual(reasons(answer, 'files', repo), ['not-readable']);
    assert.deepEqual(repository.branches, [{ name: 'topic', commits: 1, checkedOut: false }]);
  });

  test('a repository that belongs to another user is told or named', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    await place.branch(repo, 'topic');

    // git's own switch for its tests: every owner is somebody else.
    const { answer } = await place.look({ env: { GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' } });

    const branches = answer.repositories?.find((each) => each.path === repo)?.branches.map((branch) => branch.name) ?? [];
    const named = reasons(answer, 'repository', repo).length > 0;
    assert.ok(named || branches.includes('topic'), JSON.stringify(answer));
  });

  it('a folder that cannot be read is named, and the rest is still told', { skip: isRoot && 'root reads everything' }, async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const closed = place.at('workspaces', 'closed');
    fs.mkdirSync(closed, { mode: 0o000 });
    try {
      const { answer } = await place.look();
      assert.deepEqual(reasons(answer, 'folder', closed), ['not-readable']);
      assertOnlyThere(repositoryAt(answer, repo), {});
    } finally {
      fs.chmodSync(closed, 0o700);
    }
  });

  test('a folder that is not there is named, and an empty one gives an empty list', async (t) => {
    const place = await makePlace(t);
    const missing = place.at('not there');

    const { answer } = await place.look({ folders: [missing, place.work] });

    assert.deepEqual(answer.repositories, []);
    assert.deepEqual(reasons(answer, 'folder', missing), ['not-there']);
    assert.deepEqual(reasons(answer, 'folder', place.work), []);
  });

  test('no git: the repositories are not known, and the agents are still told', async (t) => {
    const place = await makePlace(t);
    await place.cloned();
    place.orca({ agents: agentsOfOrca([agentOfOrca()]) });

    const { answer } = await place.look({ env: { PATH: place.pathWithout('git') } });

    assert.equal(answer.repositories, null);
    assert.deepEqual(reasons(answer, 'repositories'), ['no-git']);
    assert.equal(answer.agents?.length, 1);
  });
});

describe('the script: a step that fails never leads to "clean"', { concurrency: 8 }, () => {
  /**
   * One of each kind of work that would be lost, with the detached checkout outside the searched
   * folder, and beside it a clean clone. GitHub is ahead of both, so something has to be fetched.
   */
  async function withWork(place) {
    const { repo, other, address } = await place.cloned();
    const clean = await place.clone(address, place.at('workspaces', 'clean'));
    const detached = place.at('elsewhere');
    await place.branch(repo, 'topic');
    await place.git(repo, 'worktree', 'add', '-q', '--detach', detached);
    const loose = await place.commit(detached, 'loose');
    fs.appendFileSync(path.join(repo, 'first.txt'), 'put away\n');
    await place.git(repo, 'stash', 'push', '-q', '-m', 'half done');
    fs.appendFileSync(path.join(repo, 'second.txt'), 'changed\n');
    await place.commit(other, 'ahead');
    await place.git(other, 'push', '-q', 'origin', 'main');
    return { repo, detached, loose, clean };
  }

  /** What is told of the four. */
  function toldOf(answer, { repo, loose }) {
    const repository = answer.repositories?.find((each) => each.path === repo);
    return {
      repository,
      branch: Boolean(repository?.branches.some((each) => each.name === 'topic')),
      loose: Boolean(repository?.looseCommits.some((each) => each.commit === loose)),
      stash: Boolean(repository?.stashes.some((each) => each.message === 'On main: half done')),
      file: Boolean(repository?.worktrees.some((each) => each.path === repo && each.files?.names.includes('second.txt'))),
    };
  }

  /** What is not told of the four is named as not seen, and nothing false is called known. */
  function assertNothingHidden(answer, work, { also = () => false } = {}) {
    const { repository, ...told } = toldOf(answer, work);
    // An entry covers only what its name says: "commits" does not tell that stashes are missing.
    const named = (what, places = [work.repo, work.detached]) =>
      answer.notSeen.some((each) => ([what, 'repository'].includes(each.what) && places.includes(each.where)) || also(each));
    const about = JSON.stringify({ told, repository, notSeen: answer.notSeen });
    assert.ok(told.branch || named('commits'), `the branch is told or named: ${about}`);
    assert.ok(told.loose || named('commits'), `the loose commit is told or named: ${about}`);
    assert.ok(told.stash || named('stashes'), `the stash is told or named: ${about}`);
    assert.ok(told.file || named('files', [work.repo]), `the changed file is told or named: ${about}`);
    if (!told.branch || !told.loose) assert.notEqual(repository?.known, true, `with a commit missing it is not known: ${about}`);

    const clean = answer.repositories?.find((each) => each.path === work.clean);
    if (clean?.known) {
      const { branches, tags, looseCommits } = clean;
      assert.deepEqual({ branches, tags, looseCommits }, { branches: [], tags: [], looseCommits: [] }, 'the clean one has nothing to lose');
    }
    const cleanIsNamed = answer.notSeen.some((each) => each.where === work.clean || also(each));
    assert.ok(clean?.known || cleanIsNamed, `the clean one is known, or it is named: ${JSON.stringify(answer)}`);
  }

  test('no step fails: all four are told, and the clean one is clean', async (t) => {
    const place = await makePlace(t);
    const work = await withWork(place);
    place.breakGit('no-such-command');

    const { answer } = await place.look();

    const { repository, ...told } = toldOf(answer, work);
    assert.deepEqual(told, { branch: true, loose: true, stash: true, file: true });
    assert.equal(repository.known, true);
    assertOnlyThere(repositoryAt(answer, work.clean), {});
  });

  for (const command of [
    'rev-parse', 'worktree', 'status', 'for-each-ref', 'rev-list', 'log', 'reflog', 'stash', 'remote', 'config', 'ls-remote',
    'fetch', 'cat-file',
  ]) {
    test(`git ${command} fails: what is not told is named as not seen`, async (t) => {
      const place = await makePlace(t);
      const work = await withWork(place);
      place.breakGit(command);
      await assert.rejects(place.git(work.repo, '-c', 'color.ui=false', command), { code: 1 }, 'the stand-in fails');

      const { answer } = await place.look();

      assertNothingHidden(answer, work);
    });
  }

  for (const tool of ['grep', 'sed', 'cut', 'awk', 'tr', 'head', 'sort', 'paste']) {
    test(`${tool} fails: what is not told is named as not seen`, async (t) => {
      const place = await makePlace(t);
      const work = await withWork(place);
      place.breakTool(tool);

      const { answer } = await place.look();

      // Without such a tool the search itself can fail: then the whole is named.
      const also = ({ what, where }) =>
        (['everything', 'repositories'].includes(what) && where === null) || (what === 'folder' && where === place.work);
      assertNothingHidden(answer, work, { also });
    });
  }
});

describe('the script: a tool that it needs is missing', () => {
  test('no jq: every part is null, and one entry says why', async (t) => {
    const place = await makePlace(t);
    await place.cloned();
    place.orca({ agents: agentsOfOrca([agentOfOrca()]) });

    const { answer } = await place.look({ env: { PATH: place.pathWithout('jq') } });

    const { repositories, agents, bots, terminals, lastKeyAt, desktop } = answer;
    assert.deepEqual({ repositories, agents, bots, terminals, lastKeyAt, desktop },
      { repositories: null, agents: null, bots: null, terminals: null, lastKeyAt: null, desktop: null });
    assert.deepEqual(answer.notSeen, [{ what: 'everything', where: null, reason: 'no-jq' }]);
  });
});

describe('the script: it changes nothing and tells no secret', { concurrency: 6 }, () => {
  test('no file, branch, remote-tracking branch, setting, index or FETCH_HEAD is changed', async (t) => {
    const place = await makePlace(t);
    const { repo, bare, other } = await place.cloned();
    place.orca();
    await place.branch(repo, 'topic');
    await place.git(repo, 'push', '-q', 'origin', 'topic');
    // What a plain `git fetch` or `git status` would write: a branch gone on GitHub, new commits
    // and tags there, a setting that prunes, and an index that no longer fits the times of the files.
    await place.git(bare, 'branch', '-q', '-D', 'topic');
    await place.commit(other, 'ahead');
    await place.git(other, 'tag', 'new-on-github');
    await place.git(other, 'push', '-q', '--tags', 'origin', 'main');
    fs.appendFileSync(place.settings, '[fetch]\n\tprune = true\n\tpruneTags = true\n\twriteCommitGraph = true\n');
    await place.git(repo, 'worktree', 'add', '-q', place.at('elsewhere'));
    fs.writeFileSync(path.join(repo, 'new'), 'new');
    fs.appendFileSync(path.join(repo, 'first.txt'), 'changed\n');
    fs.utimesSync(path.join(repo, 'second.txt'), 1_700_000_000, 1_700_000_000);
    const before = everyFile(place.root);

    const { answer } = await place.look({ folders: [place.work, place.home] });

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(everyFile(place.root), before);
  });

  test('no hook and no fsmonitor of a repository is run', async (t) => {
    const place = await makePlace(t);
    const { repo, other } = await place.cloned();
    const ran = place.at('ran');
    const planted = place.program(place.at('planted'), `echo "$0 $*" >> '${ran}'`);
    const hooks = [
      'reference-transaction', 'post-index-change', 'pre-auto-gc', 'post-checkout', 'post-merge', 'post-rewrite', 'fsmonitor-watchman',
    ];
    await place.commit(other, 'ahead');
    await place.git(other, 'push', '-q', 'origin', 'main');
    await place.branch(repo, 'topic');
    fs.appendFileSync(path.join(repo, 'first.txt'), 'changed\n');
    fs.mkdirSync(path.join(repo, '.git/hooks'), { recursive: true });
    for (const hook of hooks) fs.copyFileSync(planted, path.join(repo, '.git/hooks', hook));
    await place.git(repo, 'config', 'core.fsmonitor', planted);
    fs.rmSync(ran, { force: true });

    const { answer } = await place.look();

    const repository = repositoryAt(answer, repo);
    assertOnlyThere(repository, { branches: [{ name: 'topic', commits: 1, checkedOut: false }] });
    assert.deepEqual(repository.worktrees[0].files, { count: 1, names: ['first.txt'] });
    assert.equal(fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8') : '', '', 'nothing planted was run');
  });

  test('user names, passwords and tokens in the address of a remote are nowhere in the output', async (t) => {
    const place = await makePlace(t);
    const secrets = [madeUpToken('ghp_'), madeUpToken('github_pat_'), `plain${mixed(24, 5)}`];
    const repos = [];
    for (const [i, secret] of secrets.entries()) {
      const { address } = i === 0 ? await place.onGitHub() : { address: 'https://github.com/o/r.git' };
      const repo = await place.clone(address, place.at('workspaces', `r${i}`));
      // The first one is reached, the others are not: an error of git can hold the address too.
      if (i === 0) {
        await place.git(repo, 'config', '--global', `url.${place.github}/.insteadOf`, 'https://github.com/');
        await place.git(repo, 'config', '--global', '--add', `url.${place.github}/.insteadOf`, `https://octo-user-name:${secret}@github.com/`);
      }
      await place.git(repo, 'remote', 'set-url', 'origin', `https://octo-user-name:${secret}@github.com/o/r.git${i === 2 ? `?key=${secret}#${secret}` : ''}`);
      repos.push(repo);
    }

    const { answer, output } = await place.look();

    for (const repo of repos) assert.equal(repositoryAt(answer, repo).remotes[0].address, 'github.com/o/r.git');
    assert.equal(repositoryAt(answer, repos[0]).known, true, 'the first one was reached');
    assertNothingOf([...secrets, 'octo-user-name'], output, 'the output');
  });

  test('tokens in names of branches, tags and files and in stash messages are taken out, and what is there is still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const token = madeUpToken('ghp_');
    const mine = `made-up-${mixed(20)}`;
    await place.branch(repo, `topic-${token}`);
    await place.branch(repo, `topic-${mine}`);
    await place.git(repo, 'switch', '-q', '--detach');
    await place.commit(repo, 'a');
    await place.git(repo, 'tag', `v1-${token}`);
    await place.git(repo, 'switch', '-q', 'main');
    for (const kind of TOKEN_KINDS) {
      fs.appendFileSync(path.join(repo, 'first.txt'), 'changed\n');
      await place.git(repo, 'stash', 'push', '-q', '-m', `with ${madeUpToken(kind)} in it`);
    }
    fs.writeFileSync(path.join(repo, `file ${token}`), '');

    const { answer, output } = await place.look({ env: { GH_TOKEN: mine, GITHUB_TOKEN: `other-${mixed(20, 9)}` } });

    const repository = repositoryAt(answer, repo);
    assert.equal(repository.branches.length, 2);
    assert.equal(repository.tags.length, 1);
    assert.equal(repository.stashes.length, TOKEN_KINDS.length);
    for (const { message } of repository.stashes) assert.match(message, /^On main: with .* in it$/);
    assert.equal(repository.worktrees[0].files.count, 1);
    assertNothingOf([mine, ...TOKEN_KINDS.map(madeUpToken)], output, 'the output');
  });
});

describe('the script: agents and bots of Orca', { concurrency: 6 }, () => {
  const byAddress = (agents) =>
    agents.map(({ name, ...rest }) => rest).sort((a, b) => (a.address < b.address ? -1 : 1));

  test('each agent with its own state, whatever the workspace as a whole says', async (t) => {
    const place = await makePlace(t);
    // From a real answer: the workspace said "permission" while one agent worked.
    place.orca({
      agents: agentsOfOrca([
        { agentType: 'codex', address: 'term_10000000-0000-4000-8000-000000000001', state: 'done', stateStartedAt: 1797967833000, hasLivePty: true, programStatus: { state: 'done' }, toolName: null, conversationName: 'codex' },
        agentOfOrca({ address: 'orca_session_id:d0000000-0000-4000-8000-000000000002', toolName: 'Bash' }),
        agentOfOrca({ state: 'waiting', stateStartedAt: 1797967895000 }),
      ]),
    });

    const { answer } = await place.look();

    // 1797967822 seconds after 1970 is 2026-12-22, 19:30:22 UTC.
    assert.deepEqual(byAddress(answer.agents).map((agent) => ({ ...agent, since: new Date(agent.since).toISOString() })), [
      { tool: 'claude', state: 'waiting', since: '2026-12-22T19:31:35.000Z', confirmed: true, workspace: '/workspaces/x', address: 'orca_session_id:80000000-0000-4000-8000-000000000003' },
      { tool: 'claude', state: 'working', since: '2026-12-22T19:30:22.000Z', confirmed: true, workspace: '/workspaces/x', address: 'orca_session_id:d0000000-0000-4000-8000-000000000002' },
      { tool: 'codex', state: 'done', since: '2026-12-22T19:30:33.000Z', confirmed: true, workspace: '/workspaces/x', address: 'term_10000000-0000-4000-8000-000000000001' },
    ]);
    assert.deepEqual(reasons(answer, 'agents'), []);
  });

  test('agents of all workspaces are told; a state that nobody knows is "unknown", and a missing time is null', async (t) => {
    const place = await makePlace(t);
    const states = ['blocked', 'asleep', undefined];
    place.orca({
      agents: answerOfOrca({
        worktrees: states.map((state, i) => ({ path: `/workspaces/${i}`, status: 'done', agents: [agentOfOrca({ address: `orca_session_id:${i}`, state, stateStartedAt: undefined })] })),
        totalCount: 3,
        truncated: false,
      }),
    });

    const { answer } = await place.look();

    assert.deepEqual(byAddress(answer.agents).map((agent) => [agent.workspace, agent.state, agent.since]), [
      ['/workspaces/0', 'blocked', null],
      ['/workspaces/1', 'unknown', null],
      ['/workspaces/2', 'unknown', null],
    ]);
  });

  test('a state that Orca only remembers from before a restart is not confirmed', async (t) => {
    const place = await makePlace(t);
    place.orca({
      agents: agentsOfOrca([
        agentOfOrca({ address: 'orca_session_id:a', restoredUnconfirmed: true }),
        agentOfOrca({ address: 'orca_session_id:b', restoredUnconfirmed: false }),
      ]),
    });

    const { answer } = await place.look();

    assert.deepEqual(byAddress(answer.agents).map((agent) => [agent.state, agent.confirmed]), [['working', false], ['working', true]]);
  });

  test('a shortened list is given, and it is told that it is shortened', async (t) => {
    const place = await makePlace(t);
    place.orca({ agents: agentsOfOrca([agentOfOrca()], { totalCount: 90, truncated: true }) });

    const { answer } = await place.look();

    assert.equal(answer.agents?.length, 1);
    assert.deepEqual(reasons(answer, 'agents'), ['list-shortened']);
  });

  test('the bots that live there are named, and those of paired servers and computers are not', async (t) => {
    const place = await makePlace(t);
    const bot = (id, name, more = {}) => ({ id, name, agent: 'claude', paused: false, specialty: '', linked: [], ...more });
    place.orca({
      bots: answerOfOrca({
        bots: [
          bot('id-1', 'lives here'),
          bot('id-2', 'on-a-paired-server', { server: { name: 'the big one', on: true } }),
          bot('id-3', 'paused "one"', { agent: 'codex', paused: true }),
        ],
        clients: [{ name: 'a laptop', onClient: true, bots: [{ id: 'id-4', name: 'on-a-paired-computer' }] }],
      }),
    });

    const { answer, output } = await place.look();

    assert.deepEqual(byName(answer.bots), [
      { name: 'lives here', id: 'id-1', agent: 'claude', paused: false },
      { name: 'paused "one"', id: 'id-3', agent: 'codex', paused: true },
    ]);
    assert.doesNotMatch(output, /on-a-paired|the big one|a laptop/);
    assert.deepEqual(reasons(answer, 'bots'), []);
  });

  test('no agents and no bots: empty lists, and nothing is "not seen"', async (t) => {
    const place = await makePlace(t);
    place.orca();

    const { answer } = await place.look();

    assert.deepEqual([answer.agents, answer.bots], [[], []]);
    assert.deepEqual([...reasons(answer, 'agents'), ...reasons(answer, 'bots')], []);
  });

  test('no orca: agents and bots are not known, and the repositories are still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();

    const { answer } = await place.look();

    assert.deepEqual([answer.agents, answer.bots], [null, null]);
    assert.deepEqual([reasons(answer, 'agents'), reasons(answer, 'bots')], [['orca-not-there'], ['orca-not-there']]);
    assertOnlyThere(repositoryAt(answer, repo), {});
  });

  test('orca fails for one part: that one is not known, the other is told', async (t) => {
    const place = await makePlace(t);
    const fails = { sh: 'echo "the server does not answer" >&2; exit 1' };
    place.orca({ agents: fails });
    const { answer: noAgents } = await place.look();
    place.orca({ agents: agentsOfOrca([agentOfOrca()]), bots: fails });
    const { answer: noBots } = await place.look();

    assert.deepEqual([noAgents.agents, noAgents.bots], [null, []]);
    assert.deepEqual([reasons(noAgents, 'agents'), reasons(noAgents, 'bots')], [['orca-gave-no-answer'], []]);
    assert.deepEqual([noBots.agents?.length, noBots.bots], [1, null]);
    assert.deepEqual([reasons(noBots, 'agents'), reasons(noBots, 'bots')], [[], ['orca-gave-no-answer']]);
  });

  test('an orca that hangs is ended, and the rest is still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const h = place.hang();
    place.orca({ agents: { sh: h.sh } });

    const running = place.look({ seconds: 10 });
    const worktreeCall = await place.timeout.waitForCall(
      (c) => c.argv.includes('worktree') && c.argv.includes('ps'),
      'orca worktree ps',
      { while: running },
    );
    assert.equal(worktreeCall.duration, 2, 'worktree ps gets share = 10 / 5 = 2');
    assert.equal(worktreeCall.grace, 2, 'timeout uses -k 2');
    await h.waitReady(1, { while: running });
    await place.timeout.expire(worktreeCall);

    const listCall = await place.timeout.waitForCall(
      (c) => c.argv.includes('agent') && c.argv.includes('list'),
      'orca agent list',
      { while: running },
    );
    assert.equal(listCall.duration, 2, 'agent list gets share = 10 / 5 = 2');
    assert.equal(listCall.grace, 2, 'timeout uses -k 2');
    await h.waitReady(2, { while: running });
    await place.timeout.expire(listCall);

    const { answer } = await running;

    const findCall = place.timeout.calls().find((c) => c.argv[0] === 'find');
    assert.equal(findCall?.duration, 6, 'find is clamped to the remaining 6s after two 2s orca timeouts');
    assert.equal(answer.agents, null);
    assert.deepEqual(reasons(answer, 'agents'), ['timed-out']);
    assert.deepEqual(answer.bots, []);
    assertOnlyThere(repositoryAt(answer, repo), {});
    await h.assertEnded('hanging orca');
  });

  test('an orca that does not want to end is ended too, and what it started, and the rest is still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();
    const stubborn = place.stubborn();
    const h = place.hang();
    // The second list hangs the plain way, so that only one of the two waits for the KILL.
    place.orca({ agents: { sh: stubborn.sh }, list: { sh: h.sh } });

    const running = place.look({ seconds: 10 });
    const worktreeCall = await place.timeout.waitForCall(
      (c) => c.argv.includes('worktree') && c.argv.includes('ps'),
      'orca worktree ps',
      { while: running },
    );
    assert.equal(worktreeCall.duration, 2, 'worktree ps gets share = 10 / 5 = 2');
    assert.equal(worktreeCall.grace, 2, 'timeout uses -k 2');
    const proc = await stubborn.waitReady(1, { while: running });
    await place.timeout.expire(worktreeCall);
    await proc.waitForTerm({ while: running });
    assert.ok(isAlive(proc.pid), 'stubborn orca ignored TERM');
    assert.ok(isAlive(proc.grandchildPid), 'stubborn orca grandchild still runs after TERM');
    await place.timeout.killAfterGrace(worktreeCall);

    const listCall = await place.timeout.waitForCall(
      (c) => c.argv.includes('agent') && c.argv.includes('list'),
      'orca agent list',
      { while: running },
    );
    assert.equal(listCall.duration, 2, 'agent list gets share = 10 / 5 = 2');
    assert.equal(listCall.grace, 2, 'timeout uses -k 2');
    await h.waitReady(1, { while: running });
    await place.timeout.expire(listCall);

    const { answer } = await running;

    assert.equal(answer.agents, null);
    assert.deepEqual(reasons(answer, 'agents'), ['timed-out']);
    assert.deepEqual(answer.bots, []);
    assertOnlyThere(repositoryAt(answer, repo), {});
    await stubborn.assertEnded('stubborn orca');
    await h.assertEnded('hanging agent list');
    const findCall = place.timeout.calls().find((c) => c.argv[0] === 'find');
    assert.equal(findCall?.duration, 4, 'find is clamped to the remaining 4s after 4s stubborn timeout and 2s list timeout');
  });

  test('an orca that returns 124 or 137 by itself is no timeout: what it started on purpose is left running', async (t) => {
    const place = await makePlace(t);
    for (const code of [124, 137]) {
      // It leaves a helper behind, with none of its streams, and ends at once with that code.
      const kept = place.kept(code);
      place.orca({ agents: { sh: kept.sh } });

      // Real-clock path (same as a Codespace when CODESPACES_FOR_ORCA_CLOCK is empty) with the default budget.
      const { answer } = await place.look({ seconds: 3600, env: { CODESPACES_FOR_ORCA_CLOCK: '' } });

      const calls = place.timeout.calls();
      assert.ok(calls.length > 0 && calls.every((c) => !c.termed && !c.killed), `exit code ${code}: timeout did not fire`);
      assert.equal(place.timeout.readClock(), 0, `exit code ${code}: timeout did not advance clock`);
      assert.equal(answer.agents, null, `exit code ${code}`);
      assert.deepEqual(reasons(answer, 'agents'), ['timed-out'], `exit code ${code}`);
      assert.deepEqual(answer.bots, [], `exit code ${code}`);
      kept.assertAlive(2, `exit code ${code}: both lists were asked`);
      kept.kill();
    }
  });

  // Real-clock wait (lower bound only, zero upper bound): exercises core/check.sh's
  // real-clock whole-look deadline under a 1s limit; a slow start before the first call
  // still passes because the script cuts off worktree ps and agent list alike.
  test('real clock: further commands stop once the 1s whole-look limit passes', async (t) => {
    const place = await makePlace(t);
    const firstHang = place.hang();
    const secondHang = place.hang();
    place.orca({ agents: { sh: firstHang.sh }, list: { sh: secondHang.sh } });

    const launchedAt = Date.now();
    const running = place.look({ seconds: 1, env: { CODESPACES_FOR_ORCA_CLOCK: '' } });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });

    const handled = new Set();
    const spuriousSecond = new Set();
    while (!settled) {
      const next = await until(() => {
        const call = place.timeout.calls().find(
          (c) => !handled.has(c.id) && (
            (c.argv.includes('worktree') && c.argv.includes('ps')) ||
            (c.argv.includes('agent') && c.argv.includes('list'))
          ),
        );
        if (call) return call;
        return settled ? 'done' : null;
      }, 'worktree ps, spurious agent list, or end of core/check.sh');
      if (next === 'done') break;
      handled.add(next.id);
      if (next.argv.includes('worktree') && next.argv.includes('ps')) {
        assert.equal(next.duration, 1, 'worktree ps gets 1s under CHECK_SECONDS=1');
        assert.equal(next.grace, 2, 'timeout uses -k 2');
        await firstHang.waitReady(1, { while: running });
        const callStartedAt = Date.now();
        await until(() => {
          assert.ok(!settled, 'core/check.sh ended before worktree ps was expired');
          const now = Date.now();
          return now - callStartedAt >= 1500 && now - launchedAt >= 1500;
        }, 'real clock to pass the 1s whole-look limit');
        await place.timeout.expire(next);
      } else {
        spuriousSecond.add(next.id);
        await place.timeout.expire(next);
      }
    }

    const { answer } = await running;

    assert.equal(answer.agents, null);
    assert.deepEqual(reasons(answer, 'agents'), ['timed-out']);
    assert.equal(spuriousSecond.size, 0, 'whole look budget exhausted: agent list must not start under timeout');
    assert.equal(secondHang.count(), 0, 'agent list was cut off by real-clock deadline');
    if (firstHang.count() > 0) await firstHang.assertEnded('hanging worktree ps');
  });

  // Real-clock wait (lower bound only, no short whole-budget upper bound): exercises
  // core/check.sh's SECONDS/EPOCHREALTIME ran_out check and process-group kill using
  // the 1s per-call step seam with the default 3600s whole-look budget.
  test('real clock: a stubborn orca is ended with its grandchild after a 1s step timeout', async (t) => {
    const place = await makePlace(t);
    const stubborn = place.stubborn();
    place.orca({ agents: { sh: stubborn.sh }, list: agentList([]) });

    const running = place.look({ env: { CODESPACES_FOR_ORCA_CLOCK: '', CODESPACES_FOR_ORCA_STEP_SECONDS: '1' } });
    let settled = false;
    running.then(() => { settled = true; }, () => { settled = true; });

    const call = await place.timeout.waitForCall(
      (c) => c.argv.includes('worktree') && c.argv.includes('ps'),
      'orca worktree ps',
      { while: running },
    );
    assert.equal(call.duration, 1, 'worktree ps gets 1s from CODESPACES_FOR_ORCA_STEP_SECONDS=1');
    assert.equal(call.grace, 2, 'timeout uses -k 2');
    const proc = await stubborn.waitReady(1, { while: running });
    const callStartedAt = Date.now();

    await until(() => {
      assert.ok(!settled, 'core/check.sh ended before worktree ps was expired');
      return Date.now() - callStartedAt >= 1500;
    }, 'real clock to pass the 1s step limit');

    await place.timeout.expire(call);
    await proc.waitForTerm({ while: running });
    assert.ok(isAlive(proc.pid), 'stubborn orca ignored TERM');
    assert.ok(isAlive(proc.grandchildPid), 'stubborn orca grandchild still runs after TERM');
    await place.timeout.killAfterGrace(call);

    const { answer } = await running;

    assert.deepEqual(reasons(answer, 'agents'), ['timed-out']);
    assert.deepEqual(answer.bots, []);
    await stubborn.assertEnded('stubborn orca');
  });

  test('an answer of orca that is not understood is never taken for "no agents" or "no bots"', async (t) => {
    const place = await makePlace(t);
    const notUnderstood = [
      'No agents.', '', '[]', 'null', '{"ok":true,"result":{"wor',
      { ok: true }, { ok: true, result: null }, { ok: false, error: { message: 'no' } },
      answerOfOrca({ worktrees: null, bots: null }),
      answerOfOrca({ worktrees: { count: 0 }, bots: { count: 0 } }),
      answerOfOrca({ worktrees: [{ path: '/workspaces/x', agents: 'two' }], bots: ['a', 'b'] }),
    ];
    for (const said of notUnderstood) {
      place.orca({ agents: said, bots: said });
      const { answer } = await place.look();
      for (const part of ['agents', 'bots']) {
        const about = `${part} after ${JSON.stringify(said)}`;
        assert.equal(answer[part], null, about);
        // An empty answer or `ok: false` can also be called no answer.
        const reason = reasons(answer, part);
        assert.equal(reason.length, 1, about);
        assert.ok(['answer-not-understood', 'orca-gave-no-answer'].includes(reason[0]), `${about}: ${reason}`);
      }
    }
  });

  test('a workspace without a list of agents, or a bot without an id or a name, is not understood', async (t) => {
    const place = await makePlace(t);
    const good = { path: '/workspaces/good', agents: [agentOfOrca()] };
    const bot = { id: 'id-1', name: 'lives here', agent: 'claude', paused: false, linked: [] };
    const cases = [
      ['agents', [{ path: '/workspaces/x' }, { path: '/workspaces/x', agents: null }]
        .map((workspace) => answerOfOrca({ worktrees: [good, workspace], totalCount: 2, truncated: false }))],
      ['bots', [{ id: undefined }, { id: 7 }, { name: undefined }, { name: null }]
        .map((wrong) => answerOfOrca({ bots: [bot, { ...bot, ...wrong }], clients: [] }))],
    ];
    for (const [part, answers] of cases) {
      const other = part === 'agents' ? 'bots' : 'agents';
      for (const said of answers) {
        place.orca({ [part]: said });
        const { answer } = await place.look();
        assert.equal(answer[part], null, JSON.stringify(said));
        assert.deepEqual(reasons(answer, part), ['answer-not-understood']);
        assert.deepEqual(answer[other], [], 'the other part is told');
      }
    }
  });

  test('the name of an agent is that of its conversation, else its display name, else null', async (t) => {
    const place = await makePlace(t);
    const names = [{ conversationName: 'fix the "login"', displayName: 'Claude 1' }, { conversationName: null, displayName: 'Claude 2' }, {}];
    place.orca({ agents: agentsOfOrca(names.map((more, i) => agentOfOrca({ address: `orca_session_id:${i}`, ...more }))) });

    const { answer } = await place.look();

    const told = Object.fromEntries((answer.agents ?? []).map(({ address, name }) => [address, name]));
    assert.deepEqual(told, { 'orca_session_id:0': 'fix the "login"', 'orca_session_id:1': 'Claude 2', 'orca_session_id:2': null });
  });

  test('a long name of an agent is cut to 100 characters, and no piece of a token is left at the cut', async (t) => {
    const place = await makePlace(t);
    const token = madeUpToken('ghp_');
    const long = [`${'文ß'.repeat(50)}more`, `${'x '.repeat(40)}${token}`];
    place.orca({ agents: agentsOfOrca(long.map((conversationName, i) => agentOfOrca({ address: `orca_session_id:${i}`, conversationName }))) });

    const { answer, output } = await place.look();

    const [first, second] = [...answer.agents].sort((a, b) => (a.address < b.address ? -1 : 1)).map((agent) => agent.name);
    for (const name of [first, second]) assert.ok([...name].length <= 100, `${[...name].length} characters`);
    assert.ok(first.startsWith('文ß'.repeat(45)), `the beginning stays: ${first}`);
    assert.ok(second.startsWith('x '.repeat(35)), `the beginning stays: ${second}`);
    assertNothingOf(token, output, 'the output');
  });

  test('an orca that reads its standard input does not swallow the rest of the script', async (t) => {
    const place = await makePlace(t);
    const file = place.at('agents.json');
    fs.writeFileSync(file, JSON.stringify(agentsOfOrca([agentOfOrca()])));
    place.orca({ agents: { sh: `cat > /dev/null; cat '${file}'` } });

    const { answer } = await place.look();

    assert.equal(answer.agents?.length, 1);
    assert.deepEqual(answer.bots, []);
  });

  test('tokens in what orca says are taken out', async (t) => {
    const place = await makePlace(t);
    const token = madeUpToken('gho_');
    place.orca({
      agents: agentsOfOrca([agentOfOrca({ conversationName: `use ${token}` })]),
      bots: answerOfOrca({ bots: [{ id: 'id-1', name: `bot ${token}`, agent: 'claude', paused: false, linked: [] }], clients: [] }),
    });

    const { answer, output } = await place.look();

    assert.deepEqual([answer.agents?.length, answer.bots?.length], [1, 1]);
    assertNothingOf(token, output, 'the output');
  });
});

describe('the script: agents in workspaces that the sidebar of Orca hides', { concurrency: 6 }, () => {
  /** What is told of an agent that only `agent list` has. */
  const told = (more = {}) => ({ tool: 'claude', name: null, state: 'working', since: null, confirmed: null, workspace: null, address: null, ...more });
  const byState = (agents) => [...agents].sort((a, b) => (a.state < b.state ? -1 : 1));

  test('an agent there is told, and what the second list does not say is null, not a guess', async (t) => {
    const place = await makePlace(t);
    const [agents, list] = withHidden(agentsOfOrca([agentOfOrca({ state: 'waiting', conversationName: 'shown' })]),
      listedAgent({ paneKey: 'hidden-tab:1', title: 'fix the "login"', lastAssistantMessage: 'the last words of the agent' }),
      listedAgent({ paneKey: 'hidden-tab:2', agent: 'codex', state: 'done' }),
      listedAgent({ paneKey: 'hidden-tab:3', agent: null, state: 'blocked', kind: 'chat', orcaSessionId: '80000000-0000-4000-8000-000000000003' }),
      listedAgent({ paneKey: 'hidden-tab:4', state: 'zzz: a new word' }));
    list.result.agents[0].lastAssistantMessage = 'the last words of the agent';
    place.orca({ agents, list });

    const { answer, output } = await place.look();

    assert.deepEqual(byState(answer.agents ?? []), [
      told({ tool: 'unknown', state: 'blocked' }),
      told({ tool: 'codex', state: 'done' }),
      told({ state: 'unknown' }),
      // From the first list, which says more, and not a second time.
      { tool: 'claude', name: 'shown', state: 'waiting', since: '2026-12-22T19:30:22Z', confirmed: true, workspace: '/workspaces/x', address: agentOfOrca().address },
      told({ name: 'fix the "login"' }),
    ]);
    assert.deepEqual(reasons(answer, 'agents'), []);
    assert.doesNotMatch(output, /the last words/, 'the last message of an agent stands nowhere');
  });

  test('the title of an agent there is cut to 100 characters, and no piece of a token is left', async (t) => {
    const place = await makePlace(t);
    const token = madeUpToken('ghp_');
    const [agents, list] = withHidden(agentsOfOrca([]), listedAgent({ title: `${'x '.repeat(40)}${token}` }));
    place.orca({ agents, list });

    const { answer, output } = await place.look();

    assert.equal(answer.agents?.length, 1);
    assert.ok(answer.agents[0].name.startsWith('x '.repeat(35)) && answer.agents[0].name.length <= 100, answer.agents[0].name);
    assertNothingOf(token, output, 'the output');
  });

  const shown = agentsOfOrca([agentOfOrca()]);
  const both = {
    'worktree ps': { part: 'agents', good: shown, states: [['working', true]] },
    'agent list': { part: 'list', good: agentList([listedAgent({ state: 'waiting' })]), states: [['waiting', null]] },
  };
  const statesOf = (answer) => answer.agents?.map(({ state, confirmed }) => [state, confirmed]);
  for (const [failing, other] of [['worktree ps', 'agent list'], ['agent list', 'worktree ps']]) {
    const answers = (bad) => ({ [both[failing].part]: bad, [both[other].part]: both[other].good });

    test(`no usable answer to "${failing}": the agents of "${other}" are told, and that others can be missing`, async (t) => {
      const place = await makePlace(t);
      for (const [what, bad] of Object.entries(notUsable(both[failing].good))) {
        place.orca(answers(bad));
        const { answer } = await place.look();
        assert.deepEqual(statesOf(answer), both[other].states, what);
        const said = reasons(answer, 'agents');
        assert.equal(said.length, 1, `${what}: ${JSON.stringify(answer.notSeen)}`);
        assert.ok(['answer-not-understood', 'orca-gave-no-answer'].includes(said[0]), `${what}: ${said}`);
        assert.deepEqual(answer.bots, [], 'the bots are still told');
      }
    });

    test(`"${failing}" is cut off: the agents of both are told, and that the list is shortened`, async (t) => {
      const place = await makePlace(t);
      const { good } = both[failing];
      place.orca(answers({ ...good, result: { ...good.result, truncated: true } }));

      const { answer } = await place.look();

      assert.deepEqual(statesOf(answer)?.sort(), [['waiting', null], ['working', true]]);
      assert.deepEqual(reasons(answer, 'agents'), ['list-shortened']);
    });

    test(`"${failing}" hangs: it is ended, and the agents of "${other}" and the bots are told`, async (t) => {
      const place = await makePlace(t);
      const h = place.hang();
      place.orca(answers({ sh: h.sh }));
      const [firstWord, secondWord] = failing.split(' ');

      const running = place.look({ seconds: 10 });
      const call = await place.timeout.waitForCall(
        (c) => c.argv.includes(firstWord) && c.argv.includes(secondWord),
        `orca ${failing}`,
        { while: running },
      );
      assert.equal(call.duration, 2, `${failing} gets share = 10 / 5 = 2`);
      assert.equal(call.grace, 2, 'timeout uses -k 2');
      await h.waitReady(1, { while: running });
      await place.timeout.expire(call);

      const { answer } = await running;

      const findCall = place.timeout.calls().find((c) => c.argv[0] === 'find');
      assert.equal(findCall?.duration, 8, 'find is clamped to the remaining 8s after the 2s orca timeout');
      assert.deepEqual(statesOf(answer), both[other].states);
      assert.deepEqual(reasons(answer, 'agents'), ['timed-out']);
      assert.deepEqual(answer.bots, []);
      await h.assertEnded(`hanging orca ${failing}`);
    });
  }

  test('both lists fail, each in its own way: the agents are not known, and both reasons are told', async (t) => {
    const place = await makePlace(t);
    place.orca({ agents: { sh: 'exit 1' }, list: 'No agents.' });

    const { answer } = await place.look();

    assert.equal(answer.agents, null);
    assert.deepEqual(reasons(answer, 'agents').sort(), ['answer-not-understood', 'orca-gave-no-answer']);
  });
});

describe('the script: terminals', { concurrency: 4 }, () => {
  it('a system without /proc: terminals are not known, and it is told', { skip: linux && 'this is Linux' }, async (t) => {
    const place = await makePlace(t);
    const { answer } = await place.look();
    assert.deepEqual([answer.terminals, answer.lastKeyAt], [null, null]);
    assert.deepEqual(reasons(answer, 'terminals'), ['not-on-this-system']);
  });

  const terminalOf = (answer, { device }) => {
    const found = (answer.terminals ?? []).filter((each) => each.device === device);
    assert.equal(found.length, 1, `${device} is told once: ${JSON.stringify(answer.terminals)}`);
    return found[0];
  };
  const agentIn = ({ address }) => agentOfOrca({ agentType: 'codex', address, state: 'done', hasLivePty: true });

  onLinux("Orca's terminals are told with their address, and whether an agent runs in them", async (t) => {
    const place = await makePlace(t);
    const startedAt = Date.now();
    const [withAgent, plain, other] = [await openTerminal(t, newAddress()), await openTerminal(t, newAddress()), await openTerminal(t)];
    place.orca({ agents: agentsOfOrca([agentIn(withAgent)]) });

    const { answer } = await place.look();
    const endedAt = Date.now();

    const shown = (terminal) => {
      const { lastReadAt, ...rest } = terminalOf(answer, terminal);
      const at = Date.parse(lastReadAt);
      assert.ok(
        startedAt - 1000 <= at && at <= endedAt + 1000,
        `a time between ${new Date(startedAt - 1000).toISOString()} and ${new Date(endedAt + 1000).toISOString()}: ${lastReadAt}`,
      );
      return rest;
    };
    assert.deepEqual(shown(withAgent), { device: withAgent.device, orca: true, address: withAgent.address, agent: true, tool: 'codex', program: null });
    assert.deepEqual(shown(plain), { device: plain.device, orca: true, address: plain.address, agent: false, tool: null, program: false });
    assert.deepEqual(shown(other), { device: other.device, orca: false, address: null, agent: null, tool: null, program: null });
    assert.deepEqual(reasons(answer, 'terminals'), []);
  });

  onLinux("a key moves the read time of its terminal, and the last key is the newest of Orca's terminals", async (t) => {
    const place = await makePlace(t);
    const typed = await openTerminal(t, newAddress());
    place.orca();
    const { answer: before } = await place.look();
    const first = Date.parse(terminalOf(before, typed).lastReadAt);

    // Linux moves the time only in steps of about 8 seconds.
    const after = await until(async () => {
      typed.type('x\n');
      const { answer } = await place.look();
      return Date.parse(terminalOf(answer, typed).lastReadAt) > first && answer;
    }, 'the read time to move');

    const newest = Math.max(...after.terminals.filter((each) => each.orca === true).map((each) => Date.parse(each.lastReadAt)));
    assert.equal(Date.parse(after.lastKeyAt), newest);
  });

  onLinux('a program with a strange name does not disturb the terminals', async (t) => {
    const place = await makePlace(t);
    const strange = place.at(STRANGE_NAME);
    fs.copyFileSync('/bin/bash', strange);
    const [beside, plain] = [await openTerminal(t, newAddress(), { beside: strange }), await openTerminal(t, newAddress())];
    const [atPrompt, inFront] = [await openTerminal(t, newAddress(), { shell: strange }), await openTerminal(t, newAddress(), { shell: strange })];
    await inFront.start({ name: STRANGE_NAME });
    place.orca({ agents: agentsOfOrca([agentIn(beside)]) });

    const { answer } = await place.look();

    for (const [terminal, agent, tool, program] of [
      [beside, true, 'codex', null], [plain, false, null, false], [atPrompt, false, null, false], [inFront, false, null, true],
    ]) {
      const { lastReadAt, ...rest } = terminalOf(answer, terminal);
      assert.deepEqual(rest, { device: terminal.device, orca: true, address: terminal.address, agent, tool, program });
    }
  });

  onLinux('whether an agent or another program runs in a terminal is not known when the agents are not, or when Orca does not say where one is', async (t) => {
    const place = await makePlace(t);
    const terminal = await openTerminal(t, newAddress(), { shell: 'bash' });
    await terminal.start();
    const { answer: noOrca } = await place.look();
    const nowhere = { ...agentIn({ address: null }), paneKey: null };
    place.orca({ agents: agentsOfOrca([nowhere]) });
    const { answer: alive } = await place.look();
    place.orca({ agents: agentsOfOrca([{ ...nowhere, hasLivePty: undefined }]) });
    const { answer: perhapsAlive } = await place.look();

    for (const answer of [noOrca, alive, perhapsAlive]) {
      const { orca, agent, tool, program } = terminalOf(answer, terminal);
      assert.deepEqual({ orca, agent, tool, program }, { orca: true, agent: null, tool: null, program: null });
    }
  });

  const told = (answer, terminals) => terminals.map((terminal) => terminalOf(answer, terminal)).map(({ agent, tool, program }) => [agent, tool, program]);

  onLinux('an agent whose terminal is gone says nothing about the others, also when Orca says that it lives', async (t) => {
    const place = await makePlace(t);
    const terminals = [await openTerminal(t, newAddress(), { shell: 'bash' }), await openTerminal(t, newAddress(), { shell: 'bash' })];
    await terminals[0].start();
    const gone = agentIn({ address: newAddress() });
    for (const [what, agent] of Object.entries({
      'by its address and its pane key': { ...gone, paneKey: 'of the terminal:that is gone' },
      'by its address alone': { ...gone, paneKey: null },
      'by its pane key alone': { ...gone, address: null, paneKey: 'of the terminal:that is gone' },
      'without a name, and Orca says that it has no terminal': { ...gone, address: null, paneKey: null, hasLivePty: false },
    })) {
      place.orca({ agents: agentsOfOrca([agent]) });
      const { answer } = await place.look();
      assert.deepEqual(told(answer, terminals), [[false, null, true], [false, null, false]], what);
    }
  });

  onLinux('a list that is cut off or missing: nothing is known of a terminal, unless its agent is in what is left', async (t) => {
    const place = await makePlace(t);
    const pane = `pane of ${newAddress()}`;
    const terminals = [
      await openTerminal(t, ELSEWHERE, { shell: 'bash', pane }), await openTerminal(t, newAddress(), { shell: 'bash' }),
      await openTerminal(t, newAddress(), { shell: 'bash' }),
    ];
    for (const terminal of terminals.slice(0, 2)) await terminal.start();
    // Beside it one is at work, which does not make the list whole.
    const agents = agentsOfOrca([{ ...agentIn({ address: null }), paneKey: pane }, agentOfOrca()]);
    const list = agentList([listedAgent({ agent: 'codex', state: 'done', paneKey: pane }), listedAgent()]);
    const cutOff = (answer) => ({ ...answer, result: { ...answer.result, truncated: true } });
    for (const [what, answers] of Object.entries({
      'both are cut off': { agents: cutOff(agents), list: cutOff(list) },
      'the first is cut off': { agents: cutOff(agents), list },
      'the second is cut off': { agents, list: cutOff(list) },
      'no first list': { agents: { sh: 'exit 1' }, list },
      'no second list': { agents, list: { sh: 'exit 1' } },
    })) {
      place.orca(answers);
      const { answer } = await place.look();
      assert.deepEqual(told(answer, terminals), [[true, 'codex', null], [null, null, null], [null, null, null]], what);
    }
  });

  onLinux('a terminal is what its first process says, whatever the standard input of that one or of others is', async (t) => {
    const place = await makePlace(t);
    const open = (more) => openTerminal(t, newAddress(), { shell: 'bash', ...more });
    const [inFront, waits, taken, gone] = [await open(), await open(), await open(), await open()];
    await inFront.start(INPUT_ELSEWHERE);
    await waits.start(WAITS_WITH_INPUT_ELSEWHERE);
    await taken.start();
    await gone.start({ behind: '&' });
    await gone.loseFirst();
    // Terminals of somebody else, with Orca's names only in what runs there or reads from there.
    const [below, beside] = [await openTerminal(t, undefined, { shell: 'bash' }), await openTerminal(t, undefined, { shell: 'bash' })];
    const inherited = newAddress();
    await below.start({ before: `ORCA_TERMINAL_HANDLE=${inherited} ORCA_PANE_KEY=${ELSEWHERE}` });
    const apart = [newAddress(), newAddress(), newAddress()];
    openApart(t, apart[0]);
    openApart(t, apart[1], { device: taken.device });
    openApart(t, apart[2], { device: beside.device });
    place.orca();

    const { answer } = await place.look();

    const shown = (terminal) => {
      const { orca, address, agent, tool, program } = terminalOf(answer, terminal);
      return { orca, address, agent, tool, program };
    };
    const own = ({ address }, program) => ({ orca: true, address, agent: false, tool: null, program });
    const nobodys = { orca: null, address: null, agent: null, tool: null, program: null };
    assert.deepEqual(shown(inFront), own(inFront, true), 'the input of the shell is elsewhere, and a program is in front');
    assert.deepEqual(shown(waits), own(waits, false), 'the input of the shell is elsewhere, and it waits');
    assert.deepEqual(shown(taken), own(taken, true), 'a process of another session has it as its input');
    assert.deepEqual(shown(gone), nobodys, 'the first process is gone, and another one lives there');
    for (const terminal of [below, beside]) assert.deepEqual(shown(terminal), { ...nobodys, orca: false }, 'not of Orca');
    for (const address of [inherited, ...apart]) {
      assert.ok(!answer.terminals.some((each) => each.address === address), 'a process without a terminal makes none');
    }
  });

  it('a terminal whose first process does not show its environment: it is not known whose it is', { skip: (!linux && 'only Linux has /proc and /dev/pts') || (isRoot && 'root reads everything') }, async (t) => {
    const place = await makePlace(t);
    const terminal = await openTerminal(t, newAddress(), { shell: closedShell(place.at('closed')) });
    await terminal.start();
    place.orca();

    const { answer } = await place.look();

    const { lastReadAt, ...rest } = terminalOf(answer, terminal);
    assert.deepEqual(rest, { device: terminal.device, orca: null, address: null, agent: null, tool: null, program: null });
  });

  onLinux('an agent tool in front is an agent, whatever the lists of Orca say, and its name comes only from them', async (t) => {
    const place = await makePlace(t);
    const terminals = [];
    for (const options of [{ name: 'claude' }, { name: 'codex', by: 'node' }, { name: 'claude', before: 'exec' }, {}]) {
      const terminal = await openTerminal(t, newAddress(), { shell: 'bash' });
      await terminal.start(options);
      terminals.push(terminal);
    }
    const tools = (last, first = null) => [[true, first, null], [true, null, null], [true, null, null], last];
    const [program, unknown] = [[false, null, true], [null, null, null]];
    for (const [what, answers, expected] of [
      ['no agent is known', {}, tools(program)],
      ['Orca names another tool there', { agents: agentsOfOrca([agentIn(terminals[0])]) }, tools(program, 'codex')],
      ['the lists are cut off', { agents: agentsOfOrca([], { truncated: true }) }, tools(unknown)],
      ['Orca gives no list', { agents: { sh: 'exit 1' } }, tools(unknown)],
    ]) {
      place.orca(answers);
      const { answer } = await place.look();
      assert.deepEqual(told(answer, terminals), expected, what);
    }
  });

  onLinux('an agent in a hidden workspace is found in its terminal by its pane key, and one that ended says nothing about the others', async (t) => {
    const place = await makePlace(t);
    const pane = `pane of ${newAddress()}`;
    const [withAgent, plain] = [await openTerminal(t, ELSEWHERE, { shell: 'bash', pane }), await openTerminal(t, newAddress(), { shell: 'bash' })];
    for (const terminal of [withAgent, plain]) await terminal.start();
    // As after a start of the Codespace: the terminal is gone, and both lists still have its agent.
    const { address, ...ended } = agentOfOrca({ state: 'done', paneKey: `pane of ${newAddress()}` });
    const [agents, list] = withHidden(agentsOfOrca([ended]),
      listedAgent({ agent: 'codex', state: 'waiting', paneKey: pane }), listedAgent({ state: 'done', paneKey: `pane of ${newAddress()}` }));
    place.orca({ agents, list });

    const { answer } = await place.look();

    assert.deepEqual([withAgent, plain].map((terminal) => terminalOf(answer, terminal)).map(({ agent, tool, program }) => [agent, tool, program]),
      [[true, 'codex', null], [false, null, true]]);
  });

  onLinux('a program runs in a terminal while it is in front of the shell, not in the background and not in its place', async (t) => {
    const place = await makePlace(t);
    const open = () => openTerminal(t, newAddress(), { shell: 'bash' });
    const [atPrompt, inFront, behind, instead] = [await open(), await open(), await open(), await open()];
    const end = await inFront.start();
    await behind.start({ behind: '&' });
    await behind.prompt();
    await instead.start({ before: 'exec' });
    place.orca();
    const programs = async () => {
      const { answer } = await place.look();
      return [atPrompt, inFront, behind, instead].map((terminal) => terminalOf(answer, terminal).program);
    };

    assert.deepEqual(await programs(), [false, true, false, false], 'at the prompt, in front, in the background, in place of the shell');

    await end();
    assert.deepEqual(await programs(), [false, false, false, false], 'the one in front has ended');
  });

  onLinux('a program beside an agent, or in a terminal that is not of Orca, is not told as one', async (t) => {
    const place = await makePlace(t);
    const pane = `pane of ${newAddress()}`;
    const terminals = [
      await openTerminal(t, newAddress(), { shell: 'bash' }), await openTerminal(t, ELSEWHERE, { shell: 'bash', pane }),
      await openTerminal(t, undefined, { shell: 'bash' }),
    ];
    for (const terminal of terminals) await terminal.start();
    place.orca({ agents: agentsOfOrca([agentIn(terminals[0]), { ...agentIn({ address: newAddress() }), paneKey: pane }]) });

    const { answer } = await place.look();

    assert.deepEqual(terminals.map((terminal) => terminalOf(answer, terminal)).map(({ agent, program }) => [agent, program]),
      [[true, null], [true, null], [null, null]], 'an agent by its address, one by its pane key, a terminal of somebody else');
  });
});
