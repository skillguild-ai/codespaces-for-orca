// Issue 7, task 7.2: the panel gives a bot the tools, and takes them back (interface 7.2, F, and 7.2b, 1). Seam:
// `createCore(...).botTools`, `.giveTools` and `.takeTools`. `orca` is a stand-in that keeps the tools of each
// bot; it refuses any other form of the three commands.
// Issue 53: no bot gets the path of a script that is not there or cannot work (at the end).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import { writeLauncher } from '../core/tool-launcher.js';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import { assertAnswers, lockFolder, namedIn, NO_RIGHTS, onlyThere, pretendBun, SERVER, writeHanging, writeProgram, writeSlow } from './helpers/tool-programs.js';
import { atEnd, botOf, everythingIn, failsWith, makeWorld, RANGER, settledOf, until } from './helpers/world.js';

const test = (name, work, options) => it(name, options, work);
const SCOUT = botOf('0a000000-0000-4000-8000-0000000000b2', 'Scout');
const FAR = botOf('77777777-0000-4000-8000-0000000000b2', 'Far', { server: { name: 'another computer' } });
/** Ours, when it is an own one of the bot: `make` puts in the command, which is the path of the launcher. */
const OURS = { name: 'codespaces', remote: false };
/** The same as an inherited one: of these Orca gives no command. */
const INHERITED = { name: 'codespaces' };
const OTHER = { name: 'something-else', detail: '/elsewhere/run', remote: false };

/** A world with these bots, where Ranger has `tools`: { own, inherited }, and with `stays` Orca changes nothing. `detail` can be a function of the launcher's path. */
async function make(t, tools = {}, { folder = 'records' } = {}) {
  const world = await makeWorld(t, { allows: [] });
  const recordsDir = path.join(world.root, folder);
  const launcher = path.join(recordsDir, 'bin', 'tools.sh');
  const own = tools.own?.map(({ detail = (path) => path, ...one }) => ({ ...one, detail: typeof detail === 'function' ? detail(launcher) : detail }));
  // As the worker does at its start.
  await writeLauncher({ dir: recordsDir, program: process.execPath, server: SERVER });
  world.change(({ orca }) => Object.assign(orca, { bots: [RANGER, SCOUT, FAR], tools: { [RANGER.id]: { ...tools, own }, [SCOUT.id]: { own: [OTHER] } } }));
  return {
    world,
    core: world.core({ recordsDir }),
    launcher,
    set: (change) => world.change(({ orca }) => { Object.assign(orca, change); }),
    ownOf: (bot) => world.change(({ orca }) => orca.tools[bot.id].own),
    namesOf: (bot) => world.change(({ orca }) => orca.tools[bot.id].own).map(({ name }) => name),
    /** What was asked about the tools of a bot: "look", "add" or "rm" for each call. */
    asked: () => world.journal().filter(({ command }) => command === 'bot tools').map(({ argv }) => (['add', 'rm'].includes(argv[2]) ? argv[2] : 'look')),
    added: () => world.journal().filter(({ argv, command }) => command === 'bot tools' && argv[2] === 'add').map(({ argv }) => argv),
  };
}

