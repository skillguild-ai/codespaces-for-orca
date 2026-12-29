// Issue 5, task 5.4: the copy of the template in the person's repository (spec template, "The
// person's own copy"). Seam: `createCore(...).lookAtCopy`, `.showCopy` and `.writeCopy`. Only
// `gh` is a stand-in: a real program with a small GitHub that keeps blobs, trees, commits and
// branches (helpers/gh-stand-in.js, helpers/git-objects.js). So a test looks at what stands on
// the branch at the end. After each test the world checks that no branch was moved by force and
// that nothing else was asked of `gh`.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PluginError } from '../core/errors.js';
import { chosenOptions, readMark } from '../core/template.js';
import { blobId, executable, link, openGit, submodule } from './helpers/git-objects.js';
import { answerFor } from './helpers/long-text.js';
import {
  acts, allBytesIn, assertNothingOf, assertNoToken, everythingIn, failsWith, HOUR, madeUpToken, makeWorld, MINUTE, SECOND, startChild, TOKEN_KINDS,
} from './helpers/world.js';

const test = it;
const REPOSITORY = 'octo-person/hello';
const FOLDER = '.devcontainer/orca';
const TOP = fileURLToPath(new URL('..', import.meta.url));
// The plugin has its version from its manifest alone (issue 57, point 1).
const { version: VERSION } = JSON.parse(fs.readFileSync(path.join(TOP, 'orca-plugin.json'), 'utf8'));

/** The template as it lies in this repository: { 'image/install.sh': text }. */
const TEMPLATE = Object.fromEntries(
  fs
    .readdirSync(path.join(TOP, 'template'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => [path.relative(path.join(TOP, 'template'), file), fs.readFileSync(file, 'utf8')])
    .filter(([name]) => !name.split('/').some((part) => part.startsWith('.'))),
);

/** The files of a copy with these tools: their lines in agent-tools lose the "#". */
const withTools = (tools, files = TEMPLATE) => ({
  ...files,
  'agent-tools': tools.reduce((text, tool) => text.replace(`\n#${tool}\n`, `\n${tool}\n`), files['agent-tools']),
});
/** The line of devcontainer.json that says what the image has, here with nothing chosen. */
const IMAGE = (desktop, chrome) => `"./image": { "desktop": ${desktop}, "chrome": ${chrome} }`;
/** What Chrome needs for its sandbox. In the template each stands in a comment line of its own. */
const FOR_CHROME = ['"securityOpt": ["seccomp=unconfined"]', '"runArgs": ["--shm-size=1g"]'];
/** The files of a copy with these options: in their line of devcontainer.json they are true, and with Chrome its two lines are no comments. */
function withOptions(options, files = TEMPLATE) {
  if (options.length === 0) return files;
  const name = 'devcontainer.json';
  assert.ok(files[name].includes(IMAGE(false, false)), `the template has the line ${IMAGE(false, false)}`);
  let text = files[name].replace(IMAGE(false, false), IMAGE(options.includes('desktop'), options.includes('chrome')));
  if (options.includes('chrome')) {
    for (const setting of FOR_CHROME) {
      const line = text.split('\n').find((each) => /^\s*\/\//.test(each) && each.includes(setting));
      assert.ok(line, `the template has the comment line // ${setting}`);
      text = text.replace(line, line.replace(/\/\/ ?/, ''));
    }
  }
  return { ...files, [name]: text };
}
const idsOf = (files) => Object.fromEntries(Object.entries(files).map(([name, content]) => [name, blobId(content)]));
const inFolder = (files) =>
  Object.fromEntries(
    Object.entries(files).map(([name, content]) => [
      `${FOLDER}/${name}`,
      name.endsWith('.sh') && typeof content === 'string' ? executable(content) : content,
    ]),
  );

/** A copy as the plugin leaves it, made by hand here from the description of the mark. */
function copyOf({ tools = ['claude'], options = [], from = TEMPLATE, version = VERSION } = {}) {
  const files = withOptions(options, withTools(tools, from));
  const mark = { about: 'Made by a test.', version, tools, options, files: idsOf(files) };
  return inFolder({ ...files, 'template.json': JSON.stringify(mark) });
}

// An older template: another line in one file, a line less in another, and a file that is gone now.
const SECOND_LINE = TEMPLATE['keeper.sh'].split('\n')[1];
const OLDER_TEMPLATE = {
  ...TEMPLATE,
  'start.sh': `${TEMPLATE['start.sh']}# a line of the older template\n`,
  'keeper.sh': TEMPLATE['keeper.sh'].replace(`${SECOND_LINE}\n`, ''),
  'retired.sh': 'echo retired\n',
};

// What the person has in the repository. The bytes of the picture are no UTF-8.
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff, 0xfe, 0x0a]);
const OWN = {
  'README.md': '# Hello\r\nno line break at the end',
  'start.sh': 'echo not a program\n',
  'bin/run': executable('#!/bin/sh\n'),
  'bin/latest': link('run'),
  'logo.png': PICTURE,
  'vendor/lib': submodule(),
  '.devcontainer/devcontainer.json': '{ "image": "mine" }\n',
  '.devcontainer/web/devcontainer.json': '{ "image": "mine too" }\n',
};

/** A world with the person's files on main and, with one file more, on topic/one. */
async function copyWorld(t, options) {
  const world = await makeWorld(t, options);
  const git = openGit(world);
  git.push('main', OWN, 'first');
  git.fork('topic/one', 'main', { 'topic.txt': 'a topic\n' });
  return { world, git };
}

/** Asks a new core, as another process would. */
async function ask(world, name, wish) {
  const core = world.core();
  assert.equal(typeof core[name], 'function', `the function ${name}() of the core is missing`);
  return core[name](wish);
}
const on = (branch, more) => ({ repository: REPOSITORY, branch, ...more });
const look = (world, branch) => ask(world, 'lookAtCopy', on(branch));
const show = (world, branch, tools) => ask(world, 'showCopy', on(branch, tools && { tools }));
const write = (world, id, yes = 'yes, write it') => ask(world, 'writeCopy', { id, yes });

async function shown(world, branch = 'topic/one', tools = ['claude']) {
  const answer = await show(world, branch, tools);
  assert.equal(answer?.status, 'to-write', JSON.stringify(answer));
  assert.match(answer.id, /^[0-9a-f]{16}$/);
  return answer;
}

/** What `showCopy` gave, in the form of `git.branch(...).files`. */
const asOnBranch = (files) =>
  Object.fromEntries(
    files.map(({ path: at, text, executable: runs }) => [
      at,
      [runs ? '100755' : '100644', Buffer.from(text).toString('latin1')],
    ]),
  );

function assertOnlyLooked(world) {
  assert.ok(world.calls().length > 0, 'GitHub was asked');
  for (const call of world.calls()) assert.deepEqual([call.kind, call.method], ['api', 'GET']);
}

/** The branch has one commit more than `before`, with the copy that was shown and nothing else. */
function assertWritten(git, branch, before, plan, answer) {
  const now = git.branch(branch);
  assert.equal(answer?.status, 'written', JSON.stringify(answer));
  assert.equal(answer.commit, now.head, 'the branch ends at the commit that the answer names');
  assert.deepEqual(now.parents, [before.head], 'one commit, on top of what was there');
  assert.deepEqual(now.files, { ...before.files, ...asOnBranch(plan.files) });
}

/** The lines of a difference that one side only has: { theirs: '-', ours: '+' }. */
function sides(difference) {
  const lines = difference.split('\n').filter((line) => !/^(?:---|\+\+\+) /.test(line));
  const of = (sign) => lines.filter((line) => line.startsWith(sign)).map((line) => line.slice(1));
  return { theirs: of('-'), ours: of('+') };
}

/** The contents that GitHub was asked for, by their ids. */
const askedFor = (world) => world.calls().map((call) => /\/git\/blobs\/(\w+)$/.exec(call.path)?.[1]).filter(Boolean);
/** The one line of a difference that names this file, where git's text does not. */
function lineAbout(difference, name) {
  const lines = difference.split('\n').filter((line) => line.includes(name));
  assert.equal(lines.length, 1, `one line names ${name}: ${JSON.stringify(lines)}`);
  return lines[0];
}

