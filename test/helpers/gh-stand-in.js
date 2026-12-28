// Plays the `gh` command (its answers were taken from the real gh 2.102.0). The core starts it
// as a real program: node gh-stand-in.js <folder of the small GitHub> <arguments of gh...>
// It writes down every call. What it does not know it refuses, and the test then fails.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { filesOfTree, follows, listTree, putBlob, putCommit, putTree } from './git-objects.js';
import { codespaceJson, filesIn, gitHubTime, passTime, sleepSync, stopNow } from './github-files.js';

const [folder, ...argv] = process.argv.slice(2);
const github = filesIn(folder);
const API = 'https://api.github.com';
/** More than the core keeps of what a program prints. */
const MUCH = 'made-up-output '.repeat(400_000);
const BAD_REF = "The 'ref' provided was invalid. Please specify a valid branch name or commit SHA";

/** Writes a call down, with what it found. A test can hold the call of a number right here. */
let number;
function called(more) {
  github.log({ event: 'call', pid: process.pid, at: github.now().getTime(), argv, environment, ...more });
  number = github.update(({ holdCall }) => holdCall && (holdCall.seen = (holdCall.seen ?? 0) + 1));
  const takes = github.update((state) => state.takes.shift());
  if (takes) github.advance(takes);
  holdCall('before');
}

/** "before": GitHub got nothing yet. "after": it did what was asked, and nobody heard of it yet. */
function holdCall(when) {
  const { holdCall: wanted } = github.state();
  if (wanted && wanted.number === number && wanted.when === when) hold('call');
}

function finish(exitCode, stdout, stderr) {
  if (number) holdCall('after');
  for (const [fd, text] of [
    [1, stdout],
    [2, stderr],
  ]) {
    try {
      let rest = Buffer.from(text ?? '');
      while (rest.length > 0) {
        try {
          rest = rest.subarray(fs.writeSync(fd, rest));
        } catch (error) {
          if (error.code !== 'EAGAIN') throw error;
          sleepSync(2);
        }
      }
    } catch (error) {
      if (error.code !== 'EPIPE') throw error; // whoever called is dead
    }
  }
  github.log({ event: 'end', pid: process.pid });
  process.exit(exitCode);
}

function refuse(why) {
  github.log({ event: 'violation', pid: process.pid, argv, why });
  finish(1, '', `gh stand-in: ${why}: gh ${argv.join(' ')}\n`);
}

/** Stands still at a named point until the test lets it go on (or is over), with no deadline: the test's processes end with it. */
function hold(point) {
  // Also once the test process that made the small GitHub is gone: nobody is left to let it go.
  const isLetGo = () => github.marked(`release-${point}`) || github.marked('over') || github.ownerGone();
  fs.writeFileSync(path.join(folder, `pid-${point}`), String(process.pid)); // so that a test can ask whether it still stands
  // Before the mark: a test that has seen the mark finds the note there too.
  const leave = github.noteHeld(`a call of gh held at "${point}" until the test lets it go`);
  github.mark(`reached-${point}`);
  let isTold = false;
  while (!isLetGo()) {
    // Once: it looked for the release, did not find it, and now waits (world.holding).
    if (!isTold) github.mark(`holding-${point}`);
    isTold = true;
    // A test asks whether it still stands here. Only while it is not let go: one that is let go never says yes.
    if (github.marked(`ping-${point}`) && !isLetGo()) github.mark(`pong-${point}`);
    sleepSync(5);
  }
  leave();
}

/** Stands still when a test set `holdAt` to this point, the first time that a call comes there. */
function holdAt(point) {
  const isHere = github.update((state) => {
    if (state.holdAt !== point) return false;
    state.holdAt = null;
    return true;
  });
  if (isHere) hold(point);
}

function standardInput() {
  const pieces = [];
  const piece = Buffer.alloc(65_536);
  for (;;) {
    try {
      const length = fs.readSync(0, piece);
      if (length === 0) return Buffer.concat(pieces).toString('utf8');
      pieces.push(Buffer.from(piece.subarray(0, length)));
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
      sleepSync(2);
    }
  }
}

function parse(args, valueFlags, plainFlags) {
  const flags = [];
  const words = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      words.push(arg);
      continue;
    }
    const cut = arg.indexOf('=');
    const name = cut < 0 ? arg : arg.slice(0, cut);
    if (Object.hasOwn(plainFlags, name) && cut < 0) {
      flags.push([plainFlags[name], true]);
    } else if (Object.hasOwn(valueFlags, name)) {
      if (cut < 0 && i + 1 >= args.length) refuse(`flag needs an argument: ${name}`);
      flags.push([valueFlags[name], cut < 0 ? args[(i += 1)] : arg.slice(cut + 1)]);
    } else {
      refuse(`unknown flag ${name}`);
    }
  }
  return { flags, words };
}

// Of the environment only these are written down. A token only when a test made it up: whoever
// runs the tests may have a real one.
const ENVIRONMENT = [
  'GH_DEBUG', 'DEBUG', 'GH_FORCE_TTY', 'CLICOLOR_FORCE', 'GH_REPO', 'GITHUB_API_URL', 'GITHUB_SERVER_URL',
  'VSCS_LOCATION', 'VSCS_TARGET', 'VSCS_TARGET_URL', 'GH_HOST', 'GH_PROMPT_DISABLED', 'NO_COLOR',
];
const environment = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name, value]) =>
      ENVIRONMENT.includes(name) || (name === 'GH_TOKEN' && value.startsWith('made-up-')),
  ),
);

