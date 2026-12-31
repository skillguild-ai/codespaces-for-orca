// What the plugin asks GitHub, through `gh`. Only `gh api` and `gh codespace create` are used, and in one
// place each `gh codespace ssh` and `gh codespace ports`: `gh` starts a stopped Codespace with every
// command that connects to it (ssh, ports, logs, cp ...).
import { runCommand } from './command.js';
import { PluginError } from './errors.js';
import { DEFAULT_HOST, isValidHost } from './host.js';

const CREATE_LIMIT_MS = 180_000; // gh itself waits up to 2 minutes for a creation in the background
const LIST_LIMIT_MS = 60_000;
const WRITE_LIMIT_MS = 45_000;
const AUTH_STATUS_LIMIT_MS = 30_000;
const PORTS_LIMIT_MS = 20_000; // a stop from elsewhere takes longer, and gh would start the Codespace after it

const noRefreshSupport = new Map();

export async function signedInHosts(command = 'gh', { now = () => new Date(), githubHost = DEFAULT_HOST } = {}) {
  const what = 'The signed-in GitHub hosts could not be read.';
  const env = authStatusEnvironment();
  let stdout;
  try {
    const noRefresh = await supportsNoRefresh(command, env);
    const args = ['auth', 'status', '--active', '--json', 'hosts', ...(noRefresh ? ['--no-refresh'] : [])];
    ({ stdout } = await runCommand(command, args, { timeoutMs: AUTH_STATUS_LIMIT_MS, env }));
  } catch (error) {
    if (error instanceof PluginError && error.code === 'command-failed' && /unknown flag:.*--json|flag.*--json|--json.*not/i.test(error.stderr ?? '')) {
      throw new PluginError('gh-too-old', {
        what: 'The installed gh is too old to list signed-in GitHub hosts (gh 2.81 or newer is needed).',
        state: NOTHING_CHANGED,
        next: 'Update gh to 2.81 or newer (https://cli.github.com), then try again.',
      });
    }
    throw explain(error, what, githubHost);
  }

  const answer = parse(what, stdout);
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw badAnswer(what);
  const { hosts } = answer;
  if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) throw badAnswer(what);

  const nowMs = now().getTime();
  const byHost = new Map();
  for (const [rawHost, entries] of Object.entries(hosts)) {
    const host = rawHost.toLowerCase();
    if (!isValidHost(host) || !Array.isArray(entries) || entries.length === 0) continue;
    const entry = entries.find((one) => one?.active === true) ?? entries[0];
    if (!entry || typeof entry !== 'object') continue;
    const state = typeof entry.state === 'string' ? entry.state : 'error';
    const signedIn = isSignedInEntry(entry, nowMs);
    const previous = byHost.get(host);
    if (!previous || (!previous.signedIn && signedIn)) byHost.set(host, { host, signedIn, state });
  }
  return [...byHost.values()].sort(compareHosts);
}