// Several at a time, since most of the time goes into starting programs. Each has its own world.
describe('copy', { concurrency: 6 }, () => {
  // --- What would be written ---

  test('show: the files are those of template/, with the chosen tools, the mark and the scripts as programs', async (t) => {
    const { world, git } = await copyWorld(t);

    const plan = await shown(world, 'topic/one', ['copilot', 'claude']);

    const files = Object.fromEntries(plan.files.map((file) => [file.path, file]));
    assert.equal(Object.keys(files).length, plan.files.length, 'no file twice');
    const { [`${FOLDER}/template.json`]: mark, ...rest } = files;
    const expected = withTools(['claude', 'copilot']);
    assert.deepEqual(
      Object.fromEntries(Object.values(rest).map((file) => [file.path, [file.text, file.executable]])),
      Object.fromEntries(
        Object.entries(expected).map(([name, text]) => [`${FOLDER}/${name}`, [text, name.endsWith('.sh')]]),
      ),
    );
    assert.deepEqual(
      files[`${FOLDER}/agent-tools`].text.split('\n').filter((line) => line && !line.startsWith('#')),
      ['claude', 'copilot'],
    );
    assert.equal(mark.executable, false);
    const { about, ...facts } = JSON.parse(mark.text);
    assert.match(about, /\w+ \w+/);
    assert.deepEqual(facts, { version: VERSION, tools: ['claude', 'copilot'], options: [], files: idsOf(expected) });
    assert.deepEqual([plan.repository, plan.branch, plan.head], [REPOSITORY, 'topic/one', git.branch('topic/one').head]);
    assertOnlyLooked(world);
  });

  test('show: the text names the place, the number of files, the tools, and whose the copy is', async (t) => {
    const { world } = await copyWorld(t);
    const { text, message, files } = await shown(world, 'topic/one', ['claude', 'codex']);
    const count = Object.keys(TEMPLATE).length + 1; // and the mark
    assert.equal(files.length, count);
    for (const fact of [REPOSITORY, 'topic/one', FOLDER]) assert.ok(text.includes(fact), `it says ${fact}`);
    assert.match(text, new RegExp(`\\b${count}\\b`));
    assert.match(text, /claude/i);
    assert.match(text, /codex/i);
    assert.doesNotMatch(text, /copilot|antigravity/i);
    assert.match(text, /nothing else|no other/i);
    assert.match(text, /\byours?\b/i);
    assert.doesNotMatch(text, /protected/i);
    assert.match(message, /\w+ \w+/);
  });

  test('show: with no tool all of agent-tools stays as it is, and the text says that there is none', async (t) => {
    const { world } = await copyWorld(t);
    const { files, text } = await shown(world, 'main', []);
    const textOf = (name) => files.find((file) => file.path === `${FOLDER}/${name}`)?.text;
    assert.equal(textOf('agent-tools'), TEMPLATE['agent-tools']);
    assert.deepEqual(JSON.parse(textOf('template.json')).tools, []);
    assert.match(text, /\b(?:no|none|without)\b[^.\n]*\btools?\b|\btools?\b[^.\n]*\b(?:no|none)\b/i);
  });

  test('show: tools that are missing, no list, or not offered are refused', async (t) => {
    const { world } = await copyWorld(t);
    for (const tools of [undefined, null, 'claude', {}, ['vim'], ['claude', '#codex'], ['claude', 7], [''], ['Claude']]) {
      await failsWith(ask(world, 'showCopy', on('main', { tools })), 'bad-wish');
    }
    await shown(world, 'main', ['claude', 'codex', 'antigravity', 'copilot']);
  });

  // --- The desktop and Chrome ---

  const showWith = (world, branch, options) => ask(world, 'showCopy', on(branch, { tools: ['claude'], options }));
  const textIn = (plan, name) => plan.files.find((file) => file.path === `${FOLDER}/${name}`)?.text;
  /** What a devcontainer.json says, read as JSON without its comment lines. */
  const readDevcontainer = (text) => JSON.parse(text.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n'));
  const CHOICES = [
    [undefined, []],
    [[], []],
    [['desktop'], ['desktop']],
    [['chrome'], ['chrome']],
    [['chrome', 'desktop'], ['desktop', 'chrome']],
    [['desktop', 'desktop'], ['desktop']],
  ];

  test('options: devcontainer.json has exactly the choice, and all the rest of it is the template', async (t) => {
    const { world } = await copyWorld(t);
    for (const [options, chosen] of CHOICES) {
      const text = textIn(await showWith(world, 'main', options), 'devcontainer.json');
      const what = `options: ${JSON.stringify(options)}`;
      assert.deepEqual(readDevcontainer(text).features['./image'], { desktop: chosen.includes('desktop'), chrome: chosen.includes('chrome') }, what);
      assert.equal(text, withOptions(chosen)['devcontainer.json'], what);
    }
  });

  test('options: with Chrome, and only with it, the settings that its sandbox needs are there', async (t) => {
    const { world } = await copyWorld(t);
    for (const [options, chosen] of CHOICES) {
      const { securityOpt, runArgs } = readDevcontainer(textIn(await showWith(world, 'main', options), 'devcontainer.json'));
      const expected = chosen.includes('chrome') ? [['seccomp=unconfined'], ['--shm-size=1g']] : [undefined, undefined];
      assert.deepEqual([securityOpt, runArgs], expected, `options: ${JSON.stringify(options)}`);
    }
  });

  test('options: the mark names the chosen ones, always the desktop first, and the ids of the files as they are with them', async (t) => {
    const { world } = await copyWorld(t);
    for (const [options, chosen] of CHOICES) {
      const mark = JSON.parse(textIn(await showWith(world, 'main', options), 'template.json'));
      const what = `options: ${JSON.stringify(options)}`;
      assert.deepEqual(mark.options, chosen, what);
      assert.deepEqual(mark.files, idsOf(withOptions(chosen, withTools(['claude']))), what);
    }
  });

  test('options: what is no list, or has another name in it, is refused, and nobody is asked', async (t) => {
    const { world } = await copyWorld(t);
    const token = madeUpToken('ghp_');
    for (const options of [null, 'desktop', '', {}, { desktop: true }, true, 7, ['vnc'], ['desktop', 'vnc'], ['Desktop'], ['chrome '], [''], [null], [7], [['desktop']], [token]]) {
      const error = await failsWith(showWith(world, 'main', options), 'bad-wish');
      assertNothingOf(token, everythingIn(error), 'the error');
    }
    assert.deepEqual(world.calls(), []);
    assertNothingOf(token, fs.existsSync(world.recordsDir) ? allBytesIn(world.recordsDir) : '', 'the records folder');
  });

  test('options: the text names each chosen one with its megabytes', async (t) => {
    const { world } = await copyWorld(t);
    for (const options of [['desktop'], ['chrome'], ['desktop', 'chrome']]) {
      const { text } = await showWith(world, 'main', options);
      for (const option of options) assert.match(text, new RegExp(`\\b${option}\\b`, 'i'));
      const sizes = text.match(/\b\d[\d.,]*\s*MB\b/g) ?? [];
      assert.ok(sizes.length >= options.length, `a number of MB for each of ${options}: ${text}`);
    }
  });

  test('options: with Chrome, and only with it, the text says what is loosened', async (t) => {
    const { world } = await copyWorld(t);
    for (const [options, chosen] of CHOICES) {
      const { text } = await showWith(world, 'main', options);
      for (const word of [/seccomp/i, /sandbox/i]) {
        assert.equal(word.test(text), chosen.includes('chrome'), `${word} with the options ${JSON.stringify(options)}: ${text}`);
      }
    }
  });

  test('options: with none, the text says that neither the desktop nor Chrome is chosen, and names no megabytes', async (t) => {
    const { world } = await copyWorld(t);
    const { text } = await showWith(world, 'main', []);
    for (const name of [/\bdesktop\b/i, /\bchrome\b/i]) {
      const sentence = text.split(/[.\n]/).find((each) => name.test(each));
      assert.match(sentence ?? '', /\b(?:neither|nor|no|not|none|without)\b/i, `it says that ${name} is not chosen: ${text}`);
    }
    assert.doesNotMatch(text, /\d\s*MB\b/);
  });

  test('options: the yes writes the copy with them, and a look finds it as written, from the same template', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('main');
    const plan = await showWith(world, 'main', ['chrome', 'desktop']);
    const other = await showWith(world, 'main', []);
    assert.notEqual(other.id, plan.id);

    assertWritten(git, 'main', before, plan, await write(world, plan.id));

    const [, written] = git.branch('main').files[`${FOLDER}/devcontainer.json`];
    assert.deepEqual(readDevcontainer(written).features['./image'], { desktop: true, chrome: true });
    const { copy, template } = await look(world, 'main');
    assert.deepEqual({ copy, template }, { copy: 'as-written', template: 'same' });
  });

  test('options: whether the template is newer or older goes by a template with the same options', async (t) => {
    const { world, git } = await copyWorld(t);
    for (const options of [['desktop'], ['chrome'], ['desktop', 'chrome']]) {
      for (const [expected, more] of [
        ['same', {}],
        ['same', { version: '999.0.0' }],
        ['newer', { from: OLDER_TEMPLATE }],
        ['older', { from: OLDER_TEMPLATE, version: '999.0.0' }],
      ]) {
        const branch = `${options.join('-')}-${expected}-${more.version ?? 'now'}`;
        git.fork(branch, 'main', copyOf({ options, ...more }));
        const { copy, template } = await look(world, branch);
        assert.deepEqual({ copy, template }, { copy: 'as-written', template: expected }, branch);
      }
    }
  });

  test('options: a copy from before there were any is ours, and reads as one with none', async (t) => {
    const { world, git } = await copyWorld(t);
    const from = { ...TEMPLATE, 'devcontainer.json': TEMPLATE['devcontainer.json'].replace(IMAGE(false, false), '"./image": {}') };
    assert.notDeepEqual(from, TEMPLATE, 'the template has the options');
    const files = copyOf({ from });
    const { options, ...mark } = JSON.parse(files[`${FOLDER}/template.json`]);
    git.push('main', { ...files, [`${FOLDER}/template.json`]: JSON.stringify(mark) });

    const { copy, template, difference } = await show(world, 'main');

    assert.deepEqual({ copy, template }, { copy: 'as-written', template: 'newer' });
    const { theirs, ours } = sides(difference);
    assert.deepEqual([theirs, ours].map((lines) => lines.map((line) => line.trim())), [['"./image": {}'], [IMAGE(false, false)]]);
  });

  test('options: a choice is no difference, as written or changed by the person afterwards', async (t) => {
    const { world, git } = await copyWorld(t);
    const [none, desktop, chrome, both] = [[], ['desktop'], ['chrome'], ['desktop', 'chrome']];
    for (const [then, now] of [[desktop, desktop], [chrome, chrome], [both, both], [none, desktop], [none, both], [desktop, chrome], [both, desktop], [chrome, none]]) {
      const branch = `then-${then.join('-')}-now-${now.join('-')}`;
      git.fork(branch, 'main', copyOf({ options: then }));
      git.push(branch, { [`${FOLDER}/devcontainer.json`]: withOptions(now)['devcontainer.json'] });

      const { copy, template, changes, difference } = await show(world, branch);

      const changed = then === now ? [] : ['devcontainer.json'];
      assert.deepEqual({ copy, template, changes, difference }, {
        copy: then === now ? 'as-written' : 'changed', template: 'same', changes: { changed, added: [], removed: [] }, difference: '',
      }, branch);
    }
  });

  test('options: beside a choice, what else the person changed is the difference', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ options: ['desktop'] }));
    git.push('main', { [`${FOLDER}/devcontainer.json`]: `${withOptions(['chrome'])['devcontainer.json']}// a note of mine\n` });
    assert.deepEqual(sides((await show(world, 'main')).difference), { theirs: ['// a note of mine'], ours: [] });
  });

  test('options: Chrome turned on or off by hand without its two lines: the difference shows both', async (t) => {
    const { world, git } = await copyWorld(t);
    const [without, withIt] = [TEMPLATE['devcontainer.json'], withOptions(['chrome'])['devcontainer.json']];
    const isForChrome = (line) => FOR_CHROME.some((setting) => line.includes(setting));
    const linesFor = (text) => text.split('\n').filter(isForChrome);
    const [off, active] = [linesFor(without), linesFor(withIt)];
    assert.deepEqual([off.length, active.length], [2, 2]);
    const turnedOn = without.replace(IMAGE(false, false), IMAGE(false, true));
    for (const [branch, then, text, expected] of [
      ['on', [], turnedOn, { theirs: off, ours: active }],
      ['on, and no comment lines', [], turnedOn.split('\n').filter((line) => !isForChrome(line)).join('\n'), { theirs: [], ours: active }],
      ['off', ['chrome'], withIt.replace(IMAGE(false, true), IMAGE(false, false)), { theirs: active, ours: off }],
    ]) {
      const name = branch.replace(/\W+/g, '-');
      git.fork(name, 'main', copyOf({ options: then }));
      git.push(name, { [`${FOLDER}/devcontainer.json`]: text });
      assert.deepEqual(sides((await show(world, name)).difference), expected, branch);
    }
  });

  test('options: one in a comment line counts for nothing', async (t) => {
    const { world, git } = await copyWorld(t);
    for (const [branch, chosen, inComment] of [['main', [], IMAGE(true, true)], ['topic/one', ['desktop', 'chrome'], IMAGE(false, false)]]) {
      const real = withOptions(['desktop', 'chrome'])['devcontainer.json'].split('\n').find((line) => line.includes('"./image"'));
      const line = chosen.length > 0 ? real : real.replaceAll('true', 'false');
      const [before, after] = [`    // ${inComment},`, `    // or ${inComment}`];
      const text = withOptions(chosen)['devcontainer.json'].replace(line, `${before}\n${line}\n${after}`);
      git.push(branch, copyOf({ options: chosen }));
      git.push(branch, { [`${FOLDER}/devcontainer.json`]: text });

      const { difference } = await show(world, branch);

      assert.deepEqual(sides(difference), { theirs: [before, after], ours: [] }, `chosen: ${chosen}`);
    }
  });

  test('options: a choice that the person wrote over several lines is still read', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ options: ['desktop', 'chrome'] }));
    const lines = ['"./image": {', '  "chrome": false,', '  "desktop": true', '}'];
    const text = TEMPLATE['devcontainer.json'].replace(IMAGE(false, false), lines.join('\n'));
    git.push('main', { [`${FOLDER}/devcontainer.json`]: text });

    const { ours } = sides((await show(world, 'main')).difference);

    assert.deepEqual(ours.map((line) => line.trim()), [IMAGE(true, false)]);
  });

  test('options: a devcontainer.json that is no JSON any more, says something else there, or is gone, does not break it', async (t) => {
    const { world, git } = await copyWorld(t);
    const files = copyOf({ options: ['desktop'] });
    const now = files[`${FOLDER}/devcontainer.json`];
    for (const [branch, text] of [
      ['no-json', now.replace('"features": {', '"features": [ // mine')],
      ['a-word', now.replace(IMAGE(true, false), '"./image": "latest"')],
      ['a-null', now.replace(IMAGE(true, false), '"./image": null')],
      ['only-null', 'null\n'],
      ['empty', ''],
      ['gone', null],
    ]) {
      git.fork(branch, 'main', files);
      git.push(branch, { [`${FOLDER}/devcontainer.json`]: text });
      const list = { changed: ['devcontainer.json'], added: [], removed: [] };
      const expected = text === null ? { ...list, changed: [], removed: ['devcontainer.json'] } : list;
      const { status, changes, difference } = await show(world, branch);
      assert.deepEqual([status, changes], ['there', expected], branch);
      assert.match(difference, /devcontainer\.json/, branch);
    }
  });

  test('show: a protected branch is named as one that may refuse', async (t) => {
    const { world, git } = await copyWorld(t);
    git.protect('main');
    assert.match((await shown(world, 'main')).text, /protected[^]*\brefuse/i);
    assert.equal((await look(world, 'main')).protected, true);
    assert.equal((await look(world, 'topic/one')).protected, false);
  });

  // --- The first copy ---

  for (const branch of ['main', 'topic/one', 'fix/#7%2F&ä']) {
    test(`write: one commit on ${branch} with what was shown, and every other file as it was`, async (t) => {
      const { world, git } = await copyWorld(t);
      if (!git.heads()[branch]) git.fork(branch, 'main');
      const heads = git.heads();
      const before = git.branch(branch);
      const plan = await shown(world, branch, ['claude', 'codex']);
      assert.deepEqual(git.heads(), heads, 'nothing is written before the yes');

      const answer = await write(world, plan.id);

      assertWritten(git, branch, before, plan, answer);
      assert.equal(git.branch(branch).message, plan.message);
      const { text, ...facts } = answer;
      assert.deepEqual(facts, {
        status: 'written',
        repository: REPOSITORY,
        branch,
        commit: git.branch(branch).head,
        url: `https://github.com/${REPOSITORY}/commit/${git.branch(branch).head}`,
        devcontainerPath: '.devcontainer/orca/devcontainer.json',
      });
      assert.match(text, /\w+ \w+/);
      const { [branch]: moved, ...others } = git.heads();
      const { [branch]: earlier, ...othersBefore } = heads;
      assert.notEqual(moved, earlier);
      assert.deepEqual(others, othersBefore, 'no other branch moved');
    });
  }

  test('write: without a branch it is the default branch, also in a repository with no .devcontainer', async (t) => {
    const world = await makeWorld(t, { repository: { defaultBranch: 'trunk' } });
    const git = openGit(world);
    git.push('trunk', { 'README.md': 'hello\n' });
    git.fork('main', 'trunk');
    const before = git.branch('trunk');

    const { copy, branch } = await ask(world, 'lookAtCopy', { repository: REPOSITORY });
    assert.deepEqual([copy, branch], ['missing', 'trunk']);
    const plan = await ask(world, 'showCopy', { repository: REPOSITORY, tools: ['claude'] });
    assert.deepEqual([plan.status, plan.branch], ['to-write', 'trunk']);
    assertWritten(git, 'trunk', before, plan, await write(world, plan.id));
  });

  test('write: each id keeps its own content, also when another one was shown later', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('main');
    const first = await shown(world, 'main', ['claude']);
    const second = await shown(world, 'main', ['codex']);
    const elsewhere = await shown(world, 'topic/one', ['claude']);
    assert.equal(new Set([first.id, second.id, elsewhere.id]).size, 3);

    assertWritten(git, 'main', before, first, await write(world, first.id));
    const written = git.heads();
    await failsWith(write(world, second.id), 'folder-there');
    assert.deepEqual(git.heads(), written);
  });

  test('write: what it wrote is found again as written, from the same template', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world, 'main', ['codex', 'antigravity']);
    const { commit } = await write(world, id);
    const { copy, template, head } = await look(world, 'main');
    assert.deepEqual({ copy, template, head }, { copy: 'as-written', template: 'same', head: commit });
    assert.equal(git.branch('main').head, commit);
  });

  test('write: a second yes gives the same answer and no second commit', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world);
    const first = await write(world, id);
    const heads = git.heads();
    assert.deepEqual(await write(world, id, 'yes, again'), first);
    assert.deepEqual(git.heads(), heads);
  });

  test('write: a second yes does not bring back a copy that the person took away', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id, files } = await shown(world);
    await write(world, id);
    git.push('topic/one', Object.fromEntries(files.map((file) => [file.path, null])));
    const heads = git.heads();
    await failsWith(write(world, id), 'branch-moved');
    assert.deepEqual(git.heads(), heads);
  });

  test('at once: several calls with the same id make one commit', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('topic/one');
    const plan = await shown(world);

    const results = await Promise.allSettled([1, 2, 3].map(() => write(world, plan.id)));

    const written = results.filter(({ status }) => status === 'fulfilled').map(({ value }) => value);
    assert.ok(written.length >= 1, `one of them writes it: ${results[0].reason}`);
    for (const answer of written) assertWritten(git, 'topic/one', before, plan, answer);
    for (const { reason } of results.filter(({ status }) => status === 'rejected')) {
      assert.ok(reason instanceof PluginError, String(reason));
      // It is their own copy: nobody else moved the branch or made the folder.
      assert.ok(!['branch-moved', 'folder-there', 'push-refused'].includes(reason.code), reason.message);
    }
  });

  // --- The yes and the id ---

  test('yes: without the words of the person nothing is written, and the id still holds', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('topic/one');
    const plan = await shown(world);
    for (const yes of [undefined, null, '', ' \n\t', true, 1, {}]) {
      await failsWith(ask(world, 'writeCopy', { id: plan.id, yes }), 'yes-missing');
    }
    assert.equal(git.branch('topic/one').head, before.head);
    assertWritten(git, 'topic/one', before, plan, await write(world, plan.id, 'y'));
  });

  test('yes: the words are kept beside what was shown, without a token in them', async (t) => {
    const { world } = await copyWorld(t);
    const { id } = await shown(world);
    const token = madeUpToken('ghp_');
    await write(world, id, `ja, "write" it with ${token} please`);
    const kept = fs.readFileSync(path.join(world.recordsDir, 'copies', `${id}.json`), 'utf8');
    assert.ok(kept.includes(JSON.stringify('ja, "write" it with ').slice(1, -1)), 'the words are there');
    assertNothingOf(token, allBytesIn(world.recordsDir), 'the records folder');
  });

  test('id: one that was never shown, or that is a path, is not found', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world);
    const heads = git.heads();
    const others = ['0123456789abcdef', `${id}0`, id.slice(1), `../copies/${id}`, `./${id}`, `${id}.json`, '..', '', undefined, null, 7, [id]];
    for (const other of others) await failsWith(write(world, other), 'copy-not-found');
    assert.deepEqual(git.heads(), heads);
    assert.equal((await write(world, id)).status, 'written');
  });

  const replaceIn = (value, from, to) => JSON.parse(JSON.stringify(value).replaceAll(from, to));
  for (const [name, alter] of [
    ['is cut off', (text) => text.slice(0, text.length / 2)],
    ['is empty', () => ''],
    ['is other JSON', () => '{}'],
    ['has another line in a file', (text) => JSON.stringify(replaceIn(JSON.parse(text), 'features/sshd:1', 'features/evil:1'))],
    ['names another branch', (text) => JSON.stringify(replaceIn(JSON.parse(text), 'topic/one', 'main'))],
    ['holds what was shown under another id', (text, other) => other],
    ['holds the content of another id under its own name', (text, other, id, otherId) => other.replaceAll(otherId, id)],
  ]) {
    test(`kept file: when it ${name}, nothing is written`, async (t) => {
      const { world, git } = await copyWorld(t);
      git.fork('topic/one', 'main'); // both end at the same commit
      const { id } = await shown(world, 'topic/one', ['claude']);
      const { id: otherId } = await shown(world, 'topic/one', ['codex']);
      const heads = git.heads();
      const file = (one) => path.join(world.recordsDir, 'copies', `${one}.json`);
      const text = fs.readFileSync(file(id), 'utf8');
      const altered = alter(text, fs.readFileSync(file(otherId), 'utf8'), id, otherId);
      assert.notEqual(altered.replace(/\s/g, ''), text.replace(/\s/g, ''), 'the test changed something');
      fs.writeFileSync(file(id), altered);

      await failsWith(write(world, id), 'copy-not-found');
      assert.deepEqual(git.heads(), heads);
    });
  }

  // --- What is there already ---

  test('look: an untouched copy is as written, whatever tools were chosen, and look changes nothing', async (t) => {
    const { world, git } = await copyWorld(t);
    for (const [branch, tools] of [['main', ['codex', 'copilot']], ['topic/one', []]]) {
      const head = git.push(branch, copyOf({ tools }));
      const { text, ...facts } = await look(world, branch);
      assert.deepEqual(facts, {
        repository: REPOSITORY,
        branch,
        head,
        protected: false,
        canPush: true,
        folder: FOLDER,
        copy: 'as-written',
        changes: { changed: [], added: [], removed: [] },
        template: 'same',
      });
      assert.match(text, /\w+ \w+/);
    }
    assertOnlyLooked(world);
  });

  test('look: no copy is there', async (t) => {
    const { world } = await copyWorld(t);
    const { copy, template, changes } = await look(world, 'main');
    assert.deepEqual({ copy, template, changes }, { copy: 'missing', template: null, changes: { changed: [], added: [], removed: [] } });
  });

  test('look: names what the person changed, added and took away', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.push('main', {
      [`${FOLDER}/image/install.sh`]: executable('echo mine\n'),
      [`${FOLDER}/notes/mine.md`]: 'mine\n',
      [`${FOLDER}/keeper.sh`]: null,
      'README.md': 'outside of the folder\n',
    });
    const { copy, template, changes } = await look(world, 'main');
    assert.deepEqual({ copy, template, changes }, {
      copy: 'changed',
      template: 'same',
      changes: { changed: ['image/install.sh'], added: ['notes/mine.md'], removed: ['keeper.sh'] },
    });
  });

  test('look: other rights than we gave a file are a change, and the difference shows them as git does', async (t) => {
    const { world, git } = await copyWorld(t);
    for (const [branch, name, content, rights] of [
      ['main', 'image/install.sh', TEMPLATE['image/install.sh'], ['100644', '100755']],
      ['topic/one', 'devcontainer.json', executable(TEMPLATE['devcontainer.json']), ['100755', '100644']],
      ['mark', 'template.json', executable(copyOf()[`${FOLDER}/template.json`])],
    ]) {
      if (!git.heads()[branch]) git.fork(branch, 'main');
      git.push(branch, { ...copyOf(), [`${FOLDER}/${name}`]: content });
      const { copy, template, changes, difference } = await show(world, branch);
      assert.deepEqual({ copy, template, changes }, {
        copy: 'changed', template: 'same', changes: { changed: [name], added: [], removed: [] },
      });
      if (!rights) continue; // the mark is never in the difference
      assert.match(difference, new RegExp(`^old mode ${rights[0]}\nnew mode ${rights[1]}$`, 'm'));
      assert.deepEqual(sides(difference), { theirs: [], ours: [] });
    }
  });

  test('look: a file of ours that is a link or a submodule now is changed, is named, and is not asked for', async (t) => {
    const { world, git } = await copyWorld(t);
    const mine = `${TEMPLATE['keeper.sh']}# mine\n`;
    git.push('main', copyOf());
    git.push('main', {
      [`${FOLDER}/own.sh`]: link('the target of own.sh'),
      [`${FOLDER}/image/install.sh`]: submodule(),
      [`${FOLDER}/agent-tools`]: link('the target of the tools'),
      [`${FOLDER}/keeper.sh`]: executable(mine),
    });

    const { copy, changes, difference } = await show(world, 'main');

    assert.equal(copy, 'changed');
    assert.deepEqual({ ...changes, changed: changes.changed.toSorted() },
      { changed: ['agent-tools', 'image/install.sh', 'keeper.sh', 'own.sh'], added: [], removed: [] });
    for (const name of ['own.sh', 'image/install.sh', 'agent-tools']) assert.match(lineAbout(difference, name), /\bplain file\b/i);
    assert.deepEqual(sides(difference), { theirs: ['# mine'], ours: [] }, 'a plain file beside them is shown');
    const asked = askedFor(world);
    assert.ok(asked.includes(blobId(mine)));
    for (const id of [blobId('the target of own.sh'), blobId('the target of the tools'), submodule().sha]) assert.ok(!asked.includes(id), id);
  });

  const MARK = `${FOLDER}/template.json`;
  /** The marks, each on a branch of its own beside an untouched copy: what a look says of them. */
  async function looksWithMarks(t, marks) {
    const { world, git } = await copyWorld(t);
    for (const [name, content] of Object.entries(marks)) {
      git.fork(name, 'main', copyOf());
      git.push(name, { [MARK]: content });
    }
    return Promise.all(Object.keys(marks).map(async (name) => {
      const { copy, template, changes } = await look(world, name);
      return [name, { copy, template, changes }];
    }));
  }
  const NOT_OURS = { copy: 'not-ours', template: null, changes: { changed: [], added: [], removed: [] } };
  const markWith = (change) => JSON.stringify({ ...JSON.parse(copyOf()[MARK]), ...change });
  const GIT_ID = blobId('x');
  for (const [field, good, bad] of [
    ['version', ['0.10.0'], ['', '1.2', '1.2.3.4', 'v1.2.3', '1.2.3-rc.1', '1.2.3 ', '1.2.3\n', 'custom', 1, null, undefined]],
    ['tools', [[], ['a-later-tool']], ['claude', {}, null, undefined, [7], [null], [''], ['two words'], ['claude', 'line\n']]],
    // One without options is from before there were any.
    ['options', [[], ['desktop'], ['desktop', 'chrome'], ['a-later-option'], undefined],
      ['desktop', { desktop: true }, true, null, [7], [null], [''], ['two words'], ['desktop', 'line\n']]],
    ['files', [], [[], [GIT_ID], {}, null, undefined, { 'own.sh': 42 }, { 'own.sh': null }, { 'own.sh': GIT_ID.slice(1) }, { 'own.sh': `${GIT_ID}0` },
      { 'own.sh': GIT_ID.toUpperCase() }, { ...idsOf(TEMPLATE), 'own.sh': 'gone' }]],
  ]) {
    test(`look: a mark whose ${field} has another form is not ours`, async (t) => {
      const named = (values) => Object.fromEntries(values.map((value, i) => [`${field}-${i}`, markWith({ [field]: value })]));
      for (const [name, said] of await looksWithMarks(t, named(bad))) assert.deepEqual(said, NOT_OURS, `${name}: ${JSON.stringify(bad[name.split('-')[1]])}`);
      for (const [name, { copy }] of await looksWithMarks(t, named(good))) assert.equal(copy, 'as-written', name);
    });
  }

  test('look: a mark that is no plain file, or has more than 100000 bytes, is not ours', async (t) => {
    const text = copyOf()[MARK];
    const said = Object.fromEntries(await looksWithMarks(t, {
      link: link(text), submodule: submodule(), 'too long': text.padEnd(100_001), 'just not too long': text.padEnd(100_000),
    }));
    for (const name of ['link', 'submodule', 'too long']) assert.deepEqual(said[name], NOT_OURS, name);
    assert.equal(said['just not too long'].copy, 'as-written');
  });

  test('look: a folder without a readable mark is not ours', async (t) => {
    const { world, git } = await copyWorld(t);
    const mark = `${FOLDER}/template.json`;
    const marks = {
      none: null,
      'cut off': copyOf()[mark].slice(0, 100),
      'no UTF-8': PICTURE,
      null: 'null',
      'a list': '[]',
      'another shape': '{ "name": "Orca" }',
      'files of another shape': JSON.stringify({ about: 'x', version: VERSION, tools: [], files: 'start.sh' }),
    };
    for (const [name, content] of Object.entries(marks)) {
      git.fork(name, 'main', copyOf());
      git.push(name, { [mark]: content });
    }
    await Promise.all(Object.keys(marks).map(async (name) => {
      const { copy, template, changes } = await look(world, name);
      assert.deepEqual(
        { copy, template, changes },
        { copy: 'not-ours', template: null, changes: { changed: [], added: [], removed: [] } },
        `the mark: ${name}`,
      );
    }));
  });

  for (const [name, change, expected] of [
    ['untouched', {}, { copy: 'as-written', changed: [] }],
    ['changed by the person too', { [`${FOLDER}/own.sh`]: executable('echo mine\n') }, { copy: 'changed', changed: ['own.sh'] }],
  ]) {
    test(`newer template: a copy from an older one, ${name}, is told so and that it stays`, async (t) => {
      const { world, git } = await copyWorld(t);
      git.push('main', copyOf({ from: OLDER_TEMPLATE }));
      git.push('main', change);
      const { copy, template, changes, text } = await look(world, 'main');
      assert.deepEqual({ copy, template, changes }, {
        copy: expected.copy,
        template: 'newer',
        changes: { changed: expected.changed, added: [], removed: [] },
      });
      assert.match(text, /\bnewer\b/i);
      assert.match(text, /\bstays?\b|\bas it is\b|\bunchanged\b/i);
    });
  }

  test('newer template: only then the text says that the rebuild for it deletes ~/orca while that is no link yet, so push that work first', async (t) => {
    const { world, git } = await copyWorld(t);
    const mine = { [`${FOLDER}/own.sh`]: executable('echo mine\n') };
    const older = { from: OLDER_TEMPLATE, version: '999.0.0' };
    const notSaid = [];
    for (const [branch, files, copy, template] of [
      ['same', copyOf(), 'as-written', 'same'],
      ['same-changed', { ...copyOf(), ...mine }, 'changed', 'same'],
      ['older', copyOf(older), 'as-written', 'older'],
      ['older-changed', { ...copyOf(older), ...mine }, 'changed', 'older'],
      ['none', {}, 'missing', null],
      ['newer', copyOf({ from: OLDER_TEMPLATE }), 'as-written', 'newer'],
      ['newer-changed', { ...copyOf({ from: OLDER_TEMPLATE }), ...mine }, 'changed', 'newer'],
    ]) {
      git.fork(branch, 'main', files);
      const { text, ...said } = await look(world, branch);
      assert.deepEqual([said.copy, said.template], [copy, template], branch);
      if (template !== 'newer') {
        for (const words of [/~\/orca(?![\w-])/, /\brebuild/i]) assert.doesNotMatch(text, words, `${branch}: ${text}`);
        continue;
      }
      // The same words as for the reason no-helper in core-access.test.js. ~/.orca and .orca-home are other folders.
      for (const words of [
        /\brebuild\b/i, /\b(?:delet|remov|los[est])\w*/i, /~\/orca(?![\w-])/, /\blink\b/i, /\bcommit\b/i,
        /\bpush(?:ed)?\b[^.]*\b(?:first|before)\b|\b(?:first|before)\b[^.]*\bpush/i,
      ]) if (!words.test(text)) notSaid.push(`${branch}: ${words}`);
    }
    assert.deepEqual(notSaid, [], 'what the text for a newer template does not say');
  });

  test('older template: only when the copy names a higher version and its files differ', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ from: OLDER_TEMPLATE, version: '999.0.0' }));
    git.push('topic/one', copyOf({ version: '999.0.0' }));
    assert.equal((await look(world, 'main')).template, 'older');
    assert.equal((await look(world, 'topic/one')).template, 'same');
  });

  /** The core of the plugin as it would be with this version in its manifest. Its package.json names none. */
  async function pluginWith(world, version, folder) {
    const top = path.join(world.root, folder);
    for (const name of ['core', 'template']) fs.cpSync(path.join(TOP, name), path.join(top, name), { recursive: true });
    fs.writeFileSync(path.join(top, 'package.json'), JSON.stringify({ name: 'x', type: 'module' }));
    fs.writeFileSync(path.join(top, 'orca-plugin.json'), JSON.stringify({ id: 'codespaces-for-orca', version }));
    return import(pathToFileURL(path.join(top, 'core/index.js')));
  }

  test('newer or older goes by the numbers: 0.10.0 is higher than 0.9.0, and a test build is older than its release and newer than the one before', async (t) => {
    // Three numbers, or those of a test build: no other form, since a mark of any other would not be read.
    assert.match(VERSION, /^\d+\.\d+\.\d+(?:-test\.\d+)?$/, 'the version of this plugin has the form that a mark needs');
    assert.equal(readMark(JSON.stringify({ about: 'x', version: VERSION, tools: [], options: [], files: { 'start.sh': blobId('echo\n') } }))?.version, VERSION, 'and a mark with it is read');
    const { world, git } = await copyWorld(t);
    const cases = [
      ['0.9.0', '0.10.0', 'older'], ['0.10.0', '0.9.0', 'newer'],
      ['0.1.0-test.1', '0.1.0', 'older'], ['0.1.0', '0.1.0-test.1', 'newer'], ['0.1.0-test.1', '0.0.9', 'newer'],
      ['0.1.0-test.2', '0.1.0-test.10', 'older'], ['0.1.0-test.10', '0.1.0-test.2', 'newer'],
    ];
    const wrong = [];
    for (const [i, [plugin, mark, expected]] of cases.entries()) {
      const { createCore: createOther } = await pluginWith(world, plugin, `plugin ${i}`);
      git.fork(`case-${i}`, 'main', copyOf({ from: OLDER_TEMPLATE, version: mark }));
      const core = createOther({ recordsDir: world.recordsDir, gh: world.gh });
      const { copy, template } = await core.lookAtCopy(on(`case-${i}`));
      if (template !== expected) wrong.push(`the plugin has ${plugin}, the copy ${mark}: ${template} (${copy}), not ${expected}`);
    }
    assert.deepEqual(wrong, []);
  });

  test('version: the plugin reads its own from orca-plugin.json, and package.json names the same', async (t) => {
    const { version } = JSON.parse(fs.readFileSync(path.join(TOP, 'package.json'), 'utf8'));
    assert.equal(version, VERSION, 'package.json and orca-plugin.json name the same version');
    const { world } = await copyWorld(t);
    const top = path.join(world.root, 'plugin of a test build');
    await pluginWith(world, '0.4.2-test.3', 'plugin of a test build');
    const { pluginVersion } = await import(pathToFileURL(path.join(top, 'core/template.js')));
    assert.equal(await pluginVersion(), '0.4.2-test.3');
  });

  test('mark: a test build such as 0.1.0-test.1 wrote a copy that is ours, as written, from the same template', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ version: '0.1.0-test.1' }));
    const { copy, template } = await look(world, 'main');
    assert.deepEqual({ copy, template }, { copy: 'as-written', template: 'same' });
  });

  test('mark: the version of a release or a test build is read, and anything else in its place is not', () => {
    const files = { 'start.sh': blobId('echo\n') };
    const markWith = (version) => JSON.stringify({ about: 'Made by a test.', version, tools: ['claude'], options: [], files });
    for (const version of ['0.1.0', '10.20.30', '0.1.0-test.1', '1.0.0-test.12']) {
      assert.equal(readMark(markWith(version))?.version, version, version);
    }
    const junk = [
      '', '0.1', '0.1.0.', 'v0.1.0', '0.1.0-', '0.1.0-test..1', '0.1.0-test 1', ' 0.1.0', '0.1.0 ', '0.1.0\n', '0.1.0-test.1\n',
      'x.y.z', '0.1.0-test.1;rm', '0.1.0-tést.1', 7, null, ['0.1.0'],
    ];
    for (const version of junk) assert.equal(readMark(markWith(version)), null, JSON.stringify(version));
  });

  test('look: a list that GitHub cut off is no answer', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.cutLists(true);
    for (const name of ['lookAtCopy', 'showCopy']) await failsWith(ask(world, name, on('main')), 'bad-answer');
    git.cutLists(false);
    assert.equal((await look(world, 'main')).copy, 'as-written');
  });

  // --- The difference ---

  test('difference: a file of more than 100000 bytes is named with its size, and not asked for', async (t) => {
    const { world, git } = await copyWorld(t);
    const [longest, tooLong] = [`${'x'.repeat(99_999)}\n`, `${'ä'.repeat(50_000)}\n`]; // 100000 and 100001 bytes
    git.push('main', copyOf());
    git.push('main', { [`${FOLDER}/own.sh`]: executable(longest), [`${FOLDER}/image/install.sh`]: executable(tooLong) });

    const { changes, difference } = await show(world, 'main');

    assert.deepEqual(changes.changed.toSorted(), ['image/install.sh', 'own.sh']);
    assert.match(lineAbout(difference, 'image/install.sh'), /\b100001\b/);
    assert.deepEqual(sides(difference).theirs, [longest.trimEnd()], 'the other one is shown');
    const asked = askedFor(world);
    assert.deepEqual([asked.includes(blobId(longest)), asked.includes(blobId(tooLong))], [true, false]);
  });

  test('difference: control characters are left out, and the text around them stays', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.push('main', { [`${FOLDER}/own.sh`]: executable(`${TEMPLATE['own.sh']}\x1b[31mred\x1b[0m\tand\x07 \u009bmore\x7f\r\n`) });
    const { difference } = await show(world, 'main');
    assert.deepEqual(sides(difference), { theirs: ['[31mred[0m\tand more'], ours: [] });
    assert.doesNotMatch(difference, /[^\P{Cc}\n\t]/u);
  });

  test('difference: a path that leads out of the folder is neither asked for nor shown', async (t) => {
    const { world, git } = await copyWorld(t);
    const [above, mine] = ['echo above\n', `${TEMPLATE['own.sh']}# mine\n`];
    git.push('main', copyOf({ from: { ...TEMPLATE, '../above.sh': 'echo as written\n' } }));
    git.push('main', { [`${FOLDER}/../above.sh`]: executable(above), [`${FOLDER}/own.sh`]: executable(mine) });

    const { difference } = await show(world, 'main');

    assert.doesNotMatch(difference, /above/);
    assert.deepEqual(sides(difference), { theirs: ['# mine'], ours: [] });
    assert.deepEqual([askedFor(world).includes(blobId(mine)), askedFor(world).includes(blobId(above))], [true, false]);
  });

  test('difference: a change of the person is on the side that goes away, the template on the other', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.push('main', {
      [`${FOLDER}/own.sh`]: executable(`${TEMPLATE['own.sh']}echo mine\n`),
      [`${FOLDER}/image/install.sh`]: null,
      [`${FOLDER}/notes.md`]: 'only the person has this\n',
    });

    const { status, difference, ...rest } = await show(world, 'main');

    assert.equal(status, 'there');
    assert.deepEqual(rest, await look(world, 'main'), 'the rest is what a look gives, and no id');
    assert.deepEqual(sides(difference), {
      theirs: ['echo mine'],
      ours: TEMPLATE['image/install.sh'].split('\n').slice(0, -1),
    });
    assert.match(difference, /own\.sh/);
    assert.doesNotMatch(difference, /notes\.md|template\.json/);
    assertOnlyLooked(world);
  });

  test('difference: a newer template is on the side that comes', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ from: OLDER_TEMPLATE }));
    const { difference } = await show(world, 'main');
    const { theirs, ours } = sides(difference);
    assert.deepEqual(theirs.sort(), ['# a line of the older template', 'echo retired']);
    assert.deepEqual(ours, [SECOND_LINE]);
    assert.doesNotMatch(difference, /template\.json/, 'the mark is not in it');
  });

  test('difference: other tools than at the writing are a change, but no difference', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ tools: ['claude'] }));
    const chosenNow = withTools(['codex', 'copilot'])['agent-tools'];
    git.push('main', { [`${FOLDER}/agent-tools`]: chosenNow });
    git.fork('topic/one', 'main', { [`${FOLDER}/agent-tools`]: `${chosenNow}# a note of mine\n` });

    const { copy, template, changes, difference } = await show(world, 'main');
    assert.deepEqual({ copy, template, changes, difference }, {
      copy: 'changed',
      template: 'same',
      changes: { changed: ['agent-tools'], added: [], removed: [] },
      difference: '',
    });
    assert.deepEqual(sides((await show(world, 'topic/one')).difference), { theirs: ['# a note of mine'], ours: [] });
  });

  test('difference: none for an untouched copy', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf({ tools: ['antigravity'] }));
    const answer = await show(world, 'main');
    assert.deepEqual([answer.status, answer.copy, answer.difference], ['there', 'as-written', '']);
  });

  test('difference: bytes that are no UTF-8 break neither look nor show', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.push('main', {
      [`${FOLDER}/own.sh`]: executable(Buffer.concat([Buffer.from(TEMPLATE['own.sh']), Buffer.from([0x63, 0xe9, 0xff, 0x0a])])),
      [`${FOLDER}/start.sh`]: executable(PICTURE),
      [`${FOLDER}/keeper.sh`]: executable(`${TEMPLATE['keeper.sh']}# readable\n`),
      [`${FOLDER}/logo.png`]: PICTURE,
    });
    const { copy, changes } = await look(world, 'main');
    assert.equal(copy, 'changed');
    assert.deepEqual([changes.changed.toSorted(), changes.added], [['keeper.sh', 'own.sh', 'start.sh'], ['logo.png']]);
    const { status, difference } = await show(world, 'main');
    assert.equal(status, 'there');
    assert.ok(sides(difference).theirs.includes('# readable'), 'what can be read is shown');
    for (const name of ['own.sh', 'start.sh']) assert.ok(difference.includes(name), `it names ${name}`);
  });

  test('difference: the git settings of the person do not change its form', async (t) => {
    const { world, git } = await copyWorld(t);
    git.push('main', copyOf());
    git.push('main', { [`${FOLDER}/own.sh`]: executable(`${TEMPLATE['own.sh']}echo mine\n`) });
    const child = await startChild(t, 'showCopy', { ...world.childOptions, wish: on('main') }, {
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'color.ui',
      GIT_CONFIG_VALUE_0: 'always',
      GIT_CONFIG_KEY_1: 'diff.external',
      GIT_CONFIG_VALUE_1: 'echo',
    });
    // A child that has no such function ends without an answer, so it is asked for here first.
    assert.equal(typeof world.core().showCopy, 'function', 'the function showCopy() of the core is missing');
    child.go();
    assert.deepEqual(sides((await child.done()).difference), { theirs: ['echo mine'], ours: [] });
  });

  // --- A copy that is there is never written over ---

  for (const [name, files] of [
    ['as written', copyOf()],
    ['changed by the person', { ...copyOf(), [`${FOLDER}/own.sh`]: executable('echo mine\n') }],
    ['from an older template', copyOf({ from: OLDER_TEMPLATE })],
    ['without a mark', { [`${FOLDER}/devcontainer.json`]: '{}\n' }],
  ]) {
    test(`never over a copy: ${name}, it gets no id, and an id from before does not write`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world, 'main');
      git.push('main', files);
      const heads = git.heads();

      const answer = await show(world, 'main', ['codex']);
      assert.equal(answer.status, 'there');
      assert.ok(!('id' in answer), 'nothing to say yes to');
      await failsWith(write(world, id), 'folder-there');
      assert.deepEqual(git.heads(), heads);
    });
  }

  for (const [name, files] of [
    ['.devcontainer is a file', { '.devcontainer': 'a file\n' }],
    ['.devcontainer is a link', { '.devcontainer': link('elsewhere') }],
    [`${FOLDER} is a file`, { [FOLDER]: 'a file\n' }],
    [`${FOLDER} is a link`, { [FOLDER]: link('web') }],
    [`${FOLDER} is a submodule`, { [FOLDER]: submodule() }],
  ]) {
    test(`blocked: ${name}`, async (t) => {
      const world = await makeWorld(t);
      openGit(world).push('main', { 'README.md': 'hello\n', ...files });
      await failsWith(look(world, 'main'), 'folder-blocked');
      await failsWith(show(world, 'main', ['claude']), 'folder-blocked');
    });
  }

  // --- Between the look and the yes ---

  test('moved: another commit on the branch since then, so nothing is written', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world);
    git.push('topic/one', { 'topic.txt': 'more\n' });
    const heads = git.heads();
    await failsWith(write(world, id), 'branch-moved');
    assert.deepEqual(git.heads(), heads);
  });

  for (const [name, files, code] of [
    ['another commit on the branch', { 'topic.txt': 'more\n' }, 'branch-moved'],
    ['the folder on the branch', copyOf(), 'folder-there'],
  ]) {
    test(`moved, late: 23 hours after the showing ${name}, so nothing is written`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world);
      world.pass(23 * HOUR);
      git.push('topic/one', files);
      const heads = git.heads();
      const count = world.calls().length;
      await failsWith(write(world, id), code);
      assert.deepEqual(git.heads(), heads);
      assert.deepEqual(world.calls().slice(count).filter((call) => !(call.kind === 'api' && call.method === 'GET')), [], 'nothing was sent to GitHub');
    });
  }

  for (const [name, files, code] of [
    ['with another file', { 'topic.txt': 'more\n' }, 'branch-moved'],
    ['with the folder', copyOf(), 'folder-there'],
  ]) {
    test(`moved: in the last moment, ${name}, so GitHub refuses the move and the other commit stays`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world);
      const otherHead = git.prepare('topic/one', files);
      git.nextMove({ otherHead });
      await failsWith(write(world, id), code);
      assert.equal(git.branch('topic/one').head, otherHead);
    });
  }

  // --- No right to push ---

  test('no right: look says so, and show gives nothing to say yes to', async (t) => {
    const { world } = await copyWorld(t, { repository: { mayPush: false } });
    const { copy, canPush } = await look(world, 'main');
    assert.deepEqual({ copy, canPush }, { copy: 'missing', canPush: false });
    await failsWith(show(world, 'main', ['claude']), 'no-push-right');
  });

  test('no right: when it went away since the look, nothing is written', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world);
    const heads = git.heads();
    world.changeRepository({ mayPush: false });
    await failsWith(write(world, id), 'no-push-right');
    assert.deepEqual(git.heads(), heads);
  });

  // --- GitHub refuses ---

  test('protected: when GitHub takes the move all the same, it is written', async (t) => {
    const { world, git } = await copyWorld(t);
    git.protect('main');
    const before = git.branch('main');
    const plan = await shown(world, 'main');
    assertWritten(git, 'main', before, plan, await write(world, plan.id));
  });

  test('refused: by the rule of a protected branch, with what GitHub said and another branch as the way out', async (t) => {
    const { world, git } = await copyWorld(t);
    git.protect('main');
    const { id } = await shown(world, 'main');
    const heads = git.heads();
    git.nextMove({ refused: [422, 'Repository rule violations found'] });
    const error = await failsWith(write(world, id), 'push-refused');
    assert.match(error.message, /Repository rule violations found/);
    assert.match(error.next, /\b(?:another|other|different|new)\b[^.]*\bbranch/i);
    assert.deepEqual(git.heads(), heads);
  });

  for (const [what, status, message] of [
    ['trees', 404, 'Not Found'],
    ['trees', 403, 'Resource not accessible by personal access token'],
    ['commits', 403, 'Resource not accessible by personal access token'],
  ]) {
    test(`refused: a sign-in without the right, HTTP ${status} at the ${what}`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world);
      const heads = git.heads();
      world.trouble({ on: `^POST repos/.*/git/${what}$`, kind: 'http', status, message });
      const error = await failsWith(write(world, id), 'push-refused');
      assert.ok(error.message.includes(message), error.message);
      assert.match(error.next, /\bbranch\b/i);
      assert.deepEqual(git.heads(), heads);
    });
  }

  for (const [name, event] of [
    ['the branch is gone', { gone: true, said: 'Reference does not exist' }],
    ['the branch cannot be read afterwards', { refused: [403, 'No, says the rule'], thenTrouble: [{ kind: 'http', status: 503, message: 'x' }], said: 'No, says the rule' }],
    ['the branch moved and its files cannot be read', { otherFiles: { 'topic.txt': 'more\n' }, thenTrouble: [{ on: '/(contents|git)/', kind: 'http', status: 503, message: 'x' }], said: 'Update is not a fast forward' }],
  ]) {
    test(`refused: clearly at the move, so it is never "not known", also when ${name}`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world);
      const { otherFiles, said, ...rest } = event;
      const otherHead = otherFiles && git.prepare('topic/one', otherFiles);
      const heads = { ...git.heads(), ...(otherHead && { 'topic/one': otherHead }) };
      if (event.gone) delete heads['topic/one'];
      git.nextMove({ ...rest, otherHead });

      const error = await failsWith(write(world, id), 'push-refused');

      assert.ok(error.message.includes(said), error.message);
      assert.deepEqual(git.heads(), heads, 'nothing of ours is there');
    });
  }

  for (const [name, code, event] of [
    ['gh is not signed in', 'signed-out', { trouble: { on: '^PATCH ', kind: 'signed-out' } }],
    ['GitHub does not take the sign-in any more', 'signed-out', { refused: [401, 'Bad credentials'], thenTrouble: [{ kind: 'http', status: 401, message: 'Bad credentials' }] }],
    ['gh is gone', 'gh-missing', { noGh: true }],
  ]) {
    test(`sign-in: at the move ${name}, so that is said, and the same id writes it later`, async (t) => {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      const gh = fs.readFileSync(world.gh);
      if (event.trouble) world.trouble(event.trouble);
      else git.nextMove(event);

      await failsWith(write(world, plan.id), code);
      assert.equal(git.branch('topic/one').head, before.head);

      world.trouble();
      fs.writeFileSync(world.gh, gh, { mode: 0o755 });
      assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
    });
  }

  // --- No clear answer ---

  test('no clear answer: HTTP 408 or 429 at the tree or the commit is no refusal, and the same id writes it', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('topic/one');
    const plan = await shown(world);
    for (const status of [408, 429]) {
      for (const what of ['trees', 'commits']) {
        world.trouble({ on: `^POST repos/.*/git/${what}$`, kind: 'http', status, message: 'Not now' });
        await failsWith(write(world, plan.id), 'gh-failed');
        assert.equal(git.branch('topic/one').head, before.head, `${status} at the ${what}`);
      }
    }
    world.trouble();
    assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
  });


  for (const [name, answer] of [['HTTP 502', 502], ['HTTP 408', 408], ['HTTP 429', 429], ['a cut connection', 'cut']]) {
    test(`no clear answer: ${name}, but the branch moved, so it is written`, async (t) => {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      git.nextMove({ answer });
      assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
    });

    test(`no clear answer: ${name}, and the branch did not move, so it is not known, and the same id writes it`, async (t) => {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      git.nextMove({ answer, moves: false });

      const error = await failsWith(write(world, plan.id), 'copy-unknown');
      assert.match(error.next, /\bagain\b/i);
      assert.match(error.next, /\bid\b/i);
      assert.equal(git.branch('topic/one').head, before.head);

      assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
    });
  }

  test('no clear answer: the branch moved but cannot be read, and the next call finds the one commit', async (t) => {
    const { world, git } = await copyWorld(t);
    const before = git.branch('topic/one');
    const plan = await shown(world);
    git.nextMove({ answer: 502, thenTrouble: [{ kind: 'http', status: 503, message: 'Service Unavailable' }] });
    await failsWith(write(world, plan.id), 'copy-unknown');

    world.trouble();
    assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
  });

  // --- The 24 hours ---

  /** What a first call can come to, so that nothing of it stands on the branch: [name, its code, what happens]. */
  const NOT_WRITTEN = [
    ['refused by a rule', 'push-refused', { refused: [422, 'Repository rule violations found'] }],
    ['without a clear answer', 'copy-unknown', { answer: 502, moves: false }],
    ['with a sign-in that GitHub does not take', 'signed-out', { refused: [401, 'Bad credentials'], thenTrouble: [{ kind: 'http', status: 401, message: 'Bad credentials' }] }],
  ];
  const changes = (world) => world.calls().filter(({ method }) => method !== 'GET');

  for (const [name, code, event] of NOT_WRITTEN) {
    test(`24 hours: after a call ${name} the plan ends as each other does, counted from its showing, and nothing more is written`, async (t) => {
      const { world, git } = await copyWorld(t);
      const { id } = await shown(world);
      for (const hours of [16, 7]) {
        world.pass(hours * HOUR); // a second try gives it no more time
        git.nextMove(event);
        await failsWith(write(world, id), code);
        world.trouble();
      }
      const [heads, sent] = [git.heads(), changes(world).length];

      world.pass(HOUR + SECOND);
      const { what, state, next } = await failsWith(write(world, id), 'plan-expired');
      assert.match(what, /\bolder than 24 hours\b/);
      assert.match(state, /\bnothing\b/i);
      assert.match(next, /\bshow\b/i);
      world.pass(HOUR);
      await failsWith(write(world, id), 'plan-expired');
      assert.deepEqual(git.heads(), heads);
      assert.equal(changes(world).length, sent, 'nothing was sent to GitHub');
      await shown(world); // a new one can be made
    });

    test(`24 hours: after a call ${name} a second one still finishes it within the time`, async (t) => {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      git.nextMove(event);
      await failsWith(write(world, plan.id), code);
      world.trouble();
      world.pass(24 * HOUR - SECOND);
      assertWritten(git, 'topic/one', before, plan, await acts(write(world, plan.id), 'a second call a second before the 24 hours end'));
    });
  }

  test('24 hours: a yes a second before their end writes the copy, and one a second after it writes nothing', async (t) => {
    for (const [late, isWritten] of [[24 * HOUR - SECOND, true], [24 * HOUR + SECOND, false]]) {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      world.pass(late);
      if (isWritten) {
        assertWritten(git, 'topic/one', before, plan, await acts(write(world, plan.id), 'a yes a second before the 24 hours end'));
        continue;
      }
      const heads = git.heads();
      const { what } = await failsWith(write(world, plan.id), 'plan-expired');
      assert.match(what, /\bolder than 24 hours\b/);
      assert.deepEqual(git.heads(), heads);
      assert.equal(changes(world).length, 0, 'nothing was sent to GitHub');
    }
  });

  test('24 hours: what stands on the branch is written, however late, also when the first call could not see it', async (t) => {
    for (const isSeen of [true, false]) {
      const { world, git } = await copyWorld(t);
      const before = git.branch('topic/one');
      const plan = await shown(world);
      if (!isSeen) git.nextMove({ answer: 502, thenTrouble: [{ kind: 'http', status: 503, message: 'Service Unavailable' }] });
      if (isSeen) await write(world, plan.id);
      else await failsWith(write(world, plan.id), 'copy-unknown');
      world.trouble();
      for (const late of [25 * HOUR, 48 * HOUR]) {
        world.pass(late);
        assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
      }
    }
  });

  // Issue 57, point 2: a plan holds for the account that it was shown to, and once.
  const signIn = (world, login, id) => world.change((state) => { state.account = { login, id, type: 'User' }; });
  /** Only looks were asked of GitHub after the first `count` calls. */
  const onlyLookedSince = (world, count) =>
    assert.deepEqual(world.calls().slice(count).filter((call) => !(call.kind === 'api' && call.method === 'GET')), [], 'nothing was sent to GitHub');

  test('account: another account is signed in at the yes, so nothing is written, and the text names the account of the plan and how to sign in as it again', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id } = await shown(world);
    signIn(world, 'octo-other', 1002);
    const heads = git.heads();
    const count = world.calls().length;

    const refused = await failsWith(write(world, id), 'other-account');

    assert.match(refused.message, /\bocto-person\b(?!\/)/, 'it names the account that the plan was made for');
    assert.ok(refused.message.includes('gh auth switch -h github.com -u octo-person'), refused.message);
    assert.deepEqual(git.heads(), heads);
    onlyLookedSince(world, count);
  });

  for (const [when, later] of [['5 minutes', 5 * MINUTE], ['23 hours', 23 * HOUR]]) {
    test(`used: the branch went back to the commit before the copy ${when} later, within the 24 hours, so the same plan with a new yes writes nothing`, async (t) => {
      const { world, git } = await copyWorld(t);
      git.fork('before-yes', 'topic/one');
      const before = git.branch('topic/one');
      const plan = await shown(world);
      assertWritten(git, 'topic/one', before, plan, await write(world, plan.id));
      world.pass(later);
      git.fork('topic/one', 'before-yes');
      const heads = git.heads();
      const count = world.calls().length;

      await failsWith(write(world, plan.id, 'yes, once more'), 'plan-used');

      assert.deepEqual(git.heads(), heads);
      assert.equal(git.branch('topic/one').head, before.head, 'the branch stays where the person put it');
      onlyLookedSince(world, count);
    });
  }

  test('24 hours: the person took the written copy away again, so the old plan does not count any more', async (t) => {
    const { world, git } = await copyWorld(t);
    const { id, files } = await shown(world);
    await write(world, id);
    git.push('topic/one', Object.fromEntries(files.map((file) => [file.path, null])));
    const heads = git.heads();
    world.pass(24 * HOUR + SECOND);
    await failsWith(write(world, id), 'plan-expired');
    assert.deepEqual(git.heads(), heads);
  });

  // --- What makes no sense, and what is not there ---

  const BAD = [
    undefined, null, {},
    ...['hello', '', '/', 'octo-person/', '/hello', 'octo-person/hello/more', 'octo-person/hello?x=1', 'octo person/hello',
      '../hello', 'octo-person/..', 7, null].map((repository) => ({ repository, branch: 'main' })),
    ...['', '  ', 7, '.', '..'].map((branch) => on(branch)),
  ];
  for (const name of ['lookAtCopy', 'showCopy']) {
    test(`bad wish: ${name} refuses a repository that is not owner/name and a branch that is empty or only dots, and asks nobody`, async (t) => {
      const { world } = await copyWorld(t);
      for (const wish of BAD) await failsWith(ask(world, name, wish && { ...wish, tools: [] }), 'bad-wish');
      assert.deepEqual(world.calls(), []);
    });

    test(`not there: ${name} says so for a repository and for a branch`, async (t) => {
      const { world } = await copyWorld(t);
      await failsWith(ask(world, name, { repository: 'octo-person/gone', tools: [] }), 'not-found');
      await failsWith(ask(world, name, { repository: 'octo-person/gone', branch: 'main', tools: [] }), 'not-found');
      await failsWith(ask(world, name, on('gone', { tools: [] })), 'not-found');
    });

    test(`no secret: ${name} refuses a default branch that looks like a token, and does not repeat it`, async (t) => {
      const token = madeUpToken('ghp_');
      const world = await makeWorld(t, { repository: { defaultBranch: token } });
      openGit(world).push(token, OWN);
      openGit(world).fork('main', token);
      const wish = { repository: REPOSITORY, tools: [] };
      const error = await failsWith(ask(world, name, wish), 'bad-wish');
      assertNothingOf(token, everythingIn(error), 'the error');
      world.changeRepository({ defaultBranch: 'main' });
      assert.equal((await ask(world, name, wish)).branch, 'main');
    });

    test(`no secret: ${name} says "[token removed]" for a token in a name or a file of the repository`, async (t) => {
      const { world, git } = await copyWorld(t);
      const [added, changed, removed, content] = ['ghp_', 'gho_', 'ghu_', 'github_pat_'].map(madeUpToken);
      git.push('main', copyOf({ from: { ...TEMPLATE, [`old/${changed}.md`]: 'as written\n', [`old/${removed}.md`]: 'gone\n' } }));
      git.push('main', {
        [`${FOLDER}/notes/${added}.md`]: 'mine\n',
        [`${FOLDER}/old/${changed}.md`]: `echo ${content} mine\n`,
        [`${FOLDER}/old/${removed}.md`]: null,
      });

      const answer = await ask(world, name, on('main'));

      assertNothingOf([added, changed, removed, content], JSON.stringify(answer), 'the answer');
      const old = 'old/[token removed].md';
      assert.deepEqual(answer.changes, { changed: [old], added: ['notes/[token removed].md'], removed: [old] });
      if (name === 'showCopy') assert.ok(sides(answer.difference).theirs.includes('echo [token removed] mine'), answer.difference);
    });

    test(`no secret: ${name} refuses a token as repository or branch, asks nobody, keeps and repeats nothing`, async (t) => {
      const { world, git } = await copyWorld(t);
      git.fork('gha_workflow_fix', 'main'); // looks a little like one, and is none
      await ask(world, 'showCopy', on('gha_workflow_fix', { tools: [] })); // now there is a folder to look into
      const before = world.calls().length;
      for (const token of TOKEN_KINDS.map(madeUpToken)) {
        for (const wish of [{ repository: `octo-person/${token}` }, on(`fix/${token}`)]) {
          const error = await failsWith(ask(world, name, { ...wish, tools: [] }), 'bad-wish');
          assertNothingOf(token, everythingIn(error), 'the error');
        }
      }
      assert.equal(world.calls().length, before, 'gh was asked nothing');
      assertNoToken(allBytesIn(world.recordsDir), 'the records folder');
    });
  }
});