describe('the tools of a bot', { concurrency: 6 }, () => {
  test('look: its own, inherited ones that it really gets, or none; a tool with a like name is not ours', async (t) => {
    const like = { name: 'codespaces-old' };
    for (const [tools, expected] of [
      [{ own: [OTHER, OURS] }, { hasTools: true, isOwn: true }],
      [{ own: [OTHER], inherited: [INHERITED] }, { hasTools: true, isOwn: false }],
      [{ own: [OURS], inherited: [INHERITED] }, { hasTools: true, isOwn: true }],
      [{ own: [OTHER, like], inherited: [like] }, { hasTools: false, isOwn: false }],
      // The bot gets none of the inherited ones then.
      [{ own: [OTHER], inherited: [INHERITED], hostMcpServers: false }, { hasTools: false, isOwn: false }],
      [{ own: [OURS], inherited: [INHERITED], hostMcpServers: false }, { hasTools: true, isOwn: true }],
      [{ own: [OTHER], inherited: [INHERITED], hostMcpServers: true }, { hasTools: true, isOwn: false }],
    ]) {
      const { core, asked } = await make(t, tools);
      assert.deepEqual(await core.botTools(RANGER.id), expected, inspect(tools));
      assert.deepEqual(asked(), ['look']);
    }
  });

  test('look: an answer without the lists is no "none"', async (t) => {
    const { core, set } = await make(t);
    set({ says: { 'bot tools': '{"id":"made-up","ok":true,"result":{}}' } });
    await failsWith(core.botTools(RANGER.id), 'orca-failed');
  });

  test('give: the launcher under its name, to this bot only, and the answer is what Orca says after it; a second time nothing is added', async (t) => {
    const { core, launcher, added, asked, namesOf } = await make(t, { own: [OTHER] });
    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    assert.deepEqual(namesOf(RANGER), ['something-else', 'codespaces']);
    assert.deepEqual(namesOf(SCOUT), ['something-else']);
    assert.equal(added()[0][3], launcher, 'a path that needs no quotes');
    assert.equal(asked().at(-1), 'look', 'asked after the change');

    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    assert.equal(added().length, 1);
  });

  test('give: a bot that inherits them has them already; one that does not get the inherited ones needs its own', async (t) => {
    const inherits = await make(t, { inherited: [INHERITED] });
    assert.deepEqual(await inherits.core.giveTools(RANGER.id), { hasTools: true, isOwn: false });
    assert.deepEqual(inherits.added(), []);
    const without = await make(t, { inherited: [INHERITED], hostMcpServers: false });
    assert.deepEqual(await without.core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    assert.equal(without.added().length, 1);
  });

  test('a path that a shell would take apart: quoted for Orca, so that a shell reads the path again, and known as ours without the quotes', async (t) => {
    const { core, launcher, added, ownOf } = await make(t, {}, { folder: 'records of "$HOME" `me`' });
    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    const read = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${added()[0][3]}`], { encoding: 'utf8' });
    assert.equal(read, `${launcher}\n`);
    assert.equal(ownOf(RANGER)[0].detail, launcher, 'as Orca keeps it');
    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    assert.equal(added().length, 1, 'not a second time');
    assert.deepEqual(await core.takeTools(RANGER.id), { hasTools: false, isOwn: false });
  });

  // What a person can have under our name. MARK stands for what may come out nowhere.
  const MARK = 'zebra-secret-word';
  const NOT_OURS = {
    'another command': `/elsewhere/tools.sh --key ${MARK}`,
    'our launcher with an argument': (launcher) => `${launcher} ${MARK}`,
    'our launcher behind another program': (launcher) => `/bin/${MARK} ${launcher}`,
    'an address': `https://tools.example/${MARK}/bin/tools.sh`,
    'no command that Orca tells': null,
  };

  test('a tool of the person with our name: the bot does not have ours, also when it inherits them', async (t) => {
    for (const [what, detail] of Object.entries(NOT_OURS)) {
      for (const inherited of [[], [INHERITED]]) {
        const { core } = await make(t, { own: [OTHER, { ...OURS, detail }], inherited });
        assert.deepEqual(await core.botTools(RANGER.id), { hasTools: false, isOwn: false }, what);
      }
    }
  });

  test('a tool of the person with our name: giving says that the name is taken, taking does nothing, and the tool stays', async (t) => {
    for (const [what, detail] of Object.entries(NOT_OURS)) {
      const { core, asked, ownOf } = await make(t, { own: [OTHER, { ...OURS, detail }], inherited: [INHERITED] });
      const before = ownOf(RANGER);
      const error = await failsWith(core.giveTools(RANGER.id), 'name-taken');
      for (const word of ['Ranger', 'codespaces']) assert.ok(error.what.includes(word), `${word} in: ${error.what}`);
      assert.doesNotMatch(everythingIn(error), new RegExp(MARK), `${what}: its command is told to nobody`);
      assert.deepEqual(await core.takeTools(RANGER.id), { hasTools: false, isOwn: false }, what);
      assert.deepEqual(ownOf(RANGER), before, what);
      assert.deepEqual(asked().filter((one) => one !== 'look'), [], `${what}: nothing is added or removed`);
    }
  });

  test('an answer of Orca that cannot be read: its commands are in no error', async (t) => {
    const { core, set } = await make(t);
    set({ says: { 'bot tools': `${MARK} {"ok":true,"result":{"own":[{"name":"codespaces","detail":"${MARK}"}]}}` } });
    for (const method of ['botTools', 'giveTools', 'takeTools']) {
      const error = await core[method](RANGER.id).then((answer) => assert.fail(`${method} gave ${inspect(answer)}`), (failed) => failed);
      assert.equal(error.code, 'orca-failed', error.message);
      assert.doesNotMatch(everythingIn(error), new RegExp(MARK.slice(0, 5)), method);
    }
  });

  test('take: only ours goes, the others stay, and a bot that has none is left alone', async (t) => {
    const { core, asked, namesOf } = await make(t, { own: [OTHER, OURS] });
    assert.deepEqual(await core.takeTools(RANGER.id), { hasTools: false, isOwn: false });
    assert.deepEqual(namesOf(RANGER), ['something-else']);
    assert.equal(asked().at(-1), 'look', 'asked after the change');
    assert.deepEqual(await core.takeTools(RANGER.id), { hasTools: false, isOwn: false });
    assert.equal(asked().filter((what) => what === 'rm').length, 1);
  });

  test('Orca says yes and nothing changed, or it says no: never told as done, and the finished command is given', async (t) => {
    const add = (launcher) => ['orca bot tools add', launcher, '--name codespaces', RANGER.id];
    const remove = () => ['orca bot tools rm codespaces', RANGER.id];
    for (const [method, own, command, words] of [['giveTools', [], 'add', add], ['takeTools', [OURS], 'rm', remove]]) {
      for (const [how, stays, fails] of [['said yes', true, null], ['said no', false, `bot tools ${command}`]]) {
        const { core, launcher, asked, set } = await make(t, { own, stays });
        set({ fails });
        const { next } = await failsWith(core[method](RANGER.id), 'tools-not-changed');
        for (const part of words(launcher)) assert.ok(next.includes(part), `${method}, Orca ${how}: "${part}" in: ${next}`);
        assert.equal(asked().filter((what) => what === command).length, 1, 'tried once');
      }
    }
  });

  test('take: a bot that goes on inheriting them still has them, and that is not told as done', async (t) => {
    const { core } = await make(t, { own: [OURS], inherited: [INHERITED] });
    await failsWith(core.takeTools(RANGER.id), 'tools-not-changed');
  });

  test('the answer to a change is lost on the way: what Orca says after it counts', async (t) => {
    const { core, set } = await make(t);
    set({ loses: 'bot tools add' });
    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    set({ loses: 'bot tools rm' });
    assert.deepEqual(await core.takeTools(RANGER.id), { hasTools: false, isOwn: false });
  });

  test('a bot that is not of this computer: refused, and nothing is asked about its tools', async (t) => {
    const { core, asked } = await make(t);
    for (const id of [FAR.id, 'ffffffff-0000-4000-8000-0000000000b2', 'Ranger', '--help', '', undefined, null]) {
      for (const method of ['botTools', 'giveTools', 'takeTools']) await failsWith(core[method](id), 'bad-bot');
    }
    assert.deepEqual(asked(), []);
  });
});

// One after the other: they change what the whole process finds.
describe('the tools of a bot, when the script that starts them is missing', () => {
  /** As `make`, with an empty folder as the PATH. `addNode` puts a Node there that can run the server. */
  async function makeAlone(t, tools, engine = 'Bun') {
    const place = await make(t, tools);
    const folder = path.join(place.world.root, 'on the path');
    fs.mkdirSync(folder);
    onlyThere(t, { PATH: [folder] });
    if (engine === 'Bun') pretendBun(t);
    return { ...place, home: path.join(place.world.root, 'home of a chat'), addNode: () => writeProgram(path.join(folder, 'node'), 'node') };
  }
  const textsOf = ({ what, state, next }) => ({ what, state, next });

  test('no program can run the server: the look tells the trouble and what helps, and giving is refused with the same and asks Orca for no change', async (t) => {
    const cases = {
      'no script': ({ launcher }) => fs.rmSync(launcher),
      'its server is gone': ({ world, launcher }) =>
        writeLauncher({ dir: path.join(launcher, '..', '..'), program: process.execPath, server: path.join(world.root, 'gone.js') }),
      'its program is gone': ({ world, launcher }) =>
        writeLauncher({ dir: path.join(launcher, '..', '..'), program: path.join(world.root, 'gone'), server: SERVER }),
    };
    for (const [what, breakIt] of Object.entries(cases)) {
      const place = await makeAlone(t, { own: [OTHER] });
      const { core, asked, namesOf } = place;
      await breakIt(place);
      const { trouble, ...rest } = await core.botTools(RANGER.id);
      assert.deepEqual(rest, { hasTools: false, isOwn: false }, what);
      for (const part of ['what', 'state', 'next']) assert.match(String(trouble?.[part] ?? ''), /\w+ \w+/, `${what}: the trouble says "${part}"`);
      assert.match(trouble.next, /\bNode\b/, what);

      const error = await failsWith(core.giveTools(RANGER.id), 'no-tool-program');
      assert.deepEqual(textsOf(error), textsOf(trouble), `${what}: so that the panel can show it once`);
      assert.deepEqual(asked().filter((one) => one !== 'look'), [], what);
      assert.deepEqual(namesOf(RANGER), ['something-else'], what);
    }
  });

  test('no program can run the server: a bot that has the tools can still give them back', async (t) => {
    const { core, launcher, namesOf } = await makeAlone(t, { own: [OTHER, OURS] });
    fs.rmSync(launcher);
    const { trouble, ...rest } = await core.botTools(RANGER.id);
    assert.deepEqual(rest, { hasTools: true, isOwn: true });
    assert.ok(trouble, 'the trouble is told of this bot too');
    const { hasTools, isOwn } = await core.takeTools(RANGER.id);
    assert.deepEqual([hasTools, isOwn, namesOf(RANGER)], [false, false, ['something-else']]);
  });

  test('a program is there, in Node and in Bun: the look and the giving each write the script first, and it works', async (t) => {
    for (const engine of ['Node', 'Bun']) {
      for (const [method, expected] of [['botTools', { hasTools: false, isOwn: false }], ['giveTools', { hasTools: true, isOwn: true }]]) {
        const what = `${method} in ${engine}`;
        const { core, launcher, home, addNode } = await makeAlone(t, {}, engine);
        const node = engine === 'Bun' ? addNode() : process.execPath;
        fs.rmSync(launcher);
        assert.deepEqual(await core[method](RANGER.id), expected, what);
        assert.deepEqual(namedIn(launcher), { program: node, server: SERVER }, what);
        await assertAnswers(launcher, home);
      }
    }
  });

  test('somebody installs Node after the trouble was told: giving works then, and the trouble is over', async (t) => {
    const { core, launcher, home, addNode, ownOf } = await makeAlone(t, { own: [] });
    fs.rmSync(launcher);
    assert.ok((await core.botTools(RANGER.id)).trouble, 'the trouble before');
    addNode();
    assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true });
    assert.equal(ownOf(RANGER)[0].detail, launcher);
    await assertAnswers(launcher, home);
    assert.deepEqual(await core.botTools(RANGER.id), { hasTools: true, isOwn: true });
  });

  test('in Bun, a program that never answers nor ends is stopped and passed over within some seconds, and the next Node is taken', async (t) => {
    const { world, core, launcher, home, addNode } = await makeAlone(t);
    const node = addNode();
    const first = path.join(world.root, 'first on the path');
    const hanging = writeHanging(t, path.join(first, 'node'));
    onlyThere(t, { PATH: [first, path.dirname(node)] });
    fs.rmSync(launcher);
    const clock = stopTimers(t);

    let answer;
    // Also when an assertion fails here: the end of the test waits on timers that must go again.
    try {
      const looking = core.botTools(RANGER.id);
      const ended = settledOf(looking);
      await untilInRealTime(() => hanging.started().length > 0 || ended(), 'the program that hangs to be tried');
      assert.equal(ended(), false, 'no answer while it hangs');
      // The one tick fires a shorter limit too, and the next program runs on a clock that stands: so the limits set are counted.
      assert.equal(clock.timesSet(5_000), 1, 'the program that hangs has five seconds to answer');
      // The seconds that the name of the test allows: 5, the time that a program has to answer.
      clock.tick(5_000);
      answer = await looking;
      assert.equal(clock.timesSet(5_000), 2, 'the next program has its own five seconds too');
    } finally {
      clock.letGo();
    }
    assert.deepEqual(answer, { hasTools: false, isOwn: false });
    assert.ok(hanging.started().length > 0, 'it was tried');
    assert.equal(namedIn(launcher)?.program, node);
    await assertAnswers(launcher, home);
    await until(() => hanging.alive().length === 0, 'the end of the program that was passed over');
  });

  test('in Node, the program of the worker is gone while it runs: the look tells the trouble and to start Orca again, giving is refused with the same, and no script names what is gone', async (t) => {
    const { world, core, launcher, asked, namesOf } = await makeAlone(t, { own: [OTHER] }, 'Node');
    fs.rmSync(launcher);
    const { execPath } = process;
    atEnd(t, () => { process.execPath = execPath; });
    process.execPath = path.join(world.root, 'moved away', 'Orca');

    const { trouble, ...rest } = await core.botTools(RANGER.id);
    assert.deepEqual(rest, { hasTools: false, isOwn: false });
    for (const part of ['what', 'state', 'next']) assert.match(String(trouble?.[part] ?? ''), /\w+ \w+/, `the trouble says "${part}"`);
    for (const word of [/\b(?:re)?start\b/i, /\bOrca\b/]) assert.match(trouble.next, word);

    const error = await failsWith(core.giveTools(RANGER.id), 'no-tool-program');
    assert.deepEqual(textsOf(error), textsOf(trouble));
    assert.deepEqual(asked().filter((one) => one !== 'look'), []);
    assert.deepEqual(namesOf(RANGER), ['something-else']);
    assert.ok(!fs.existsSync(launcher), 'no script was written');
  });

  test('in Bun, two questions at the same time make one search: each program is started once, and both get their answer', async (t) => {
    const { world, core, launcher, home } = await makeAlone(t);
    const [bad, good] = ['bad', 'good'].map((name) => path.join(world.root, name, 'node'));
    const starts = [writeSlow(bad, 'has no node:sqlite'), writeSlow(good, 'node')];
    onlyThere(t, { PATH: [bad, good].map((file) => path.dirname(file)) });
    fs.rmSync(launcher);
    const other = world.core({ recordsDir: path.join(launcher, '..', '..') });
    const answers = await Promise.all([core.botTools(SCOUT.id), other.giveTools(RANGER.id)]);
    assert.deepEqual(answers, [{ hasTools: false, isOwn: false }, { hasTools: true, isOwn: true }]);
    assert.deepEqual(starts.map((count) => count()), [1, 1], 'how often each was started');
    assert.equal(namedIn(launcher)?.program, good);
    await assertAnswers(launcher, home);
  });

  test('the folder of the script cannot be written: the trouble names the script and the reason, and no file of a moment; giving is refused with the same and asks Orca for no change', async (t) => {
    const { core, launcher, asked } = await makeAlone(t, { own: [OTHER] }, 'Node');
    fs.rmSync(launcher);
    lockFolder(t, path.dirname(launcher));
    const { trouble } = await core.botTools(RANGER.id);
    for (const word of [launcher, 'EACCES']) assert.ok(trouble?.what.includes(word), `"${word}" in: ${trouble?.what}`);
    const rest = Object.values(trouble).join(' ').replaceAll(launcher, '');
    assert.ok(!rest.includes(`${path.dirname(launcher)}/`), `no other file of that folder in: ${rest}`);

    const error = await core.giveTools(RANGER.id).then((answer) => assert.fail(`it gave ${inspect(answer)}`), (failed) => failed);
    assert.deepEqual(textsOf(error), textsOf(trouble));
    assert.deepEqual(asked().filter((one) => one !== 'look'), []);
  }, { skip: NO_RIGHTS });

  test('a script that lost its right to be started: the look writes it anew, and it works', async (t) => {
    const { core, launcher, home } = await makeAlone(t, {}, 'Node');
    fs.chmodSync(launcher, 0o600);
    assert.deepEqual(await core.botTools(RANGER.id), { hasTools: false, isOwn: false });
    assert.equal((fs.statSync(launcher).mode & 0o777).toString(8), '700');
    await assertAnswers(launcher, home);
  });

  test('a script whose program and server lie in a folder with a line break in its name works: the look leaves it as it is', async (t) => {
    const { world, core, launcher } = await makeAlone(t, {}, 'Node');
    const folder = path.join(world.root, 'two\nlines');
    const program = writeProgram(path.join(folder, 'program'), 'node');
    const server = path.join(folder, 'server.js');
    fs.writeFileSync(server, '');
    await writeLauncher({ dir: path.join(launcher, '..', '..'), program, server });
    const before = fs.readFileSync(launcher, 'utf8');
    assert.deepEqual(await core.botTools(RANGER.id), { hasTools: false, isOwn: false });
    assert.equal(fs.readFileSync(launcher, 'utf8'), before);
  });
});