export function openGh(command, githubHost = DEFAULT_HOST) {
  const apiPrefix = ['api', '--hostname', githubHost];
  // Words of gh 2.102.0 (pkg/cmd/codespace/create.go), when it has no terminal to ask in.
  const approval = new RegExp(String.raw`authorize additional permissions: (https://${RegExp.escape(githubHost)}/\S+)`);
  const run = (args, timeoutMs, input) => runCommand(command, args, { timeoutMs, env: environment(githubHost), input });

  // `what` is the sentence for the person when it fails.
  async function api(what, args, timeoutMs, input) {
    let stdout;
    try {
      ({ stdout } = await run([...apiPrefix, ...args], timeoutMs, input));
    } catch (error) {
      throw explain(error, what, githubHost);
    }
    return stdout;
  }
  // Sends an order once. `refused` means that nothing was done, for sure.
  async function order(what, args) {
    try {
      await run([...apiPrefix, ...args]);
      return { outcome: 'taken' };
    } catch (error) {
      const refused = error.code === 'command-missing' || error.exitCode === 4 || /HTTP 4(?!08)\d\d/.test(error.stderr);
      return { outcome: refused ? 'refused' : 'unknown', error: explain(error, what, githubHost) };
    }
  }
  const json = async (what, args, timeoutMs) => parse(what, await api(what, args, timeoutMs));
  // GitHub must just have said "Available".
  async function connected(what, args) {
    try {
      return (await run(['codespace', ...args], PORTS_LIMIT_MS)).stdout;
    } catch (error) {
      throw explain(error, what, githubHost);
    }
  }

  async function repositoryFacts(repository) {
    const what = `The repository ${repository} could not be read.`;
    const answer = await json(what, [`repos/${repository}`]);
    field(what, answer, 'default_branch');
    return answer;
  }

  // Writes one thing. An error is `refused` when GitHub said no, so that surely nothing was done.
  // 408 (a time-out) and 429 (too many questions) mean "ask again".
  async function send(what, method, path, body) {
    try {
      return parse(what, await api(what, ['-X', method, path, '--input', '-'], undefined, JSON.stringify(body)));
    } catch (error) {
      if (error.code !== 'signed-out' && /\(HTTP 4(?!08|29)\d\d\)/.test(error.what)) error.refused = true;
      throw error;
    }
  }

  return {
    signedInHosts: (options) => signedInHosts(command, { githubHost, ...options }),

    // The login of the signed-in account, once it is clear that it may use Codespaces.
    async account() {
      const what = 'The signed-in GitHub account could not be read.';
      const answer = await api(what, ['-i', 'user']);
      const [head, body] = splitOnce(answer.replaceAll('\r\n', '\n'), '\n\n');
      const scopes = /^x-oauth-scopes:(.*)$/im.exec(head)?.[1].trim();
      // A fine-grained token names no scopes: GitHub then answers for itself at the next question.
      if (scopes && !scopes.split(',').some((scope) => scope.trim() === 'codespace')) throw scopeMissing(what, githubHost);
      return field(what, parse(what, body), 'login');
    },

    async defaultBranch(repository) {
      return (await repositoryFacts(repository)).default_branch;
    },

    repository: repositoryFacts,

    async branch(repository, branch) {
      const what = `The branch ${branch} of ${repository} could not be read.`;
      const answer = await json(what, [`repos/${repository}/branches/${encodeURIComponent(branch)}`]);
      const { sha: head, commit } = field(what, answer, 'commit');
      return { head, tree: field(what, commit?.tree, 'sha'), isProtected: answer.protected === true };
    },

    // What lies in a folder at a commit, as a list; something else when `path` is no folder; null
    // when it is not there.
    async folder(repository, commit, path) {
      try {
        return await json(`${path} in ${repository} could not be read.`, [`repos/${repository}/contents/${path}?${query({ ref: commit })}`]);
      } catch (error) {
        if (error.code === 'not-found') return null;
        throw error;
      }
    },

    async tree(repository, sha) {
      const what = `A folder of ${repository} could not be read.`;
      const answer = await json(what, [`repos/${repository}/git/trees/${sha}?recursive=1`]);
      if (answer.truncated) throw badAnswer(what);
      return field(what, answer, 'tree');
    },

    async blob(repository, sha) {
      const what = `A file of ${repository} could not be read.`;
      return Buffer.from(field(what, await json(what, [`repos/${repository}/git/blobs/${sha}`]), 'content'), 'base64');
    },

    // The tree `base` with these files added. No branch has it yet, and so it is with makeCommit.
    async makeTree(repository, base, files) {
      const what = `GitHub did not take the files for ${repository}.`;
      const added = files.map(({ path, text, executable }) => ({
        path,
        mode: executable ? '100755' : '100644',
        type: 'blob',
        content: text,
      }));
      return field(what, await send(what, 'POST', `repos/${repository}/git/trees`, { base_tree: base, tree: added }), 'sha');
    },

    async makeCommit(repository, commit) {
      const what = `GitHub did not take the commit for ${repository}.`;
      return field(what, await send(what, 'POST', `repos/${repository}/git/commits`, commit), 'sha');
    },

    // Never by force: GitHub refuses it when somebody else's commit would be lost.
    async moveBranch(repository, branch, sha) {
      const what = `GitHub did not move the branch ${branch} of ${repository} to the new commit.`;
      await send(what, 'PATCH', `repos/${repository}/git/refs/heads/${encodeURIComponent(branch)}`, { sha, force: false });
    },

    // Who pays, and the devcontainer file that GitHub would take.
    async creationDefaults(repository, branch) {
      const what = `GitHub did not say who pays for a Codespace of ${repository}.`;
      const answer = await json(what, [`repos/${repository}/codespaces/new?${query({ ref: branch })}`]);
      const { login, type } = field(what, answer, 'billable_owner');
      return { payer: { login, type }, devcontainerPath: answer.defaults?.devcontainer_path ?? null };
    },

    async machines(repository, branch, devcontainerPath) {
      const what = `GitHub did not say which machine sizes it offers for ${repository} on the branch ${branch}.`;
      const wish = query({ ref: branch, devcontainer_path: devcontainerPath });
      return field(what, await json(what, [`repos/${repository}/codespaces/machines?${wish}`]), 'machines');
    },

    async codespaces() {
      const what = 'The list of Codespaces could not be read from GitHub.';
      const pages = await json(what, ['--paginate', '--slurp', 'user/codespaces?per_page=100'], LIST_LIMIT_MS);
      if (!Array.isArray(pages)) throw badAnswer(what);
      return pages.flatMap((page) => field(what, page, 'codespaces'));
    },

    async codespace(name, limitMs) {
      const what = `The Codespace ${name} could not be read from GitHub.`;
      // Anything else, such as "..", would ask for another place on GitHub.
      if (!NAME.test(name)) throw notFound(what);
      const answer = await json(what, [`user/codespaces/${encodeURIComponent(name)}`], limitMs);
      field(what, answer, 'id');
      return answer;
    },

    async stop(name) {
      const what = `GitHub did not take the order to stop the Codespace ${name}.`;
      await api(what, ['-X', 'POST', `user/codespaces/${encodeURIComponent(name)}/stop`]);
    },

    start: (name) => order(`GitHub did not take the order to start the Codespace ${name}.`, ['-X', 'POST', `user/codespaces/${encodeURIComponent(name)}/start`]),

    // The settings for the keeper on a Codespace. It connects, so GitHub must just have said "Available".
    // Not through Orca's own way, which bin/connect.sh keeps shut until the start is finished.
    async writeSettings(name, key, content) {
      const what = `The settings could not be written on the Codespace ${name}.`;
      const ssh = ['-F', '/dev/null', '-i', key, '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none'];
      try {
        const { stdout } = await run(['codespace', 'ssh', '-c', name, '--', ...ssh, 'bash', '-s'], WRITE_LIMIT_MS, settingsScript(content));
        if (stdout.trimEnd().split('\n').at(-1) === WRITTEN) return;
      } catch (error) {
        throw explain(error, what, githubHost);
      }
      throw badAnswer(what);
    },

    // Each forwarded port as { sourcePort, visibility }. GitHub's own internal ones are not told.
    async ports(name) {
      const what = `The ports of the Codespace ${name} could not be read.`;
      const list = parse(what, await connected(what, ['ports', '-c', name, '--json', 'sourcePort,visibility']));
      const isPort = (one) => Number.isInteger(one?.sourcePort) && typeof one.visibility === 'string';
      if (Array.isArray(list) && list.every(isPort)) return list;
      throw badAnswer(what);
    },

    async makePortPrivate(name, port) {
      await connected(`Port ${port} of the Codespace ${name} could not be set to private.`, ['ports', 'visibility', `${port}:private`, '-c', name]);
    },

    // The repositories whose Codespaces get this secret of the person, or null when there is none. GitHub tells
    // no value.
    async secretRepositories(secret) {
      const what = `GitHub did not say who gets the secret ${secret}.`;
      try {
        const answer = await json(what, [`user/codespaces/secrets/${secret}/repositories?per_page=100`]);
        const list = field(what, answer, 'repositories');
        if (answer.total_count > list.length) throw badAnswer(what); // a part of the list would take the secret from the rest
        return list.map(({ full_name: name }) => name);
      } catch (error) {
        if (error.code !== 'not-found') throw error;
        // GitHub also says "not found" to a sign-in without the right to ask. Then this fails too.
        await json(what, ['user/codespaces/secrets?per_page=1']);
        return null;
      }
    },

    // The sizes that GitHub offers for a Codespace that exists.
    async machinesFor(name) {
      const what = `GitHub did not say which machine sizes it offers for the Codespace ${name}.`;
      return field(what, await json(what, [`user/codespaces/${encodeURIComponent(name)}/machines`]), 'machines');
    },

    setMachine: (name, machine) =>
      order(`GitHub did not take the order to change the size of the Codespace ${name}.`, [
        '-X', 'PATCH', `user/codespaces/${encodeURIComponent(name)}`, '-f', `machine=${machine}`,
      ]),

    remove: (name) =>
      order(`GitHub did not take the order to delete the Codespace ${name}.`, ['-X', 'DELETE', `user/codespaces/${encodeURIComponent(name)}`]),

    // Asks GitHub once for a Codespace. The answer says what is known after it:
    //   sent           GitHub made it; `name` is its permanent name, or null when gh printed none
    //   approval       nothing is made: GitHub wants the person's approval at `url`
    //   not-sent       gh did not get as far as asking; `error` says why
    //   refused        nothing is made, for sure; `error` says why, `next` what helps
    //   unknown        one may exist or not
    async create(plan) {
      const args = [
        'codespace',
        'create',
        `--repo=${plan.repository}`,
        `--branch=${plan.branch}`,
        `--machine=${plan.machine.name}`,
        `--display-name=${plan.displayName}`,
        `--idle-timeout=${plan.idleMinutes}m`,
        `--retention-period=${plan.retentionDays * 24}h`,
      ];
      if (plan.devcontainerPath) args.push(`--devcontainer-path=${plan.devcontainerPath}`);
      try {
        const { stdout } = await run(args, CREATE_LIMIT_MS);
        const name = stdout.trim();
        return { outcome: 'sent', name: NAME.test(name) ? name : null };
      } catch (error) {
        const said = error.stderr ?? '';
        const url = approval.exec(said)?.[1];
        if (url) return { outcome: 'approval', url };
        const explained = explain(error, 'The creation of the Codespace failed.', githubHost);
        if (error.code === 'command-missing' || error.exitCode === 4) return { outcome: 'not-sent', error: explained };
        if (!SURELY_NOTHING_MADE.test(said)) return { outcome: 'unknown', error: explained };
        const next = PROMPT.test(said) ? NAME_THE_DEVCONTAINER : 'Solve what it says, then ask for a new plan.';
        return { outcome: 'refused', error: explained, next };
      }
    },
  };
}

