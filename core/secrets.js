// Finds GitHub tokens in a text, so that none reaches an error, a log or a file.
//
// The kinds and lengths are GitHub's (docs.github.com, "About authentication to GitHub"; its
// changelog of 2026-05-15 for `ghs_`, which can now hold a JWT with dots and hyphens). A prefix in
// the middle of a word is none ("highs_and_lows"), but one after an escape such as \n, %3D or a
// colour code is.
const TOKEN =
  /(?:(?<![A-Za-z0-9])|(?<=\\[nrt]|%[0-9A-Fa-f]{2}|\x1b\[[0-9;]*m))(?:ghs_[A-Za-z0-9._-]{36,}|(?:gh[pour]_|github_pat_)[A-Za-z0-9_]{36,})/g;
const REMOVED = '[token removed]';

// `env` is the environment whose own tokens are taken out too, whatever they look like.
export function redact(text, env = process.env) {
  let clean = String(text);
  // The known values go first: the pattern could take out a part of one and leave the rest.
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    const value = env[name];
    if (value?.length >= 10) clean = clean.replaceAll(value, REMOVED);
  }
  return clean.replace(TOKEN, REMOVED);
}

export const holdsToken = (text) => redact(text) !== String(text);
// The same for a value with texts at any depth.
export const holdsTokenInside = (value) => JSON.stringify(redactAll(value)) !== JSON.stringify(value);

// The same value with every text in it cleaned, for a file of JSON. It works on the texts and not
// on the JSON, where a line break is the two characters \n.
export function redactAll(value) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactAll);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [redact(key), redactAll(inner)]));
}
