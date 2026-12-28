// Issue 5, tasks 5.1 and 5.3: what the template does when an image is built, when a Codespace is made and
// at each start (spec template, "Ready for Orca", "Agent tools by choice, newest version", "A place
// for the person's own setup", "Desktop and Chrome are options"). Seam: template/image/install.sh and template/start.sh as processes
// of their own, and what they leave: links, folders, notes, processes. The makers' sites are a
// server of the test, and the packages are made up (helpers/template-place.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { promisify } from 'node:util';
import { everyFile } from './helpers/check-place.js';
import { makeDesktopPlace } from './helpers/desktop-place.js';
import { CHROME_PACKAGE, KEPT, makeCodespace, makeTemplatePlace, onSystem, STATE, TOOLS, waitFor } from './helpers/template-place.js';
import { noted } from './helpers/waiting.js';
import { isAlive } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 180_000 }, work);
const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);
const keptFolder = (place, ...names) => path.join(place.work, '.orca-home', ...names);
/** The tools' programs in the home folder, and what they are links to. */
const programsOf = (place) => ['bin', 'share'].map((name) => path.join(place.home, '.local', name)).map((folder) => fs.existsSync(folder) && everyFile(folder));
/** The place ~/orca in a note, and not ~/.orca, ~/.orca-remote or the kept folder .orca-home/orca. */
const ORCA_FOLDER = /~\/orca(?![\w-])/;
const machineId = (place) => fs.readFileSync(place.at('etc/machine-id'), 'utf8');

/** Each of these names in the home folder is a link to the same name in the kept folder. */
function assertLinks(place, names) {
  for (const name of names) {
    const here = path.join(place.home, name);
    assert.ok(fs.lstatSync(here, { throwIfNoEntry: false })?.isSymbolicLink(), `~/${name} is a link`);
    assert.equal(fs.readlinkSync(here), keptFolder(place, name));
  }
}

/** The links are there, and so are the folders that they lead to, for the person only. */
function assertKept(place, names) {
  assertLinks(place, names);
  assert.equal(modeOf(keptFolder(place)), '700', 'the kept folder');
  for (const name of names) {
    assert.ok(fs.statSync(keptFolder(place, name), { throwIfNoEntry: false })?.isDirectory(), `${name} is a folder in the kept folder`);
    assert.equal(modeOf(keptFolder(place, name)), '700', name);
  }
}

/** Puts something of each kind where a link should be. Only ~/.orca-remote stays free. */
function fillHome(place) {
  const home = (...names) => path.join(place.home, ...names);
  fs.mkdirSync(home('.orca'));
  fs.mkdirSync(home('.claude/deep'), { recursive: true });
  fs.writeFileSync(home('.claude/deep/settings'), 'mine');
  fs.writeFileSync(home('.codex'), 'a file');
  fs.mkdirSync(place.at('elsewhere'));
  fs.writeFileSync(place.at('elsewhere/theirs'), 'theirs');
  fs.symlinkSync(place.at('elsewhere'), home('.gemini'));
  fs.symlinkSync(place.at('not there'), home('.copilot'));
  fs.mkdirSync(home('orca/workspaces/hello/trial'), { recursive: true });
  fs.writeFileSync(home('orca/workspaces/hello/trial/open'), 'not committed');
  /** All of it, without the one that was free and without ~/.local. */
  return () => {
    const { '.orca-remote': _, ...files } = everyFile(place.home);
    return {
      files,
      theirs: everyFile(place.at('elsewhere')),
      isFolder: fs.lstatSync(home('.orca')).isDirectory() && fs.readdirSync(home('.orca')).length === 0,
      madeForALink: fs.existsSync(place.at('not there')),
    };
  };
}

describe('image/install.sh: the links are there before anything runs', { concurrency: 4 }, () => {
  test('a new home folder: seven links into the kept folder, which is not made yet, and a machine-id that is empty', async (t) => {
    const place = await makeTemplatePlace(t);

    await place.image();

    assertLinks(place, KEPT);
    assert.ok(!fs.existsSync(keptFolder(place)));
    assert.equal(machineId(place), '');
  });

  test('what is there already stays as it is, and the rest is linked', async (t) => {
    const place = await makeTemplatePlace(t);
    const look = fillHome(place);
    const before = look();

    await place.image();

    assert.deepEqual(look(), before);
    assertLinks(place, ['.orca-remote']);
    assert.equal(machineId(place), '');
  });

  test('a second run changes nothing, also when the folders are there by now', async (t) => {
    const place = await makeCodespace(t);
    await place.makeHome();
    const all = () => [everyFile(place.home), everyFile(keptFolder(place)), fs.readdirSync(keptFolder(place, '.orca'))];
    const before = all();

    await place.image();

    assert.deepEqual(all(), before);
    assertKept(place, KEPT);
    assert.equal(machineId(place), '');
  });

  test('an image without a machine-id gets the empty file too', async (t) => {
    const place = await makeTemplatePlace(t);

    await place.ends('bash', [place.script('image/install.sh'), place.root], { env: { _REMOTE_USER_HOME: place.home } });

    assert.equal(machineId(place), '');
    assertLinks(place, KEPT);
  });

  // Here `ln` only writes down what it is asked: without the home folder the links would go to the
  // root of this computer.
  test('without the home folder of the person it ends with an error and makes no link', async (t) => {
    const place = await makeTemplatePlace(t);
    place.write(place.at('bin/ln'), `#!/bin/sh\necho "$*" >> ${place.mark('links')}\n`, { mode: 0o755 });
    const install = (env) => place.launch('bash', [place.script('image/install.sh'), place.root], { env }).ended;

    for (const env of [{}, { _REMOTE_USER_HOME: '' }]) {
      const { code } = await install(env);
      assert.notEqual(code, 0, JSON.stringify(env));
      assert.deepEqual(place.marks('links'), [], JSON.stringify(env));
    }

    assert.equal((await install({ _REMOTE_USER_HOME: place.home })).code, 0);
    assert.equal(place.marks('links').length, KEPT.length, 'with it, the links are made');
  });
});

describe('start.sh home: the folders that live through a rebuild', { concurrency: 4 }, () => {
  test('a new Codespace: the folders behind the links, for the person only, and nothing is started', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.own(`echo ran >> ${place.mark('own')}`);

    await place.makeHome();

    assertKept(place, KEPT);
    assert.equal(modeOf(place.state), '700', 'the state folder');
    assert.ok(fs.statSync(path.join(place.home, '.local/bin')).isDirectory());
    assert.deepEqual(place.notes(), {});
    assert.deepEqual(await place.processes(), []);
    assert.deepEqual([place.did(), place.marks('own')], [[], []], 'no tool and no own command yet');
  });

  test('what stands where a link should be stays as it is, and the note names it', async (t) => {
    const place = await makeTemplatePlace(t);
    const look = fillHome(place);
    await place.image();
    const before = look();

    await place.makeHome();

    assert.deepEqual(look(), before);
    assertLinks(place, ['.orca-remote']);
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const name of [/\.orca(?![\w-])/, /\.claude/, /\.codex/, /\.gemini/, /\.copilot/, ORCA_FOLDER]) assert.match(note.text, name);
    assert.doesNotMatch(note.text, /\.orca-remote/, 'what is kept is not named');
  });

  // Issue 45: a Codespace that is in use has its workspaces in a real folder ~/orca.
  test('a real folder ~/orca with work in it: nothing in it is moved or changed, and the note names only ~/orca', async (t) => {
    const place = await makeTemplatePlace(t);
    const orca = path.join(place.home, 'orca');
    place.write(path.join(orca, 'workspaces/hello/trial/open'), 'not committed', { mode: 0o640 });
    place.write(path.join(orca, 'projects/new/.git/HEAD'), 'ref: refs/heads/main\n');
    fs.mkdirSync(path.join(orca, 'projects/empty'));
    fs.chmodSync(orca, 0o755);
    const look = () => [everyFile(orca), fs.readdirSync(orca, { recursive: true }).sort(), fs.lstatSync(orca).isDirectory(), modeOf(orca)];
    const before = look();

    await place.image();
    assert.deepEqual(look(), before, 'after the image');
    await place.makeHome();

    assert.deepEqual(look(), before, 'after the start');
    assertKept(place, KEPT.filter((name) => name !== 'orca'));
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, ORCA_FOLDER);
    assert.doesNotMatch(note.text, /~\/\./, 'what is kept is not named');
  });

  test('a real folder ~/.orca: the note names it, and not ~/orca, which is right', async (t) => {
    const place = await makeTemplatePlace(t);
    fs.mkdirSync(path.join(place.home, '.orca'));
    await place.image();

    await place.makeHome();

    assertKept(place, ['orca']);
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, /~\/\.orca(?![\w-])/);
    assert.doesNotMatch(note.text, ORCA_FOLDER, 'what is kept is not named');
  });

  test('no links at all: none is made, and the note names every place', async (t) => {
    const place = await makeTemplatePlace(t);

    await place.makeHome();

    assert.deepEqual(fs.readdirSync(place.home), ['.local']);
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const name of [/\.orca(?![\w-])/, /\.orca-remote/, /\.claude/, /\.codex/, /\.gemini/, /\.copilot/, ORCA_FOLDER]) assert.match(note.text, name);
  });

  test('a second run changes nothing', async (t) => {
    const place = await makeCodespace(t);
    await place.makeHome();
    fs.writeFileSync(path.join(place.home, '.claude/sign-in'), 'mine', { mode: 0o600 });
    const all = () => [everyFile(place.home), everyFile(keptFolder(place))];
    const before = all();

    await place.makeHome();

    assert.deepEqual(all(), before);
    assertKept(place, KEPT);
  });

  test('the note stays while something is in the way, and goes when all links are right', async (t) => {
    const place = await makeTemplatePlace(t);
    fs.mkdirSync(path.join(place.home, '.codex'));
    await place.image();
    await place.makeHome();
    await place.makeHome();
    assert.deepEqual(place.states(), { home: 'failed' });

    fs.rmdirSync(path.join(place.home, '.codex'));
    fs.symlinkSync(keptFolder(place, '.codex'), path.join(place.home, '.codex'));
    await place.makeHome();

    assertKept(place, KEPT);
    assert.deepEqual(place.states(), {});
  });

  test('a link whose folder in the kept folder went away works again', async (t) => {
    const place = await makeCodespace(t);
    await place.makeHome();
    fs.rmSync(keptFolder(place, '.claude'), { recursive: true });

    await place.makeHome();

    assertKept(place, KEPT);
    fs.writeFileSync(path.join(place.home, '.claude/new'), 'new');
    assert.deepEqual(place.states(), {});
  });

  test('after a rebuild the contents are there again', async (t) => {
    const place = await makeCodespace(t);
    await place.makeHome();
    for (const name of KEPT) fs.writeFileSync(path.join(place.home, name, 'mine'), `of ${name}`);

    const before = place.home;
    await place.rebuild();
    assert.notEqual(place.home, before, 'the home folder is new');
    await place.makeHome();

    assertKept(place, KEPT);
    for (const name of KEPT) assert.equal(fs.readFileSync(path.join(place.home, name, 'mine'), 'utf8'), `of ${name}`);
  });

  test('after a rebuild a workspace and a project in ~/orca are there again, with what was not committed', async (t) => {
    const place = await makeCodespace(t);
    await place.makeHome();
    const git = async (...args) => (await promisify(execFile)('git', ['-c', 'user.name=Octo Person', '-c', 'user.email=octo@example.com', ...args], { env: place.env, cwd: place.root })).stdout;
    const workspace = () => path.join(place.home, 'orca/workspaces/hello/trial');
    const project = () => path.join(place.home, 'orca/projects/new');
    // As Orca does it: a linked worktree of the repository in the folder of the workspaces.
    await git('-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace());
    await git('init', '-q', project());
    for (const folder of [workspace(), project()]) {
      fs.writeFileSync(path.join(folder, 'done'), 'committed');
      await git('-C', folder, 'add', 'done');
      await git('-C', folder, 'commit', '-q', '-m', 'done');
      fs.writeFileSync(path.join(folder, 'open'), 'not committed');
    }

    const before = place.home;
    await place.rebuild();
    assert.notEqual(place.home, before, 'the home folder is new');
    await place.makeHome();

    for (const folder of [workspace(), project()]) {
      const file = path.join(folder, 'open');
      assert.ok(fs.existsSync(file), `~/${path.relative(place.home, file)} is there after the rebuild`);
      assert.equal(fs.readFileSync(file, 'utf8'), 'not committed');
      assert.equal(await git('-C', folder, 'status', '--porcelain'), '?? open\n', 'git knows the folder, and the commit is there');
      assert.equal(await git('-C', folder, 'log', '-1', '--format=%s'), 'done\n');
    }
    assert.doesNotMatch(await git('-C', place.repo, 'worktree', 'list', '--porcelain'), /^prunable/m);
  });

  test('folders that others can read are closed to them', async (t) => {
    const place = await makeCodespace(t);
    for (const folder of [keptFolder(place), keptFolder(place, '.claude'), place.state]) {
      fs.mkdirSync(folder);
      fs.chmodSync(folder, 0o755);
    }

    await place.makeHome();

    assertKept(place, KEPT);
    assert.equal(modeOf(place.state), '700', 'the state folder');
  });

  for (const name of ['.orca-home', STATE]) {
    test(`exit code 0 also when the folder ${name} cannot be made, and nothing is lost`, async (t) => {
      const place = await makeTemplatePlace(t);
      fs.writeFileSync(path.join(place.work, name), 'a file in the way');
      fs.mkdirSync(path.join(place.home, '.claude'));
      fs.writeFileSync(path.join(place.home, '.claude/mine'), 'mine');

      await place.makeHome(); // it checks the exit code

      assert.equal(fs.readFileSync(path.join(place.home, '.claude/mine'), 'utf8'), 'mine');
      assert.equal(fs.readFileSync(path.join(place.work, name), 'utf8'), 'a file in the way');
    });
  }
});