const WRITTEN = 'settings-written';
// In brackets, so that nothing of it runs when the connection cuts it off. No reader ever sees half a file.
// The content is a yes or no and a time (keeperContent), never with a quote.
const settingsScript = (content) => `{
  set -e
  folder=/workspaces/.orca-keeper
  mkdir -p -m 700 "$folder"
  fresh=$(mktemp "$folder/.settings.XXXXXX")
  trap 'rm -f "$fresh"' EXIT
  printf %s '${content}' >"$fresh"
  mv -f "$fresh" "$folder/settings.json"
  echo ${WRITTEN}
  exit
}
`;

const NAME = /^[A-Za-z0-9][A-Za-z0-9-]*$/;

// Either gh ended before it asked GitHub to make anything, or GitHub answered the request itself
// with a refusal. "error creating codespace: failed to get codespace: HTTP 404" is none of these:
// there GitHub had begun to make one. Nor is 408, a time-out.
const SURELY_NOTHING_MADE =
  /^(?:failed to prompt:|error getting repository|error checking codespace ownership|error getting devcontainer\.json paths|error getting machine type|there are no available machine types|error creating codespace: display name|error creating codespace: HTTP 4(?!08)\d\d\b)/m;

// gh has only one question left to ask, because the plan names all the rest.
const PROMPT = /^failed to prompt:/m;
const NAME_THE_DEVCONTAINER =
  'The repository has more than one devcontainer file, or one outside the usual places, so one must be named. ' +
  'Ask for a new plan with its path as devcontainerPath in codespace_new, for example .devcontainer/<name>/devcontainer.json.';

