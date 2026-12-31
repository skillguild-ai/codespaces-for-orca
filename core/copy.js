// The person's own copy of the template, in their repository. It is written once, as one commit on
// the person's yes, and never changed afterwards.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runCommand } from './command.js';
import { PluginError } from './errors.js';
import { short } from './foreign-text.js';
import { DEFAULT_HOST, hostLine, webUrl } from './host.js';
import { firstOf } from './losses.js';
import { holdsUntil, isRepositoryName, planHost } from './plan.js';
import { holdsToken, redactAll } from './secrets.js';
import { openStore } from './store.js';
import {
  chosenOptions,
  chosenTools,
  compareTemplate,
  MARK,
  markFor,
  offeredTools,
  OPTIONS,
  readMark,
  rebuildText,
  SETTINGS,
  templateFiles,
} from './template.js';
import { mustUsePlanHost } from './two-steps.js';

const FOLDER = '.devcontainer/orca';
const MESSAGE = 'Add the devcontainer of Codespaces for Orca';
const SHOWN_BYTES = 100_000; // a larger file is not read
const NOTHING_WRITTEN = 'Nothing was written.';
const SHOW_AGAIN = 'Ask for the plan again with codespace_template, and show it to the person.';
const OTHER_BRANCH = 'choose another branch, or another repository';

// What the person reads about each option before the yes. Measured on 2 cores (design.md, "Desktop and Chrome").
const ABOUT = {
  desktop:
    'The desktop is chosen: a small one in the browser, with a password that is made on the Codespace. The creation takes about 1 minute longer and fetches 80 MB. It needs 300 MB on the disk, and 70 MB of memory all the time.',
  chrome:
    "Chrome is chosen, for agents and in the desktop. The creation takes about half a minute longer and fetches 170 MB. It needs 570 MB on the disk, and about 500 MB of memory with one large page open. For it, Docker's filter for calls to the system (seccomp) is switched off on this Codespace: without that Chrome could run only without its own sandbox, which keeps web pages away from your files and sign-ins. It loosens the wall between the container and its virtual machine, which only this Codespace uses.",
};

function copyId(shown, githubHost) {
  // Keep the IDs already given on github.com, where the host was implicit.
  const content = githubHost === DEFAULT_HOST ? (shown ?? null) : [githubHost, shown];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 16);
}
// The rights that a file of ours is written with.
const isProgram = (path) => path.endsWith('.sh');
const modeOf = (path) => (isProgram(path) ? '100755' : '100644');
const isPlain = ({ mode }) => mode === '100644' || mode === '100755';
const isReadable = (entry) => isPlain(entry) && entry.size <= SHOWN_BYTES;

// What was shown, each under an id that names exactly this content.
export const openCopies = (recordsDir) =>
  openStore(join(recordsDir, 'copies'), (copy, id) => copy?.id === id && copyId(copy.shown, planHost(copy)) === id);

export async function lookAtCopy(gh, wish, githubHost = DEFAULT_HOST) {
  return redactAll((await look({ gh, githubHost }, wish)).answer);
}

export async function showCopy(core, wish) {
  const { gh, copies, now, githubHost } = core;
  const options = checkedOptions(wish?.options);
  const { answer, mark, tree } = await look(core, wish);
  if (answer.copy !== 'missing') {
    return redactAll({ status: 'there', ...answer, difference: await difference(gh, answer.repository, tree, mark) });
  }
  if (!answer.canPush) throw noPushRight(answer.repository);
  const tools = await checkedTools(wish.tools);
  const files = await templateFiles(tools, options);
  files[MARK] = await markFor(files, tools, options);

  const { repository, branch, head } = answer;
  const shown = {
    repository,
    branch,
    head,
    message: MESSAGE,
    files: Object.entries(files).map(([path, text]) => ({ path: `${FOLDER}/${path}`, text, executable: isProgram(path) })),
  };
  const id = copyId(shown, githubHost);
  // The commit goes out under the account that is signed in: it must be this one at the yes.
  const account = await gh.account();
  await copies.hold(id, 1_000, (file) => file.write({ id, shown, account, githubHost, expiresAt: holdsUntil(now()) }));
  return { status: 'to-write', id, ...shown, text: showText(shown, tools, options, answer.protected, githubHost) };
}