describe('start.sh: something in the way of its folders', { concurrency: 4 }, () => {
  for (const [name, fileOf] of [
    ['.orca-home', (place) => keptFolder(place)],
    ['.local/bin', (place) => path.join(place.home, '.local/bin')],
  ]) {
    test(`a file where the folder ${name} should be: the keeper runs all the same, and the note says what is wrong`, async (t) => {
      const place = await makeCodespace(t);
      const file = place.write(fileOf(place), 'a file in the way');

      await place.startAndSettle(); // it checks the exit code

      await place.oneKeeper();
      const { home: note } = place.notes();
      assert.equal(note?.state, 'failed');
      assert.ok(note.text.includes(name), note.text);
      assert.equal(fs.readFileSync(file, 'utf8'), 'a file in the way');
    });
  }

  test('a file where the kept folder of one tool should be: the note names that one, although the link is right', async (t) => {
    const place = await makeCodespace(t);
    const file = place.write(keptFolder(place, '.claude'), 'a file in the way');

    await place.makeHome();

    assertLinks(place, KEPT);
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, /~\/\.claude/);
    assert.doesNotMatch(note.text, /\.codex/, 'what is kept is not named');
    assert.equal(fs.readFileSync(file, 'utf8'), 'a file in the way');
  });
});

describe('the template as it is delivered', { concurrency: 4 }, () => {
  const jsonOf = (place, name) => JSON.parse(fs.readFileSync(place.script(name), 'utf8').replace(/^\s*\/\/.*$/gm, ''));

  test('the commands in devcontainer.json work when they are run in the folder of the repository', async (t) => {
    const place = await makeCodespace(t);
    const { onCreateCommand, postStartCommand } = jsonOf(place, 'devcontainer.json');

    await place.ends('sh', ['-c', onCreateCommand]);
    assertKept(place, KEPT);
    assert.deepEqual(await place.keepers(), []);

    await place.ends('sh', ['-c', postStartCommand]);
    await place.oneKeeper();
    await place.settled();
    assert.deepEqual(place.notes(), {});
  });

  test('devcontainer.json leads to the feature that makes the links, and its id is the name of its folder', async (t) => {
    const place = await makeTemplatePlace(t);
    const features = Object.keys(jsonOf(place, 'devcontainer.json').features ?? {});
    const own = features.filter((name) => name.startsWith('.')).map((name) => path.join(place.copy, name));

    assert.deepEqual(own, [path.join(place.copy, 'image')]);
    assert.equal(jsonOf(place, 'image/devcontainer-feature.json').id, 'image', 'the devcontainer specification asks for this');
  });

  // Issue 56, part 3: Orca connects over SSH, and agents use gh. Without these two the Codespace is not ready for Orca.
  test('devcontainer.json brings sshd, through which Orca connects, and GitHub\'s command gh', async (t) => {
    const place = await makeTemplatePlace(t);
    const features = Object.keys(jsonOf(place, 'devcontainer.json').features ?? {});

    for (const [name, feature] of [['sshd', /^ghcr\.io\/devcontainers\/features\/sshd:\d+$/], ['github-cli', /^ghcr\.io\/devcontainers\/features\/github-cli:\d+$/]]) {
      assert.equal(features.filter((each) => feature.test(each)).length, 1, `the feature ${name} is there once: ${features}`);
    }
  });

  test('no tool is chosen: none is installed, updated or removed. With one more line, that one is installed', async (t) => {
    const place = await makeCodespace(t);
    place.has('copilot');

    await place.startAndSettle();

    assert.deepEqual([place.did(), place.downloads, place.notes()], [[], [], {}]);
    assert.deepEqual(fs.readdirSync(path.join(place.home, '.local/bin')), ['copilot']);

    fs.appendFileSync(place.script('agent-tools'), 'claude\n');
    await place.startAndSettle();

    assert.deepEqual(place.did(), ['claude install']);
    assert.deepEqual([await place.version('claude'), await place.version('copilot')], ['claude 1.0.0', 'copilot 1.0.0']);
  });

  test('nothing of it lands in the repository', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.sites.codex.status = 500;
    place.own('echo hello', 'exit 3');
    await place.commit();

    await place.makeHome();
    await place.startAndSettle();
    await waitFor(() => place.log().length > 1, 'the keeper to write its log');

    assert.deepEqual(place.states(), { codex: 'failed', own: 'failed' }, 'there was something to write down');
    assert.equal(await place.gitStatus(), '');
  });
});

describe('start.sh: the agent tools', { concurrency: 4 }, () => {
  test('the two that are chosen are installed from their makers, and the other two are not', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');

    await place.startAndSettle();

    assertKept(place, KEPT);
    assert.deepEqual([await place.version('claude'), await place.version('codex')], ['claude 1.0.0', 'codex 1.0.0']);
    assert.deepEqual(place.did(), ['claude install', 'codex install']);
    assert.deepEqual(place.downloads.map((each) => each.address).sort(), [TOOLS.codex.address, TOOLS.claude.address].sort());
    assert.deepEqual(fs.readdirSync(path.join(place.home, '.local/bin')).sort(), ['claude', 'codex']);
    assert.deepEqual(place.notes(), {});
  });

  test('all four can be chosen, also one whose address leads to another one', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));

    await place.startAndSettle();

    for (const { program } of Object.values(TOOLS)) assert.equal(await place.version(program), `${program} 1.0.0`);
    assert.deepEqual(place.notes(), {});
  });

  test('the choice is read with comments, empty lines, spaces, Windows line ends and names that stand twice', async (t) => {
    const place = await makeCodespace(t);
    place.choose('# my tools', '', 'claude\r', '\r', '  copilot  # for the reviews', '#codex', '# antigravity\r', 'claude', 'copilot\r');

    await place.startAndSettle();

    assert.deepEqual(place.did(), ['claude install', 'copilot install'], 'each once, and nothing that is only a comment');
    assert.deepEqual(place.notes(), {});
  });

  test('a name that nobody knows is written down, is not run, and does not stop the others', async (t) => {
    const place = await makeCodespace(t);
    place.choose('cluade', `$(touch ${place.at('ran')})`, 'codex');

    await place.startAndSettle();

    assert.deepEqual(place.states(), { 'agent-tools': 'failed' });
    assert.match(place.notes()['agent-tools'].text, /cluade/);
    assert.deepEqual(place.did(), ['codex install']);
    assert.ok(!fs.existsSync(place.at('ran')));

    place.choose('claude', 'codex');
    await place.startAndSettle();
    assert.deepEqual(place.states(), {}, 'the note goes when the name is right');
    assert.equal(await place.version('claude'), 'claude 1.0.0');
  });

  test('a tool that is there gets its own update and no installer', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));
    for (const { program } of Object.values(TOOLS)) place.has(program);

    await place.startAndSettle();

    assert.deepEqual(place.did(), ['agy update', 'claude update', 'codex update', 'copilot update'], 'each once');
    for (const { program } of Object.values(TOOLS)) assert.equal(await place.version(program), `${program} 2.0.0`);
    assert.deepEqual([place.downloads, place.notes()], [[], {}]);
  });

  test('an update that fails: the version that is there stays, the note says why, and it goes after a good one', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.own(`echo ran >> ${place.mark('own')}`);
    place.has('claude', { update: 'echo "looking for a newer one"; echo "the maker does not answer" >&2; exit 5' });
    place.has('codex');

    await place.startAndSettle();

    assert.deepEqual(place.states(), { claude: 'failed' });
    assert.match(place.notes().claude.text, /looking for a newer one[^]*the maker does not answer/);
    assert.deepEqual([await place.version('claude'), await place.version('codex')], ['claude 1.0.0', 'codex 2.0.0']);
    assert.deepEqual(place.marks('own'), ['ran']);

    place.has('claude');
    await place.startAndSettle();
    assert.deepEqual([place.states(), await place.version('claude')], [{}, 'claude 2.0.0']);
  });

  test('a download that fails or is empty, and an installer that leaves no program, are failures beside a good one', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));
    place.own(`echo ran >> ${place.mark('own')}`);
    // The page that says "not found" would even install something.
    place.sites.claude.status = 404;
    place.sites.codex.body = '';
    place.sites.copilot.body = 'echo "all is well"\nexit 0\n';

    await place.startAndSettle();

    assert.deepEqual(place.states(), { claude: 'failed', codex: 'failed', copilot: 'failed' });
    assert.deepEqual(place.did(), ['antigravity install'], 'the page of an error is not run');
    assert.equal(await place.version('agy'), 'agy 1.0.0');
    assert.deepEqual(place.marks('own'), ['ran']);

    for (const tool of ['claude', 'codex', 'copilot']) place.sites[tool] = { body: place.installer(tool) };
    await place.startAndSettle();
    assert.deepEqual(place.states(), {}, 'the next start tries again');
    for (const { program } of Object.values(TOOLS)) assert.ok(await place.version(program), `${program} is there`);
  });

  test('an installer that ends with an error, a download that breaks off, and programs that do not start are failures', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));
    place.sites.claude.body = place.installer('claude', { first: 'echo "no room on the disk"; exit 3' });
    place.sites.codex.body = place.installer('codex', { works: false });
    place.sites.antigravity.cut = true;
    place.has('copilot', { update: 'printf "#!/bin/sh\\nexit 1\\n" > "$0"; exit 0' });

    await place.startAndSettle();

    assert.deepEqual(place.states(), { antigravity: 'failed', claude: 'failed', codex: 'failed', copilot: 'failed' });
    assert.match(place.notes().claude.text, /no room on the disk/);
  });

  test('a program that is there but does not start is installed anew', async (t) => {
    const place = await makeCodespace(t);
    place.choose('antigravity', 'claude');
    place.has('agy', { works: false }); // its installer does nothing when it finds a file agy
    place.has('claude', { works: false, link: true });

    await place.startAndSettle();

    assert.deepEqual([await place.version('agy'), await place.version('claude')], ['agy 1.0.0', 'claude 1.0.0']);
    assert.deepEqual([place.did(), place.states()], [['antigravity install', 'claude install'], {}]);
    assert.deepEqual(fs.readdirSync(path.join(place.home, '.local/bin')).sort(), ['agy', 'claude'], 'nothing is left of the old ones');
  });

  // A broken program is still there when no better one came.
  const OLD = { works: 'echo "the old one is broken" >&2; exit 1' };
  for (const [what, broken] of [
    ['cannot be downloaded', (sites) => {
      sites.claude.status = 500;
      sites.codex.body = '';
      sites.antigravity.cut = true;
      sites.copilot.status = 404;
    }],
    ['does not bring one that runs', (sites, installer) => {
      sites.claude.body = installer('claude', { first: 'exit 3' });
      sites.codex.body = installer('codex', { works: false });
      sites.antigravity.body = installer('antigravity', { works: false });
      sites.copilot.body = installer('copilot', { works: false, last: 'exit 3' });
    }],
  ]) {
    test(`a program that does not start stays when its installer ${what}, also when it is a link`, async (t) => {
      const place = await makeCodespace(t);
      place.choose(...Object.keys(TOOLS));
      for (const { program } of Object.values(TOOLS)) place.has(program, { ...OLD, link: ['claude', 'codex'].includes(program) });
      broken(place.sites, place.installer);
      const before = programsOf(place);

      await place.startAndSettle();

      assert.deepEqual(place.states(), { antigravity: 'failed', claude: 'failed', codex: 'failed', copilot: 'failed' });
      for (const { address } of Object.values(TOOLS)) assert.ok(place.downloads.some((each) => each.address === address), `${address} was tried`);
      assert.deepEqual(programsOf(place), before);
    });
  }

  test('a tool that does not answer in time is not installed anew: it gets its update, and no note when it answers after it', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'antigravity');
    const slowOnce = (name, how) => `[ -e ${place.mark(name)} ] || { : > ${place.mark(name)}; ${place.timeIsUp(how)}\n}`;
    place.has('claude', { works: slowOnce('claude was slow'), update: 'exit 0', link: true });
    place.has('agy', { works: slowOnce('agy was slow', { stubborn: true }), update: 'exit 0' });
    const before = programsOf(place);

    await place.startAndSettle();

    assert.equal(place.marks('limits').length, 2, 'both did not answer once');
    assert.deepEqual([place.did(), place.downloads, place.notes()], [['agy update', 'claude update'], [], {}]);
    assert.deepEqual(programsOf(place), before);
  });

  test('a tool that never answers in time stays as it is too, and the note says so', async (t) => {
    const place = await makeCodespace(t);
    place.choose('codex');
    place.has('codex', { works: place.timeIsUp(), update: 'exit 0' });
    const before = programsOf(place);

    await place.startAndSettle();

    assert.deepEqual([place.did(), place.downloads, place.states()], [['codex update'], [], { codex: 'failed' }]);
    assert.match(place.notes().codex.text, /in time/);
    assert.deepEqual(programsOf(place), before);
  });

  test('an installer, an update and a program that hang come to an end, and the rest is done', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));
    place.own(`echo ran >> ${place.mark('own')}`);
    place.sites.claude.body = place.installer('claude', { first: place.timeIsUp({ stubborn: true }) });
    place.has('codex', { update: place.timeIsUp() });
    place.has('copilot', { works: place.timeIsUp({ stubborn: true }) });

    await place.startAndSettle();

    const states = place.states();
    assert.deepEqual([states.claude, states.codex, states.antigravity, states.own], ['failed', 'failed', undefined, undefined]);
    assert.deepEqual([await place.version('codex'), await place.version('agy'), place.marks('own')], ['codex 1.0.0', 'agy 1.0.0', ['ran']]);
    const limits = place.marks('limits');
    for (const [what, limit] of [[/ update$/, / (15m|900s?) /], [/ --version$/, / (1m|60s?) /], [/ (ba)?sh /, / (15m|900s?) /]]) {
      assert.match(limits.find((each) => what.test(each.trim())) ?? '', limit, `the limit for ${what}`);
    }
  });

  test("Codex's installer is told that nobody can answer it", async (t) => {
    const place = await makeCodespace(t);
    place.choose('codex');

    await place.startAndSettle();

    assert.match(place.saidBy('codex-install.env'), /^CODEX_NON_INTERACTIVE=1$/m);
  });

  test("a maker's address that leads on to one without https is a failure, and nothing from there runs", async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.sites.claude.leadsTo = 'http://plain.example/install.sh';

    await place.startAndSettle();

    assert.deepEqual([place.marks('plain'), place.did(), place.states()], [[], ['codex install'], { claude: 'failed' }]);
  });

  test('a choice that is missing or cannot be read is written down, and the own commands still run', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo ran >> ${place.mark('own')}`);
    const choice = place.script('agent-tools');
    fs.rmSync(choice);
    await place.startAndSettle();
    assert.deepEqual([place.states(), place.marks('own')], [{ 'agent-tools': 'failed' }, ['ran']], 'missing');

    place.write(choice, '');
    await place.startAndSettle();
    assert.deepEqual(place.states(), {}, 'it is there again');

    if (process.getuid() === 0) return; // root reads everything
    fs.chmodSync(choice, 0o000);
    await place.startAndSettle();
    assert.deepEqual(place.states(), { 'agent-tools': 'failed' }, 'not readable');
  });

  for (const [what, leave] of [
    ['an installer', (place) => (place.sites.claude.body = place.installer('claude', { first: place.LEAVES }))],
    ['an update', (place) => place.has('claude', { update: place.LEAVES })],
    ['an own command', (place) => {
      place.has('claude');
      place.own(place.LEAVES);
    }],
  ]) {
    test(`a program that ${what} leaves running does not keep the next start from its setup`, async (t) => {
      const place = await makeCodespace(t);
      place.choose('claude');
      leave(place);
      await place.startAndSettle();
      const [left] = place.leftRunning();
      assert.ok(isAlive(left), 'the program was left running');
      const before = place.did().length;

      await place.startAndSettle();

      assert.ok(isAlive(left), 'and it still runs');
      assert.equal(place.did().length, before + 1, 'the tool was updated at the second start');
    });
  }

  test('installers and updates see no token and no input, and find ~/.local/bin first', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.has('codex');

    await place.startAndSettle({ stdin: 'yes\n', env: { GITHUB_TOKEN: 'made-up-one', GH_TOKEN: 'made-up-two', OTHER: 'stays' } });

    assert.deepEqual(place.states(), {});
    for (const what of ['claude-install', 'codex-update']) {
      const env = place.saidBy(`${what}.env`);
      assert.match(env, /^OTHER=stays$/m, 'the rest of the environment is there');
      assert.doesNotMatch(env, /made-up|^(GITHUB|GH)_TOKEN=/m);
      assert.ok(env.includes(`\nPATH=${place.home}/.local/bin:`) || env.startsWith(`PATH=${place.home}/.local/bin:`), env);
      assert.equal(place.saidBy(`${what}.input`), '', 'no input');
    }
  });

  test('a tool that is no longer chosen: its old note goes, and its program stays as it is', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.has('claude', { update: 'exit 1' });
    await place.startAndSettle();
    assert.deepEqual(place.states(), { claude: 'failed' });
    const before = place.did();

    place.choose('# nothing');
    await place.startAndSettle();

    assert.deepEqual([place.states(), place.did()], [{}, before]);
    assert.deepEqual([await place.version('claude'), await place.version('codex')], ['claude 1.0.0', 'codex 1.0.0']);
  });

  test('an installer that takes long holds up neither the start nor the other tool, and a second start does not double it', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.own(`echo ran >> ${place.mark('own')}`);
    place.sites.claude.body = place.installer('claude', { first: place.waitsFor('go on') });

    await place.start(); // it ends while the installer of claude still waits: the start does not wait for the setup
    await waitFor(() => place.states().claude === 'running' && place.did().includes('claude install'), 'the note that claude is being installed');
    await waitFor(async () => !place.states().codex && (await place.version('codex')), 'codex to be ready beside it');
    assert.deepEqual(place.marks('own'), [], 'the own commands come after the tools');

    await place.start();
    place.letGo('go on');
    await place.settled();

    assert.deepEqual(place.did(), ['claude install', 'codex install'], 'the second start began no second setup');
    assert.deepEqual([place.marks('own'), place.states()], [['ran'], {}]);
    assert.equal(await place.version('claude'), 'claude 1.0.0');
    await place.oneKeeper();
  });

  test('stopped in the middle of an installation: the next start does it, and no old note is left', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.sites.claude.body = place.installer('claude', { first: place.waitsFor('go on') });
    await place.start();
    await waitFor(() => place.states().claude === 'running' && place.did().length === 1, 'the installation to run');

    await place.stop();
    place.sites.claude.body = place.installer('claude');
    await place.startAndSettle();

    assert.deepEqual([await place.version('claude'), place.states()], ['claude 1.0.0', {}]);
  });
});

describe('start.sh: the notes and the logs', { concurrency: 4 }, () => {
  const fails = (place, text) => ({ update: `${place.prints(text)}; exit 5` });

  test('a note has the last 20 lines whole, no line of more than 1000 characters, and a carriage return ends a line', async (t) => {
    const place = await makeCodespace(t);
    place.choose(...Object.keys(TOOLS));
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1} ${'.'.repeat(120)} end`);
    place.has('claude', fails(place, `${lines.join('\n')}\n`));
    place.has('codex', fails(place, `before\n${'a'.repeat(1000)}\n${'b'.repeat(1001)}\nafter\n`));
    place.has('agy', fails(place, `before\n${'c'.repeat(5000)}`));
    place.has('copilot', fails(place, `${Array.from({ length: 300 }, (_, i) => `step ${i + 1} of 300`).join('\r')}\rstopped\n`));

    await place.startAndSettle();

    const linesOf = (what) => (place.notes()[what]?.text ?? '').trimEnd().split(/[\r\n]+/);
    assert.deepEqual(linesOf('claude').slice(-20), lines.slice(-20));
    assert.ok(!linesOf('claude').some((line) => line.includes('line 10 ')), 'and no more than these');

    const [before, longest, word, after] = linesOf('codex').slice(-4);
    assert.deepEqual([before, longest, after], ['before', 'a'.repeat(1000), 'after']);
    assert.match(word, /^(?!.*bb).{1,200}$/, 'a word in the place of the line that is too long');

    assert.equal(linesOf('antigravity').at(-2), 'before');
    assert.match(linesOf('antigravity').at(-1), /^(?!.*cc).{1,200}$/, 'also for a line without an end');

    const steps = linesOf('copilot').filter((line) => line.includes('step'));
    assert.equal(steps.at(-1), 'step 300 of 300');
    assert.ok(steps.length <= 20, `${steps.length} steps`);
    assert.equal(linesOf('copilot').at(-1), 'stopped');
  });

  test('the raw log goes away when the step went well, and stays for the person only when it failed', async (t) => {
    const place = await makeCodespace(t);
    const logs = () => fs.readdirSync(place.state).filter((name) => name.endsWith('.log') && name !== 'keeper.log').sort();
    place.choose('claude', 'codex');
    place.own('echo hello');
    place.has('codex', fails(place, 'all of the output\n'));
    await place.startAndSettle();
    assert.deepEqual(logs(), ['codex.log'], 'the update failed; the installer and the own commands went well');
    assert.equal(modeOf(path.join(place.state, 'codex.log')), '600');
    assert.match(fs.readFileSync(path.join(place.state, 'codex.log'), 'utf8'), /all of the output/);

    await place.rebuild();
    place.own('echo hello', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual(logs(), ['own.log'], 'now the tools went well and the own commands failed');
    assert.equal(modeOf(path.join(place.state, 'own.log')), '600');
  });
});