// Kept away from gh: what makes it print more (its debug output can hold headers) or take another
// repository, and what sends `gh codespace` to another server or place than `gh api`.
const NOT_FOR_GH = [
  'GH_DEBUG', 'DEBUG', 'GH_FORCE_TTY', 'CLICOLOR_FORCE', 'GH_REPO',
  'GITHUB_API_URL', 'GITHUB_SERVER_URL', 'VSCS_LOCATION', 'VSCS_TARGET', 'VSCS_TARGET_URL',
];

// No questions, no colours, and the same host for every call.
function environment(githubHost) {
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', GH_HOST: githubHost };
  for (const name of NOT_FOR_GH) delete env[name];
  return env;
}

function authStatusEnvironment() {
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' };
  delete env.GH_HOST;
  for (const name of NOT_FOR_GH) delete env[name];
  return env;
}

async function supportsNoRefresh(command, env) {
  if (noRefreshSupport.has(command)) return noRefreshSupport.get(command);
  try {
    const { stdout, stderr } = await runCommand(command, ['auth', 'status', '--help'], { timeoutMs: 10_000, env });
    const supported = /--no-refresh\b/.test(`${stdout}\n${stderr}`);
    noRefreshSupport.set(command, supported);
    return supported;
  } catch (error) {
    if (error?.code === 'command-missing') throw error;
    return false;
  }
}

