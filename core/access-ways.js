// The two ways in which a person gives a Codespace access to another repository, step by step. It only asks
// GitHub and changes nothing. No token passes through here: its value goes from GitHub's page into the prompt
// of `gh secret set`.
import { isSame, repositoryName, SECRET } from './access.js';
import { DEFAULT_HOST, ghCommand, webUrl } from './host.js';

const DAYS = 30;
const NAME_LIMIT = 40; // of a token, by GitHub
const COPY = '.devcontainer/orca/devcontainer.json';

export async function waysToAccess({ gh, githubHost = DEFAULT_HOST }, repository, { name, push = true, pullRequests = false } = {}) {
  const wanted = repositoryName(repository, githubHost);
  const codespace = name === undefined ? null : await gh.codespace(name);
  const own = codespace?.repository?.full_name ?? null;
  if (own && isSame(own, wanted)) {
    return { id: codespace.id, isOwn: true, text: `${wanted} is the Codespace's own repository. It reaches that by itself, with no token.` };
  }
  // The check on the Codespace does not need this computer to see the repository. The steps do.
  const facts = await gh.repository(wanted).catch((error) => {
    if (error.code !== 'not-found' || !codespace) throw error;
    return null;
  });
  if (!facts) {
    return {
      id: codespace.id,
      text: `No steps are given: gh on this computer does not see ${wanted}, and they need what it sees. Either the repository is not there, or the GitHub account signed in here may not see it.`,
    };
  }
  const { full_name: other = wanted, owner, private: isPrivate, permissions } = facts;
  const rights = { contents: push ? 'write' : 'read', ...(pullRequests && { pull_requests: 'write' }) };
  // When the sign-in of gh lacks the right to secrets, or GitHub does not answer, the list is not known, and the steps say so.
  const [login, stored] = await Promise.all([gh.account(), gh.secretRepositories(SECRET).catch(() => undefined)]);
  const isForeign = owner?.type === 'User' && !isSame(login, owner.login);
  const lines = [
    `How ${own ? `a Codespace of ${own}` : 'a Codespace'} gets access to ${other}. There are two ways:`,
    push && permissions?.push === false && `First: your own GitHub account may not push to ${other}. Neither way can give more than you have.`,
    ...entrySteps({ own, other, rights, path: codespace?.devcontainer_path ?? COPY }),
    ...tokenSteps({ own, other, rights, isForeign, isPrivate, stored, isOrganisation: owner?.type === 'Organization', githubHost }),
  ];
  return { id: codespace?.id ?? null, text: lines.filter(Boolean).join('\n') };
}

const ownerOf = (repository) => repository.split('/')[0];

// ---- Fixed: the devcontainer file

function entrySteps({ own, other, rights, path }) {
  const owner = ownerOf(other);
  if (own && !isSame(ownerOf(own), owner)) {
    return [`A. An entry in the devcontainer file does not work here: both repositories need the same owner, and ${own} and ${other} have two.`];
  }
  const entry = { customizations: { codespaces: { repositories: { [other]: { permissions: rights } } } } };
  return [
    `A. An entry in the devcontainer file, for access that is known beforehand and stays the same. ${own ? `Both repositories have the same owner, so it works.` : `It works only when the Codespace's repository has the same owner, ${owner}.`}`,
    `   1. Add this to ${path} in ${own ?? "the Codespace's repository"}, and commit it:`,
    `   ${JSON.stringify(entry)}`,
    '   2. When the next Codespace is made from it, GitHub asks you to approve this. A Codespace that exists does not get it, not even by a rebuild.',
  ];
}

// ---- Changing: a token of the person

function tokenSteps({ own, other, rights, isForeign, isPrivate, stored, isOrganisation, githubHost }) {
  const isThere = stored?.some((one) => own && isSame(one, own));
  const all = [...(stored ?? []), !isThere && (own ?? "<owner/name of the Codespace's repository>"), !stored && stored !== null && '<all others that have it now>'];
  const secretsPage = webUrl(githubHost, '/settings/codespaces');
  const tokensPage = webUrl(githubHost, '/settings/personal-access-tokens');
  const classic = classicPage(githubHost, other, isPrivate);
  const page = isForeign ? classic : tokenPage(tokensPage, other, rights);
  const command = ghCommand(githubHost, `secret set ${SECRET} --user --repos ${all.filter(Boolean).join(',')}`);
  return [
    'B. A token of your own, for access that changes, and for a Codespace that exists.',
    ...(stored ? storedLines({ stored, own, other, isForeign, isThere, secretsPage, tokensPage }) : []),
    `   1. Open ${page}`,
    isForeign
      ? `   ${ownerOf(other)} is another person, so only a token of the classic kind works. Choose an end for it and generate it. It reaches everything that you can reach on GitHub, not only this repository.`
      : `   The form is filled in: owner, ${DAYS} days and the rights. Under "Repository access" choose "Only select repositories" and there ${other}, because a link cannot do that. Then generate the token.`,
    isOrganisation &&
      `   ${ownerOf(other)} is an organisation. It may have to approve the token before it works. If it is not offered as the owner, it does not allow such tokens or you are no member. The way out is then a token of the classic kind, unless the organisation forbids that too: ${classic} It reaches everything that you can reach on GitHub, not only this repository.`,
    stored === undefined &&
      `   Whether a secret ${SECRET} is there already, and for which repositories, is not known: GitHub did not say. The next command replaces the whole list, so look first at ${secretsPage} and name all of them.`,
    `   2. In a terminal on your computer, type: ${command}`,
    '   It asks for the value: paste the token there. Never paste it into a chat or give it to a tool.',
    '   3. It is on the Codespace after a few seconds, without a restart. A program that wants it as a variable needs a new terminal.',
    '   Every program on that Codespace can read the token, so give it no more rights than it needs.',
    'Next: show the person the way that fits, with its links. Afterwards call codespace_access again with the Codespace: it checks reading and pushing.',
  ];
}

function storedLines({ stored, own, other, isForeign, isThere, secretsPage, tokensPage }) {
  const reuse = isForeign
    ? `If its token is of the classic kind, it can reach ${other} as well, and no new one is needed.`
    : `If its token is for ${ownerOf(other)} too, no new one is needed: open ${tokensPage}, choose the token, edit it and add ${other}.`;
  return [
    `   A secret ${SECRET} is there already, for Codespaces of: ${stored.join(', ') || 'no repository'}. ${reuse}`,
    own && !isThere && `   Then give the secret to ${own} as well: ${secretsPage}, Update, "Repository access".`,
    '   Otherwise go on here. A new token takes the place of the old one, so it must also reach what the old one did. The command names all these repositories, because it replaces the list.',
  ];
}

const link = (page, values) => `${page}?${new URLSearchParams(values)}`;
const describe = (other) => `Git in GitHub Codespaces, for ${other}`;

const tokenPage = (tokensPage, other, rights) =>
  link(`${tokensPage}/new`, {
    name: `Codespaces ${other.split('/')[1]}`.slice(0, NAME_LIMIT),
    description: describe(other),
    target_name: ownerOf(other),
    expires_in: DAYS,
    ...rights,
  });
const classicPage = (githubHost, other, isPrivate) =>
  link(webUrl(githubHost, '/settings/tokens/new'), { scopes: isPrivate === false ? 'public_repo' : 'repo', description: describe(other) });