describe("start.sh: the person's own commands", { concurrency: 4 }, () => {
  test('they run once for each container, in the folder of the repository and after the tools', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.own(`echo "$PWD $([ -x "$HOME/.local/bin/claude" ] && echo after the tools)" >> ${place.mark('own')}`);
    const once = `${place.repo} after the tools`;

    await place.startAndSettle();
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.did()], [[once], ['claude install', 'claude update']]);

    await place.rebuild();
    await place.makeHome();
    await place.startAndSettle();
    assert.deepEqual(place.marks('own'), [once, once], 'again after a rebuild');
    assert.deepEqual(place.did(), ['claude install', 'claude install', 'claude update'], 'and so are the tools');
    assert.deepEqual(place.notes(), {});
  });

  test('one that fails ends them, is written down until the next rebuild, and stops nothing else', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.own(`echo first >> ${place.mark('own')}`, 'echo "the package is not there" >&2', '(exit 7)', `echo second >> ${place.mark('own')}`);

    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }]);
    assert.match(place.notes().own.text, /\b7\b/, 'the exit code');
    assert.match(place.notes().own.text, /the package is not there/);
    assert.equal(await place.version('claude'), 'claude 1.0.0');
    await place.oneKeeper();

    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }], 'not again at a plain start');

    place.own(`echo repaired >> ${place.mark('own')}`);
    await place.rebuild();
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first', 'repaired'], {}]);
  });

  test('start.sh own runs them again by hand, and then the note goes. It touches neither the tools nor the keeper', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.own(`echo first >> ${place.mark('own')}`, 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }]);
    await place.stop();
    const before = place.did();

    place.own(`echo "$PWD" >> ${place.mark('own')}`);
    const { output } = await place.ends('bash', [place.script('start.sh'), 'own']);

    assert.deepEqual([place.marks('own'), place.states()], [['first', place.repo], {}]);
    assert.match(output, /\S/, 'it says that it went well');
    assert.deepEqual([place.did(), await place.keepers()], [before, []]);
    await place.startAndSettle();
    assert.equal(place.marks('own').length, 2, 'not again at a plain start');
  });

  test('start.sh own that fails gives the new note and prints it. A plain start does not run them again', async (t) => {
    const place = await makeCodespace(t);
    place.own('echo "the old error"', 'exit 7');
    await place.startAndSettle();
    await place.stop();

    place.own(`echo ran >> ${place.mark('own')}`, 'echo "the new error" >&2', 'exit 9');
    const { output } = await place.ends('bash', [place.script('start.sh'), 'own']);

    const { own: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const text of [note.text, output]) {
      assert.match(text, /\b9\b[^]*the new error/);
      assert.doesNotMatch(text, /the old error/);
    }
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['ran'], { own: 'failed' }]);
  });

  test('stopped in the middle of them: they run again at the next start', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo began >> ${place.mark('own')}`, place.waitsFor('go on'), `echo ended >> ${place.mark('own')}`);
    await place.start(); // they do not hold it up
    await waitFor(() => place.marks('own').length === 1 && place.states().own === 'running', 'the own commands to run, with a note');

    await place.stop();
    place.letGo('go on');
    await place.startAndSettle();

    assert.deepEqual([place.marks('own'), place.states()], [['began', 'began', 'ended'], {}]);
    await place.startAndSettle();
    assert.equal(place.marks('own').length, 3, 'and then no more');
  });

  // Issue 47, part 1: running start.sh own inside a workspace that Orca made (a linked git worktree).
  const git = async (place, ...args) =>
    (await promisify(execFile)('git', ['-c', 'user.name=Octo Person', '-c', 'user.email=octo@example.com', ...args], { env: place.env, cwd: place.root })).stdout;
  const gitStatusOf = (place, folder) => git(place, '-C', folder, 'status', '--porcelain', '--ignored', '--untracked-files=all');
  /**
   * Runs bash with these words in `cwd` to its end, in a process group of its own that ends with the test and with a
   * stop of the run. Its shells are traced (place.traced()), and a `sleep` in the trace fails the test: one that lasts
   * as soon as the trace has it, before it has even begun, and one that ended by itself when the run is over. So the
   * verdict is the same, however long the sleep. start.sh own, start.sh home and the own commands of these tests wait
   * for nothing. `sleepsNot: false` for a plain start, which rightly sleeps while it waits for the keeper.
   */
  async function runIn(place, cwd, args, { env: more = {}, code: expectedCode = 0, sleepsNot = true } = {}) {
    const trace = sleepsNot ? place.traced() : { env: {}, commands: () => [] };
    const child = spawn('bash', args, { cwd, env: { ...place.env, ...trace.env, ...more }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const done = place.owns(child.pid);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text) => (stderr += text));
    let end = null;
    const closed = once(child, 'close').then(([code]) => (end = { code, stdout, stderr }));
    const sleeps = () => trace.commands().filter((line) => /^(exec\s+)?(\S*\/)?sleep(\s|$)/.test(line));
    const what = `the end of "${args.join(' ')}" in ${cwd}`;
    const first = await waitFor(() => end ?? (sleeps().length > 0 && 'a sleep'), sleepsNot ? `${what}, or a sleep in it` : what);
    if (first === 'a sleep') {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {} // it ended just now
    }
    const ended = await closed;
    done();
    // The whole trace, also when the run ended between two looks at it.
    const slept = sleeps();
    assert.deepEqual(slept, [], `"${args.join(' ')}" in ${cwd} sleeps: ${slept.join(' | ')}`);
    assert.equal(ended.code, expectedCode, `"${args.join(' ')}" in ${cwd} ended with exit code ${ended.code}: ${ended.stdout}${ended.stderr}`);
    return ended;
  }
  function pathWithoutGit(place) {
    return place.env.PATH.split(':').map((folder, index) => {
      if (!fs.existsSync(path.join(folder, 'git'))) return folder;
      const copy = place.at('no-git', String(index));
      fs.mkdirSync(copy, { recursive: true });
      for (const name of fs.readdirSync(folder)) {
        if (name === 'git') continue;
        fs.symlinkSync(path.join(folder, name), path.join(copy, name));
      }
      return copy;
    }).join(':');
  }
  function assertNoWrongState(place, workspace, repo = place.repo) {
    for (const folder of [path.dirname(workspace), workspace, repo, path.join(place.home, 'orca'), path.join(place.home, 'orca/workspaces')]) {
      assert.ok(!fs.existsSync(path.join(folder, STATE)), `no ${STATE} in ${folder}`);
    }
  }

  test("start.sh own inside a workspace of Orca clears the note in the real state folder, runs that workspace's own.sh, and touches neither tools nor keeper", async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude');
    place.own(`echo first >> ${place.mark('own')}`, 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }]);
    await place.stop();
    const before = place.did();

    const workspace = path.join(place.home, 'orca/workspaces/hello/trial');
    await git(place, '-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), `echo "from-worktree $PWD" >> ${place.mark('own')}\n`);

    const { stdout, stderr } = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);

    const [first, second, ...more] = place.marks('own');
    assert.equal(first, 'first');
    assert.deepEqual(more, []);
    assert.ok(second?.startsWith('from-worktree '), `worktree own.sh ran: ${second}`);
    const ranIn = second.slice('from-worktree '.length);
    assert.equal(fs.realpathSync(ranIn), fs.realpathSync(workspace), 'own.sh ran in the workspace');
    assert.notEqual(fs.realpathSync(ranIn), fs.realpathSync(place.repo), 'not in the main repository');
    assert.deepEqual(place.notes(), {}, 'the note in the real state folder is gone');
    assert.ok(!fs.existsSync(path.join(place.state, 'own.log')), 'own.log is gone');
    assert.match(stdout, /\S/, 'it says that it went well');
    assert.equal(stderr, '', 'no error output');
    assertNoWrongState(place, workspace);
    assert.deepEqual([place.did(), await place.keepers()], [before, []]);

    await place.startAndSettle();
    assert.equal(place.marks('own').length, 2, 'not again at a plain start');
    assert.deepEqual(place.states(), {});
  });

  test('start.sh own inside a workspace of Orca that fails writes the note and log into the real state folder and makes none elsewhere', async (t) => {
    const place = await makeCodespace(t);
    place.own('echo "the old error"', 'exit 7');
    await place.startAndSettle();
    await place.stop();

    const workspace = path.join(place.home, 'orca/workspaces/hello/trial');
    await git(place, '-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), `echo "ran $PWD" >> ${place.mark('own')}\necho "the worktree error" >&2\nexit 9\n`);

    const { stdout, stderr } = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);

    const [ran, ...more] = place.marks('own');
    assert.deepEqual(more, []);
    assert.ok(ran?.startsWith('ran '), `worktree own.sh ran: ${ran}`);
    assert.equal(fs.realpathSync(ran.slice('ran '.length)), fs.realpathSync(workspace));
    const { own: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const text of [note.text, stdout + stderr]) {
      assert.match(text, /\b9\b[^]*the worktree error/);
      assert.doesNotMatch(text, /the old error/);
    }
    const ownLog = path.join(place.state, 'own.log');
    assert.ok(fs.existsSync(ownLog), 'own.log is in the real state folder');
    assert.equal(modeOf(ownLog), '600');
    assert.match(fs.readFileSync(ownLog, 'utf8'), /the worktree error/);
    assertNoWrongState(place, workspace);

    await place.startAndSettle();
    assert.deepEqual([place.marks('own').length, place.states()], [1, { own: 'failed' }]);
  });

  test('start.sh own inside a workspace of Orca also uses the real state folder when ~/orca is a plain folder', async (t) => {
    const place = await makeTemplatePlace(t);
    const orca = path.join(place.home, 'orca');
    fs.mkdirSync(orca);
    await place.image();
    assert.ok(fs.lstatSync(orca).isDirectory() && !fs.lstatSync(orca).isSymbolicLink(), '~/orca is a plain folder');

    place.own('echo "earlier error" >&2', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual(place.states(), { home: 'failed', own: 'failed' });
    await place.stop();

    const workspace = path.join(orca, 'workspaces/hello/trial');
    await git(place, '-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    assert.ok(!fs.realpathSync(workspace).startsWith(`${place.work}${path.sep}`), 'the workspace lives outside /workspaces');

    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), `echo "ok $PWD" >> ${place.mark('own')}\n`);
    const ok = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);
    assert.match(ok.stdout, /\S/, 'it says that it went well');
    assert.equal(ok.stderr, '', 'no error output');
    assert.equal(place.marks('own').length, 1);
    assert.equal(fs.realpathSync(place.marks('own')[0].slice('ok '.length)), fs.realpathSync(workspace));
    assert.deepEqual(place.states(), { home: 'failed' }, 'the own note is cleared while the home note stays');
    assert.ok(!fs.existsSync(path.join(place.state, 'own.log')));
    assertNoWrongState(place, workspace);

    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), 'echo "plain folder error" >&2\nexit 6\n');
    const failed = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);
    const { own: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const text of [note.text, failed.stdout + failed.stderr]) {
      assert.match(text, /\b6\b[^]*plain folder error/);
      assert.doesNotMatch(text, /earlier error/);
    }
    const ownLog = path.join(place.state, 'own.log');
    assert.ok(fs.existsSync(ownLog), 'own.log is in the real state folder');
    assert.equal(modeOf(ownLog), '600');
    assert.match(fs.readFileSync(ownLog, 'utf8'), /plain folder error/);
    assertNoWrongState(place, workspace);
  });

  test('start.sh, start.sh home and start.sh own work for a repository with another name, in it and in a workspace of Orca, leaving git status clean', async (t) => {
    const place = await makeCodespace(t);
    const otherRepo = path.join(place.work, 'other-repo');
    fs.renameSync(place.repo, otherRepo);
    place.write(path.join(otherRepo, '.devcontainer/orca/own.sh'), `echo "ran $PWD" >> ${place.mark('own')}\n`);
    await git(place, '-C', otherRepo, 'add', '-A');
    await git(place, '-C', otherRepo, 'commit', '-q', '-m', 'own command');
    assert.equal(await gitStatusOf(place, otherRepo), '');

    await runIn(place, otherRepo, ['.devcontainer/orca/start.sh', 'home']);
    assertKept(place, KEPT);
    assert.deepEqual(place.notes(), {});
    assert.equal(await gitStatusOf(place, otherRepo), '', 'clean after start.sh home');

    // It waits for the keeper's lock with `sleep 0.2`, and what it starts inherits the trace: the keeper sleeps its minute.
    await runIn(place, otherRepo, ['.devcontainer/orca/start.sh'], { sleepsNot: false });
    await place.settled();
    await place.oneKeeper();
    assert.deepEqual(place.states(), {});
    assert.equal(place.marks('own').length, 1);
    assert.equal(fs.realpathSync(place.marks('own')[0].slice('ran '.length)), fs.realpathSync(otherRepo));
    assert.equal(await gitStatusOf(place, otherRepo), '', 'clean after start.sh');
    await place.stop();

    const inMain = await runIn(place, otherRepo, ['.devcontainer/orca/start.sh', 'own']);
    assert.match(inMain.stdout, /\S/);
    assert.equal(inMain.stderr, '');
    assert.equal(place.marks('own').length, 2);
    assert.equal(fs.realpathSync(place.marks('own')[1].slice('ran '.length)), fs.realpathSync(otherRepo));
    assert.deepEqual([place.states(), await place.keepers()], [{}, []]);
    assert.equal(await gitStatusOf(place, otherRepo), '', 'clean after start.sh own in main repo');

    const workspace = path.join(place.home, 'orca/workspaces/other-repo/trial');
    await git(place, '-C', otherRepo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    assert.equal(await gitStatusOf(place, workspace), '');

    const inWorktree = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);
    assert.match(inWorktree.stdout, /\S/);
    assert.equal(inWorktree.stderr, '');
    assert.equal(place.marks('own').length, 3);
    assert.equal(fs.realpathSync(place.marks('own')[2].slice('ran '.length)), fs.realpathSync(workspace));
    assert.deepEqual([place.states(), await place.keepers()], [{}, []]);
    assertNoWrongState(place, workspace, otherRepo);
    assert.equal(await gitStatusOf(place, workspace), '', 'clean after start.sh own in worktree');
    assert.equal(await gitStatusOf(place, otherRepo), '', 'main repo still clean');

    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), 'echo "other-repo error" >&2\nexit 5\n');
    await git(place, '-C', workspace, 'add', '-A');
    await git(place, '-C', workspace, 'commit', '-q', '-m', 'failing own command');
    const failed = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own']);
    const { own: note } = place.notes();
    assert.equal(note?.state, 'failed');
    for (const text of [note.text, failed.stdout + failed.stderr]) assert.match(text, /\b5\b[^]*other-repo error/);
    const ownLog = path.join(place.state, 'own.log');
    assert.ok(fs.existsSync(ownLog));
    assert.equal(modeOf(ownLog), '600');
    assertNoWrongState(place, workspace, otherRepo);
    assert.equal(await gitStatusOf(place, workspace), '', 'worktree stays clean on failure');
    assert.equal(await gitStatusOf(place, otherRepo), '', 'main repo stays clean on failure');
  });

  test('start.sh own in a standalone repository with no state folder runs nothing, creates no state folder, and exits 1', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo main >> ${place.mark('own')}`, 'echo "main error" >&2', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['main'], { own: 'failed' }]);
    const noteBefore = place.notes().own;
    const logBefore = fs.readFileSync(path.join(place.state, 'own.log'), 'utf8');
    await place.stop();

    const standalone = path.join(place.home, 'orca/projects/standalone');
    fs.cpSync(place.copy, path.join(standalone, '.devcontainer/orca'), { recursive: true });
    place.write(path.join(standalone, '.devcontainer/orca/own.sh'), `echo "standalone $PWD" >> ${place.mark('own')}\n`);
    await git(place, '-C', standalone, 'init', '-q');
    await git(place, '-C', standalone, 'add', '-A');
    await git(place, '-C', standalone, 'commit', '-q', '-m', 'standalone repository');

    const { stdout, stderr } = await runIn(place, standalone, ['.devcontainer/orca/start.sh', 'own'], { code: 1 });

    const missingState = path.join(path.dirname(standalone), STATE);
    const missingStateReal = path.join(fs.realpathSync(path.dirname(standalone)), STATE);
    assert.deepEqual(place.marks('own'), ['main'], 'own.sh did not run');
    assert.doesNotMatch(stdout + stderr, /went well/i, 'does not say that the commands went well');
    assert.match(stderr, /nothing was run/i, 'stderr says nothing was run');
    assert.ok(
      stderr.includes(missingState) || stderr.includes(missingStateReal),
      `stderr names the missing state folder (${missingState} or ${missingStateReal}): ${stderr}`,
    );
    assert.match(stderr, /\/workspaces/, 'stderr tells the person to run it in /workspaces');
    assertNoWrongState(place, standalone);
    assert.deepEqual(place.notes().own, noteBefore, 'the real own note is untouched');
    assert.equal(fs.readFileSync(path.join(place.state, 'own.log'), 'utf8'), logBefore, 'the real own.log is untouched');
  });

  // Issue 52, point 2: a Codespace that was started on a branch without the template has no notes folder yet,
  // though start.sh own runs in the right folder. Running start.sh without a word first makes it.
  test('start.sh own before any start in the folder of the repository: it runs nothing, and says to run start.sh without a word first', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo ran >> ${place.mark('own')}`);
    assert.ok(!fs.existsSync(path.join(place.state, 'notes')), 'no notes folder yet');

    const { code, output } = await place.launch('bash', [place.script('start.sh'), 'own']).ended;

    assert.equal(code, 1, output);
    assert.deepEqual(place.marks('own'), [], 'own.sh did not run');
    assert.match(output, /nothing was run/i);
    assert.match(output, /start\.sh(?![ \t]+(?:own|home|setup)\b)/, `it names start.sh without a word: ${output}`);
    assert.match(output, /\b(?:first|before)\b/i, `it says to run that first: ${output}`);
    assert.ok(!fs.existsSync(path.join(place.state, 'notes')), 'and makes no notes folder');
  });

  test('start.sh own in a workspace of Orca when git refuses the owner or is missing runs nothing, creates no state folder, and exits 1', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo main >> ${place.mark('own')}`, 'echo "main error" >&2', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['main'], { own: 'failed' }]);
    const noteBefore = place.notes().own;
    const logBefore = fs.readFileSync(path.join(place.state, 'own.log'), 'utf8');
    await place.stop();

    const workspace = path.join(place.home, 'orca/workspaces/hello/trial');
    await git(place, '-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), `echo "worktree $PWD" >> ${place.mark('own')}\n`);

    const badGitDir = place.at('bad-git');
    place.program(
      path.join(badGitDir, 'git'),
      `echo "fatal: detected dubious ownership in repository at '${workspace}'" >&2\nexit 128`,
    );

    const missingState = path.join(path.dirname(workspace), STATE);
    const missingStateReal = path.join(fs.realpathSync(path.dirname(workspace)), STATE);

    for (const [label, pathEnv] of [
      ['git refuses the owner', `${badGitDir}:${place.env.PATH}`],
      ['git is missing', pathWithoutGit(place)],
    ]) {
      const { stdout, stderr } = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own'], {
        env: { PATH: pathEnv },
        code: 1,
      });

      assert.deepEqual(place.marks('own'), ['main'], `${label}: own.sh did not run`);
      assert.doesNotMatch(stdout + stderr, /went well/i, `${label}: does not say that the commands went well`);
      assert.match(stderr, /nothing was run/i, `${label}: stderr says nothing was run`);
      assert.ok(
        stderr.includes(missingState) || stderr.includes(missingStateReal),
        `${label}: stderr names the missing state folder (${missingState} or ${missingStateReal}): ${stderr}`,
      );
      assert.match(stderr, /\/workspaces/, `${label}: stderr tells the person to run it in /workspaces`);
      assertNoWrongState(place, workspace);
      assert.deepEqual(place.notes().own, noteBefore, `${label}: the real own note is untouched`);
      assert.equal(fs.readFileSync(path.join(place.state, 'own.log'), 'utf8'), logBefore, `${label}: the real own.log is untouched`);
    }
  });

  test('start.sh own called by its whole path in the main repository works even when CDPATH is exported', async (t) => {
    const place = await makeCodespace(t);
    const decoy = place.at('cdpath-decoy');
    fs.mkdirSync(path.join(decoy, '.git'), { recursive: true });

    place.own(`echo first >> ${place.mark('own')}`, 'echo "old error" >&2', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }]);
    assert.ok(fs.existsSync(path.join(place.state, 'own.log')));
    await place.stop();

    const workBefore = fs.readdirSync(place.work).sort();

    for (const [label, cdpath] of [
      ['CDPATH=.', '.'],
      ['CDPATH with a .git folder', decoy],
    ]) {
      if (place.states().own !== 'failed') {
        place.own('echo "again error" >&2', 'exit 7');
        await runIn(place, place.repo, [place.script('start.sh'), 'own']);
        assert.equal(place.states().own, 'failed');
        assert.ok(fs.existsSync(path.join(place.state, 'own.log')));
      }

      const beforeCount = place.marks('own').length;
      place.own(`echo "ok $PWD" >> ${place.mark('own')}`);
      const { stdout, stderr } = await runIn(place, place.repo, [place.script('start.sh'), 'own'], {
        env: { CDPATH: cdpath },
      });

      assert.equal(stderr, '', `${label}: no error output`);
      assert.match(stdout, /\S/, `${label}: stdout says it went well`);
      const marks = place.marks('own');
      assert.equal(marks.length, beforeCount + 1, `${label}: own.sh ran once`);
      const ran = marks.at(-1);
      assert.ok(ran?.startsWith('ok '), `${label}: own.sh ran: ${ran}`);
      assert.equal(fs.realpathSync(ran.slice('ok '.length)), fs.realpathSync(place.repo), `${label}: ran in the main repository`);
      assert.deepEqual(place.notes(), {}, `${label}: the earlier failed note is cleared`);
      assert.ok(!fs.existsSync(path.join(place.state, 'own.log')), `${label}: own.log is gone`);
      assert.deepEqual(fs.readdirSync(place.work).sort(), workBefore, `${label}: no stray folder in workspaces`);
      for (const folder of [place.repo, decoy, place.root, path.join(place.home, 'orca'), path.join(place.home, 'orca/workspaces')]) {
        assert.ok(!fs.existsSync(path.join(folder, STATE)), `${label}: no ${STATE} in ${folder}`);
      }
    }
  });

  test('start.sh own in a workspace of Orca ignores GIT_DIR of another repository and uses the real state folder', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo first >> ${place.mark('own')}`, 'echo "old error" >&2', 'exit 7');
    await place.startAndSettle();
    assert.deepEqual([place.marks('own'), place.states()], [['first'], { own: 'failed' }]);
    assert.ok(fs.existsSync(path.join(place.state, 'own.log')));
    await place.stop();

    const otherRepo = place.at('other/repo');
    fs.mkdirSync(otherRepo, { recursive: true });
    await git(place, '-C', otherRepo, 'init', '-q');
    await git(place, '-C', otherRepo, 'commit', '-q', '--allow-empty', '-m', 'other repo');

    const workspace = path.join(place.home, 'orca/workspaces/hello/trial');
    await git(place, '-C', place.repo, 'worktree', 'add', '-q', '-b', 'trial', workspace);
    place.write(path.join(workspace, '.devcontainer/orca/own.sh'), `echo "from-worktree $PWD" >> ${place.mark('own')}\n`);

    const otherGit = path.join(otherRepo, '.git');
    const { stdout, stderr } = await runIn(place, workspace, ['.devcontainer/orca/start.sh', 'own'], {
      env: {
        GIT_DIR: otherGit,
        GIT_WORK_TREE: otherRepo,
        GIT_COMMON_DIR: otherGit,
      },
    });

    const [first, second, ...more] = place.marks('own');
    assert.equal(first, 'first');
    assert.deepEqual(more, []);
    assert.ok(second?.startsWith('from-worktree '), `worktree own.sh ran: ${second}`);
    assert.equal(fs.realpathSync(second.slice('from-worktree '.length)), fs.realpathSync(workspace), 'own.sh ran in the workspace');
    assert.notEqual(fs.realpathSync(second.slice('from-worktree '.length)), fs.realpathSync(place.repo), 'not in the main repository');
    assert.equal(stderr, '', 'no error output');
    assert.match(stdout, /\S/, 'it says that it went well');
    assert.deepEqual(place.notes(), {}, 'the note in the real state folder is gone');
    assert.ok(!fs.existsSync(path.join(place.state, 'own.log')), 'own.log is gone');
    assertNoWrongState(place, workspace);
    assert.ok(!fs.existsSync(path.join(path.dirname(otherRepo), STATE)), `no ${STATE} beside the other repository`);
    assert.ok(!fs.existsSync(path.join(otherRepo, STATE)), `no ${STATE} inside the other repository`);
  });
});

// Issue 52, point 1: bash reads a script piece by piece, while it runs. An editor or a copy that writes a longer
// start.sh into the same file while the setup still runs must not make bash go on in the middle of the new text.
describe('start.sh: changed in place while it runs', () => {
  test('a longer text written over it while the own commands run: nothing of the new text runs, and the note of the step stays right', async (t) => {
    const place = await makeCodespace(t);
    place.own(`echo began >> ${place.mark('own')}`, place.waitsFor('go on'), 'echo "the own commands failed" >&2', 'exit 7');
    // The new text is a command on each line, and longer than the old one. Wherever bash would go on reading
    // in it, a whole line comes soon after: that one leaves a mark and ends the bash that read it, so that the
    // rest does not run too. A piece of a line before it does nothing.
    const marker = place.program(place.at('bin', 'from-the-new-text'), `echo ran >> ${place.mark('new text')}; kill -KILL "$PPID"`);
    const script = place.script('start.sh');
    const old = fs.readFileSync(script);
    const line = `${path.basename(marker)}\n`;
    const newText = line.repeat(Math.ceil((old.length + 1000) / line.length));

    await place.start();
    await waitFor(() => place.marks('own').length === 1 && place.states().own === 'running', 'the own commands to run, with a note');
    const { ino } = fs.statSync(script);
    fs.writeFileSync(script, newText); // into the same file, as an editor or `cp` does it
    assert.equal(fs.statSync(script).ino, ino, 'the same file');
    place.letGo('go on');
    await place.settled();

    assert.deepEqual(place.marks('new text'), [], 'nothing of the new text ran');
    const { own: note } = place.notes();
    assert.equal(note?.state, 'failed', `the note of the own commands: ${JSON.stringify(place.notes())}`);
    assert.match(note.text, /\b7\b[^]*the own commands failed/);
  });
});

describe('start.sh: the keeper', { concurrency: 4 }, () => {
  test('it runs when the start returns, and two more starts at once leave that one', async (t) => {
    const place = await makeCodespace(t);
    await place.start();
    const [keeper, ...more] = await place.keepers();
    assert.ok(keeper, 'it runs');
    assert.deepEqual(more, []);

    await Promise.all([place.start(), place.start()]);
    await place.settled();

    assert.equal((await place.oneKeeper()).pid, keeper.pid);
    assert.equal(place.log().filter((line) => line.endsWith(' keeper starts')).length, 1);
    assert.deepEqual(place.notes(), {});
  });

  test('it is started apart from the start, in a group of its own, and the start with both its outputs ends while it lives', async (t) => {
    const place = await makeCodespace(t);
    // Its first minute waits at its entry: by then it has its lock and has made its first round.
    const minute = place.holdSleeps('60');
    const start = place.launch('bash', [place.script('start.sh')]);

    const [held] = await waitFor(() => minute.held().length > 0 && minute.held(), 'the keeper to take its lock and to begin its first minute');
    const all = await place.processes();
    const keeper = all.find((each) => each.pid === all.find((other) => other.pid === held)?.parent);
    assert.match(keeper?.command ?? '', /keeper\.sh/, `the minute is the keeper's: ${JSON.stringify(all)}`);
    // As `setsid -f` leaves it. One that runs in the foreground of the start has its group, and the start for its parent.
    assert.equal(keeper.group, keeper.pid, `the keeper leads a group of its own, not that of the start (${start.pid}): ${JSON.stringify(keeper)}`);
    assert.notEqual(keeper.parent, start.pid, 'the start is not its parent');
    assert.equal(place.log().filter((line) => line.endsWith(' keeper starts')).length, 1);

    const ended = await noted(start.ended, 'the end of start.sh and of both its outputs, while the keeper waits in its minute');
    assert.equal(ended.code, 0, `start.sh ends with exit code 0: ${ended.output}`);
    assert.ok(isAlive(keeper.pid), 'the keeper lives');
    assert.deepEqual(minute.held(), [held], 'and is still in its first minute');

    minute.letGo();
    await place.settled();
    assert.equal((await place.oneKeeper()).pid, keeper.pid);
    assert.deepEqual(place.notes(), {});
  });

  test('it and the setup live on when all that belongs to the shell of the start is ended', async (t) => {
    const place = await makeCodespace(t);
    place.own(place.waitsFor('go on'), `echo ran >> ${place.mark('own')}`);
    const { pid } = await place.start();
    await waitFor(() => place.states().own === 'running', 'the own commands to run');

    try {
      process.kill(-pid, 'SIGKILL');
    } catch {} // nobody was left in its group
    place.letGo('go on');
    await place.settled();

    assert.deepEqual(place.marks('own'), ['ran']);
    await place.oneKeeper();
  });

  test('one that died is started again', async (t) => {
    const place = await makeCodespace(t);
    await place.startAndSettle();
    const first = await place.oneKeeper();
    process.kill(first.pid, 'SIGKILL');
    await waitFor(async () => !(await place.keepers()).some((each) => each.pid === first.pid), 'the keeper to be gone');

    await place.startAndSettle();

    await place.oneKeeper();
    assert.deepEqual(place.notes(), {});
  });

  test('one that does not come up is written down, the setup goes on, and the note goes when it runs', async (t) => {
    const place = await makeCodespace(t);
    const keeper = place.script('keeper.sh');
    const good = fs.readFileSync(keeper, 'utf8');
    place.write(keeper, 'exit 1\n');
    place.choose('claude');

    await place.startAndSettle();
    assert.deepEqual([place.states(), await place.version('claude')], [{ keeper: 'failed' }, 'claude 1.0.0']);

    place.write(keeper, good);
    await place.startAndSettle();
    await place.oneKeeper();
    assert.deepEqual(place.states(), {});
  });
});

