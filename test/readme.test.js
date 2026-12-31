// Issue 8: what README.md says about the code is what the code has. Nothing here writes a file (one
// empty temporary folder shows it), and no `gh` or `orca` is asked. Each check but the one on tool names fails when the README lost its text.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookAtCopy } from '../core/copy.js';
import { DEFAULT_HOST, webUrl } from '../core/host.js';
import { LIMIT_MS } from '../core/on-time.js';
import { PLAN_HOLDS_MS } from '../core/plan.js';
import { CORES, priceOf, PRICES_READ_ON, STORAGE_PER_GB_MONTH } from '../core/prices.js';
import { areWhole, openSettings, settingsOf } from '../core/settings.js';
import { openTools } from '../core/tools.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const README = read('README.md');
const PROSE = README.replace(/\s+/g, ' ');
const LIMIT_HOURS = LIMIT_MS / 3_600_000;

/** What the README has at the group of this pattern, each value once. It must be there. */
function said(pattern, text = PROSE) {
  const found = [...new Set([...text.matchAll(pattern)].map((match) => match[1]))];
  assert.notEqual(found.length, 0, `README.md has nothing like ${pattern}`);
  return found;
}

/** The cells of the table whose first line starts with this cell, without the line of dashes. */
function table(first) {
  const lines = README.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`| ${first} |`));
  assert.notEqual(start, -1, `README.md has no table that starts with "${first}"`);
  const end = lines.findIndex((line, at) => at > start && !line.startsWith('|'));
  const rows = lines.slice(start, end).map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  assert.ok(rows.length > 2, `the table "${first}" has rows`);
  return [rows[0], ...rows.slice(2)];
}

