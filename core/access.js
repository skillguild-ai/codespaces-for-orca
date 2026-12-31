// Whether a Codespace can read another repository and push to it. The script access.sh does the asking, on
// the Codespace itself. No token passes through here.
import { PluginError } from './errors.js';
import { clean, cut } from './foreign-text.js';
import { DEFAULT_HOST, ghCommand } from './host.js';
import { isRepositoryName } from './plan.js';
import { mustConnect, runScript } from './remote-script.js';
import { holdsToken } from './secrets.js';
import { rebuildText } from './template.js';

const LIMIT_MS = 100_000;
const SAID_LIMIT = 300;
export const SECRET = 'OTHER_REPOS_TOKEN';

const REASONS = {
  'not-reached': 'GitHub was not reached from the Codespace, so nothing is known about the token. Try again.',
  'no-helper': (name, githubHost) =>
    `This Codespace does not have the plugin's sign-in helper for git: it was made before there was one, or from another devcontainer file. A rebuild with the plugin's template brings it. ${rebuildText(name, githubHost)}`,
  'other-helper': (_name, githubHost) =>
    `Git's settings on the Codespace have another sign-in for ${githubHost}, or take GitHub's own away, so the plugin's helper is not used there.`,
  'not-known': `GitHub refused git, and did not say whether it takes the token in ${SECRET}. Try again in a while.`,
  'no-token': `There is no token for other repositories on the Codespace. It belongs into the Codespaces secret ${SECRET}, and is there a few seconds after it was stored.`,
  'not-valid': `GitHub does not take the token in ${SECRET}: it is mistyped, over or taken back. GitHub does not say which.`,
  'not-allowed':
    'GitHub knows the token but does not allow this. Either the token does not include this repository, or it lacks the right (Contents: read and write), or the organisation has not approved the token yet. A wrong name of the repository looks the same.',
};

export async function checkAccess({ gh, records, checkWay, githubHost = DEFAULT_HOST }, name, repository, { connection, timeoutMs = LIMIT_MS } = {}) {
  const wanted = repositoryName(repository, githubHost);
  mustConnect(connection);
  const codespace = await gh.codespace(name);
  await records.mustRead(codespace);
  // `gh` starts a Codespace that is off when something connects to it.
  if (codespace.state !== 'Available') {
    throw refused('codespace-off', `The Codespace ${name} is not on: GitHub says ${codespace.state}.`, 'Start it, then ask again.');
  }
  await checkWay(codespace.id);
  const { read, push, reason, said } = await runScript(name, connection, {
    script: 'access.sh',
    limit: 'ACCESS_SECONDS',
    before: `ACCESS_REPOSITORY='${wanted}'\nACCESS_HOST='${githubHost}'\n`,
    timeoutMs,
    fits,
    code: 'access',
    what: 'The check of the access from the Codespace',
    state: NOT_CHECKED,
    next: 'Try again. If it stays so, look at the Codespace by hand.',
  });
  const isOwn = isSame(wanted, codespace.repository?.full_name ?? '');
  return { id: codespace.id, name, repository: wanted, read, push, reason, text: textOf(name, wanted, { read, push, reason, said, isOwn, githubHost }) };
}

// Large and small letters are the same to GitHub.
export const isSame = (one, two) => one.toLowerCase() === two.toLowerCase();

// It goes into a script there, so it holds nothing that a shell reads in another way.
export function repositoryName(given, githubHost = DEFAULT_HOST) {
  const prefix = new RegExp(`^https://${RegExp.escape(githubHost)}/`, 'i');
  const name = String(given).replace(prefix, '').replace(/\.git$/i, '');
  if (typeof given === 'string' && isRepositoryName(name) && !holdsToken(given)) return name;
  throw refused('bad-repository', `"${cut(clean(String(given)), 100)}" is no repository on GitHub.`, 'Name it as owner/name.');
}

const isFlag = (value) => typeof value === 'boolean';

function fits(answer) {
  const { access, read, push, reason, said } = answer ?? {};
  const known = read && push ? reason === null : typeof reason === 'string' && Object.hasOwn(REASONS, reason);
  return access === 1 && isFlag(read) && isFlag(push) && known && (said === null || typeof said === 'string');
}

function textOf(name, repository, { read, push, reason, said, isOwn, githubHost }) {
  const works = (flag) => (flag ? 'works' : 'does not work');
  const isAboutToken = ['no-token', 'not-valid', 'not-allowed', 'not-known'].includes(reason);
  const explanation = REASONS[reason];
  const why =
    isOwn && isAboutToken
      ? "GitHub refuses the Codespace's own sign-in there. Look whether your account may still push to it."
      : typeof explanation === 'function'
        ? explanation(name, githubHost)
        : explanation;
  return [
    `${repository}, from the Codespace ${name}: reading ${works(read)}, pushing ${works(push)}.`,
    ...(reason
      ? [why, ...(said ? [`What came back: ${cut(clean(said), SAID_LIMIT)}`] : [])]
      : [
          isOwn
            ? 'An agent there uses git and `gh` as always.'
            : `An agent there uses git as always. For this repository \`gh\` needs the token before it: GH_TOKEN="$${SECRET}" ${ghCommand(githubHost, '...')}`,
          'A protected branch can still refuse a push: the check does not try that.',
        ]),
  ].join('\n');
}

const NOT_CHECKED = 'Nothing was changed. Whether the Codespace reaches the repository is not known.';
const refused = (code, what, next) => new PluginError(code, { what, state: NOT_CHECKED, next });