// ---- Desktop and Chrome (task 5.3)

const inImage = (place, ...names) => path.join(place.imageFolder, ...names);
const profileLink = (home) => path.join(home, '.config/google-chrome');
/** Why an option failed when the image was built. */
function whyFailed(place, name) {
  assert.ok(fs.existsSync(inImage(place, 'failed', name)), `failed/${name} is there`);
  return fs.readFileSync(inImage(place, 'failed', name), 'utf8');
}
const NOVNC = ['vnc.html', 'app/ui.js', 'core/rfb.js'];
/** Everybody can read it: it and all folders above it, up to the folder of the image. */
function assertForEverybody(place, ...names) {
  for (let at = inImage(place, ...names); at.startsWith(place.imageFolder); at = path.dirname(at)) {
    const needs = fs.statSync(at).isDirectory() ? 0o005 : 0o004;
    assert.equal(fs.statSync(at).mode & needs, needs, `${at} can be read by everybody`);
  }
}
const assertDesktop = (place) => {
  for (const name of NOVNC) assert.ok(fs.existsSync(inImage(place, 'novnc', name)), `novnc/${name}`);
  assert.ok(!fs.existsSync(inImage(place, 'failed/desktop')), 'no failure of the desktop');
};
const assertChrome = (place) => {
  assert.ok(fs.existsSync(inImage(place, 'chrome')), 'the file chrome');
  assert.ok(!fs.existsSync(inImage(place, 'failed/chrome')), 'no failure of Chrome');
};
/** The words of apt-get that are names of packages or files. */
const namesIn = (line) => line.split(' ').slice(1).filter((word) => !word.startsWith('-') && !word.includes('::') && !word.includes('='));

