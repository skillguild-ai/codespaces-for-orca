// Issue 8: what README.md says about the code is what the code has. Nothing here writes a file (one
// empty temporary folder shows it), and no `gh` or `orca` is asked. Each check but the one on tool names fails when the README lost its text.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookAtCopy } from '../core/copy.js';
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
