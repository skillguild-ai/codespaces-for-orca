// A little git for the small GitHub: blobs, trees, commits and branches of one repository, as
// plain data in its state (`repository.git`), with the ids that the real git gives them.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const NOW = 1_766_422_800; // the time of the first commit; each has its own, so that no two are the same

const idOf = (type, bytes) =>
  createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex');
export const blobId = (content) => idOf('blob', Buffer.from(content));

// The content of a file in a test: a text, bytes, or one of these.
export const executable = (content) => ({ mode: '100755', content });
export const link = (target) => ({ mode: '120000', content: target });
export const submodule = () => ({ mode: '160000', sha: '5'.repeat(40) });

function put(git, type, bytes, object) {
  const sha = idOf(type, bytes);
  git.objects[sha] = { type, ...object };
  return sha;
}

export function putBlob(git, content) {
  const bytes = Buffer.from(content);
  return put(git, 'blob', bytes, { base64: bytes.toString('base64') });
}

/** Files as { path: { mode, sha } }, without their folders. Gives the id of the tree. */
export function putTree(git, files) {
  const here = new Map();
  const folders = new Map();
  for (const [path, file] of Object.entries(files)) {
    const cut = path.indexOf('/');
    if (cut < 0) {
      here.set(path, file);
      continue;
    }
    const name = path.slice(0, cut);
    if (!folders.has(name)) folders.set(name, {});
    folders.get(name)[path.slice(cut + 1)] = file;
  }
  for (const [name, inner] of folders) {
    assert.ok(!here.has(name), `${name} is a file and a folder`);
    here.set(name, { mode: '40000', sha: putTree(git, inner) });
  }
  // Git sorts a folder as if its name ended in a slash.
  const key = ([name, { mode }]) => Buffer.from(mode === '40000' ? `${name}/` : name);
  const entries = [...here].sort((a, b) => Buffer.compare(key(a), key(b)));
  const bytes = Buffer.concat(
    entries.flatMap(([name, { mode, sha }]) => [Buffer.from(`${mode} ${name}\0`), Buffer.from(sha, 'hex')]),
  );
  return put(git, 'tree', bytes, { entries: entries.map(([name, { mode, sha }]) => ({ name, mode, sha })) });
}

export function putCommit(git, { tree, parents, message }) {
  git.commits += 1;
  const person = `Octo Person <octo-person@example.invalid> ${NOW + git.commits} +0000`;
  const lines = [`tree ${tree}`, ...parents.map((parent) => `parent ${parent}`), `author ${person}`, `committer ${person}`];
  return put(git, 'commit', Buffer.from(`${lines.join('\n')}\n\n${message}`), { tree, parents, message });
}

const TYPES = { 40000: 'tree', 160000: 'commit' };
/** What is in a tree, as GitHub lists it: [{ path, mode, type, sha, size }]. */
export function listTree(git, sha, recursive, before = '') {
  return git.objects[sha].entries.flatMap(({ name, mode, sha: inner }) => {
    const entry = { path: before + name, mode: mode.padStart(6, '0'), type: TYPES[mode] ?? 'blob', sha: inner };
    if (entry.type === 'blob') entry.size = Buffer.from(git.objects[inner].base64, 'base64').length;
    return entry.type === 'tree' && recursive
      ? [entry, ...listTree(git, inner, true, `${entry.path}/`)]
      : [entry];
  });
}

/** The files of a tree as { path: { mode, sha } }, without their folders. */
export const filesOfTree = (git, sha) =>
  Object.fromEntries(
    listTree(git, sha, true)
      .filter(({ type }) => type !== 'tree')
      .map(({ path, mode, sha: inner }) => [path, { mode, sha: inner }]),
  );

export function follows(git, commit, earlier) {
  return commit === earlier || git.objects[commit].parents.some((parent) => follows(git, parent, earlier));
}

/**
 * The git of a repository on the small GitHub, for a test. It works on the state directly, as a
 * person who pushes from elsewhere does.
 */
export function openGit(world, repository = 'octo-person/hello') {
  const change = (work) =>
    world.change((state) => {
      const found = state.repositories[repository];
      // `nextMoves` is what happens at the next moves of a branch through the API: see
      // `moveBranch` in gh-stand-in.js. Without an entry all goes well.
      found.git ??= { objects: {}, heads: {}, protected: [], nextMoves: [], commits: 0 };
      return work(found.git, found);
    });

  function commit(git, parent, files, message) {
    const all = parent ? filesOfTree(git, git.objects[parent].tree) : {};
    for (const [path, file] of Object.entries(files)) {
      if (file === null) {
        assert.ok(path in all, `there is ${path} to take away`);
        delete all[path];
        continue;
      }
      const { mode = '100644', content = file, sha } = file;
      all[path] = { mode, sha: sha ?? putBlob(git, content) };
    }
    return putCommit(git, { tree: putTree(git, all), parents: parent ? [parent] : [], message });
  }

  const git = {
    /** A commit on a branch: { path: content, or null to take it away }. Gives its id. */
    push: (branch, files, message = 'a commit of somebody') =>
      change((git) => (git.heads[branch] = commit(git, git.heads[branch], files, message))),
    /** The same, but the branch does not move to it yet. */
    prepare: (branch, files, message = 'a commit of somebody else') =>
      change((git) => commit(git, git.heads[branch], files, message)),
    /** A new branch at the end of another one, with a commit when there are files. */
    fork(branch, from, files) {
      change((git) => (git.heads[branch] = git.heads[from]));
      return files ? git.push(branch, files) : git.branch(branch).head;
    },
    protect: (...branches) => change((git) => (git.protected = branches)),
    /** From now on GitHub cuts off each list of files, and says so. Or no longer. */
    cutLists: (cut) => change((git) => (git.cutLists = cut)),
    nextMove: (event) => change((git) => git.nextMoves.push(event)),
    /** What stands on a branch: { head, parents, message, files: { path: [mode, content] } }. */
    branch: (name) =>
      change((git) => {
        const head = git.heads[name];
        const { tree, parents, message } = git.objects[head];
        const files = Object.entries(filesOfTree(git, tree)).map(([path, { mode, sha }]) => [
          path,
          [mode, mode === '160000' ? sha : Buffer.from(git.objects[sha].base64, 'base64').toString('latin1')],
        ]);
        return { head, parents, message, files: Object.fromEntries(files) };
      }),
    heads: () => change((git) => git.heads),
  };
  return git;
}