function isSignedInEntry(entry, nowMs) {
  if (entry.state === 'success') return true;
  if (entry.state !== 'error' || entry.refreshable !== true) return false;
  const tokenExpiresAt = typeof entry.tokenExpiresAt === 'string' ? Date.parse(entry.tokenExpiresAt) : NaN;
  if (!Number.isFinite(tokenExpiresAt) || tokenExpiresAt > nowMs) return false;
  if (entry.refreshTokenExpiresAt === undefined || entry.refreshTokenExpiresAt === null || entry.refreshTokenExpiresAt === '') return true;
  const refreshExpiresAt = typeof entry.refreshTokenExpiresAt === 'string' ? Date.parse(entry.refreshTokenExpiresAt) : NaN;
  return Number.isFinite(refreshExpiresAt) && refreshExpiresAt > nowMs;
}

function compareHosts(a, b) {
  if (a.host === b.host) return 0;
  if (a.host === DEFAULT_HOST) return -1;
  if (b.host === DEFAULT_HOST) return 1;
  return a.host < b.host ? -1 : 1;
}

const NOTHING_CHANGED = 'Nothing was changed by this.';

function commandDetail(error) {
  if (error.code !== 'command-failed') return '';
  if (error.signal) return `gh was ended by ${error.signal}.`;
  if (error.spawnCode) return `gh could not be started (${error.spawnCode}).`;
  if (Number.isInteger(error.exitCode)) return `gh failed with exit code ${error.exitCode}.`;
  return '';
}

function explain(error, what, githubHost) {
  if (!(error instanceof PluginError)) return error;
  const said = error.stderr?.trim().replace(/([^.])$/, '$1.');
  const detail = said ? `gh said: ${said}` : commandDetail(error);
  const make = (code, next, state = NOTHING_CHANGED) =>
    new PluginError(code, { what: detail ? `${what} ${detail}` : what, state, next });

  if (error.code === 'command-missing') {
    return make('gh-missing', `Install the GitHub command line tool gh (https://cli.github.com), then run: gh auth login -h ${githubHost} -s codespace`);
  }
  if (error.code === 'command-timed-out') {
    return make('gh-timed-out', 'Check the network and try again.', 'GitHub gave no answer in time, so the present state is not known.');
  }
  if (error.code === 'command-too-much-output') {
    what += ' gh printed too much and was ended.';
    return make('gh-too-much-output', 'Look at the present state before you try again.', 'What it had done before that is not known.');
  }
  if (/needs the "codespace" scope/.test(said)) return scopeMissing(what, githubHost);
  if (error.exitCode === 4 || /HTTP 401/.test(said)) {
    return make('signed-out', `Sign in on this computer with: gh auth login -h ${githubHost} -s codespace`);
  }
  if (/HTTP 404/.test(said)) return notFound(`${what} gh said: ${said}`);
  if (/HTTP 4\d\d/.test(said)) return make('gh-failed', 'GitHub refused it: solve what it says, then try again.');
  return make('gh-failed', 'Check the network and https://www.githubstatus.com, then try again.');
}

const scopeMissing = (what, githubHost) =>
  new PluginError('scope-missing', {
    what: `${what} The sign-in of gh lacks the right "codespace", which lets gh list, create, start, stop, connect to, change, and delete your Codespaces.`,
    state: NOTHING_CHANGED,
    next: `Run this on your computer: gh auth refresh -h ${githubHost} -s codespace`,
  });

const notFound = (what) =>
  new PluginError('not-found', {
    what,
    state: NOTHING_CHANGED,
    next: 'Check the name, and that the signed-in account may see it.',
  });

const badAnswer = (what) =>
  new PluginError('bad-answer', {
    what: `${what} The answer was not in the expected form.`,
    state: NOTHING_CHANGED,
    next: 'Try again. If it stays so, update gh and this plugin.',
  });

function parse(what, text) {
  try {
    return JSON.parse(text);
  } catch {
    throw badAnswer(what);
  }
}

function field(what, answer, name) {
  const value = answer?.[name];
  if (value === undefined || value === null) throw badAnswer(what);
  return value;
}

function query(values) {
  return new URLSearchParams(Object.entries(values).filter(([, value]) => value)).toString();
}

function splitOnce(text, mark) {
  const at = text.indexOf(mark);
  return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + mark.length)];
}