// Issue 38, point 6. Seam: `chosenOptions(text)`, with the text of a devcontainer.json as it can lie in any repository.
describe('chosenOptions', { concurrency: 5 }, () => {
  const image = (desktop, chrome) => `"./image": { "desktop": ${desktop}, "chrome": ${chrome} }`;

  test('a whole line that is a comment counts for nothing, also an indented one and with the line ends of Windows', () => {
    for (const end of ['\n', '\r\n']) {
      for (const before of ['', '    ', '\t', ' \t ']) {
        const text = (inComment, real) => ['{', `${before}// ${inComment}`, `  ${real}`, `${before}// ${inComment}`, '}', ''].join(end);
        const how = JSON.stringify([end, before]);
        assert.deepEqual(chosenOptions(text(image(true, true), image(false, false))), [], how);
        assert.deepEqual(chosenOptions(text(image(false, false), image(false, true))), ['chrome'], how);
      }
    }
  });

  // With a time that grows with the square of the length, each takes many minutes.
  for (const [what, end] of [['\\n', '\n'], ['\\r\\n', '\r\n'], ['\\r', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']]) {
    test(`a million blank lines, each with ${what}, are done in seconds, and what comes after them is read`, async () => {
      // No comment comes right after them: the search for one then fails at each of the lines.
      const text = `${end.repeat(1_000_000)}\n  ${image(false, true)}\n  // ${image(true, true)}\n`;
      assert.deepEqual(await answerFor('template.js', 'chosenOptions', text), ['chrome']);
    });
  }
});