/** The markdown section that starts with this heading line, up to the next heading of the same or higher level. */
function section(heading) {
  const level = /^#+/.exec(heading)?.[0].length ?? 0;
  assert.ok(level > 0, `heading must start with #: ${heading}`);
  const lines = README.split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.notEqual(start, -1, `README.md has no section "${heading}"`);
  let inFence = false;
  const end = lines.findIndex((line, at) => {
    if (at <= start) return false;
    if (/^ *```/.test(line)) {
      inFence = !inFence;
      return false;
    }
    if (inFence) return false;
    const match = /^(#+) /.exec(line);
    return Boolean(match && match[1].length <= level);
  });
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

// The folder is empty, so the plugin's own defaults hold.
const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-'));
after(() => fs.rmSync(recordsDir, { recursive: true }));
const settings = openSettings({
  recordsDir,
  gh: { codespace: async () => { throw Object.assign(new Error('GitHub is asked'), { code: 'asked' }); } },
});
const codeOf = (promise) => promise.then(() => 'taken', ({ code }) => code);
const DEFAULTS = { ...settingsOf({}), ...(await settings.defaults()).settings };

test('tools: each tool that the README names is one', () => {
  const names = openTools({}).map(({ name }) => name);
  assert.ok(names.includes('codespaces_look'), 'the code gives its tools');
  for (const [name] of README.matchAll(/\bcodespaces?_\w+/g)) assert.ok(names.includes(name), `there is no tool ${name}`);
});

/** The values at the edges that the text in the column "Possible" gives, and those just beyond. */
function edges(possible) {
  const never = possible.includes('"never"') ? { good: ['never'], bad: [] } : { good: [], bad: ['never'] };
  const range = /^(\d+) (?:to (\d+)|or more)/.exec(possible);
  if (range) {
    const [low, high] = [Number(range[1]), range[2] && Number(range[2])];
    return { good: [low, high ?? 1_000_000, ...never.good], bad: [low - 1, ...(high ? [high + 1] : []), ...never.bad] };
  }
  const list = possible.split(', ').map((value) => JSON.parse(value));
  const numbers = list.filter(Number.isInteger);
  return { good: list, bad: [...numbers.flatMap((n) => [n - 1, n + 1, n * 2]).filter((n) => !numbers.includes(n)), ...never.bad] };
}

test('settings: the table has each setting, with its default, its limits, and whether it is only for a new Codespace or only for one that exists', async () => {
  const rows = table('Setting').slice(1).map(([setting, now, possible]) => ({ name: /\(`(\w+)`\)$/.exec(setting)?.[1], now, possible }));
  assert.deepEqual(rows.map(({ name }) => name).sort(), Object.keys(DEFAULTS).sort());

  for (const { name, now, possible } of rows) {
    assert.equal(now, String(DEFAULTS[name] ?? 'none'), `the default of ${name}`);
    const isFixed = (await codeOf(settings.change('any', { [name]: DEFAULTS[name] }))) === 'setting-fixed';
    assert.equal(possible.endsWith(', only for a new one'), isFixed, `${name}: only for a new one`);
    const isForOne = (await codeOf(settings.forPlan({ [name]: DEFAULTS[name] }))) === 'setting-only-for-one';
    assert.equal(possible.endsWith(', only for one that exists'), isForOne, `${name}: only for one that exists`);
    if (isForOne) {
      // Such a one is a time.
      const [hours] = said(/^up to (\d+) hours from now,/g, possible);
      const timeAfter = (start, seconds) => new Date(start + seconds * 1000).toISOString().replace(/\.\d+/, '');
      assert.equal(await codeOf(settings.changeDefaults({ [name]: timeAfter(Date.now(), 3600) })), 'setting-only-for-one', `${name} as a default`);
      const start = Date.parse('2026-12-22T09:00:00Z');
      const isTaken = (seconds) => areWhole({ [name]: timeAfter(start, seconds) }, new Date(start));
      assert.deepEqual([isTaken(hours * 3600), isTaken(hours * 3600 + 1)], [true, false], `${name}: up to ${hours} hours`);
      continue;
    }
    const { good, bad } = edges(possible);
    for (const value of good) assert.equal(await codeOf(settings.forPlan({ [name]: value })), 'taken', `${name}: ${value}`);
    for (const value of bad) assert.match(await codeOf(settings.forPlan({ [name]: value })), /^(setting-out-of-limits|bad-setting)$/, `${name}: ${value}`);
  }
  assert.deepEqual(fs.readdirSync(recordsDir), [], 'nothing was written');
});

for (const [what, pattern, value] of [
  ['stop without work', /after (\d+) minutes without work/g, DEFAULTS.stopAfterMinutes],
  ['stop without use', /after (\d+) minutes without use/g, DEFAULTS.idleMinutes],
  ['told before the end', /told (\d+) minutes before/g, DEFAULTS.tellBeforeEndMinutes],
  ["GitHub's limit", /(\d+) hours after its start/g, LIMIT_HOURS],
  ["GitHub's limit, in the table", /before the (\d+) hours end/g, LIMIT_HOURS],
  ['deleted when off', /has been off for (\d+) days/g, DEFAULTS.retentionDays],
  ['the days anew', /starts the (\d+) days anew/g, DEFAULTS.retentionDays],
  ['a plan holds', /plan holds for (\d+) hours/g, PLAN_HOLDS_MS / 3_600_000],
]) {
  test(`numbers in the text: ${what}`, () => assert.deepEqual(said(pattern), [String(value)]));
}

test('prices: each size, the lowest one at the top, the storage, the day and the source', () => {
  const [[, ...sizes], [, ...prices]] = table('Size');
  assert.deepEqual(sizes, CORES.map((cores) => `${cores} cores`));
  assert.deepEqual(prices.map(Number), CORES.map((cores) => priceOf(cores).perHour));
  assert.deepEqual(said(/charges from ([\d.]+) US dollars for each hour/g).map(Number), [Math.min(...CORES.map((cores) => priceOf(cores).perHour))]);
  assert.deepEqual(said(/\*\*Storage\*\* costs ([\d.]+) for each GB and month/g).map(Number), [STORAGE_PER_GB_MONTH]);
  assert.deepEqual(said(/in US dollars, read on ([\d-]+)/g), [PRICES_READ_ON]);
  assert.deepEqual(said(/\[GitHub's prices\]\(([^)]+)\)/g), [priceOf(2).source]);
});

test('Orca: the oldest version is the one that the manifest asks for', () => {
  const expected = [JSON.parse(read('orca-plugin.json')).engines.orca];
  assert.deepEqual(said(/\bOrca(?:\]\([^)]+\))?\**(?:[:,]?\s+(?:version\s+)?)([\d.]+) or newer/g).map((version) => `>=${version}`), expected);
  assert.deepEqual(said(/(?<![\d.])(\d+\.\d+\.\d+) or newer/g).map((version) => `>=${version}`), expected);
});

test('names: the folder of the notes, the folder of the template, and the beginning of the name in Orca', async () => {
  // By a search in the source: the core gives these two names only while it works in the home folder of the person.
  const inSource = (pattern) => pattern.exec(read('core/index.js'))?.[1] ?? assert.fail(`core/index.js has nothing like ${pattern}`);
  const notes = inSource(/\brecordsDir = join\(homedir\(\), '([^']+)'\)/);
  assert.deepEqual(said(/notes\*\* are on your Mac, in the hidden folder `([^`]+)`/g), [`~/${notes}`]);
  assert.deepEqual(said(/drag the folder `([^`]+)`/g), [notes]);
  const beginning = inSource(/\bhostName = .*=> `([^`$]+)\$\{/);
  assert.deepEqual(said(/gives you a name that starts with `([^`]+)`/g), [beginning]);
  assert.deepEqual(said(/has no name that starts with `([^`]+)`/g), [beginning]);

  const gh = { repository: async () => ({ default_branch: 'main' }), branch: async () => ({ head: 'a', tree: 'b' }), folder: async () => null };
  const { folder } = await lookAtCopy(gh, { repository: 'octo-person/hello' });
  assert.deepEqual(said(/\*\*template\*\*: a folder `([^`]+)`/g), [folder]);
  assert.deepEqual(said(/Delete the folder `([^`]+)`/g), [folder]);
});

const hasAccess = fs.existsSync(path.join(ROOT, 'core/access.js'));
test('token: the secret has the name that the code gives it', { skip: !hasAccess && 'core/access.js is not there yet: it comes with codespace_access' }, async () => {
  const { SECRET } = await import('../core/access.js');
  assert.equal(typeof SECRET, 'string');
  assert.deepEqual(said(/the secret `([^`]+)`/g), [SECRET]);
});

test('panel: the buttons and parts that the README names, and the sentence it quotes, are there', () => {
  const panel = read('panel.tsx');
  const button = (name) => `>${name}</Button>`;
  for (const [name, source] of [
    ['Settings', 'label="Settings"'],
    ['Which bots may use the plugin', 'title="Which bots may use the plugin"'],
    ['Your approvals', 'title="Your approvals"'],
    ...['Give the tools', 'Take them back', 'Open desktop', 'Open in the browser', 'Show password', 'Stop'].map((name) => [name, button(name)]),
  ]) {
    assert.ok(README.includes(`**${name}**`), `README.md names ${name}`);
    assert.ok(panel.includes(source), `the panel has ${name}`);
  }
  // The way to the tools of a bot, for whoever begins and for whoever ends.
  for (const [start, last] of [['**3. Give the bot the tools.**', 'Give the tools'], ['2. **The tools of your bots.**', 'Take them back']]) {
    const [step, ...more] = README.split('\n\n').flatMap((block) => (block.startsWith('1. ') ? block.split('\n') : [block])).filter((block) => block.startsWith(start));
    assert.ok(step && more.length === 0, `README.md has one step ${start}`);
    const way = ['Settings', 'Which bots may use the plugin', last].map((name) => step.indexOf(`**${name}**`));
    assert.ok(way[0] >= 0 && way[0] < way[1] && way[1] < way[2], `${start} names the way in order: ${step}`);
  }
  assert.ok(README.includes('"This bot has the tools."'), 'README.md quotes the sentence');
  assert.ok(panel.includes("'This bot has the tools.'"), 'the panel says the sentence');
});

test('links: each file and picture is there, and each anchor has its heading', () => {
  const inside = (pattern) => said(pattern).filter((target) => !/^[a-z]+:/i.test(target));
  const links = inside(/\]\(([^)\s]+)/g);
  const [anchors, files] = [links.filter((link) => link.startsWith('#')), links.filter((link) => !link.startsWith('#'))];
  const pictures = inside(/\bsrc(?:set)?="([^"\s]+)/g);
  for (const found of [anchors, files, pictures]) assert.notEqual(found.length, 0, 'README.md has anchors, links to files, and pictures');

  for (const target of [...files, ...pictures]) {
    const file = path.join(ROOT, target.split('#')[0]);
    assert.ok(file.startsWith(ROOT), `${target} is in the repository`);
    // By the names in the folder: a Mac also finds a file whose name has other capitals.
    const folder = path.dirname(file);
    assert.ok(fs.existsSync(folder) && fs.readdirSync(folder).includes(path.basename(file)), `there is no ${target}`);
  }
  const headings = README.replace(/^ *```.*?^ *```/gms, '').match(/^#+ .+$/gm) ?? [];
  // As GitHub makes them: small letters, no punctuation, a hyphen for each space.
  const slugs = headings.map((line) => `#${line.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-')}`);
  for (const anchor of anchors) assert.ok(slugs.includes(anchor), `no heading for ${anchor}`);
});

test('GHE.com sign-in: gh auth commands keep github.com, use <name>.ghe.com placeholder, and never example.ghe.com', () => {
  const gheLogin = 'gh auth login -h <name>.ghe.com -s codespace';
  assert.ok(read('panel.tsx').includes(gheLogin), 'panel.tsx shows the GHE.com sign-in command');
  assert.ok(README.includes(`gh auth login -h ${DEFAULT_HOST} -s codespace`), 'README.md keeps the github.com sign-in command');
  assert.ok(README.includes(`gh auth refresh -h ${DEFAULT_HOST} -s codespace`), 'README.md keeps the github.com scope refresh command');
  assert.ok(README.includes(gheLogin), 'README.md gives the GHE.com sign-in command with the <name>.ghe.com placeholder');
  assert.doesNotMatch(README, /gh\s+auth\b[^\n]*\bexample\.ghe\.com/i, 'README.md never offers example.ghe.com in a gh auth command');
  for (const [command] of README.matchAll(/gh\s+auth\b[^\n]*\.ghe\.com[^\n]*/gi)) {
    assert.ok(command.includes('<name>.ghe.com'), `GHE.com gh auth command must use <name>.ghe.com placeholder: ${command}`);
  }
});

/** Minimum gh versions mentioned in these paragraphs, and the matched paragraphs (flattened). */
function ghVersionMentions(paragraphs) {
  const found = new Set();
  const matched = [];
  for (const paragraph of paragraphs) {
    const flat = paragraph.replace(/\s+/g, ' ');
    const matches = [
      ...flat.matchAll(
        /(?:`gh`|\bgh\b)(?:(?!\.\s|;)[\s\S]){0,80}?(?:(?:at\s+least|>=)\s*(\d+\.\d+)(?:\.\d+)?|(\d+\.\d+)(?:\.\d+)?(?:\+|\s+or\s+(?:newer|higher|later)))/gi,
      ),
      ...flat.matchAll(
        /(?:(?:at\s+least|>=)\s*(?:`gh`|\bgh\b)\s*(\d+\.\d+)(?:\.\d+)?|(?:(?:at\s+least|>=)\s*(\d+\.\d+)(?:\.\d+)?|(\d+\.\d+)(?:\.\d+)?(?:\+|\s+or\s+(?:newer|higher|later)))\s+(?:of\s+)?(?:`gh`|\bgh\b))/gi,
      ),
    ];
    if (matches.length === 0) continue;
    matched.push(flat);
    for (const match of matches) found.add(match[1] ?? match[2] ?? match[3]);
  }
  return { found, matched };
}

test('gh version: the minimum gh version for listing signed-in hosts matches core/gh.js', () => {
  const ghMin = /\bgh\s+(\d+\.\d+(?:\.\d+)?)\s+or newer\b/.exec(read('core/gh.js'))?.[1];
  assert.equal(ghMin, '2.81', 'core/gh.js states the gh 2.81 minimum');
  const { found, matched } = ghVersionMentions(README.split(/\n\n+/));
  assert.deepEqual([...found], [ghMin], 'README.md states the minimum gh version from core/gh.js');
  assert.ok(matched.some((flat) => /\bhosts?\b/i.test(flat)), 'README.md ties the minimum gh version to listing/switching hosts');
});

test('gh version: the general gh bullet under What you need states the minimum for github.com Settings too', () => {
  const ghMin = /\bgh\s+(\d+\.\d+(?:\.\d+)?)\s+or newer\b/.exec(read('core/gh.js'))?.[1];
  assert.equal(ghMin, '2.81', 'core/gh.js states the gh 2.81 minimum');
  const lines = section('## What you need').split('\n');
  const start = lines.findIndex((line) => line.startsWith("- **A GitHub account**, and GitHub's command `gh`"));
  assert.notEqual(start, -1, 'What you need has the general gh bullet');
  const end = lines.findIndex((line, at) => at > start && /^- /.test(line));
  const paragraphs = lines.slice(start, end === -1 ? undefined : end).join('\n').split(/\n\n+/);
  const firstGheOnly = paragraphs.findIndex(
    (paragraph) =>
      /^\s*(?:For|On)\s+(?:a\s+)?(?:GitHub Enterprise|GHE\.com|`?<name>\.ghe\.com`?)/i.test(paragraph) ||
      (/\bghe\.com\b/i.test(paragraph) && !/\bgithub\.com\b/i.test(paragraph)),
  );
  const general = firstGheOnly === -1 ? paragraphs : paragraphs.slice(0, firstGheOnly);
  const { found, matched } = ghVersionMentions(general);
  assert.deepEqual([...found], [ghMin], 'the general gh bullet states the minimum gh version before any GHE.com-only paragraph');
  assert.ok(
    matched.some((flat) => /\bhosts?\b|\bsettings\b/i.test(flat)),
    'the general gh bullet ties the minimum gh version to listing hosts or panel Settings',
  );
});

test('panel Settings GitHub host: section name matches panel.tsx, switching rules, and host display', () => {
  const panel = read('panel.tsx');
  assert.ok(panel.includes('title="GitHub host"'), 'panel.tsx has the GitHub host Settings section');
  assert.ok(
    /\*\*(?:Settings\s*→\s*)?GitHub host\*\*|^#+ .*GitHub host\b/m.test(README),
    'README.md names the GitHub host Settings section',
  );

  const paragraphs = README.split(/\n\n+/).map((block) => block.replace(/\s+/g, ' '));
  assert.ok(
    paragraphs.some((p) => /\b(?:one|a single)\b[^.]{0,30}\bhost\b[^.]{0,20}\bat a time\b/i.test(p)),
    'README.md explains that the plugin uses one GitHub host at a time',
  );
  assert.ok(
    paragraphs.some((p) => /\bhosts?\b/i.test(p) && /\bsigned[- ]in\b/i.test(p) && /(?:`gh`|\bgh\b)/.test(p)),
    'README.md explains that the host is chosen from hosts signed in with gh',
  );
  assert.ok(
    paragraphs.some((p) => /\bhosts?\b/i.test(p) && /\bswitch(?:es|ing)?\b/i.test(p) && /\bCodespaces?\b/i.test(p) && /\b(?:stop(?:ped|ping)?|off)\b/i.test(p)),
    'README.md explains that running Codespaces on the current host must be stopped before switching',
  );

  const hostDisplay = paragraphs.filter(
    (p) => /\bhosts?\b/i.test(p) && /(?:github\.com|ghe\.com|GitHub host)/i.test(p) && /\b(?:show|shows|shown|display|displays|name|names)\b/i.test(p),
  );
  assert.ok(
    hostDisplay.some((p) => /status\s+bar|line at the bottom|bottom\s+(?:bar|of Orca)/i.test(p)),
    'README.md explains that the status bar / bottom line shows the host when not github.com',
  );
  assert.ok(
    hostDisplay.some((p) => /\bthe\s+panel\b/i.test(p)),
    'README.md explains that the panel shows the host when not github.com',
  );
});

test('panel naming: README avoids the internal component name "Everyday view"', () => {
  assert.doesNotMatch(README, /\beveryday\s+view\b/i, 'README.md does not use the internal component name "Everyday view"');
});

test('cost: documents GHE.com organization/enterprise billing, list prices without discounts, and keeps github.com billing', () => {
  const cost = section('## Cost');
  assert.ok(cost.includes(webUrl(DEFAULT_HOST, '/settings/billing')), 'Cost keeps the github.com billing link');
  assert.ok(/\bghe\.com\b/i.test(cost), 'Cost covers GHE.com');
  assert.ok(/\borgani[sz]ations?\b/i.test(cost), 'Cost mentions organization billing');
  assert.ok(/\benterprises?\b/i.test(cost), 'Cost mentions enterprise billing');
  assert.ok(
    cost.split('\n').some((line) => /\b(?:enterprises?|ghe\.com)\b/i.test(line) && /\bfree\b/i.test(line) && /\b(?:no|none|not|without)\b/i.test(line)),
    'Cost states that organizations and enterprises / GHE.com get no personal free hours',
  );
  assert.ok(/\blist prices?\b|\bpublic\b[^.\n]{0,20}\bprices?\b/i.test(cost), 'Cost notes that estimates use GitHub public list prices');
  assert.ok(/\bdiscounts?\b|\bnegotiated\b/i.test(cost), 'Cost notes that negotiated enterprise discounts are not included');
  assert.ok(!/\.ghe\.com\/settings\/billing\b/i.test(cost), 'Cost does not link to a personal /settings/billing page on GHE.com');
});

test('uninstall: keeps github.com cleanup links and adds host-aware GHE.com links matching the code paths', () => {
  const accessWays = read('core/access-ways.js');
  const toolTexts = read('core/tool-texts.js');
  const del = read('core/delete.js');
  const cleanupPaths = ['/settings/codespaces', '/settings/personal-access-tokens', '/settings/tokens', '/codespaces'];
  assert.ok(accessWays.includes("'/settings/codespaces'"), 'core/access-ways.js uses /settings/codespaces');
  assert.ok(accessWays.includes("'/settings/personal-access-tokens'"), 'core/access-ways.js uses /settings/personal-access-tokens');
  assert.ok(toolTexts.includes("'/settings/tokens'"), 'core/tool-texts.js uses /settings/tokens');
  assert.ok(del.includes("'/codespaces'"), 'core/delete.js uses /codespaces');

  const uninstall = section('## Take it off again');
  for (const page of cleanupPaths) {
    assert.ok(uninstall.includes(webUrl(DEFAULT_HOST, page)), `Take it off again keeps ${webUrl(DEFAULT_HOST, page)}`);
  }
  assert.ok(uninstall.includes(webUrl('<name>.ghe.com', '/')), 'Take it off again includes host-aware https://<name>.ghe.com/... cleanup links');
  assert.doesNotMatch(uninstall, /\bexample\.ghe\.com\b/i, 'Take it off again never uses example.ghe.com');

  const lines = uninstall.split('\n');
  const hasGheSettings =
    /https:\/\/<name>\.ghe\.com\/settings\//.test(uninstall) ||
    lines.some((line) => /<name>\.ghe\.com/.test(line) && /\b(?:tokens?|secrets?|settings)\b/i.test(line));
  const hasGheCodespaces =
    /https:\/\/<name>\.ghe\.com\/codespaces\b/.test(uninstall) ||
    lines.some((line) => /<name>\.ghe\.com/.test(line) && (/github\.com\/codespaces\b/.test(line) || /\b(?:nothing is left|check|see|left)\b[^.\n]*\bcodespaces?\b/i.test(line)));
  assert.ok(hasGheSettings, 'Take it off again covers revoking tokens/secrets on https://<name>.ghe.com/...');
  assert.ok(hasGheCodespaces, 'Take it off again covers checking remaining Codespaces on https://<name>.ghe.com/...');

  for (const [url, page] of uninstall.matchAll(/https:\/\/<name>\.ghe\.com(\/[^\s)`\]>,;]+)/g)) {
    if (page.includes('...') || page.includes('…')) continue;
    const trimmed = page.replace(/[.:]+$/, '');
    assert.ok(cleanupPaths.includes(trimmed), `unexpected GHE.com cleanup path in Take it off again: ${url}`);
  }
});

test('uninstall: step 1 notes switching under Settings → GitHub host and repeating on each host', () => {
  const lines = section('## Take it off again').split('\n');
  const start = lines.findIndex((line) => /^1\. \*\*The Codespaces\.\*\*/.test(line));
  assert.notEqual(start, -1, 'Take it off again has step 1: The Codespaces');
  const end = lines.findIndex((line, at) => at > start && /^\S/.test(line));
  const step1 = lines.slice(start, end === -1 ? undefined : end).join(' ').replace(/\s+/g, ' ');
  const plain = step1.replaceAll('**', '');

  assert.match(plain, /\b(?:more than one|multiple|several|another|other)\b[^.]*\bhosts?\b/i, 'step 1 covers using more than one GitHub host');
  assert.match(plain, /\bswitch(?:ing|es)?\b/i, 'step 1 tells you to switch hosts');
  assert.match(plain, /\bSettings\s*(?:→|->)\s*GitHub host\b/i, 'step 1 names Settings → GitHub host');
  assert.match(plain, /\b(?:repeat|again)\b/i, 'step 1 tells you to repeat the step');
  assert.match(plain, /\b(?:each|every)\b(?:\s+\w+){0,2}\s+hosts?\b/i, 'step 1 applies to each host');
});

test('not tried yet: states plainly that no real GHE.com host has been tried live', () => {
  const notTried = section('### Not tried yet');
  const gheBullets = notTried.split('\n').filter((line) => /^- /.test(line) && /\bghe\.com\b/i.test(line));
  assert.notEqual(gheBullets.length, 0, '### Not tried yet has a bullet for GHE.com');
  assert.match(gheBullets.join(' '), /\b(?:real|live|host)\b/i, 'the GHE.com bullet states that no real GHE.com host has been tried live');
});