export async function writeCopy(core, { id, yes } = {}) {
  const { gh, copies, now, githubHost } = core;
  if (typeof yes !== 'string' || yes.trim() === '') {
    throw new PluginError('yes-missing', {
      what: "The person's yes is missing.",
      state: NOTHING_WRITTEN,
      next: 'Show the files to the person, and pass on the words with which the person said yes.',
    });
  }
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) throw notFound('There is no such copy to write.');
  return copies.hold(id, 1_000, async (file) => {
    const { status, value, reason } = await file.read();
    if (status !== 'ok') throw notFound(reason ? `What was shown is damaged: ${reason}` : 'There is no such copy to write.');
    mustUsePlanHost(githubHost, value);
    const { shown, account } = value;
    await sameAccount(core, account);
    // Once it is written, nothing more is written for this plan. The note of it is not needed for the answer.
    const used = async (kept) => {
      if (!kept.used) await file.write({ ...kept, used: true }).catch(() => {});
      return written(shown, kept.commit, githubHost);
    };

    // A commit from an earlier call that got no clear answer.
    if (value.commit && (await gh.branch(shown.repository, shown.branch)).head === value.commit) return used(value);
    if (!(now() <= new Date(value.expiresAt))) {
      throw new PluginError('plan-expired', { what: 'This plan is older than 24 hours.', state: NOTHING_WRITTEN, next: SHOW_AGAIN });
    }
    const base = await checkPlace(core, shown);
    if (value.used) {
      throw new PluginError('plan-used', { what: 'This plan wrote its copy before, and the branch was set back since.', state: NOTHING_WRITTEN, next: SHOW_AGAIN });
    }
    const commit = value.commit ?? (await makeCommit(core, shown, base));
    // Kept before the branch moves, for a later call.
    const kept = await file.write({
      id, shown, account, githubHost: value.githubHost, expiresAt: value.expiresAt,
      yes: { words: yes, at: now().toISOString() }, commit,
    });
    try {
      await gh.moveBranch(shown.repository, shown.branch, commit);
    } catch (error) {
      await explainMove(core, shown, commit, error);
    }
    return used(kept);
  });
}

async function sameAccount({ gh, githubHost }, account) {
  const present = await gh.account();
  if (present === account) return;
  throw new PluginError('other-account', {
    what: `The account ${present} is signed in, but this plan was made with ${account}.`,
    state: NOTHING_WRITTEN,
    next: `Sign in as ${account} again with: gh auth switch -h ${githubHost} -u ${account}. Then call codespace_yes again with the same plan.`,
  });
}

// What stands on the branch now. `tree` has the files of the folder, `mark` what we wrote there,
// `base` is the tree of the whole branch.
async function look({ gh, githubHost }, wish) {
  checkNames(wish);
  const { repository } = wish;
  const { default_branch: defaultBranch, permissions } = await gh.repository(repository);
  const branch = wish.branch ?? defaultBranch;
  checkNames({ repository, branch });
  const { head, tree: base, isProtected } = await gh.branch(repository, branch);
  const answer = { repository, branch, head, protected: isProtected, canPush: permissions?.push !== false, folder: FOLDER };
  const changes = { changed: [], added: [], removed: [] };

  const tree = await folderTree(gh, repository, head);
  if (!tree) return { base, answer: withText({ ...answer, copy: 'missing', changes, template: null }) };
  const marked = tree[MARK];
  const mark = marked && isReadable(marked) ? readMark(String(await gh.blob(repository, marked.sha))) : null;
  if (!mark) return { tree, mark, answer: withText({ ...answer, copy: 'not-ours', changes, template: null }) };

  // The mark cannot hold its own id.
  const written = { ...mark.files, [MARK]: marked.sha };
  for (const [path, { sha, mode }] of Object.entries(tree)) {
    if (!Object.hasOwn(written, path)) changes.added.push(path);
    else if (written[path] !== sha || mode !== modeOf(path)) changes.changed.push(path);
  }
  changes.removed = Object.keys(mark.files).filter((path) => !Object.hasOwn(tree, path));
  const copy = Object.values(changes).some((paths) => paths.length > 0) ? 'changed' : 'as-written';
  return { tree, mark, answer: withText({ ...answer, copy, changes, template: await compareTemplate(mark) }, githubHost) };
}

// What GitHub lists in the folder, as { path: { sha, mode, size } }, or null when it is not there.
async function folderTree(gh, repository, head) {
  const beside = await gh.folder(repository, head, dirname(FOLDER));
  if (!beside) return null;
  const orca = Array.isArray(beside) ? beside.find(({ path }) => path === FOLDER) : { type: 'file' };
  if (!orca) return null;
  if (orca.type !== 'dir') {
    throw new PluginError('folder-blocked', {
      what: `In ${repository}, ${Array.isArray(beside) ? FOLDER : dirname(FOLDER)} is there and is no folder.`,
      state: 'Nothing was changed.',
      next: `Rename or remove it, or ${OTHER_BRANCH}.`,
    });
  }
  const entries = await gh.tree(repository, orca.sha);
  return Object.fromEntries(entries.filter(({ type }) => type !== 'tree').map((entry) => [entry.path, entry]));
}