// `until`: the time when it is over. `times`: after so many calls it is over. `once`: it begins when this
// file has this text: { file, has }.
const troubleFor = (what) =>
  github.update(({ trouble }) => {
    const found = trouble.find(({ on = '', until = Infinity, times = 1, once }) => {
      if (once && !(fs.existsSync(once.file) && fs.readFileSync(once.file, 'utf8').includes(once.has))) return false;
      return times > 0 && github.now().getTime() < until && new RegExp(on).test(what);
    });
    if (found?.times) found.times -= 1;
    return found;
  });

/** Whether the last call for this Codespace was a question that gave `Available`: see `ports`. */
const noteQuestion = (name, isAvailable) =>
  github.update((state) => {
    state.knownOn = [...state.knownOn.filter((one) => one !== name), ...(isAvailable ? [name] : [])];
  });

function signedOut() {
  finish(
    4,
    '',
    'To get started with GitHub CLI, please run:  gh auth login\n' +
      'Alternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n',
  );
}

function api(args) {
  const { flags, words } = parse(
    args,
    { '-X': 'method', '--method': 'method', '-f': 'field', '--raw-field': 'field', '--hostname': 'host', '--input': 'input' },
    { '-i': 'include', '--include': 'include', '--paginate': 'paginate', '--slurp': 'slurp' },
  );
  const last = (name) => flags.filter(([flag]) => flag === name).at(-1)?.[1];
  if (words.length !== 1) refuse('gh api takes one path');
  if (![undefined, 'github.com'].includes(last('host'))) refuse('another host');

  const [rawPath, rawQuery = ''] = words[0].replace(/^\//, '').split('?');
  const query = new URLSearchParams(rawQuery);
  const fields = flags.filter(([flag]) => flag === 'field').map(([, value]) => value);
  // As gh does it: a field without a method makes it a POST.
  const method = last('method') ?? (fields.length > 0 ? 'POST' : 'GET');
  for (const field of fields) query.set(field.slice(0, field.indexOf('=')), field.slice(field.indexOf('=') + 1));

  const include = last('include');
  const paginate = last('paginate');
  const slurp = last('slurp');
  called({ kind: 'api', method, path: rawPath, ...github.witness() });
  if (slurp && !paginate) refuse('`--paginate` required when passing `--slurp`');
  if (slurp && include) refuse('--slurp with --include was never seen');

  const head = (status) => {
    if (!include) return '';
    const { scopes } = github.state();
    // As gh prints it: the first line ends in LF, the headers in CRLF.
    return `HTTP/2.0 ${status}\n${[
      'Content-Type: application/json; charset=utf-8',
      ...(scopes ? [`X-Oauth-Scopes: ${scopes.join(', ')}`] : []),
      '',
      '',
    ].join('\r\n')}`;
  };
  const answer = (body, status = '200 OK') => finish(0, head(status) + JSON.stringify(body), '');
  const httpError = (status, message, more = '') =>
    finish(
      1,
      `${head(`${status} Error`)}${JSON.stringify({ message, documentation_url: 'https://docs.github.com/rest', status: String(status) })}`,
      `gh: ${message} (HTTP ${status})\n${more}`,
    );
  const needsScope = () =>
    httpError(
      403,
      'Must have admin rights to Repository.',
      'gh: This API operation needs the "codespace" scope. To request it, run:  gh auth refresh -h github.com -s codespace\n',
    );

  const inGit = /^repos\/([^/]+\/[^/]+)\/((?:branches|contents|git)\/.+)$/.exec(rawPath);
  // What a test allows are orders to Codespaces. The writes into git have their own rules below.
  // A start costs money, so it has a word of its own: the POST of a stop does not allow it.
  const change = method === 'POST' && rawPath.endsWith('/start') ? 'start' : method;
  if (method !== 'GET' && !inGit && !github.state().allows.includes(change)) return refuse(`no ${change} in this test`);
  const question = method === 'GET' && /^user\/codespaces\/([^/]+)$/.exec(rawPath)?.[1];
  if (question) noteQuestion(question, false);
  const trouble = troubleFor(`${method} ${rawPath}`);
  switch (trouble?.kind) {
    case undefined:
      break;
    case 'signed-out':
      return signedOut();
    case 'network':
      return finish(
        1,
        '',
        `Get "${API}/${rawPath}": dial tcp 127.0.0.1:1: connect: connection refused\n`,
      );
    case 'http':
      return httpError(trouble.status, trouble.message, trouble.more);
    case 'answer':
      return finish(0, trouble.stdout, '');
    case 'much':
      return finish(0, MUCH, '');
    default:
      return refuse(`unknown trouble ${trouble.kind}`);
  }

  const state = github.state();
  if (state.scopes && !state.scopes.includes('codespace') && /codespaces/.test(rawPath)) {
    return needsScope();
  }

  if (inGit) {
    if (fields.length > 0) refuse('a field, where only --input - was seen');
    if ((method !== 'GET') !== (last('input') === '-')) refuse(`${method} with the input ${last('input')}`);
    const body = method === 'GET' ? null : JSON.parse(standardInput());
    return gitApi({ repository: inGit[1], path: inGit[2], method, query, body, answer, httpError });
  }
  if (last('input') !== undefined) return refuse('--input for something else than git');

  if (method === 'PATCH' || method === 'DELETE') {
    const name = /^user\/codespaces\/([A-Za-z0-9-]+)$/.exec(rawPath)?.[1];
    if (!name) return refuse(`no such ${method}`);
    return order(method, name, fields, { answer, httpError, accepted: () => finish(0, `${head('202 Accepted')}{}`, '') });
  }
  if (method === 'POST' && (change === 'start' || state.courses.stop)) {
    const [, name, want] = /^user\/codespaces\/([A-Za-z0-9-]+)\/(start|stop)$/.exec(rawPath) ?? [];
    if (!name || fields.length > 0) return refuse('no such POST');
    return power(name, want, { answer, httpError });
  }
  if (method === 'POST') {
    const stop = /^user\/codespaces\/([^/]+)\/stop$/.exec(rawPath);
    if (!stop) return refuse('no such POST');
    const name = decodeURIComponent(stop[1]);
    if (state.holdStop) hold('stop');
    // Seen on a real Codespace on 2026-12-22: a stop goes through ShuttingDown to Shutdown, and a
    // second one, when it is Shutdown already, answers HTTP 200 and changes nothing. It is NOT
    // known what GitHub answers while a Codespace is still being set up. So a test switches a
    // refusal on, and the status and the message of it are made up.
    const refused = github.update((now) => {
      const codespace = now.codespaces.find((one) => one.name === name);
      if (!codespace || !now.stopRefusedIn.includes(codespace.state)) return false;
      if (now.offAtRefusal) stopNow(codespace, github.now().getTime());
      else setUp(codespace, now);
      return true;
    });
    if (refused) return httpError(409, 'Made up by the test: this Codespace cannot be stopped now');
    const found = github.update((now) => {
      const codespace = now.codespaces.find((one) => one.name === name);
      if (codespace && !['Shutdown', 'Archived'].includes(codespace.state)) {
        codespace.state = 'ShuttingDown';
      }
      return codespace;
    });
    return found ? answer(shown(found)) : httpError(404, 'Not Found');
  }
  if (method !== 'GET') return refuse(`no ${method}`);

  if (rawPath === 'user') {
    return answer({
      ...state.account,
      node_id: 'MDQ6VXNlcjEwMDE=',
      url: `${API}/users/${state.account.login}`,
      name: null,
      email: null,
    });
  }

  if (rawPath === 'user/codespaces') {
    const size = Math.min(Number(query.get('per_page') ?? 30), 100);
    const all = look((codespace) => !codespace._hidden);
    const page = (n) => ({
      total_count: all.length,
      codespaces: all.slice((n - 1) * size, n * size),
    });
    if (!paginate) return answer(page(Number(query.get('page') ?? 1)));
    const pages = [];
    do pages.push(page(pages.length + 1));
    while (pages.length * size < all.length);
    // Without --slurp gh prints one object after the other.
    return slurp
      ? finish(0, JSON.stringify(pages), '')
      : finish(0, pages.map((one) => head('200 OK') + JSON.stringify(one)).join(''), '');
  }

  // Whether GitHub shows the secrets of this account at all. Only the one with the token for others can be there.
  if (rawPath === 'user/codespaces/secrets') {
    const secrets = state.otherReposSecret ? [{ name: 'OTHER_REPOS_TOKEN', visibility: 'selected' }] : [];
    return answer({ total_count: secrets.length, secrets });
  }
  // Which repositories get the secret with the token for others. Without the secret GitHub says 404.
  if (rawPath === 'user/codespaces/secrets/OTHER_REPOS_TOKEN/repositories') {
    if (!state.otherReposSecret) return httpError(404, 'Not Found');
    const names = state.otherReposSecret.slice(0, Math.min(Number(query.get('per_page') ?? 30), 100));
    return answer({
      total_count: state.otherReposTotal ?? state.otherReposSecret.length,
      repositories: names.map((name) => ({ name: name.split('/')[1], full_name: name, private: true, owner: ownerOf(name, state) })),
    });
  }

  const one = /^user\/codespaces\/([^/]+)$/.exec(rawPath);
  if (one) {
    const name = decodeURIComponent(one[1]);
    if (/^\.*$/.test(name)) return refuse('a path that leads out of user/codespaces');
    const [codespace] = look((each) => each.name === name && !each._hidden);
    if (codespace?.state === 'Available') noteQuestion(name, true);
    return codespace ? answer(codespace) : httpError(404, 'Not Found');
  }

  const sizes = /^user\/codespaces\/([^/]+)\/machines$/.exec(rawPath);
  if (sizes) {
    const codespace = state.codespaces.find((each) => each.name === sizes[1] && isMine(each, state));
    if (!codespace) return httpError(404, 'Not Found');
    const machines = offeredFor(codespace, state);
    return answer({ machines, total_count: machines.length });
  }

  const inRepository = /^repos\/([^/]+\/[^/]+?)(\/codespaces\/new|\/codespaces\/machines)?$/.exec(rawPath);
  if (!inRepository) return refuse('no such path');
  const [, asked, part] = inRepository;
  // The question about the repository itself: large and small letters are the same, and the answer has the real name.
  const fullName = part ? asked : Object.keys(state.repositories).find((name) => name.toLowerCase() === asked.toLowerCase()) ?? asked;
  const repository = state.repositories[fullName];
  if (!repository) return httpError(404, 'Not Found');
  if (!part) {
    return answer({
      id: repository.id ?? 2002,
      name: fullName.split('/')[1],
      full_name: fullName,
      owner: ownerOf(fullName, state),
      private: repository.private ?? true,
      default_branch: repository.defaultBranch,
      permissions: { admin: false, maintain: false, pull: true, push: mayPush(repository), triage: true },
    });
  }
  const ref = query.get('ref');
  const badRef = ref !== null && !repository.branches.includes(ref);
  if (part === '/codespaces/new') {
    return answer({
      billable_owner: repository.payer,
      defaults: { location: 'UsEast', devcontainer_path: badRef ? null : repository.devcontainerPath },
    });
  }
  // Only the machines complain about a branch that does not exist.
  if (badRef) return httpError(400, BAD_REF);
  return answer({ machines: repository.machines, total_count: repository.machines.length });
}

/** Who has this repository: a person, unless the test says otherwise (`ownerType`). */
const ownerOf = (fullName, state) => ({ login: fullName.split('/')[0], type: state.repositories[fullName]?.ownerType ?? 'User' });

const mayPush = (repository) => repository.mayPush !== false;

/** The files, commits and branches of a repository (helpers/git-objects.js). */
function gitApi({ repository: fullName, path: asPath, method, query, body, answer, httpError }) {
  const repository = github.state().repositories[fullName];
  if (!repository) return httpError(404, 'Not Found');
  const { git } = repository;
  if (!git) return refuse('this repository has no git in this test');
  const object = (sha, type) => (git.objects[sha]?.type === type ? git.objects[sha] : undefined);
  const only = (value, keys) => {
    const others = Object.keys(value).filter((key) => !keys.includes(key));
    if (others.length > 0) refuse(`fields that were never seen: ${others.join(', ')}`);
  };
  const change = (work) => github.update((state) => work(state.repositories[fullName].git));

  const asked = `${method} ${asPath}`;
  let found;
  if ((found = /^GET branches\/([^/]+)$/.exec(asked))) {
    const name = decodeURIComponent(found[1]);
    const sha = git.heads[name];
    if (!sha) return httpError(404, 'Branch not found');
    const { tree, parents, message } = git.objects[sha];
    return answer({
      name,
      commit: { sha, commit: { message, tree: { sha: tree } }, parents: parents.map((parent) => ({ sha: parent })) },
      protected: git.protected.includes(name),
    });
  }

  if (asked === 'GET contents/.devcontainer') {
    const ref = query.get('ref');
    if (!/^[0-9a-f]{40}$/.test(ref ?? '')) return refuse('the folder must be read at a commit');
    const commit = object(ref, 'commit');
    if (!commit) return httpError(404, `No commit found for the ref ${ref}`);
    const inside = '.devcontainer/';
    const all = listTree(git, commit.tree, true);
    const itself = all.find((entry) => entry.path === '.devcontainer');
    if (!itself) return httpError(404, 'Not Found');
    const content = ({ path: at, mode, type, sha, size = 0 }) => ({
      name: at.split('/').at(-1),
      path: at,
      sha,
      size,
      type: { tree: 'dir', commit: 'submodule', blob: mode === '120000' ? 'symlink' : 'file' }[type],
    });
    if (itself.type !== 'tree') return answer(content(itself));
    return answer(
      all.filter((entry) => entry.path.startsWith(inside) && !entry.path.slice(inside.length).includes('/')).map(content),
    );
  }

  if ((found = /^GET git\/trees\/([0-9a-f]{40})$/.exec(asked))) {
    const [, sha] = found;
    if (!object(sha, 'tree')) return httpError(404, 'Not Found');
    // Any value counts as yes there, "0" too.
    const tree = listTree(git, sha, query.has('recursive'));
    return answer(git.cutLists ? { sha, tree: tree.slice(0, -1), truncated: true } : { sha, tree, truncated: false });
  }

  if ((found = /^GET git\/blobs\/([0-9a-f]{40})$/.exec(asked))) {
    const [, sha] = found;
    const blob = object(sha, 'blob');
    if (!blob) return httpError(404, 'Not Found');
    const size = Buffer.from(blob.base64, 'base64').length;
    return answer({ sha, size, encoding: 'base64', content: blob.base64.replace(/.{1,60}/g, '$&\n') });
  }

  if (method === 'GET') return refuse('no such path');
  if (!mayPush(repository)) return httpError(404, 'Not Found');

  if (asked === 'POST git/trees') {
    only(body, ['base_tree', 'tree']);
    if (body.base_tree !== undefined && !object(body.base_tree, 'tree')) return httpError(404, 'Not Found');
    for (const entry of body.tree) {
      only(entry, ['path', 'mode', 'type', 'content']);
      if (!['100644', '100755'].includes(entry.mode) || entry.type !== 'blob' || typeof entry.content !== 'string') {
        refuse(`an entry of a tree that was never seen: ${entry.path}`);
      }
    }
    const sha = change((now) => {
      // As GitHub does it: without a base the new tree holds the new files only.
      const files = body.base_tree ? filesOfTree(now, body.base_tree) : {};
      for (const { path: at, mode, content } of body.tree) files[at] = { mode, sha: putBlob(now, content) };
      return putTree(now, files);
    });
    return answer({ sha, tree: listTree(github.state().repositories[fullName].git, sha, false), truncated: false }, '201 Created');
  }

  if (asked === 'POST git/commits') {
    only(body, ['message', 'tree', 'parents']);
    if (typeof body.message !== 'string') return refuse('a commit without a message');
    if (!object(body.tree, 'tree')) return httpError(422, 'Tree SHA does not exist');
    const parents = body.parents ?? [];
    if (!parents.every((sha) => object(sha, 'commit'))) return httpError(422, 'Parent SHA does not exist or is not a commit object');
    const sha = change((now) => putCommit(now, { tree: body.tree, parents, message: body.message }));
    if (git.nextMoves[0]?.noGh) {
      change((now) => now.nextMoves.shift());
      fs.rmSync(path.join(folder, '../gh'));
    }
    return answer({ sha, message: body.message, tree: { sha: body.tree }, parents: parents.map((parent) => ({ sha: parent })) }, '201 Created');
  }

  if ((found = /^PATCH git\/refs\/heads\/([^/]+)$/.exec(asked))) {
    only(body, ['sha', 'force']);
    if (![undefined, false].includes(body.force)) return refuse('a branch moved by force');
    return moveBranch({ change, name: decodeURIComponent(found[1]), sha: body.sha, answer, httpError });
  }
  return refuse('no such path');
}

/**
 * Moves a branch, when the new commit follows on its end. The next entry of `nextMoves` says
 * what else happens:
 *   otherHead    somebody moves the branch to this commit right before
 *   gone         somebody deletes the branch right before
 *   noGh         `gh` itself is gone from right before this move on
 *   refused      [status, message]: GitHub refuses the move
 *   moves        false: the branch stays where it is, whatever is answered
 *   answer       'cut' (the connection) or a status: what comes instead of the good answer
 *   thenTrouble  the trouble of all calls after this one
 */
function moveBranch({ change, name, sha, answer, httpError }) {
  let event = {};
  const refused = change((git) => {
    event = git.nextMoves.shift() ?? {};
    if (event.otherHead) git.heads[name] = event.otherHead;
    if (event.gone) delete git.heads[name];
    if (event.refused) return event.refused;
    if (!git.heads[name]) return [422, 'Reference does not exist'];
    if (git.objects[sha]?.type !== 'commit') return [422, 'Object does not exist'];
    if (!follows(git, sha, git.heads[name])) return [422, 'Update is not a fast forward'];
    if (event.moves !== false) git.heads[name] = sha;
    return null;
  });
  if (event.thenTrouble) {
    github.update((state) => {
      state.trouble = event.thenTrouble;
    });
  }
  if (refused) return httpError(...refused);
  if (event.answer === 'cut') {
    return finish(1, '', `Patch "${API}/git/refs": read tcp 127.0.0.1:1: read: connection reset by peer\n`);
  }
  if (event.answer) return httpError(event.answer, 'Server Error');
  return answer({ ref: `refs/heads/${name}`, object: { type: 'commit', sha } });
}

const shown = (codespace) =>
  Object.fromEntries(Object.entries(codespace).filter(([key]) => !key.startsWith('_')));

/** For another account a Codespace is not there. */
const isMine = (codespace, { account }) => codespace.owner.login === account.login;
const offeredFor = (codespace, state) =>
  state.codespaceMachines ?? state.repositories[codespace.repository.full_name].machines;

/**
 * Another size, or the deletion. `nextOrders` says what happens at the next ones: `works: false`
 * (nothing is done), `status` or `network` (an error is the answer, done or not), `old` (GitHub
 * takes the size and still names the old one), `thenTrouble`. Not known from the real GitHub: which
 * size it names while the Codespace is on, how long a deleted one can still be read, and what it
 * answers to a second deletion.
 */
function order(method, name, fields, { answer, httpError, accepted }) {
  const event = github.update((state) => state.nextOrders.shift() ?? {});
  if (method === 'DELETE' && fields.length > 0) return refuse('a DELETE with fields');
  if (method === 'PATCH' && (fields.length !== 1 || !fields[0].startsWith('machine='))) return refuse('a PATCH of something else');
  holdAt(method);
  const state = github.state();
  const codespace = state.codespaces.find((each) => each.name === name && isMine(each, state));
  if (!codespace || codespace._looksLeft === 0) return httpError(404, 'Not Found');
  const machine = offeredFor(codespace, state).find((each) => `machine=${each.name}` === fields[0]);
  if (method === 'PATCH' && !machine) return refuse('a size that is not offered');
  const after = github.update((now) => {
    const one = now.codespaces.find((each) => each.name === name);
    if (event.works !== false) {
      if (method === 'DELETE') one._looksLeft ??= now.looksUntilGone ?? undefined;
      else if (!event.old) one.machine = machine;
    }
    if (event.thenTrouble) now.trouble = event.thenTrouble;
    return shown(one);
  });
  holdAt(`${method} done`);
  if (event.status) return httpError(event.status, event.message ?? 'Made up by the test');
  if (event.network) return finish(1, '', `${method} "${API}/user/codespaces/${name}": read tcp 127.0.0.1:1: connection reset by peer\n`);
  return method === 'DELETE' ? accepted() : answer(after);
}

/**
 * A start, or a stop in a test that set `courses`. The states that follow come with the time and not
 * with the looks. Seen on the real GitHub on 2026-12-22: after a start it goes on saying Shutdown for
 * some seconds, then Queued and Starting, and is Available after 11 to 15; after a stop it goes on saying Available, then
 * ShuttingDown, and is Shutdown after 45 to 50. A start moves the time of the last use. An order for
 * what GitHub shows already changes nothing, also when the other thing is on its way. A start while it
 * starts or is on gives 200; one while it shuts down 409, and it goes on to Shutdown all the same.
 * `nextPowerOrders` says what happens at the next ones: `works: false`, `course`, `status`, `network`.
 */
function power(name, want, { answer, httpError }) {
  holdAt(want); // GitHub got nothing yet
  const ms = github.now().getTime();
  const { event, before, after } = github.update((state) => {
    passTime(state, ms);
    const one = state.codespaces.find((each) => each.name === name && isMine(each, state) && each._looksLeft !== 0);
    const next = state.nextPowerOrders.shift() ?? {};
    const there = one?.state;
    const isOff = ['Shutdown', 'Archived'].includes(there);
    const isMoot = want === 'stop' ? isOff || there === 'ShuttingDown' : !isOff || one._course?.length > 0;
    if (one && !isMoot && next.works !== false) {
      const course = next.course ?? state.courses[want];
      one._course = course.map(([seconds, to, more]) => ({ at: ms + seconds * 1000, state: to, ...more }));
      if (want === 'start') one.last_used_at = gitHubTime(ms);
    }
    return { event: next, before: there, after: one && shown(one) };
  });
  if (!after) return httpError(404, 'Not Found');
  if (want === 'start' && before === 'ShuttingDown') return httpError(409, 'The codespace is already running');
  if (event.network) return finish(1, '', `Post "${API}/user/codespaces/${name}/${want}": read tcp 127.0.0.1:1: connection reset by peer\n`);
  if (event.status) return httpError(event.status, 'Made up by the test');
  return answer(after);
}

/**
 * The one connection that the core may make itself: it brings the file with the settings. The real gh
 * starts a Codespace that is off when it connects, so anything but `Available` is a violation. The
 * script runs in a real bash, in a folder that stands for /workspaces.
 */
function connect(args) {
  const name = args[1];
  called({ kind: 'ssh', name, ...github.witness() });
  const { codespace, keeper } = github.update((state) => {
    passTime(state, github.now().getTime());
    return { codespace: state.codespaces.find((each) => each.name === name && isMine(each, state) && each._looksLeft !== 0), keeper: state.keeper };
  });
  const wanted = [
    '-c', name, '--', '-F', '/dev/null', '-i', keeper.key,
    '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', 'bash', '-s',
  ];
  if (JSON.stringify(args) !== JSON.stringify(wanted)) refuse('a connection with other arguments than for the settings file');
  if (codespace?.state !== 'Available') refuse(`a connection to a Codespace that is ${codespace?.state ?? 'not there'}`);
  if (!fs.existsSync(keeper.key) || (fs.statSync(keeper.key).mode & 0o077) !== 0) refuse('a connection without a private key');
  const script = standardInput();
  github.update((state) => { state.keeper.script = script; });
  holdAt('ssh');
  const trouble = troubleFor('ssh');
  if (trouble?.kind === 'network') return finish(255, '', 'error connecting to codespace: made up by the test\n');
  if (trouble?.kind === 'silent') return finish(0, '', '');
  if (trouble?.kind === 'much') return finish(0, MUCH, '');
  const { status, stdout, stderr } = spawnSync('/bin/bash', ['-s'], {
    input: script.replaceAll('/workspaces', keeper.workspaces),
    cwd: keeper.home,
    env: { PATH: '/usr/bin:/bin', HOME: keeper.home, TMPDIR: keeper.home },
  });
  return finish(status ?? 255, stdout, stderr);
}

/**
 * The ports of a Codespace, in the two forms that the core may use. As gh 2.102.0 (read in its source):
 * both connect, and so start a Codespace that is off or going off; here that is a violation, and so is
 * each call when the last one for this Codespace was no question that gave `Available`. `_ports` of a
 * Codespace is what it has. `portLists` says what happens at the next lists, one entry for each:
 *   opens  ports that somebody opens right before
 *   fails  what gh writes to standard error, with exit code 1
 *   says   the raw answer
 *   hold   it stands still at "ports"
 *   then   the state of the Codespace after it, or "gone"
 *   thenTrouble  the trouble of all calls after it
 * `portChanges` says it for the change of a port, by its number:
 *   becomes  what the port is after it, or "gone"; else private, and with `fails` as it was
 *   fails, hold, then, thenTrouble  as above. gh can also end well although nothing changed.
 */
function ports(args) {
  const isChange = args[0] === 'visibility';
  const name = args[isChange ? 3 : 1];
  const [port, visibility] = isChange ? (args[1] ?? '').split(':') : [];
  called({ kind: isChange ? 'port' : 'ports', name, ...(isChange && { port: Number(port) }), ...github.witness() });
  const wanted = isChange ? ['visibility', `${Number(port)}:private`, '-c', name] : ['-c', name, '--json', 'sourcePort,visibility'];
  if (isChange && visibility !== 'private') refuse('a port that is opened');
  if (JSON.stringify(args) !== JSON.stringify(wanted)) refuse('the ports in another form');
  const { event, codespace, allows, isKnownOn } = github.update((state) => {
    passTime(state, github.now().getTime());
    return {
      isKnownOn: state.knownOn.includes(name),
      event: (isChange ? state.portChanges[port] : state.portLists.shift()) ?? {},
      codespace: state.codespaces.find((each) => each.name === name && isMine(each, state) && each._looksLeft !== 0),
      allows: state.allows,
    };
  });
  if (codespace?.state !== 'Available') refuse(`a connection to a Codespace that is ${codespace?.state ?? 'not there'}`);
  if (!isKnownOn) refuse('a connection without a question to GitHub right before it');
  noteQuestion(name, false);
  if (isChange && !allows.includes('port')) refuse('no change of a port in this test');
  if (event.hold) hold('ports');
  const change = (work) => github.update((state) => {
    const one = state.codespaces.find((each) => each.name === name);
    one._ports = work(one._ports ?? []);
    if (event.then === 'gone') one._looksLeft = 0;
    else if (event.then) one.state = event.then;
    if (event.thenTrouble) state.trouble = event.thenTrouble;
    return one._ports;
  });
  const others = (all, gone) => all.filter(({ sourcePort }) => !gone.includes(sourcePort));
  if (isChange) {
    const before = codespace._ports?.find(({ sourcePort }) => sourcePort === Number(port))?.visibility;
    const after = event.becomes ?? (event.fails ? before : 'private');
    change((all) => [...others(all, [Number(port)]), ...(after === 'gone' ? [] : [{ sourcePort: Number(port), visibility: after }])]);
    return event.fails ? finish(1, '', `${event.fails}\n`) : finish(0, '', '');
  }
  const opened = event.opens ?? [];
  const all = change((present) => [...others(present, opened.map(({ sourcePort }) => sourcePort)), ...opened]);
  if (event.fails) return finish(1, '', `${event.fails}\n`);
  return finish(0, event.says ?? `${JSON.stringify(all)}\n`, '');
}

/** GitHub goes on setting it up, whether it is looked at or asked to stop. */
function setUp(codespace, { looksUntilOn }) {
  if (codespace.state !== 'Provisioning' || looksUntilOn === null) return;
  codespace._setUpLooks = (codespace._setUpLooks ?? 0) + 1;
  if (codespace._setUpLooks >= looksUntilOn) codespace.state = 'Available';
}

/**
 * Reads Codespaces. With each look time goes on for them: one that shuts down is off after a few
 * looks, or never when told so; one that is set up is on after a few looks when told so; one
 * that shows up late is there after `_hiddenFor` looks; one that is deleted is gone, or in the state
 * `goneAs`, after `_looksLeft` looks.
 */
function look(which) {
  return github.update((state) => {
    passTime(state, github.now().getTime());
    if (state.goneAs) {
      for (const codespace of state.codespaces) if (codespace._looksLeft === 0) codespace.state = state.goneAs;
    } else state.codespaces = state.codespaces.filter((codespace) => codespace._looksLeft !== 0);
    const late = state.codespaces.filter((codespace) => codespace._hiddenFor > 0);
    if (late.length > 0) {
      const seen = state.codespaces.filter((codespace) => !late.includes(codespace) && which(codespace));
      for (const codespace of late) codespace._hiddenFor -= 1;
      return seen.map(shown);
    }
    const found = state.codespaces.filter((codespace) => isMine(codespace, state) && which(codespace));
    const asSeen = found.map(shown);
    for (const codespace of found) {
      setUp(codespace, state);
      if (codespace._looksLeft > 0) codespace._looksLeft -= 1;
      // With a course the time says when it is off, and not the looks.
      if (codespace.state !== 'ShuttingDown' || state.looksUntilOff === null || state.courses.stop) continue;
      codespace._looks = (codespace._looks ?? 0) + 1;
      if (codespace._looks >= state.looksUntilOff) stopNow(codespace, github.now().getTime());
    }
    return asSeen;
  });
}

function minutes(duration) {
  if (!/^(\d+h)?(\d+m)?(\d+s)?$/.test(duration ?? '') || !duration) {
    return refuse(`no duration: ${duration}`);
  }
  const part = (unit) => Number(new RegExp(`(\\d+)${unit}`).exec(duration)?.[1] ?? 0);
  return part('h') * 60 + part('m') + part('s') / 60;
}

function create(args) {
  const { flags, words } = parse(
    args,
    {
      '-R': 'repository',
      '--repo': 'repository',
      '-b': 'branch',
      '--branch': 'branch',
      '-m': 'machine',
      '--machine': 'machine',
      '-d': 'displayName',
      '--display-name': 'displayName',
      '--idle-timeout': 'idle',
      '--retention-period': 'retention',
      '--devcontainer-path': 'devcontainerPath',
    },
    {}, // --default-permissions, which takes fewer rights silently, is refused with the rest
  );
  if (!github.state().allows.includes('create')) refuse('no creation in this test');
  if (words.length > 0) refuse(`unknown words ${words.join(' ')}`);
  const wish = Object.fromEntries(flags);
  wish.idleMinutes = minutes(wish.idle);
  wish.retentionMinutes = minutes(wish.retention);
  called({ kind: 'create', wish });

  const fails = (message) => finish(1, '', `${message}\n`);
  const trouble = troubleFor('create');
  if (trouble?.kind === 'signed-out') return signedOut();
  if (trouble?.kind === 'network') {
    return fails(
      `error getting repository: Get "${API}/repos/${wish.repository}": dial tcp 127.0.0.1:1: connect: connection refused`,
    );
  }
  if (trouble?.kind === 'http') {
    return fails(
      `error getting repository: HTTP ${trouble.status}: ${trouble.message} (${API}/repos/${wish.repository})`,
    );
  }

  const { event, repository, account, scopes } = github.update((state) => ({
    event: state.nextCreations.shift() ?? {},
    repository: state.repositories[wish.repository],
    account: state.account,
    scopes: state.scopes,
  }));
  if (!repository) {
    return fails(
      `error getting repository: HTTP 404: Not Found (${API}/repos/${wish.repository})`,
    );
  }
  if (scopes && !scopes.includes('codespace')) {
    return fails('error checking codespace ownership: you cannot create codespaces with that repository');
  }
  const payer = event.set?.billable_owner?.login ? event.set.billable_owner : repository.payer;
  const paidBy = `  ✓ Codespaces usage for this repository is paid for by ${payer.login}\n`;
  const machine = repository.machines.find((each) => each.name === wish.machine);
  // Without --devcontainer-path gh asks which file to take when there are several, or one in
  // another place than the usual ones. Here nobody can answer.
  const files = repository.devcontainers ?? [repository.devcontainerPath].filter(Boolean);
  const usual = ['.devcontainer/devcontainer.json', '.devcontainer.json'];
  if (wish.devcontainerPath === undefined && (files.length > 1 || (files.length === 1 && !usual.includes(files[0])))) {
    return fails(`${paidBy}failed to prompt: no terminal`);
  }
  if (!repository.branches.includes(wish.branch)) {
    return fails(`${paidBy}error getting machine type: HTTP 400: ${BAD_REF} (${API}/repos/${wish.repository}/codespaces/machines)`);
  }
  if (!machine) {
    return fails(`${paidBy}error getting machine type: there is no such machine for the repository: ${wish.machine}`);
  }
  if ((wish.displayName ?? '').length > 48) {
    return fails(`${paidBy}error creating codespace: display name should contain a maximum of 48 characters`);
  }

  if (event.hold === 'request') hold('create');
  if (repository.approvalUrl) {
    return finish(
      1,
      '',
      `${paidBy}You must authorize or deny additional permissions requested by this codespace before continuing.\n` +
        `Open this URL in your browser to review and authorize additional permissions: ${repository.approvalUrl}\n` +
        'Alternatively, you can run "create" with the "--default-permissions" option to continue without authorizing additional permissions.\n',
    );
  }

  let name = null;
  if (event.made !== false) {
    name = github.update((state) => {
      const id = state.nextId;
      state.nextId += 1;
      const ms = github.now().getTime();
      const codespace = codespaceJson({
        id,
        name: `made-${id}-jj6wxpv54r9g2jjxj`,
        displayName: wish.displayName,
        owner: account,
        repository: wish.repository,
        machine,
        ms,
        billable_owner: payer,
        state: 'Provisioning',
        idle_timeout_minutes: wish.idleMinutes,
        retention_period_minutes: wish.retentionMinutes,
        devcontainer_path: wish.devcontainerPath ?? null,
        ...event.set,
      });
      codespace.git_status.ref = wish.branch;
      for (const field of event.without ?? []) delete codespace[field];
      if (event.hidden) codespace._hidden = true;
      if (event.hiddenFor) codespace._hiddenFor = event.hiddenFor;
      state.codespaces.push(codespace);
      return codespace.name;
    });
  }
  if (event.thenTrouble) {
    github.update((state) => {
      state.trouble = event.thenTrouble;
    });
  }
  if (event.hold === 'answer') hold('create');
  if (event.error !== undefined) return finish(1, '', `${paidBy}${event.error}\n`);
  return finish(0, `${name}\n`, paidBy);
}

if (argv[0] === 'api') api(argv.slice(1));
else if (argv[0] === 'codespace' && argv[1] === 'create') create(argv.slice(2));
else if (argv[0] === 'codespace' && argv[1] === 'ssh') connect(argv.slice(2));
else if (argv[0] === 'codespace' && argv[1] === 'ports') ports(argv.slice(2));
else refuse('a command that the core must not use');