// Issue 14: looking at or changing a bot's tools while another change for that same bot is still running.
describe('the tools of a bot, when calls overlap', { concurrency: 4 }, () => {
  const orcaSpawnWatchers = new Set();
  let originalChildSpawn = null;

  const kindOf = (argv) => {
    const words = argv.slice(0, 3).filter((word) => !word.startsWith('-'));
    if (words[0] === 'bot' && words[1] === 'tools' && ['add', 'rm'].includes(words[2])) return `bot tools ${words[2]}`;
    return words.slice(0, 2).join(' ');
  };
  const botOfArgv = (argv) => {
    const i = argv.indexOf('--bot');
    return i >= 0 ? argv[i + 1] : null;
  };

  /**
   * Observes every `orca` child process started and closed by the parent process for this test's
   * `world.orca`, so ordering is recorded at spawn time even if a child starts logging late.
   */
  function watchOrcaSpawns(t, orcaBin) {
    let seq = 0;
    const calls = [];
    const notify = (child, options) => {
      if (options?.file !== orcaBin) return null;
      const argv = Array.isArray(options?.args) ? options.args.slice(1) : [];
      const call = { id: calls.length + 1, argv, kind: kindOf(argv), bot: botOfArgv(argv), startSeq: ++seq, endSeq: null };
      calls.push(call);
      return () => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          call.endSeq = ++seq;
        };
        child.once('close', finish);
        child.once('error', finish);
      };
    };
    if (orcaSpawnWatchers.size === 0) {
      const baseSpawn = ChildProcess.prototype.spawn;
      originalChildSpawn = baseSpawn;
      ChildProcess.prototype.spawn = function spawn(options) {
        const after = [];
        for (const watcher of orcaSpawnWatchers) {
          const attach = watcher(this, options);
          if (attach) after.push(attach);
        }
        const result = baseSpawn.call(this, options);
        for (const attach of after) attach();
        return result;
      };
    }
    orcaSpawnWatchers.add(notify);
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      orcaSpawnWatchers.delete(notify);
      if (orcaSpawnWatchers.size === 0 && originalChildSpawn) {
        ChildProcess.prototype.spawn = originalChildSpawn;
        originalChildSpawn = null;
      }
    };
    atEnd(t, stop);
    return { calls, seq: () => seq, stop };
  }

  /** Controlled hold gate backed by a promise, so the test releases the held `orca` call explicitly. */
  function holdAt(world, point, trace) {
    world.change((state) => { state.holdAt = point; });
    const gate = Promise.withResolvers();
    let released = false;
    let releasedSeq = null;
    const done = gate.promise.then(() => {
      releasedSeq = trace.seq();
      world.release(point);
    });
    return {
      reached: (caller) => world.reached(point, caller),
      release: async () => {
        if (!released) {
          released = true;
          gate.resolve();
        }
        await done;
      },
      releasedSeq: () => releasedSeq,
    };
  }

  const flush = () => new Promise((resolve) => setImmediate(resolve));

  const describeCalls = (calls) =>
    calls.map((c, i) => `#${i} ${c.kind}${c.bot ? `(${c.bot === RANGER.id ? 'Ranger' : c.bot === SCOUT.id ? 'Scout' : c.bot})` : ''} [${c.startSeq}..${c.endSeq}]`).join(', ');

  function assertStrictOrder(calls, expectedKinds, label) {
    assert.deepEqual(
      calls.map((c) => c.kind),
      expectedKinds,
      `${label}: orca call order was [${describeCalls(calls)}]`,
    );
    for (let i = 0; i < calls.length; i += 1) {
      assert.ok(calls[i].endSeq !== null, `${label}: call #${i} (${calls[i].kind}) did not close: [${describeCalls(calls)}]`);
      if (i > 0) {
        assert.ok(
          calls[i - 1].endSeq < calls[i].startSeq,
          `${label}: call #${i} (${calls[i].kind}, start=${calls[i].startSeq}) started before call #${i - 1} (${calls[i - 1].kind}, end=${calls[i - 1].endSeq}) finished: [${describeCalls(calls)}]`,
        );
      }
    }
  }

  test('while giving the tools is under way, asking for the same bot waits and gives the new state, also across two cores', async (t) => {
    for (const point of ['orca bot list', 'orca bot tools', 'orca bot tools add']) {
      for (const shareCore of [true, false]) {
        const label = `${point} (${shareCore ? 'same core' : 'two cores'})`;
        const { world, core } = await make(t, { own: [OTHER] });
        const other = shareCore ? core : world.core({ recordsDir: world.recordsDir });
        const trace = watchOrcaSpawns(t, world.orca);
        const hold = holdAt(world, point, trace);
        const giving = core.giveTools(RANGER.id);
        let settledBeforeRelease = false;
        let released = false;
        let looking;
        try {
          await hold.reached(giving);
          looking = other.botTools(RANGER.id).then((answer) => {
            if (!released) settledBeforeRelease = true;
            return answer;
          });
          await flush();
        } finally {
          released = true;
          await hold.release();
        }
        assert.deepEqual(await giving, { hasTools: true, isOwn: true }, `${label}: giveTools`);
        assert.deepEqual(await looking, { hasTools: true, isOwn: true }, `${label}: botTools`);
        assert.equal(settledBeforeRelease, false, `${label}: look waited for giveTools to finish`);
        assertStrictOrder(trace.calls, ['bot list', 'bot tools', 'bot tools add', 'bot tools', 'bot list', 'bot tools'], label);
        assert.equal(trace.calls[3].bot, RANGER.id, `${label}: giveTools final read is for Ranger`);
        assert.ok(trace.calls[3].endSeq < trace.calls[4].startSeq, `${label}: giveTools final read ended before look began`);
        assert.ok(trace.calls[4].startSeq > hold.releasedSeq(), `${label}: look did not start orca before release`);
        trace.stop();
      }
    }
  });

  test('while taking the tools back is under way, asking for the same bot waits and gives the new state, also across two cores', async (t) => {
    for (const point of ['orca bot list', 'orca bot tools', 'orca bot tools rm']) {
      for (const shareCore of [true, false]) {
        const label = `${point} (${shareCore ? 'same core' : 'two cores'})`;
        const { world, core } = await make(t, { own: [OTHER, OURS] });
        const other = shareCore ? core : world.core({ recordsDir: world.recordsDir });
        const trace = watchOrcaSpawns(t, world.orca);
        const hold = holdAt(world, point, trace);
        const taking = core.takeTools(RANGER.id);
        let settledBeforeRelease = false;
        let released = false;
        let looking;
        try {
          await hold.reached(taking);
          looking = other.botTools(RANGER.id).then((answer) => {
            if (!released) settledBeforeRelease = true;
            return answer;
          });
          await flush();
        } finally {
          released = true;
          await hold.release();
        }
        assert.deepEqual(await taking, { hasTools: false, isOwn: false }, `${label}: takeTools`);
        assert.deepEqual(await looking, { hasTools: false, isOwn: false }, `${label}: botTools`);
        assert.equal(settledBeforeRelease, false, `${label}: look waited for takeTools to finish`);
        assertStrictOrder(trace.calls, ['bot list', 'bot tools', 'bot tools rm', 'bot tools', 'bot list', 'bot tools'], label);
        assert.equal(trace.calls[3].bot, RANGER.id, `${label}: takeTools final read is for Ranger`);
        assert.ok(trace.calls[3].endSeq < trace.calls[4].startSeq, `${label}: takeTools final read ended before look began`);
        assert.ok(trace.calls[4].startSeq > hold.releasedSeq(), `${label}: look did not start orca before release`);
        trace.stop();
      }
    }
  });

  test('when giving fails while another look waits for the same bot, giving fails as before, the look still gives the real state, and later calls work', async (t) => {
    const cases = [
      {
        label: 'name-taken',
        tools: { own: [OTHER, { ...OURS, detail: '/elsewhere/tools.sh' }] },
        point: 'orca bot tools',
        code: 'name-taken',
        expectedCalls: ['bot list', 'bot tools', 'bot list', 'bot tools'],
        lookStartsAt: 2,
        setup: () => {},
        after: async ({ core }) => {
          assert.deepEqual(await core.botTools(RANGER.id), { hasTools: false, isOwn: false }, 'name-taken: later look');
        },
      },
      {
        label: 'tools-not-changed',
        tools: { own: [OTHER] },
        point: 'orca bot tools add',
        code: 'tools-not-changed',
        expectedCalls: ['bot list', 'bot tools', 'bot tools add', 'bot tools', 'bot list', 'bot tools'],
        lookStartsAt: 4,
        setup: ({ set }) => set({ fails: 'bot tools add' }),
        after: async ({ core, set }) => {
          set({ fails: null });
          assert.deepEqual(await core.giveTools(RANGER.id), { hasTools: true, isOwn: true }, 'tools-not-changed: later giveTools');
        },
      },
    ];
    for (const one of cases) {
      const place = await make(t, one.tools);
      const { world, core } = place;
      const other = world.core({ recordsDir: world.recordsDir });
      one.setup(place);
      const trace = watchOrcaSpawns(t, world.orca);
      const hold = holdAt(world, one.point, trace);
      const giving = core.giveTools(RANGER.id);
      const givingFailure = failsWith(giving, one.code);
      let settledBeforeRelease = false;
      let released = false;
      let looking;
      try {
        await hold.reached(giving.catch(() => {}));
        looking = other.botTools(RANGER.id).then((answer) => {
          if (!released) settledBeforeRelease = true;
          return answer;
        });
        await flush();
      } finally {
        released = true;
        await hold.release();
      }
      await givingFailure;
      assert.deepEqual(await looking, { hasTools: false, isOwn: false }, `${one.label}: waiting look resolves cleanly`);
      assert.equal(settledBeforeRelease, false, `${one.label}: look waited for failing giveTools`);
      assertStrictOrder(trace.calls, one.expectedCalls, one.label);
      assert.ok(
        trace.calls[one.lookStartsAt - 1].endSeq < trace.calls[one.lookStartsAt].startSeq,
        `${one.label}: failing giveTools finished before waiting look began`,
      );
      assert.ok(trace.calls[one.lookStartsAt].startSeq > hold.releasedSeq(), `${one.label}: look did not start orca before release`);
      trace.stop();
      await one.after(place);
    }
  });

  test('two calls to give the tools to the same bot at the same time do not race and add them once', async (t) => {
    for (const shareCore of [true, false]) {
      const label = shareCore ? 'same core' : 'two cores';
      const { world, core, added, namesOf } = await make(t, { own: [OTHER] });
      const other = shareCore ? core : world.core({ recordsDir: world.recordsDir });
      const trace = watchOrcaSpawns(t, world.orca);
      const hold = holdAt(world, 'orca bot tools add', trace);
      const first = core.giveTools(RANGER.id);
      let second;
      try {
        await hold.reached(first);
        second = other.giveTools(RANGER.id);
        await flush();
      } finally {
        await hold.release();
      }
      assert.deepEqual(await Promise.all([first, second]), [{ hasTools: true, isOwn: true }, { hasTools: true, isOwn: true }], label);
      assert.equal(added().length, 1, `${label}: added only once`);
      assert.deepEqual(namesOf(RANGER), ['something-else', 'codespaces'], label);
      assertStrictOrder(trace.calls, ['bot list', 'bot tools', 'bot tools add', 'bot tools', 'bot list', 'bot tools'], label);
      assert.ok(trace.calls[3].endSeq < trace.calls[4].startSeq, `${label}: first giveTools final read ended before second giveTools began`);
      assert.ok(trace.calls[4].startSeq > hold.releasedSeq(), `${label}: second giveTools did not start orca before release`);
      trace.stop();
    }
  });

  test('giving the tools and then taking them back on the same bot run in order and leave them taken back', async (t) => {
    for (const point of ['orca bot list', 'orca bot tools add']) {
      const { world, core, namesOf } = await make(t, { own: [OTHER] });
      const trace = watchOrcaSpawns(t, world.orca);
      const hold = holdAt(world, point, trace);
      const giving = core.giveTools(RANGER.id);
      let takingSettledBeforeRelease = false;
      let released = false;
      let taking;
      try {
        await hold.reached(giving);
        taking = core.takeTools(RANGER.id).then((answer) => {
          if (!released) takingSettledBeforeRelease = true;
          return answer;
        });
        await flush();
      } finally {
        released = true;
        await hold.release();
      }
      assert.deepEqual(await giving, { hasTools: true, isOwn: true }, `${point}: giveTools`);
      assert.deepEqual(await taking, { hasTools: false, isOwn: false }, `${point}: takeTools`);
      assert.equal(takingSettledBeforeRelease, false, `${point}: takeTools waited for giveTools`);
      assertStrictOrder(
        trace.calls,
        ['bot list', 'bot tools', 'bot tools add', 'bot tools', 'bot list', 'bot tools', 'bot tools rm', 'bot tools'],
        point,
      );
      assert.ok(trace.calls[3].endSeq < trace.calls[4].startSeq, `${point}: giveTools final read ended before takeTools began`);
      assert.ok(trace.calls[4].startSeq > hold.releasedSeq(), `${point}: takeTools did not start orca before release`);
      trace.stop();
      assert.deepEqual(await core.botTools(RANGER.id), { hasTools: false, isOwn: false }, `${point}: final botTools`);
      assert.deepEqual(namesOf(RANGER), ['something-else'], `${point}: final tools`);
    }
  });

  test('three overlapping calls on the same bot stay serialized when the first finishes while the second is still running', async (t) => {
    const { world, core } = await make(t, { own: [OTHER] });
    const trace = watchOrcaSpawns(t, world.orca);
    const holdFirst = holdAt(world, 'orca bot tools', trace);
    let holdSecond = null;
    const firstLook = core.botTools(RANGER.id);
    let giving;
    let thirdLook;
    let givingSettledEarly = false;
    let thirdSettledEarly = false;
    let firstReleased = false;
    let secondReleased = false;
    try {
      await holdFirst.reached(firstLook);
      giving = core.giveTools(RANGER.id).then((answer) => {
        if (!firstReleased) givingSettledEarly = true;
        return answer;
      });
      await flush();

      holdSecond = holdAt(world, 'orca bot tools add', trace);
      firstReleased = true;
      await holdFirst.release();
      assert.deepEqual(await firstLook, { hasTools: false, isOwn: false }, 'call 1: initial look');

      await holdSecond.reached(giving);
      thirdLook = core.botTools(RANGER.id).then((answer) => {
        if (!secondReleased) thirdSettledEarly = true;
        return answer;
      });
      await flush();
    } finally {
      firstReleased = true;
      secondReleased = true;
      await holdFirst.release();
      if (holdSecond) await holdSecond.release();
    }
    assert.deepEqual(await giving, { hasTools: true, isOwn: true }, 'call 2: giveTools');
    assert.deepEqual(await thirdLook, { hasTools: true, isOwn: true }, 'call 3: trailing look');
    assert.equal(givingSettledEarly, false, 'call 2 waited for call 1');
    assert.equal(thirdSettledEarly, false, 'call 3 waited for call 2');
    assertStrictOrder(
      trace.calls,
      ['bot list', 'bot tools', 'bot list', 'bot tools', 'bot tools add', 'bot tools', 'bot list', 'bot tools'],
      'three overlapping calls',
    );
    assert.ok(trace.calls[1].endSeq < trace.calls[2].startSeq, 'call 1 finished before call 2 began');
    assert.ok(trace.calls[2].startSeq > holdFirst.releasedSeq(), 'call 2 did not start orca before call 1 was released');
    assert.equal(trace.calls[5].bot, RANGER.id, 'call 2 final read is for Ranger');
    assert.ok(trace.calls[5].endSeq < trace.calls[6].startSeq, 'call 2 final read ended before call 3 began');
    assert.ok(trace.calls[6].startSeq > holdSecond.releasedSeq(), 'call 3 did not start orca before call 2 was released');
    trace.stop();
  });

  test('while giving the tools to one bot is held, asking for another bot answers at once with its own state', async (t) => {
    for (const point of ['orca bot list', 'orca bot tools add']) {
      const { world, core, launcher } = await make(t, { own: [OTHER] });
      world.change(({ orca }) => {
        orca.tools[SCOUT.id] = { own: [OTHER, { ...OURS, detail: launcher }] };
      });
      const trace = watchOrcaSpawns(t, world.orca);
      const hold = holdAt(world, point, trace);
      let givingSettled = false;
      const giving = core.giveTools(RANGER.id).then((answer) => {
        givingSettled = true;
        return answer;
      });
      try {
        await hold.reached(giving);
        const scout = await core.botTools(SCOUT.id);
        assert.deepEqual(scout, { hasTools: true, isOwn: true }, `${point}: Scout answered with its own state`);
        assert.equal(givingSettled, false, `${point}: Ranger was still held when Scout answered`);
      } finally {
        await hold.release();
      }
      assert.deepEqual(await giving, { hasTools: true, isOwn: true }, `${point}: Ranger finished after release`);
      const heldCall = trace.calls.find((c) => `orca ${c.kind}` === point);
      const scoutLook = trace.calls.find((c) => c.kind === 'bot tools' && c.bot === SCOUT.id);
      assert.ok(heldCall && scoutLook, `${point}: both held Ranger call and Scout look were observed`);
      assert.ok(scoutLook.endSeq < heldCall.endSeq, `${point}: Scout look completed while Ranger was still held`);
      trace.stop();
    }
  });
});