// From the person's copy to our template, with the tools and options that the copy chooses now. A file that only
// the person has is left out, and one that is not read is only named.
async function difference(gh, repository, tree, mark) {
  const content = (path) => gh.blob(repository, tree[path].sha);
  const textOf = async (path) => (tree[path] && isReadable(tree[path]) ? String(await content(path)) : '');
  const ours = await templateFiles(chosenTools(await textOf('agent-tools')), chosenOptions(await textOf(SETTINGS)));
  const known = new Set([...Object.keys(ours), ...Object.keys(mark?.files ?? {})]);
  // Both lists have names from the repository, which become names of files on this computer.
  const paths = Object.keys(tree).filter((path) => path !== MARK && known.has(path) && !path.split('/').includes('..'));
  const theirs = {};
  await Promise.all(paths.filter((path) => isReadable(tree[path])).map(async (path) => (theirs[path] = await content(path))));
  const notShown = paths.filter((path) => !isReadable(tree[path]));
  for (const path of notShown) delete ours[path];
  const named = notShown.map((path) =>
    isPlain(tree[path]) ? `${path} has ${tree[path].size} bytes and is not shown.\n` : `${path} is no plain file any more.\n`,
  );
  // Without what could steer a terminal.
  const answer = (text) => (named.join('') + text).replace(/[^\P{Cc}\n\t]/gu, '');

  const folder = await mkdtemp(join(tmpdir(), 'codespaces-for-orca-'));
  try {
    for (const [side, files] of Object.entries({ copy: theirs, template: ours })) {
      await mkdir(join(folder, side));
      for (const [path, bytes] of Object.entries(files)) {
        await mkdir(dirname(join(folder, side, path)), { recursive: true });
        const mode = side === 'copy' ? tree[path].mode : modeOf(path);
        await writeFile(join(folder, side, path), bytes, { mode: mode === '100755' ? 0o755 : 0o644 });
      }
    }
    // Without the person's own settings of git.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
    Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
    const args = ['-C', folder, 'diff', '--no-index', '--no-color', '--no-ext-diff', 'copy', 'template'];
    return answer((await runCommand('git', args, { env })).stdout);
  } catch (error) {
    // git ends with 1 when there is a difference.
    if (error.exitCode === 1 && error.stdout) return answer(error.stdout);
    throw error;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

// The branch must still be as it was shown. Otherwise the error says what changed.
// Gives the tree that the files are added to.
async function checkPlace(core, shown) {
  const { answer, base } = await look(core, shown);
  if (answer.copy !== 'missing') {
    throw new PluginError('folder-there', {
      what: `The folder ${FOLDER} is on the branch ${shown.branch} now. ${answer.text}`,
      state: NOTHING_WRITTEN,
      next: 'Use the copy that is there, or choose another branch.',
    });
  }
  if (answer.head !== shown.head) throw branchMoved(shown, answer.head);
  if (!answer.canPush) throw noPushRight(shown.repository);
  return base;
}

async function makeCommit({ gh, githubHost }, { repository, head, message, files }, base) {
  try {
    const tree = await gh.makeTree(repository, base, files);
    return await gh.makeCommit(repository, { message, tree, parents: [head] });
  } catch (error) {
    throw error.refused ? pushRefused(error, githubHost) : error;
  }
}

// GitHub did not say that the branch moved. Where the branch ends now decides, but after a clear
// refusal it is sure that nothing was written.
async function explainMove(core, shown, commit, error) {
  const { gh, githubHost } = core;
  if (error.code === 'signed-out' || error.code === 'gh-missing') throw error;
  const head = await gh.branch(shown.repository, shown.branch).then((branch) => branch.head, () => null);
  if (head === commit) return;
  if (head && head !== shown.head) {
    await checkPlace(core, shown).catch((why) => {
      if (why.code === 'branch-moved' || why.code === 'folder-there') throw why;
    });
  }
  if (error.refused) throw pushRefused(error, githubHost);
  throw new PluginError('copy-unknown', {
    what: error.what,
    state: `It is not known whether the branch ${shown.branch} of ${shown.repository} has the copy now.`,
    next: 'Call codespace_yes again with the same id as plan: that looks first, and never writes a second copy.',
  });
}

function written({ repository, branch }, commit, githubHost) {
  const url = webUrl(githubHost, `/${repository}/commit/${commit}`);
  return {
    status: 'written',
    repository,
    branch,
    commit,
    url,
    devcontainerPath: `${FOLDER}/devcontainer.json`,
    text: `The copy is in ${repository} on the branch ${short(branch)}, in ${FOLDER}: ${url}\nIt is yours now, and the plugin does not change it.`,
  };
}

function showText({ repository, branch, message, files }, tools, options, isProtected, githubHost) {
  return [
    hostLine(githubHost),
    `One commit adds ${files.length} files to ${repository} on the branch ${short(branch)}, all in the folder ${FOLDER}. Nothing else in the repository changes.`,
    `Message of the commit: ${message}`,
    tools.length > 0 ? `Agent tools: ${tools.join(', ')}.` : 'No agent tool is chosen.',
    ...(options.length > 0 ? options.map((name) => ABOUT[name]) : ['Neither the desktop nor Chrome is chosen.']),
    'Afterwards the copy is yours: change what you like. The plugin does not change it any more.',
    ...(isProtected ? ['The branch is protected, so GitHub may refuse the commit. Then another branch is needed.'] : []),
  ].filter(Boolean).join('\n');
}

function withText(answer, githubHost) {
  const { repository, branch, copy, changes, template } = answer;
  const where = `${FOLDER} in ${repository} on the branch ${short(branch)}`;
  const lines = {
    missing: [`There is no ${where}.`],
    'not-ours': [`There is a folder ${where}, but nothing in it says that this plugin wrote it. It stays as it is.`],
    'as-written': [`The copy ${where} is as the plugin wrote it.`],
    changed: [
      `The copy ${where} was changed since the plugin wrote it.`,
      ...Object.entries(changes).filter(([, paths]) => paths.length > 0).map(([how, paths]) => `${how}: ${firstOf(paths)}`),
    ],
  }[copy];
  if (template === 'newer') {
    lines.push(
      'This plugin has a newer template. The copy stays as it is. An agent can take over what you want from the difference.',
      `A Codespace that exists gets it by a rebuild. ${rebuildText(undefined, githubHost)}`,
    );
  }
  if (template === 'older') lines.push('The copy was made by a newer version of this plugin. Update the plugin on this computer.');
  return { ...answer, text: lines.join('\n') };
}

function checkNames(wish) {
  const { repository, branch } = wish ?? {};
  if (!isRepositoryName(repository)) {
    badWish('The repository must be written as owner/name.');
  }
  if (branch !== undefined && (typeof branch !== 'string' || branch.trim() === '')) badWish('The branch is empty.');
  if (branch === '.' || branch === '..') badWish('No branch can have this name.');
  if (holdsToken(repository) || holdsToken(branch ?? '')) {
    badWish("A name looks like a GitHub token. A token belongs only in GitHub's own page or prompt.");
  }
}

async function checkedTools(tools) {
  const offered = await offeredTools();
  if (!Array.isArray(tools) || !tools.every((name) => offered.includes(name))) {
    badWish(`The agent tools must be a list with any number of these, or none: ${offered.join(', ')}.`);
  }
  return offered.filter((name) => tools.includes(name));
}

function checkedOptions(options = []) {
  if (!Array.isArray(options) || !options.every((name) => OPTIONS.includes(name))) {
    badWish(`The options must be a list with any number of these, or none: ${OPTIONS.join(', ')}.`);
  }
  return OPTIONS.filter((name) => options.includes(name));
}

function badWish(what) {
  throw new PluginError('bad-wish', { what, state: NOTHING_WRITTEN, next: 'Correct it and ask again.' });
}

const notFound = (what) => new PluginError('copy-not-found', { what, state: 'This call wrote nothing.', next: SHOW_AGAIN });

const branchMoved = ({ repository, branch, head }, now) =>
  new PluginError('branch-moved', {
    what: `The branch ${branch} of ${repository} has moved since the copy was shown, from ${head.slice(0, 7)} to ${now.slice(0, 7)}.`,
    state: NOTHING_WRITTEN,
    next: SHOW_AGAIN,
  });

const noPushRight = (repository) =>
  new PluginError('no-push-right', {
    what: `The signed-in GitHub account may not push to ${repository}.`,
    state: NOTHING_WRITTEN,
    next: 'Ask its owner for the right to push, or choose another repository, such as a fork of your own.',
  });

const pushRefused = ({ what }, githubHost) =>
  new PluginError('push-refused', {
    what,
    state: NOTHING_WRITTEN,
    next: `When the branch is protected, ${OTHER_BRANCH}. When the sign-in lacks the right, run this on your computer: gh auth refresh -h ${githubHost} -s repo`,
  });