describe('image/install.sh: the options desktop and Chrome', { concurrency: 4 }, () => {
  test('without them nothing is fetched or installed; with both, both are', async (t) => {
    for (const none of [{}, { desktop: false, chrome: false }]) {
      const place = await makeTemplatePlace(t);
      await place.image(none);
      assert.deepEqual([place.apt(), place.marks('dpkg'), place.downloads], [[], [], []], JSON.stringify(none));
      assert.deepEqual(fs.existsSync(place.imageFolder) && fs.readdirSync(place.imageFolder), ['git-sign-in.sh'], 'only the helper for git in the folder of the image');
      assert.deepEqual(fs.readdirSync(place.home).sort(), [...KEPT].sort(), 'no link for Chrome');
    }

    const place = await makeTemplatePlace(t);
    await place.image({ desktop: true, chrome: true });
    assertDesktop(place);
    assertChrome(place);
    assertLinks(place, KEPT);
  });

  test('desktop: the packages without the recommended ones, and only the files of noVNC', async (t) => {
    const place = await makeTemplatePlace(t);

    await place.image({ desktop: true, chrome: false });

    const installs = place.apt().map((each) => each.line).filter((line) => /(^| )install /.test(line));
    const names = installs.flatMap(namesIn);
    for (const name of ['tigervnc-standalone-server', 'tigervnc-tools', 'xauth', 'jwm', 'xterm', 'python3-websockify', 'xprintidle']) {
      assert.ok(names.includes(name), `${name} in ${names}`);
    }
    for (const line of installs) assert.match(line, /--no-install-recommends/);
    for (const name of ['novnc', 'dbus-x11']) assert.ok(!names.includes(name), `${name} is not installed`);
    assertDesktop(place);
    assert.match(fs.readFileSync(inImage(place, 'jwmrc'), 'utf8'), /<JWM>/);
    for (const name of [...NOVNC.map((each) => `novnc/${each}`), 'jwmrc']) assertForEverybody(place, name);

    assert.deepEqual(place.downloads, [], 'Chrome was not chosen');
    assert.ok(!fs.existsSync(inImage(place, 'chrome')));
    assert.ok(!fs.lstatSync(profileLink(place.home), { throwIfNoEntry: false }), 'no link for Chrome');
  });

  test('the menu of the desktop has Chrome when Chrome was chosen too, and only then', async (t) => {
    for (const chrome of [false, true]) {
      const place = await makeTemplatePlace(t);
      await place.image({ desktop: true, chrome });
      const text = fs.readFileSync(inImage(place, 'jwmrc'), 'utf8');
      // The menu without its comments. A comment that does not end, or ends twice, makes the test red,
      // and so does a comment mark that is left once the comments are out.
      const [first, ...comments] = text.split('<!--');
      const menu = first + comments.map((comment) => {
        const [, after, ...more] = comment.split('-->');
        assert.ok(after !== undefined && more.length === 0, `each comment ends, and once:\n${text}`);
        return after;
      }).join('');
      for (const mark of ['<!--', '-->', '--!>']) assert.ok(!menu.includes(mark), `no ${mark} is left:\n${menu}`);
      assert.match(menu, /xterm/);
      assert.equal(/chrome/i.test(menu), chrome, menu);
    }
  });

  test("Chrome: Google's package, installed by apt-get, and a link for its profile", async (t) => {
    const place = await makeTemplatePlace(t);

    await place.image({ desktop: false, chrome: true });

    assert.deepEqual(place.downloads.map((each) => each.address), [CHROME_PACKAGE]);
    assert.equal(place.apt().filter((each) => each.what === 'chrome').length, 1);
    assertChrome(place);
    assertForEverybody(place, 'chrome');
    assert.ok(fs.lstatSync(profileLink(place.home), { throwIfNoEntry: false })?.isSymbolicLink(), 'the link');
    assert.equal(fs.readlinkSync(profileLink(place.home)), keptFolder(place, 'google-chrome'));

    assert.deepEqual(place.apt().filter((each) => ['desktop', 'novnc'].includes(each.what)), [], 'the desktop was not chosen');
    assert.ok(!fs.existsSync(inImage(place, 'novnc')));
  });

  test('a ~/.config that had to be made for the link belongs to the person', async (t) => {
    const place = await makeTemplatePlace(t);

    await place.image({ chrome: true });

    const config = path.join(place.home, '.config');
    assert.ok(fs.lstatSync(config, { throwIfNoEntry: false })?.isDirectory(), '~/.config is there');
    const given = place.marks('owners').map((line) => line.split(' ')).filter((words) => words.includes(config));
    assert.ok(given.some((words) => words.some((word) => /^(--owner=|-o)?octo(:.*)?$/.test(word))), `octo owns ${config}: ${place.marks('owners')}`);
  });

  for (const [what, put, look] of [
    ['a folder with a profile', (file) => { fs.mkdirSync(file); fs.writeFileSync(path.join(file, 'mine'), 'mine'); }, (file) => fs.readFileSync(path.join(file, 'mine'), 'utf8')],
    ['a link that leads nowhere', (file) => fs.symlinkSync('/not/there', file), (file) => fs.readlinkSync(file)],
  ]) {
    test(`${what} at the place of the link stays as it is, and Chrome is installed`, async (t) => {
      const place = await makeTemplatePlace(t);
      fs.mkdirSync(path.join(place.home, '.config'));
      put(profileLink(place.home));
      const before = look(profileLink(place.home));

      await place.image({ chrome: true });

      assert.equal(look(profileLink(place.home)), before);
      assertChrome(place);
    });
  }

  const LONG_ERROR = 'i=0; while [ $i -lt 2000 ]; do i=$((i + 1)); echo "step $i of the installation"; done; echo "E: it broke here" >&2';
  for (const [what, breaks] of [
    ['its packages cannot be installed', (place) => place.does('desktop', `${LONG_ERROR}; exit 100`)],
    ['noVNC cannot be fetched', (place) => place.does('novnc', `${LONG_ERROR}; exit 100`)],
    ['noVNC is unpacked only in part', (place) => place.does('dpkg', `rm "$files/core/rfb.js"; ${LONG_ERROR}; exit 2`)],
  ]) {
    test(`the desktop fails, because ${what}: the image is built, says why, and has Chrome`, async (t) => {
      const place = await makeTemplatePlace(t);
      breaks(place);

      await place.image({ desktop: true, chrome: true }); // it checks the exit code

      const said = whyFailed(place, 'desktop');
      assert.match(said, /E: it broke here/);
      assert.doesNotMatch(said, /^step 1 of/m, 'only the end of it');
      assertForEverybody(place, 'failed/desktop');
      assert.ok(!fs.existsSync(inImage(place, 'novnc')), 'no novnc');
      assertChrome(place);
      assertLinks(place, KEPT);
    });
  }

  for (const [what, breaks] of [
    ['its package cannot be installed', (place) => place.does('chrome', `${LONG_ERROR}; exit 100`)],
    ['there is no package at the address', (place) => (place.sites.chrome.status = 404)],
    ['the download breaks off', (place) => (place.sites.chrome.cut = true)],
    ['the download stands still', (place) => place.does('curl', place.standsStill())],
    ['the address leads to one without https', (place) => (place.sites.chrome.leadsTo = 'http://plain.example/google-chrome.deb')],
  ]) {
    test(`Chrome fails, because ${what}: the image is built, says why, and has the desktop`, async (t) => {
      const place = await makeTemplatePlace(t);
      breaks(place);

      await place.image({ desktop: true, chrome: true }); // it checks the exit code

      assert.match(whyFailed(place, 'chrome'), /\S/);
      assertForEverybody(place, 'failed/chrome');
      assert.ok(!fs.existsSync(inImage(place, 'chrome')), 'no file chrome');
      assertDesktop(place);
      assertLinks(place, KEPT);
    });
  }

  test('the lists of packages do not come: both fail, and the image is built all the same', async (t) => {
    const place = await makeTemplatePlace(t);
    place.does('update', 'echo "E: the server does not answer" >&2; exit 100');

    await place.image({ desktop: true, chrome: true });

    for (const name of ['desktop', 'chrome']) assert.match(whyFailed(place, name), /\S/, name);
    for (const name of ['novnc', 'chrome']) assert.ok(!fs.existsSync(inImage(place, name)), name);
    assertLinks(place, KEPT);
  });

  for (const [what, breaks] of [['went well', () => {}], ['failed', (place) => ['desktop', 'chrome'].forEach((name) => place.does(name, 'exit 100'))]]) {
    test(`a package wrote a machine-id and the installation ${what}: it is empty at the end`, async (t) => {
      const place = await makeTemplatePlace(t);
      breaks(place);

      await place.image({ desktop: true, chrome: true });

      const tried = place.apt().map((each) => each.what);
      assert.ok(tried.includes('desktop') && tried.includes('chrome'), 'both wrote one');
      assert.equal(machineId(place), '');
    });
  }

  // apt reads these files itself, and dpkg's hooks are run by `sh -c`. There is no apt here, so the test
  // takes the command out of the file. It looks for the path of this test only, never at /etc.
  for (const options of [{}, { desktop: true, chrome: true }]) {
    test(`a later installation leaves no machine-id either, ${options.chrome ? 'with' : 'without'} the options`, async (t) => {
      const place = await makeTemplatePlace(t);
      await place.image(options);
      const folder = place.at('etc/apt/apt.conf.d');
      const [name, ...more] = fs.readdirSync(folder);
      assert.ok(name, 'a file for apt');
      assert.deepEqual(more, []);
      const text = fs.readFileSync(path.join(folder, name), 'utf8').replace(/^\s*(\/\/|#).*$/gm, '');
      const [, list] = /DPkg::Post-Invoke(?:::)?\s*(\{[^}]*\}|"(?:[^"\\]|\\.)*")\s*;/i.exec(text) ?? [];
      assert.ok(list, `a DPkg::Post-Invoke in ${text}`);
      const commands = [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(([, command]) => command.replace(/\\(.)/g, '$1'));
      const here = commands.map((command) => command.replaceAll(place.at('etc/machine-id'), '/etc/machine-id').replaceAll('/etc/machine-id', place.at('etc/machine-id')));
      assert.ok(here.some((command) => command.includes(place.at('etc/machine-id'))), `a command for the machine-id: ${commands}`);

      fs.writeFileSync(place.at('etc/machine-id'), 'fedcba9876543210fedcba9876543210\n');
      for (const command of here) await place.ends('sh', ['-c', command]); // it checks the exit code

      assert.equal(machineId(place), '');
    });
  }

  // Issue 56, part 2: the file in failed/ leaves out a very long line, as the notes of start.sh do. Such a file
  // goes whole into a note.
  for (const name of ['desktop', 'chrome']) {
    test(`${name} fails with a line of more than 1000 characters: failed/${name} leaves that line out, and keeps the others`, async (t) => {
      const place = await makeTemplatePlace(t);
      const long = 'x'.repeat(1001);
      place.does(name, `echo "before"; echo ${long} >&2; echo "${'y'.repeat(1000)}"; echo "E: the last words" >&2; exit 100`);

      await place.image({ [name]: true });

      const lines = whyFailed(place, name).trimEnd().split('\n');
      assert.ok(lines.every((each) => each.length <= 1000), `no line longer than 1000 characters: ${lines.map((each) => each.length)}`);
      assert.ok(!lines.some((each) => each.includes('xxxxxxxxxx')), 'nothing of the long line');
      const at = lines.indexOf('y'.repeat(1000));
      assert.ok(at >= 2, 'a line of 1000 characters stays');
      assert.equal(lines.at(-1), 'E: the last words');
      assert.equal(lines[at - 2], 'before');
      assert.match(lines[at - 1], /^(?!.*xx).{1,200}$/, 'a word in the place of the line that is too long');
    });
  }

  test('the feature has both options, and each is off unless it is chosen', async (t) => {
    const place = await makeTemplatePlace(t);
    const { options } = JSON.parse(fs.readFileSync(place.script('image/devcontainer-feature.json'), 'utf8'));

    const short = Object.fromEntries(Object.entries(options ?? {}).map(([name, { type, default: usual }]) => [name.toUpperCase(), [type, usual]]));
    assert.deepEqual(short, { DESKTOP: ['boolean', false], CHROME: ['boolean', false] });
  });
});

/** A Codespace whose image has Chrome, with the link for its profile. */
async function withChrome(t) {
  const place = await makeCodespace(t);
  place.imageHas('chrome');
  fs.mkdirSync(path.join(place.home, '.config'));
  fs.symlinkSync(keptFolder(place, 'google-chrome'), profileLink(place.home));
  return place;
}

/** This process of `all`, and all that it started. */
function withTheirOwn(all, first) {
  const pids = new Set([first.pid]);
  for (let before = 0; before !== pids.size; ) {
    before = pids.size;
    for (const each of all) if (pids.has(each.parent)) pids.add(each.pid);
  }
  return all.filter((each) => pids.has(each.pid));
}

/**
 * Waits until the shell of `start.sh setup` itself (not one of its subshells) sleeps until something comes, as it does
 * while it waits for a child to end, or until it is gone. The system says which: its state S (or I, on macOS after
 * 20 seconds), and on Linux, where it can be read, the place in the kernel where it waits. Gives the processes as they
 * were then, and the setup, which is missing when it has ended.
 */
async function setupWhileOwnRuns(place) {
  let all = [];
  let setup;
  await waitFor(async () => {
    all = await place.processes();
    const setups = all.filter((each) => /start\.sh setup\s*$/.test(each.command));
    setup = setups.find((each) => !setups.some((other) => other.pid === each.parent));
    return !setup || (/^[SI]$/.test(setup.state) && (setup.wchan === '' || /wait/.test(setup.wchan)));
  }, () => `the shell of the setup to wait for a child, or to end; now it is ${JSON.stringify(setup)}`);
  return { setup, all };
}

describe("start.sh: Chrome's profile", () => {
  test('its folder is made in the kept folder, for the person only, and the link leads there', async (t) => {
    const place = await withChrome(t);

    await place.makeHome();

    assertKept(place, KEPT);
    assert.ok(fs.statSync(keptFolder(place, 'google-chrome'), { throwIfNoEntry: false })?.isDirectory(), 'the folder of the profile');
    assert.equal(modeOf(keptFolder(place, 'google-chrome')), '700');
    fs.writeFileSync(path.join(profileLink(place.home), 'mine'), 'mine');
    assert.equal(fs.readFileSync(keptFolder(place, 'google-chrome', 'mine'), 'utf8'), 'mine');
    assert.deepEqual(place.notes(), {});
  });

  test('a folder where the link should be stays and is named in the note, and only when the image has Chrome', async (t) => {
    const place = await makeCodespace(t);
    place.write(path.join(profileLink(place.home), 'mine'), 'mine');

    await place.makeHome();
    assert.deepEqual(place.notes(), {}, 'without Chrome');
    assert.ok(!fs.existsSync(keptFolder(place, 'google-chrome')), 'and no folder for it');

    place.imageHas('chrome');
    await place.makeHome();
    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, /~\/\.config\/google-chrome/);
    assert.doesNotMatch(note.text, /\.claude/, 'what is kept is not named');
    assert.equal(fs.readFileSync(path.join(profileLink(place.home), 'mine'), 'utf8'), 'mine');
  });

  // Issue 56, part 2: the look for a folder that the other kept folders have.
  test('a file where the kept folder of the profile should be: the note names ~/.config/google-chrome, although the link leads to it', async (t) => {
    const place = await withChrome(t);
    const file = place.write(keptFolder(place, 'google-chrome'), 'a file in the way');
    assert.equal(fs.readlinkSync(profileLink(place.home)), file, 'the link leads to the file');

    await place.makeHome();

    const { home: note } = place.notes();
    assert.equal(note?.state, 'failed');
    assert.match(note.text, /~\/\.config\/google-chrome/);
    assert.doesNotMatch(note.text, /\.claude/, 'what is kept is not named');
    assert.equal(fs.readFileSync(file, 'utf8'), 'a file in the way');
  });

  const LOCKS = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'];
  /** A profile as Chrome leaves it when its container ends: the locks are links, two of them lead nowhere. */
  function lockedProfile(place) {
    const profile = (...names) => keptFolder(place, 'google-chrome', ...names);
    fs.mkdirSync(profile('Default'), { recursive: true });
    fs.writeFileSync(profile('Default/Cookies'), 'my sign-ins');
    fs.writeFileSync(profile('Local State'), '{}');
    fs.symlinkSync('Default', profile('a link'));
    const socket = place.write(place.at('tmp/the socket'), 'a socket');
    const lock = () => {
      fs.symlinkSync('codespaces-1a2b3c-4711', profile('SingletonLock'));
      fs.symlinkSync(socket, profile('SingletonSocket'));
      fs.symlinkSync('12345678901234567890', profile('SingletonCookie'));
    };
    const locks = () => LOCKS.filter((name) => fs.lstatSync(profile(name), { throwIfNoEntry: false }));
    const rest = () => ({ ...Object.fromEntries(Object.entries(everyFile(profile())).filter(([name]) => !LOCKS.includes(name))), socket: fs.readFileSync(socket, 'utf8') });
    lock();
    return { lock, locks, rest };
  }

  test('the locks of an earlier Chrome go away at each start, and nothing else in the profile changes', async (t) => {
    const place = await withChrome(t);
    const { lock, locks, rest } = lockedProfile(place);
    const before = rest();

    await place.startAndSettle();
    assert.deepEqual([locks(), rest()], [[], before]);

    lock();
    await place.startAndSettle();
    assert.deepEqual([locks(), rest()], [[], before], 'at the second start');
  });

  test('while a Chrome of this user runs, the locks stay; when it is gone, they go', async (t) => {
    const place = await withChrome(t);
    const { locks } = lockedProfile(place);
    const chrome = await place.runs('chrome');
    await place.start();
    assert.deepEqual(locks(), LOCKS);

    process.kill(chrome, 'SIGKILL');
    await waitFor(() => !isAlive(chrome), 'Chrome to end');
    await place.start();
    assert.deepEqual(locks(), []);
  });

  test('a program that only has chrome in its name or its words is no Chrome', async (t) => {
    const place = await withChrome(t);
    const { locks } = lockedProfile(place);
    await place.runs('chromedriver');
    await place.runs('editor', 'chrome');

    await place.start();

    assert.deepEqual(locks(), []);
  });
});

