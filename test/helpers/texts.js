// What holds for each text that a person or a bot reads (interface 7.1b, points 5 and 6): the form of the
// times in it, and the reasons of the look (core/check.sh), which are told in words.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspect } from 'node:util';

const A_TIME = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d| UTC\b)?/g;
/** The value of `stayOnUntil` in a list of settings: the reader passes it on as it is. */
const AS_VALUE = /^- stayOnUntil: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/gm;

/**
 * Each time in the text looks like 2026-12-23 09:32 UTC. With `example` one may be a value to pass on,
 * such as 2026-12-23T09:32:00Z: so it is in the refusal of `stayOnUntil`.
 */
export function assertTimes(text, where = 'the text', { example = false } = {}) {
  let rest = String(text).replace(AS_VALUE, '');
  if (example) rest = rest.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/, '');
  const other = (rest.match(A_TIME) ?? []).filter((time) => !/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/.test(time));
  assert.deepEqual(other, [], `times in another form than "2026-12-23 09:32 UTC" in ${where}:\n${text}`);
}

const CODE = '[a-z]+(?:-[a-z]+)*';
/** The same with at least one "-". */
const CODE_WITH_A_DASH = '[a-z]+(?:-[a-z]+)+';
/** Those that core/check.sh gave when this was written. If one of them is not found, the search below is at fault. */
const KNOWN = [
  'answer-not-understood', 'fetch-failed', 'git-too-old', 'list-shortened', 'no-flock', 'no-git', 'no-jq', 'no-remote', 'no-timeout',
  'not-on-this-system', 'not-readable', 'not-there', 'orca-gave-no-answer', 'orca-not-there', 'remote-is-on-this-computer',
  'remote-not-found', 'sign-in-refused', 'template-not-there', 'timed-out',
];

/** Every reason that core/check.sh can give for a part that it could not look at, read from the script itself. */
export function reasonsOfTheLook() {
  const lines = fs.readFileSync(new URL('../../core/check.sh', import.meta.url), 'utf8').split('\n').filter((line) => !/^\s*#/.test(line));
  const found = new Set();
  const take = (line, form) => [...line.matchAll(form)].map(([, code]) => code).filter((code) => found.add(code)).length;
  for (const whole of lines) {
    const line = whole.replace(/;\s*(?:fi|done|esac)\b.*$/, '');
    // As the last word of `miss <what> <where> <reason>`.
    const isMissed = take(line, new RegExp(`\\bmiss .*?\\s(${CODE})(?=\\s*(?:$|;|&&|\\|\\|))`, 'g'));
    // As the answer of a function, or of a choice in the line.
    const isEchoed = take(line, new RegExp(`\\becho (${CODE_WITH_A_DASH})(?![\\w-])`, 'g'));
    take(line, new RegExp(`\\breason"?: ?"(${CODE})"`, 'g'));
    // One that a function gave comes as $(why ...) or "$reason".
    if (/\bmiss (?!\(\))/.test(line)) assert.ok(isMissed || isEchoed || /\$\(why |"\$reason"/.test(line), `which reason does this line of core/check.sh give? ${line.trim()}`);
  }
  // "no-<tool>", for each tool of the loop around it.
  if (lines.some((line) => line.includes('"reason":"no-%s"'))) {
    const [, tools] = /for tool in ([a-z ]+); do/.exec(lines.join('\n')) ?? assert.fail('the tools that core/check.sh needs');
    for (const tool of tools.split(' ')) found.add(`no-${tool}`);
  }
  assert.deepEqual(KNOWN.filter((code) => !found.has(code)), [], 'reasons that are not found in core/check.sh any more');
  return [...found].sort();
}

/** `words` is what a text says for each reason: words, never one of our codes, and for each reason others. */
export function assertInWords(words) {
  const codes = Object.keys(words);
  const wrong = Object.entries(words).filter(([, said]) =>
    !/[a-z]\w* \w+ \w+/i.test(said) || codes.some((code) => new RegExp(`(?<![\\w-])${code}(?![\\w-])`).test(said)));
  assert.deepEqual(Object.fromEntries(wrong), {}, 'reasons that are not told in words');
  const all = Object.values(words);
  assert.deepEqual(all.filter((said, i) => all.indexOf(said) !== i), [], `each reason has words of its own: ${inspect(words)}`);
}