describe('start.sh: Chrome is brought up to date', { concurrency: 4 }, () => {
  test("only Google's list is refreshed, and then only Chrome is upgraded. Without Chrome nobody asks for root", async (t) => {
    const place = await makeCodespace(t);
    await place.startAndSettle();
    assert.deepEqual([place.marks('sudo'), place.apt()], [[], []]);

    place.imageHas('chrome');
    await place.startAndSettle();

    const asked = place.apt();
    assert.deepEqual(asked.map((each) => each.what), ['update', 'newer-chrome']);
    assert.equal(place.marks('sudo').length, 2, 'both as root');
    assert.match(asked[0].line, /Dir::Etc::SourceList=\S*google-chrome/i, 'the one list');
    assert.match(asked[0].line, /Dir::Etc::SourceParts=(-|\/dev\/null)( |$)/i, 'and no other');
    assert.match(asked[1].line, /(^| )install /);
    assert.match(asked[1].line, /--only-upgrade/);
    assert.deepEqual(namesIn(asked[1].line).filter((word) => word !== 'install'), ['google-chrome-stable']);
    assert.ok(!('chrome' in place.notes()));
    assert.ok(!fs.existsSync(path.join(place.state, 'chrome.log')));
  });

  // Both take apt's lock, and whoever comes second fails.
  for (const [what, tool, code] of [['go well', 'claude', 0], ['fail, and no agent tool is chosen', null, 3]]) {
    test(`it waits for the own commands. They ${what}: it is done after them, and at the next start without them`, async (t) => {
      const place = await withChrome(t);
      const inOrder = (word) => `echo "${word}" >> ${place.mark('order')}`;
      if (tool) {
        place.choose(tool);
        place.sites[tool].body = place.installer(tool, { first: inOrder('tool') });
      }
      place.own(inOrder('own began'), place.waitsFor('own may end'), inOrder('own ended'), `exit ${code}`);
      place.does('update', inOrder('list'));
      place.does('newer-chrome', inOrder('Chrome'));

      await place.start();
      await waitFor(() => place.marks('order').includes('own began'), 'the own commands to run');
      // While they wait, the setup waits for them and has begun nothing else: no update that could come late.
      const { setup, all } = await setupWhileOwnRuns(place);
      assert.ok(setup, `the setup waits for the own commands, and does not end before them: ${JSON.stringify(all)}`);
      const besideIt = all.filter((each) => each.parent === setup.pid);
      assert.equal(besideIt.length, 1, `the setup runs nothing beside the own commands: ${JSON.stringify(besideIt)}`);
      assert.ok(withTheirOwn(all, besideIt[0]).some((each) => /own\.sh/.test(each.command)), `what it waits for is the own commands: ${JSON.stringify(withTheirOwn(all, besideIt[0]))}`);
      assert.deepEqual([place.apt(), place.marks('sudo'), place.states().chrome], [[], [], undefined], 'nothing of the update of Chrome has begun');
      place.letGo('own may end');
      await place.settled();

      const first = [...(tool ? ['tool'] : []), 'own began', 'own ended', 'list', 'Chrome'];
      assert.deepEqual(place.marks('order'), first);
      assert.deepEqual(place.states(), code === 0 ? {} : { own: 'failed' });

      await place.startAndSettle();
      assert.deepEqual(place.marks('order'), [...first, 'list', 'Chrome']);
    });
  }

  test('the lists that the person fetched for other packages are still there after it', async (t) => {
    const place = await withChrome(t);
    const list = place.write(place.at('var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_noble_main_binary-amd64_Packages'), 'Package: hello\n');

    await place.startAndSettle();

    assert.equal(place.apt().length, 2, 'Chrome was updated');
    assert.ok(fs.existsSync(list), 'the list is there');
    assert.equal(fs.readFileSync(list, 'utf8'), 'Package: hello\n');
  });

  for (const [what, name] of [['the list', 'update'], ['the upgrade', 'newer-chrome']]) {
    test(`${what} fails: the note says why, the rest is done, and the note goes after a good one`, async (t) => {
      const place = await withChrome(t);
      place.choose('claude');
      place.own(`echo ran >> ${place.mark('own')}`);
      place.does(name, 'echo "E: Google does not answer" >&2; exit 100');

      await place.startAndSettle();

      assert.deepEqual(place.states(), { chrome: 'failed' });
      assert.match(place.notes().chrome.text, /E: Google does not answer/);
      assert.deepEqual([await place.version('claude'), place.marks('own')], ['claude 1.0.0', ['ran']]);

      place.does(name, null);
      await place.startAndSettle();
      assert.deepEqual(place.states(), {});
    });
  }

  test('while it runs there is a note, and neither the agent tools nor the own commands wait for it', async (t) => {
    const place = await withChrome(t);
    place.choose('claude');
    place.own(`echo ran >> ${place.mark('own')}`);
    place.does('newer-chrome', place.waitsFor('go on'));

    await place.start();

    await waitFor(() => place.states().chrome === 'running' && place.apt().length === 2, 'the note that Chrome is being upgraded');
    await waitFor(() => place.marks('own').length === 1 && !place.states().own, 'the own commands to be done beside it');
    assert.equal(await place.version('claude'), 'claude 1.0.0');
    assert.deepEqual(place.states(), { chrome: 'running' });

    place.letGo('go on');
    await place.settled();
    assert.deepEqual(place.states(), {});
  });

  test('an upgrade that never ends is ended and written down', async (t) => {
    const place = await withChrome(t);
    place.does('newer-chrome', place.timeIsUp());

    await place.startAndSettle();

    assert.deepEqual(place.states(), { chrome: 'failed' });
  });
});

// A normal user cannot kill a program of root, so the limit must stand behind sudo.
describe('start.sh: the time for the update of Chrome is over', { concurrency: 2 }, () => {
  for (const [what, name] of [['the list', 'update'], ['the upgrade', 'newer-chrome']]) {
    test(`${what} does not listen to TERM: it is ended all the same, nothing of it is left, and it is written down`, async (t) => {
      const place = await withChrome(t);
      place.does(name, place.timeIsUp({ stubborn: true }));

      await place.start();
      await waitFor(() => place.marks('limits').length > 0, 'it to begin');
      await place.settled(); // nothing but the keeper runs

      assert.deepEqual(place.states(), { chrome: 'failed' });
    });
  }
});

describe('start.sh: the desktop', { concurrency: 3 }, () => {
  /** With the programs of the desktop, but an image that has none. */
  async function withoutDesktop(t) {
    const place = await makeDesktopPlace(t);
    fs.rmSync(place.imageFolder, { recursive: true });
    await place.image();
    return place;
  }
  const addDesktop = (place) => {
    place.imageHas('novnc/vnc.html');
    place.imageHas('jwmrc', '<JWM></JWM>\n');
  };

  test('it runs after the start when the image has one, and a second start leaves that one', async (t) => {
    const place = await withoutDesktop(t);
    await place.startAndSettle();
    assert.deepEqual(await place.desktops(), []);

    addDesktop(place);
    await place.start();
    const programs = await place.up();
    const [desktop, ...more] = await place.desktops();
    assert.deepEqual(more, []);

    await place.start();
    await waitFor(async () => (await place.desktops()).length === 1, 'the second one to give up');
    await place.looks();
    assert.deepEqual([(await place.desktops()).map((each) => each.pid), await place.up()], [[desktop.pid], programs]);
    assert.deepEqual(place.states(), {});
  });

  test('it lives on when all that belongs to the shell of the start is ended', async (t) => {
    const place = await withoutDesktop(t);
    addDesktop(place);
    const { pid } = await place.start();
    const programs = await place.up();

    try {
      process.kill(-pid, 'SIGKILL');
    } catch {} // nobody was left in its group
    await place.looks();

    assert.deepEqual(await place.up(), programs);
  });

  test('one that does not come up holds up neither the start nor the setup, and is written down', async (t) => {
    const place = await withoutDesktop(t);
    addDesktop(place);
    place.does('server', 'echo "there is no room for display 1" >&2; exit 1');
    place.own(`echo ran >> ${place.mark('own')}`);

    await place.startAndSettle(); // it checks that the start returns

    await place.oneKeeper();
    assert.deepEqual(place.marks('own'), ['ran']);
    await waitFor(() => place.states().desktop === 'failed', 'the note about the desktop');
    assert.match(place.notes().desktop.text, /there is no room for display 1/);
  });
});

describe('start.sh: an option that failed when the image was built', { concurrency: 4 }, () => {
  test('desktop: a setup that is faster than the start does not lose its note, and the old note is gone', async (t) => {
    const place = await makeCodespace(t);
    place.imageHas('failed/desktop', 'E: Unable to fetch some archives\n');
    const note = place.write(path.join(place.state, 'notes/desktop'), 'failed\nthe words of an earlier start\n');
    // `setsid`, which starts the setup, returns only when that has written its note.
    const real = place.at('said/the real setsid');
    const own = place.at('bin/setsid');
    if (fs.existsSync(own)) fs.renameSync(own, real);
    else fs.symlinkSync('/usr/bin/setsid', real);
    place.write(own, `#!/bin/bash
"${real}" "$@" || exit
case "$*" in
  *setup*) for i in {1..100}; do ! grep -q 'Unable to fetch' '${note}' || { echo held >> ${place.mark('held')}; break; }; ${place.SLEEP} 0.1; done ;;
esac
`, { mode: 0o755 });

    await place.startAndSettle();

    assert.deepEqual(place.marks('held'), ['held'], 'the setup was faster');
    assert.deepEqual(place.states(), { desktop: 'failed' });
    assert.match(place.notes().desktop.text, /E: Unable to fetch some archives/);
    assert.doesNotMatch(place.notes().desktop.text, /an earlier start/);
  });

  // Issue 56, part 2: a second start by hand, while the first setup still runs, does not take away what that
  // setup wrote.
  test('desktop: a second start while the setup still runs leaves the note of that setup', async (t) => {
    const place = await makeCodespace(t);
    place.imageHas('failed/desktop', 'E: Unable to fetch some archives\n');
    place.own(place.waitsFor('go on'));
    await place.start();
    await waitFor(() => place.states().desktop === 'failed' && place.states().own === 'running', 'the setup to write its note and to run the own commands');

    await place.start();

    assert.equal(place.states().desktop, 'failed', 'right after the second start');
    place.letGo('go on');
    await place.settled();
    assert.deepEqual(place.states(), { desktop: 'failed' });
    assert.match(place.notes().desktop.text, /E: Unable to fetch some archives/);
  });

  for (const name of ['desktop', 'chrome']) {
    test(`${name}: the note says why and that a rebuild tries again. It goes when the next image has none`, async (t) => {
      const place = await makeCodespace(t);
      place.imageHas(`failed/${name}`, 'E: Unable to fetch some archives\n');

      await place.startAndSettle();
      await place.startAndSettle();

      assert.deepEqual(place.states(), { [name]: 'failed' });
      assert.match(place.notes()[name].text, /E: Unable to fetch some archives/);
      assert.match(place.notes()[name].text, /rebuild/i);

      await place.rebuild();
      await place.startAndSettle();
      assert.deepEqual(place.states(), {});
    });
  }
});

// ---- Git signs in to other repositories (task 5.5). What the helper answers: template-git-sign-in.test.js.

describe('image/install.sh: the sign-in helper for git', { concurrency: 2 }, () => {
  for (const options of [{}, { desktop: true, chrome: true }]) {
    test(`it is there as a program for everybody, ${options.desktop ? 'with' : 'without'} the options`, async (t) => {
      const place = await makeTemplatePlace(t);

      await place.image(options);

      const helper = inImage(place, 'git-sign-in.sh');
      assert.ok(fs.existsSync(helper), 'git-sign-in.sh is there');
      assertForEverybody(place, 'git-sign-in.sh');
      assert.equal(fs.statSync(helper).mode & 0o111, 0o111, 'everybody can run it');
      const { output } = await place.ends(helper, ['state'], { env: { ORCA_TEMPLATE_SECRETS: place.at('none') } });
      assert.equal(output.trim(), 'no-token', 'it runs');
    });
  }
});

describe('start.sh: the settings of git', { concurrency: 4 }, () => {
  const KEY = 'credential.https://github.com';
  const OURS = '.local/state/orca-template/git-sign-in';
  /** All values of this name that git finds; `how` can name one of its files. */
  const valuesOf = async (place, name, ...how) => {
    const { stdout } = await promisify(execFile)('git', ['config', ...how, '-z', '--get-all', name], { env: place.env, cwd: place.home }).catch((error) => {
      if (error.code === 1) return { stdout: '' }; // there is none
      throw error;
    });
    return stdout.split('\0').slice(0, -1);
  };
  const git = (place, ...args) => promisify(execFile)('git', args, { env: place.env, cwd: place.home });
  const settingsFile = (place) => path.join(place.home, '.gitconfig');
  const textOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  /** The person's settings as they stand in their file, in their order and without our line: [name, value]. */
  const settings = async (place, file = settingsFile(place)) =>
    textOf(file) === null ? [] : (await git(place, 'config', '--file', file, '--no-includes', '--list', '-z')).stdout.split('\0').slice(0, -1)
      .map((each) => each.split(/\n([^]*)/).slice(0, 2)).filter(([name, value]) => name !== 'include.path' || !value.endsWith(OURS));
  /** How often our file is in the person's settings. */
  const ourLines = async (place) => (await valuesOf(place, 'include.path', '--no-includes', '--type=path')).filter((each) => each === path.join(place.home, OURS)).length;
  /**
   * The helpers that git would ask for github.com, in their order. One that ours asks for the person is
   * { theirs: entry }: it is run as git runs it, and the helper of these tests prints its words.
   */
  const helpers = async (place) => {
    const ours = inImage(place, 'git-sign-in.sh');
    return Promise.all((await valuesOf(place, `${KEY}.helper`)).map(async (each) => {
      if (!each.startsWith(`${ours} `)) return each;
      const words = (await promisify(execFile)('sh', ['-c', `${each} get`], { env: place.env })).stdout.split('\0').slice(0, -1);
      return words.length === 3 && words[0] === 'theirs' && words[2] === 'get' ? { theirs: words[1] } : { words };
    }));
  };
  const addHelper = (place) => fs.chmodSync(place.imageHas('git-sign-in.sh', "#!/bin/bash\nprintf '%s\\0' \"$@\"\n"), 0o755);
  /** The image has the helper, and the system's settings have these. */
  async function withHelper(t, ofTheSystem = []) {
    const place = await makeCodespace(t);
    addHelper(place);
    for (const each of ofTheSystem) await git(place, 'config', '--system', '--add', 'credential.helper', each);
    return place;
  }
  /** Git asks ours for github.com, and then these. */
  async function assertOurs(place, others, when = 'after the start') {
    assert.deepEqual(await helpers(place), ['', inImage(place, 'git-sign-in.sh'), ...others], when);
    assert.equal((await valuesOf(place, `${KEY}.useHttpPath`)).at(-1), 'true', `${when}: useHttpPath`);
    assert.equal(await ourLines(place), 1, `${when}: one line for our file`);
    const all = (await git(place, 'config', '-z', '--name-only', '--get-regexp', '^credential\\..*helper$')).stdout.split('\0');
    assert.ok(all.lastIndexOf('credential.helper') < all.indexOf(`${KEY}.helper`), `${when}: git asks no helper of the person directly`);
  }

  for (const [what, ofTheSystem] of [
    ['one helper', ['/.codespaces/bin/built-in.sh']],
    ['several helpers', ['!f() { echo "a  b"; }; f', "/a folder/helper --with 'words'", 'cache --timeout=5']],
    ['no helper', []],
  ]) {
    test(`the system has ${what}: for github.com ours comes first, then those and the person's; the rest stays, also after three starts`, async (t) => {
      const place = await withHelper(t, ofTheSystem);
      const theirs = ['store', `!f() { echo "it's $HOME \\ \`x\`"; }; f`, "/a folder/helper --with 'words'"];
      for (const each of theirs) await git(place, 'config', '--global', '--add', 'credential.helper', each);
      place.write(path.join(place.home, 'more'), '[alias]\n\tco = checkout\n');
      for (const [name, value] of [['user.name', 'Octo Person'], ['credential.https://example.com.helper', 'another'], ['include.path', '~/more']]) await git(place, 'config', '--global', name, value);
      const mine = await settings(place);
      const ofSystemBefore = textOf(place.at('etc/gitconfig'));

      for (let start = 1; start <= 3; start += 1) {
        await place.startAndSettle();

        await assertOurs(place, [...ofTheSystem, ...theirs.map((each) => ({ theirs: each }))], `after start ${start}`);
        assert.deepEqual(await settings(place), mine, `the person's settings after start ${start}`);
        assert.equal(textOf(place.at('etc/gitconfig')), ofSystemBefore, 'the settings of the system');
      }
    });
  }

  test('each start makes the list anew: helpers that came or went, wherever their settings are', async (t) => {
    const place = await withHelper(t, ['built-in']);
    const more = path.join(place.home, 'more');
    await git(place, 'config', '--global', 'include.path', more);
    for (const [system, own, included] of [['built-in', ['store'], ''], ['newer', ['store', 'cache'], ''], ['newer', ['cache'], ''], ['newer', [], ''], ['newer', [], '[credential]\n\thelper = from-more\n']]) {
      await git(place, 'config', '--system', 'credential.helper', system);
      if ((await valuesOf(place, 'credential.helper', '--global', '--no-includes')).length) await git(place, 'config', '--global', '--unset-all', 'credential.helper');
      for (const each of own) await git(place, 'config', '--global', '--add', 'credential.helper', each);
      place.write(more, included);

      await place.startAndSettle();

      await assertOurs(place, [system, ...[...own, ...(included ? ['from-more'] : [])].map((each) => ({ theirs: each }))]);
    }
  });

  test("the person's settings are a link to a file elsewhere: the link stays", async (t) => {
    const place = await withHelper(t, ['built-in']);
    const real = place.write(place.at('dotfiles/gitconfig'), '[user]\n\tname = Octo Person\n');
    fs.symlinkSync(real, settingsFile(place));

    for (let start = 1; start <= 2; start += 1) {
      await place.startAndSettle();

      assert.equal(fs.lstatSync(settingsFile(place)).isSymbolicLink() && fs.readlinkSync(settingsFile(place)), real);
      await assertOurs(place, ['built-in']);
      assert.deepEqual(await settings(place), [['user.name', 'Octo Person']]);
    }
  });

  test('the person has a sign-in of their own for github.com: nothing is written until it is gone', async (t) => {
    const place = await withHelper(t, ['built-in']);
    const forAddress = (address, ...values) => `[credential "${address}"]\n${values.map((each) => `\thelper = ${each}\n`).join('')}`;
    const own = forAddress('https://github.com', 'store');
    const [first, more, xdg] = ['.gitconfig', 'more', '.config/git/config'].map((name) => path.join(place.home, name));
    for (const [what, files] of Object.entries({
      'a helper': { [first]: own },
      'an empty one': { [first]: forAddress('https://github.com', '') },
      'with a slash': { [first]: forAddress('https://github.com/', 'store') },
      'with a name': { [first]: forAddress('https://octo@github.com', 'store') },
      'for one organisation': { [first]: forAddress('https://github.com/some-org', 'store') },
      "GitHub's taken away for all addresses": { [first]: '[credential]\n\thelper =\n\thelper = store\n' },
      'in a file that theirs includes': { [first]: '[include]\n\tpath = more\n', [more]: own },
      "in git's other file": { [first]: '[user]\n\tname = Octo Person\n', [xdg]: own },
    })) {
      for (const [file, text] of Object.entries(files)) place.write(file, text);

      await place.startAndSettle();

      for (const [file, text] of Object.entries(files)) assert.equal(textOf(file), text, what);
      assert.equal(textOf(path.join(place.home, OURS)), null, `${what}: no list of ours`);
      for (const file of [first, more, xdg]) fs.rmSync(file, { force: true });
    }

    await place.startAndSettle();
    await assertOurs(place, ['built-in']);
  });

  test('the person sets a sign-in of their own after our list is there: ours goes, and comes back when theirs is gone', async (t) => {
    const place = await withHelper(t, ['built-in']);
    place.write(settingsFile(place), '[user]\n\tname = Octo Person\n[include]\n\tpath = ~/more\n');
    const before = await settings(place);
    await place.startAndSettle();
    await assertOurs(place, ['built-in']);

    for (const [name, value] of [[`${KEY}.helper`, 'store'], ['credential.helper', '']]) {
      const what = `${name} = "${value}"`;
      await git(place, 'config', '--global', '--add', name, value);
      const mine = [...before, [name, value]];

      await place.startAndSettle();
      assert.deepEqual([await ourLines(place), textOf(path.join(place.home, OURS))], [0, null], `${what}: no line and no file of ours`);
      assert.deepEqual(await settings(place), mine, `${what}: the rest`);

      await git(place, 'config', '--global', '--unset-all', name);
      await place.startAndSettle();
      await assertOurs(place, ['built-in'], `${what} is gone`);
      assert.deepEqual(await settings(place), before);
    }
  });

  for (const [what, text] of [
    ['has an include of theirs before their helper', '[include]\n\tpath = ~/more\n[credential]\n\thelper = store\n[alias]\n\tco = checkout\n'],
    ['has no line end at its end', '[user]\n\tname = Octo Person\n[credential]\n\thelper = store'],
  ]) {
    test(`the person's file ${what}: our list comes after it, once, also after three starts`, async (t) => {
      const place = await withHelper(t, ['built-in']);
      place.write(settingsFile(place), text);
      const mine = await settings(place);

      for (let start = 1; start <= 3; start += 1) {
        await place.startAndSettle();

        await assertOurs(place, ['built-in', { theirs: 'store' }], `after start ${start}`);
        assert.deepEqual(await settings(place), mine, `the person's settings after start ${start}`);
      }
    });
  }

  for (const [what, beside] of [['with ~/.gitconfig beside it', '[credential]\n\thelper = store\n'], ['alone', null]]) {
    test(`the person's helper is in ~/.config/git/config, ${what}: it is in our list as theirs`, async (t) => {
      const place = await withHelper(t, ['built-in']);
      const other = place.write(path.join(place.home, '.config/git/config'), '[credential]\n\thelper = cache\n[user]\n\tname = Octo Person\n');
      if (beside) place.write(settingsFile(place), beside);
      const mine = [await settings(place, other), await settings(place)];

      for (let start = 1; start <= 2; start += 1) {
        await place.startAndSettle();

        await assertOurs(place, ['built-in', { theirs: 'cache' }, ...(beside ? [{ theirs: 'store' }] : [])], `after start ${start}`);
        assert.deepEqual([await settings(place, other), await settings(place)], mine, `the person's settings after start ${start}`);
        assert.equal(fs.existsSync(settingsFile(place)), beside !== null, 'no ~/.gitconfig is made');
      }
    });
  }

  test('a sign-in of their own for another host is none for github.com', async (t) => {
    const place = await withHelper(t, ['built-in']);
    const others = ['https://gist.github.com', 'https://github.company.example', 'https://octo@gitlab.com'].flatMap((address) => ['', 'store'].map((each) => [`credential.${address}.helper`, each]));
    for (const [name, value] of others) await git(place, 'config', '--global', '--add', name, value);

    await place.startAndSettle();

    await assertOurs(place, ['built-in']);
    assert.deepEqual(await settings(place), others);
  });

  test('an image from before has no helper: nothing is written. With the next image it is', async (t) => {
    const place = await withHelper(t, ['built-in']);
    fs.rmSync(inImage(place, 'git-sign-in.sh'));
    await place.startAndSettle();
    assert.deepEqual([textOf(settingsFile(place)), textOf(path.join(place.home, OURS))], [null, null]);

    addHelper(place);
    await place.startAndSettle();
    await assertOurs(place, ['built-in']);
  });

  // ---- A start that is held in the middle

  // Many starts, one after the other.
  const long = (name, work) => it(name, { timeout: 600_000 }, work);

  /**
   * From now on a start with HOLD_AT=n in its environment stops for good right before its n-th step that
   * can change the settings: a `git config` that does not only read, or another program with one of
   * the files in its words. `start(n)` gives { held, ended }: `held()` says whether it stands there.
   */
  function holds(place) {
    const steps = place.at('said', 'steps');
    const held = place.at('said', 'held');
    const stop = `
if [ "$HOLD_AT" ] && [ "$step" ]; then
  echo "\${0##*/} $*" >> '${steps}.'$HOLD_AT
  if [ "$(($(wc -l < '${steps}.'$HOLD_AT)))" = "$HOLD_AT" ]; then : > '${held}.'$HOLD_AT; ${place.waitsFor('go-on')}; fi
fi`;
    place.program(place.at('bin/git'), `step=''
case " $* " in
  *' --get'* | *' --list '* | *' -l '* | *' config get '* | *' config list '*) ;;
  *' config '*) step=1 ;;
esac${stop}
exec ${onSystem('git')} "$@"`);
    for (const name of ['mv', 'cp', 'ln', 'rm', 'tee']) {
      place.program(place.at('bin', name), `case "$*" in *orca-template/git-sign-in* | *gitconfig*) step=1 ;; *) step='' ;; esac${stop}
exec ${onSystem(name)} "$@"`);
    }
    return (n) => {
      for (const file of [`${steps}.${n}`, `${held}.${n}`]) fs.rmSync(file, { force: true });
      const { ended } = place.launch('bash', [place.script('start.sh')], { env: { HOLD_AT: String(n) } });
      return { ended, held: () => fs.existsSync(`${held}.${n}`) };
    };
  }
  /** Holds the start at each step in turn, and lets `then` look at it. Each time, everything begins anew. */
  async function atEachStep(t, prepare, then) {
    const place = await withHelper(t, ['built-in']);
    const start = holds(place);
    const files = ['.gitconfig', OURS].map((name) => path.join(place.home, name));
    for (let n = 1; ; n += 1) {
      assert.ok(n < 60, 'a start comes to its end');
      fs.rmSync(path.dirname(files[1]), { recursive: true, force: true });
      fs.rmSync(files[0], { force: true });
      fs.rmSync(place.at('said', 'go-on'), { force: true });
      await prepare?.(place);
      const { held, ended } = start(n);
      let over = false;
      ended.then(async () => { await place.settled(); over = true; }).catch(() => {});
      await waitFor(() => held() || over, `the start to come to step ${n} or to its end`);
      if (!held()) {
        assert.ok(n > 1, 'a start that writes the settings has a step where it can be held');
        return;
      }
      await then(place, n, ended);
    }
  }

  for (const [what, prepare] of Object.entries({
    'the first start': null,
    'a start with a list from before, after which the person set "store",': async (place) => {
      await place.startAndSettle();
      await git(place, 'config', '--global', 'credential.helper', 'store');
    },
  })) {
    const first = (place) => ['', inImage(place, 'git-sign-in.sh'), 'built-in'];
    const whole = (place) => [...first(place), ...(prepare ? [{ theirs: 'store' }] : [])];

    long(`${what} is killed in the middle: git never sees half a list, and the next start makes it right`, async (t) => {
      await atEachStep(t, prepare, async (place, n) => {
        await place.stop();

        const now = JSON.stringify((await helpers(place)).filter((each) => each !== 'store')); // the person's own line can stand after ours still
        const good = [[], whole(place), ...(prepare ? [first(place)] : [])].map((each) => JSON.stringify(each));
        assert.ok(good.includes(now), `killed before step ${n}, git sees ${now}`);

        await place.startAndSettle();
        await assertOurs(place, whole(place).slice(2), `killed before step ${n}`);
      });
    });
  }

  long('two starts at the same time: the settings are as after one', async (t) => {
    await atEachStep(t, null, async (place, n, ended) => {
      const second = place.launch('bash', [place.script('start.sh')]);
      // It comes to its end while the first one stands, or waits for it. Nobody can see which, so it gets a moment.
      await Promise.race([second.ended, pause(1500, null, { ref: false })]);
      place.letGo('go-on');
      for (const each of [ended, second.ended]) assert.equal((await each).code, 0);
      await place.settled();

      await assertOurs(place, ['built-in'], `the first one was held before step ${n}`);
    });
  });
});
