// Issue 55, point 1: a setting of the person that hurts the connection (spec connection, "The person's SSH
// configuration stays theirs": it is looked at again after each change of the file). What the plugin opens itself
// refuses before anything connects. Orca's own new connections go through bin/connect.sh, which goes on only when a
// core found the settings good since the file last changed, so it refuses at once, and the round opens the way again.
// Seams: the calls of `createCore(...)`, and the copy of the script in the folder of the records, run with its record
// as ssh runs it. `ssh -G` is real. No test knows how the script is told: one core does it, and what the others and
// the script then do is looked at. Which settings hurt, and which place is named, has its own tests (core-connection),
// and so has a click on Start (core-start-with-entry).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { assertPlan, makeOwn, test, YES } from './helpers/change-place.js';
import { CKSUM_FAILS, folderWithCksum, SCRIPT } from './helpers/connection-place.js';
import { assertNews, makeNewsPlace } from './helpers/news-place.js';
import { allBytesIn, atEnd, failsWith, MINUTE, until } from './helpers/world.js';

const HOST = 'cs-one';
const FORWARD = '  RemoteForward 9000 localhost:9000';
const HURTS = `\nHost *\n${FORWARD}\n`;
const HARMLESS = '\nHost *\n  SendEnv LANG LC_*\n  ServerAliveInterval 60\n  IdentityFile /tmp/mine\n';
const HARMLESS_TOO = HARMLESS.replace(' 60', ' 61'); // of the same length
/** Of the person, and nobody else's business. */
const VALUE = 'the-words-of-the-person';
const HURTS_WITH_VALUE = `\nHost *\n  SetEnv MY_SECRET=${VALUE}\n`;

const withoutItsEnd = (text) => text.replace(/^# <<< codespaces-for-orca .*\n/m, '');
const unreadable = (text) => `${text}\nHost work\n  NoSuchSetting yes\n`;

/** From here to the end of the test the programs in this folder come first, for all of this process. Gives the way back. */
function comesFirst(t, folder) {
  const { PATH } = process.env;
  const back = () => { process.env.PATH = PATH; };
  t.after(back);
  process.env.PATH = `${folder}:${PATH}`;
  return back;
}

/** The SSH configuration of a world, with its present text as the good one. */
function configOf({ sshConfig }) {
  const good = fs.readFileSync(sshConfig, 'utf8');
  return {
    good,
    write: (text) => fs.writeFileSync(sshConfig, text),
    /** The text names the file, and the line where this stands now. */
    isNamed(text, line, what, file = sshConfig) {
      const number = fs.readFileSync(file, 'utf8').split('\n').indexOf(line) + 1;
      assert.ok(number > 0, `the line stands in the file: ${line}`);
      assert.ok(text.includes(file), `${what} names the file: ${text}`);
      assert.match(text, new RegExp(`\\bline ${number}\\b`), `${what} names the line`);
    },
  };
}

// ---- What the plugin opens itself

/** An own that is on, with its entry. A look on it cannot connect: how often one was tried is what counts. */
async function makeOn(t, allows) {
  const own = await makeOwn(t, { allows });
  const { world, id, name } = own;
  fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
  await world.core().connection.add({ id, name, host: HOST });
  const core = world.core();
  return Object.assign(own, { core, config: configOf(world), options: { connection: core.connectionTo(HOST) } });
}

/** The plan says that it could not look, and why, and after the yes the Codespace is deleted. Nothing connects. */
async function isDeletedUnseen({ world, core, name, options, onGitHub }, ...facts) {
  const plan = assertPlan(await core.planDelete(name, options));
  assert.deepEqual([plan.looked, plan.look, world.looks()], ['failed', null, []]);
  for (const fact of facts) assert.match(plan.text, fact, 'why it could not');
  assert.doesNotMatch(plan.text, /\banother entry\b/i, 'no other entry is to blame');
  assert.equal((await core.delete({ planId: plan.id, yes: YES, ...options })).status, 'deleted');
  assert.deepEqual([onGitHub(), world.looks()], [null, []]);
}

describe('a setting that hurts: what the plugin opens itself', { concurrency: 4 }, () => {
  for (const [what, call] of Object.entries({
    openDesktop: ({ core, name }) => core.openDesktop(name, { readyMs: 1_000 }),
    showPassword: ({ core, name }) => core.showPassword(name),
    check: ({ core, name, options }) => core.check(name, options),
    signIns: ({ core, name, options }) => core.signIns(name, options),
    checkAccess: ({ core, name, options }) => core.checkAccess(name, 'octo-person/other', options),
  })) {
    test(`${what}: refused with the file and the line, and nothing connects; a harmless setting refuses nothing`, async (t) => {
      const own = await makeOn(t, ['port']);
      const { world, config } = own;
      const agent = '  ForwardAgent yes'; // the first value wins, so it holds
      for (const [text, line] of [
        [config.good + HURTS, FORWARD],
        [config.good.replace('  User vscode\n', `  User vscode\n${agent}\n`), agent], // inside our own entry
      ]) {
        config.write(text);
        config.isNamed((await failsWith(call(own), 'settings-differ')).message, line, 'the error');
        assert.deepEqual(world.looks(), [], 'nothing connected');
        assert.equal(fs.readFileSync(world.sshConfig, 'utf8'), text, 'the file is left alone');
      }

      config.write(config.good + HARMLESS);
      const error = await call(own).then(() => null, (failure) => failure);
      assert.notEqual(error?.code, 'settings-differ', inspect(error));
      assert.equal(world.looks().length, 1, `it connects: ${inspect(error)}`);
    });
  }

  test('a stop: its look counts as one that could not be made, nothing connects, and it stops', async (t) => {
    const own = await makeOn(t, ['POST']);
    own.config.write(own.config.good + HURTS);
    const { status, notices } = await own.core.stop(own.name);
    assert.deepEqual([status, own.onGitHub().state, own.world.looks()], ['stopped', 'Shutdown', []]);
    assert.ok(notices.some(({ code }) => code === 'agents-not-known'), inspect(notices));
  });

  test('a deletion: the plan says that it could not look, without the value of the person, and it is deleted', async (t) => {
    const own = await makeOn(t, ['DELETE']);
    const { world, core, name, options, config } = own;
    config.write(config.good + HURTS_WITH_VALUE);
    const plan = assertPlan(await core.planDelete(name, options));
    assert.deepEqual([plan.looked, plan.look, world.looks()], ['failed', null, []]);
    assert.match(plan.text, /\bSSH\b/i, 'why it could not');
    assert.ok(!JSON.stringify(plan).includes(VALUE), plan.text);

    assert.deepEqual(await core.delete({ planId: plan.id, yes: YES, ...options }), { status: 'deleted', name, notices: [] });
    assert.deepEqual([own.onGitHub(), world.looks()], [null, []]);
    assert.ok(!allBytesIn(world.recordsDir).includes(VALUE), 'nor is it in the file of the plan');
  });
});

describe('nobody can say what holds, or our own entry is to blame: a stop and a deletion go through', { concurrency: 4 }, () => {
  test('a stop, with an entry of ours without its end', async (t) => {
    const own = await makeOn(t, ['POST']);
    own.config.write(withoutItsEnd(own.config.good));
    assert.equal((await own.core.stop(own.name)).status, 'stopped');
    assert.equal(own.onGitHub().state, 'Shutdown');
  });

  for (const [what, harm, ...facts] of [
    ['an entry of ours without its end', withoutItsEnd, /\bentry\b/i, /\bSSH\b|\.ssh\b/i],
    ['a configuration that ssh cannot read', unreadable, /\bssh\b[^.]*\b(?:cannot|not)\b[^.]*\bread\b/i],
    ['a line in our own entry', (text) => text.replace('  User vscode\n', '  User vscode\n  ForwardAgent yes\n'), /forwardagent/i, /\bline \d+\b/],
  ]) {
    test(`a deletion, with ${what}: the plan has the reason`, async (t) => {
      const own = await makeOn(t, ['DELETE']);
      const harmed = harm(own.config.good);
      assert.notEqual(harmed, own.config.good);
      own.config.write(harmed);
      await isDeletedUnseen(own, ...facts);
    });
  }
});

// ---- Orca's own connections

/** Codespaces that are on, with an agent at work and a bot, and the way to the first of them as ssh goes it. */
async function makeWay(t, options) {
  const place = await makeNewsPlace(t, options);
  const { world, all: [one] } = place;
  const folder = path.join(world.root, 'gh of the way');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'behaviour.json'), JSON.stringify({ state: 'Available', api: 'answer', apiExit: 0, connection: 'echo', sshExit: 0 }));
  const log = path.join(folder, 'calls.jsonl');
  fs.writeFileSync(log, '');
  const standIn = fileURLToPath(new URL('./helpers/gh-connection-stand-in.js', import.meta.url));
  const gh = path.join(folder, 'gh');
  fs.writeFileSync(gh, `#!/bin/sh\nexec ${[process.execPath, standIn, folder].map((word) => `'${word}'`).join(' ')} "$@"\n`, { mode: 0o755 });
  const copy = path.join(world.recordsDir, 'connect.sh');
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('"event":"call"')).length;
  let nextStepped = 0;

  /** A new connection. When it stands, `echoes()` sends something through; else `refusal` is what it said. */
  async function connect(to = one, { stepped = false } = {}) {
    const before = calls();
    let tickFd = null;
    let traceFile = null;
    let ticksSent = 0;
    const env = { ...process.env };
    if (stepped) {
      nextStepped += 1;
      const tickFile = path.join(world.root, `connect-tick-${nextStepped}`);
      traceFile = path.join(world.root, `connect-trace-${nextStepped}`);
      fs.writeFileSync(traceFile, '');
      execFileSync('mkfifo', ['-m', '600', tickFile]);
      tickFd = fs.openSync(tickFile, fs.constants.O_RDWR);
      env.CODESPACES_FOR_ORCA_CONNECT_ROUND_SECONDS = '3600';
      env.CODESPACES_FOR_ORCA_CONNECT_TICK = tickFile;
      env.CODESPACES_FOR_ORCA_CONNECT_TRACE = traceFile;
    }
    const child = spawn('/bin/bash', [copy, to.file, to.name, gh, path.join(world.recordsDir, 'ssh-key')], { stdio: 'pipe', env });
    const said = { out: '', errors: '' };
    child.stdout.on('data', (piece) => (said.out += piece));
    child.stderr.on('data', (piece) => (said.errors += piece));
    child.stdin.on('error', () => {});
    let code = null;
    const closed = new Promise((resolve) => child.once('close', (exit) => resolve((code = exit ?? 'ended'))));
    const pauses = () =>
      traceFile && fs.existsSync(traceFile)
        ? fs.readFileSync(traceFile, 'utf8').split('\n').filter((line) => line === 'pause').length
        : 0;
    const tickPause = () => {
      assert.ok(tickFd !== null, 'tickPause requires connect(..., { stepped: true })');
      fs.writeSync(tickFd, '\n');
      ticksSent += 1;
    };
    const waitForPause = (n) =>
      until(() => {
        if (pauses() >= n) return true;
        assert.ok(code === null, `connect.sh ended before pause ${n} (saw ${pauses()}); it said: ${said.errors}`);
        return false;
      }, `pause ${n}`);
    const stepRounds = async (n) => {
      const start = Math.max(1, pauses());
      await waitForPause(start);
      for (let i = 1; i <= n; i += 1) {
        tickPause();
        await waitForPause(start + i);
      }
    };
    const closeTick = () => {
      if (tickFd === null) return;
      const fd = tickFd;
      tickFd = null;
      try {
        fs.closeSync(fd);
      } catch {}
    };
    const end = async () => {
      child.stdin.end();
      if (tickFd !== null) {
        await until(() => {
          if (code !== null) return true;
          const seen = pauses();
          while (ticksSent < seen) tickPause();
          return false;
        }, 'the stepped connection to end');
      }
      await closed;
      closeTick();
    };
    atEnd(t, async () => {
      try {
        if (code === null) {
          if (stepped) child.kill('SIGKILL');
          else await end();
        }
        await closed;
      } finally {
        closeTick();
      }
    });
    async function echoes(word) {
      child.stdin.write(`${word}\n`);
      await until(() => said.out.includes(word) || code !== null, 'the answer over the connection');
      assert.ok(said.out.includes(word), `it stands; it said: ${said.errors}`);
    }
    child.stdin.write('SSH-2.0-test\r\n');
    await until(() => said.out.includes('SSH-2.0-test') || code !== null, 'a connection or a refusal');
    return { refusal: code === null ? null : said.errors, code, out: said.out, asked: calls() - before, echoes, stepRounds, end };
  }

  return Object.assign(place, {
    one, connect, copy, config: configOf(world),
    /** What an older version left there: the record, the key and its own script, which lets everybody through. */
    isFromBefore() {
      for (const name of fs.readdirSync(world.recordsDir)) {
        if (![path.basename(one.file), 'ssh-key', 'ssh-key.pub'].includes(name)) fs.rmSync(path.join(world.recordsDir, name), { recursive: true });
      }
      fs.writeFileSync(copy, '#!/bin/bash\ncat\n', { mode: 0o700 });
    },
    isRenewed() {
      assert.equal(fs.readFileSync(copy, 'utf8'), fs.readFileSync(SCRIPT, 'utf8'), 'the copy of the script');
      assert.ok(fs.statSync(copy).mode & 0o100, 'it can be run');
    },
    /** Damages the settings in the record, and gives the way back to a good one. */
    async damageSettings() {
      const { settings, ...rest } = await place.record(one);
      assert.ok(settings);
      const write = (record) => fs.writeFileSync(one.file, `${JSON.stringify(record, null, 2)}\n`);
      write({ ...rest, settings: { stopAfterMinutes: 'soon' } });
      return () => write(rest);
    },
    async goesThrough(what, to) {
      const way = await connect(to);
      assert.equal(way.refusal, null, `${what}: connect.sh lets it through`);
      await way.end();
    },
    async isShut(what, why = /\bSSH\b/i) {
      const { refusal, ...way } = await connect();
      assert.ok(refusal !== null, `${what}: connect.sh refuses`);
      assert.deepEqual([way.code, way.out, way.asked], [1, '', 0], `${what}: at once, without a question to GitHub`);
      assert.match(refusal, why, 'it says the reason');
      assert.match(refusal, /\w+ \w+ \w+/);
    },
    /** The problems of this Codespace in the panel, each in one text. */
    problems: async () => (await world.core().overview()).codespaces.find(({ name }) => name === one.name).problems.map(({ text, next }) => `${text} ${next}`),
  });
}

describe('the connections of Orca: only by settings that were found good since the file last changed', { concurrency: 4 }, () => {
  test('story: a setting that hurts shuts the way at once until it is repaired, one that stands goes on, and the person is told once each time', async (t) => {
    const place = await makeWay(t);
    const { world, one, config } = place;
    await place.goesThrough('its entry was made, and no round came yet');
    await place.round();
    assert.deepEqual((await place.pass()).told, []);
    const usual = await place.problems();
    const standing = await place.connect(one, { stepped: true });
    await standing.echoes('before');
    const looks = world.looks().length;

    config.write(config.good + HURTS);
    await place.isShut('before any round');
    await place.round(MINUTE);
    await place.isShut('after one round');
    assert.equal((await place.record(one)).power, 'on');
    const { told, problems } = await place.pass();
    assert.deepEqual([told.length, problems], [1, []], inspect(told));
    assert.match(told[0], /^cs-one \S+ person$/, 'the person, though it has a bot');
    const [{ title, text }] = place.shown;
    config.isNamed(text, FORWARD, 'the notification');
    assert.ok([one.name, one.host].some((name) => text.includes(name)), `it names the Codespace: ${text}`);
    assert.match(text, /!cs-one\b|\b(?:take|remove|delete|correct|change)\b/i, 'and what to do');
    assert.match(title, /\w+ \w+/);

    // The rounds go on, also those of another process.
    assert.deepEqual(await place.minutes(3), []);
    place.newCore();
    assert.deepEqual(await place.minutes(3), []);
    await place.isShut('after many rounds');
    const more = (await place.problems()).filter((problem) => !usual.includes(problem));
    assert.equal(more.length, 1, `one more problem in the panel: ${inspect(more)}`);
    assert.match(more[0], /\bSSH\b/i);
    assert.equal(world.looks().length, looks, 'and the round itself did not connect');
    await standing.stepRounds(3);
    await standing.echoes('after');

    config.write(config.good);
    await place.round(MINUTE);
    await place.goesThrough('repaired');
    assert.deepEqual([(await place.pass()).told, await place.problems()], [[], usual]);

    config.write(config.good + HURTS);
    await place.round(MINUTE);
    await place.isShut('again');
    assert.equal((await place.pass()).told.length, 1);
    assert.deepEqual(await place.minutes(1), []);
    assert.deepEqual([place.shown.length, place.letters()], [2, []]);
    await standing.end();
  });

  test('each change of the file shuts the way at once, whatever its size and its time say, and the next round opens it: nobody is told', async (t) => {
    const place = await makeWay(t);
    const { world, one, config } = place;
    const longAgo = new Date('2024-05-01T10:00:00Z');
    /** As an editor or a tool for backups does it: another file takes the place of this one. */
    const putBack = (text) => {
      const beside = `${world.sshConfig}.before`;
      fs.writeFileSync(beside, text, { mode: 0o600 });
      fs.utimesSync(beside, longAgo, longAgo);
      fs.renameSync(beside, world.sshConfig);
    };
    for (const [what, change] of [
      ['some lines more', () => config.write(config.good + HARMLESS)],
      ['as long as before', () => config.write(config.good + HARMLESS_TOO)],
      ['an older file is put back, with its old time', () => putBack(config.good + HARMLESS)],
      ['written in place, with an old time, and as long as before', () => {
        config.write(config.good + HARMLESS_TOO);
        fs.utimesSync(world.sshConfig, longAgo, longAgo);
      }],
      // No setting that hurts: a start goes on with it too (core-start-with-entry).
      ['the person changed the entry of the plugin', () => config.write((config.good + HARMLESS_TOO).replace('  ConnectTimeout 120\n', '  ConnectTimeout 300\n'))],
    ]) {
      const before = fs.readFileSync(world.sshConfig, 'utf8');
      await world.core().connection.check(one.id);
      change(); // right after it, so in the same second
      assert.notEqual(fs.readFileSync(world.sshConfig, 'utf8'), before);
      await place.isShut(what);
      assert.deepEqual(await place.minutes(1), [], what);
      await place.goesThrough(`${what}, and one round`);
    }
    assert.deepEqual(place.shown, []);
  });

  for (const [what, look] of [
    ['`connection.check`', ({ world, one }) => world.core().connection.check(one.id)],
    ['`connection.add`', ({ world, one: { id, name, host } }) => world.core().connection.add({ id, name, host })],
    ['a start', ({ world, one }) => world.core().startWithEntry(one.name)],
  ]) {
    test(`${what} looks too, so nothing waits for a round after it`, async (t) => {
      const place = await makeWay(t);
      if (what === 'a start') await place.goesOff();
      place.config.write(place.config.good + HARMLESS);
      await place.isShut('changed', what === 'a start' ? /\boff\b/ : undefined);
      await look(place);
      await place.goesThrough('looked at');
    });
  }

  test('the plugin itself adds and removes another Codespace: the others go on without a round, but not over a change that nobody looked at', async (t) => {
    const place = await makeWay(t, { count: 2 });
    const { world, config, all: [one, { id, name, host }] } = place;
    const { connection } = world.core();
    await connection.remove(id);
    await place.goesThrough('the other one was removed');
    await connection.add({ id, name, host });
    await place.goesThrough('the other one was added', one);
    await place.goesThrough('that one itself', place.all[1]);

    config.write(config.good + HURTS);
    await connection.remove(id);
    await place.isShut('removed after a change that hurts');
    await failsWith(connection.add({ id, name, host }), 'settings-differ');
    await place.isShut('and not added after it');
  });

  test('a setting that hurts one of two alone: that one is refused, also after the plugin added and removed the other, which goes on', async (t) => {
    const place = await makeWay(t, { count: 2 });
    const { world, config, all: [, other] } = place;
    const { id, name, host } = other;
    config.write(`Host ${HOST}\n${FORWARD}\n\n${config.good}`);
    const told = await place.minutes(2);
    assert.equal(told.length, 1, inspect(told));
    assert.match(told[0], /^1: cs-one \S+ person$/);
    await place.isShut('its own part hurts it');
    await place.goesThrough('the other one', other);

    const { connection } = world.core();
    await connection.remove(id);
    await place.isShut('the other one was removed');
    await connection.add({ id, name, host });
    await place.isShut('the other one was added');
    await place.goesThrough('the other one, added again', other);
  });

  // Nobody works there, so the round wants to look on the Codespace too, and writes down why it could not.
  test('the value that the person set is told nobody, and stands in no file of the plugin', async (t) => {
    const place = await makeWay(t);
    place.lookMayFail = true;
    place.agents(place.one);
    place.config.write(place.config.good + HURTS_WITH_VALUE);
    await place.minutes(7);
    await place.isShut('meanwhile');
    assert.deepEqual([(await place.record(place.one)).power, place.world.looks()], ['on', []], 'no stop in doubt, and nothing connected');
    assert.equal(place.shown.length, 1);
    place.config.isNamed(place.shown[0].text, `  SetEnv MY_SECRET=${VALUE}`, 'the notification');
    assert.ok(!JSON.stringify([place.shown, place.letters()]).includes(VALUE));
    assert.ok(!allBytesIn(place.world.recordsDir).includes(VALUE), 'the folder of the records');
  });

  test('a setting that comes through an included file alone: shut from the next round on, and that file is named', async (t) => {
    const place = await makeWay(t);
    const { config, world } = place;
    const included = path.join(world.root, 'more-hosts');
    const harmless = '# of the person\nServerAliveInterval 60\n';
    fs.writeFileSync(included, harmless);
    config.write(`${config.good}\nHost *\n  Include ${included}\n`);
    await place.minutes(1);
    await place.goesThrough('nothing in it hurts');

    fs.writeFileSync(included, `${harmless}${FORWARD}\n`);
    assert.equal((await place.minutes(2)).length, 1);
    await place.isShut('after the round');
    config.isNamed(place.shown[0].text, FORWARD, 'the notification', included);

    fs.writeFileSync(included, harmless);
    assert.deepEqual(await place.minutes(1), []);
    await place.goesThrough('repaired there');
  });

  for (const [what, harm, ...facts] of [
    // `ssh -G` names the file and the line, so its command does as well as these.
    ['an entry of ours without its end', withoutItsEnd, /\bentry\b/i, ({ world }) => world.sshConfig],
    ['a configuration that ssh cannot read', unreadable, /\bssh\b[^.]*\b(?:cannot|not)\b[^.]*\bread\b/i, /\bssh -G cs-one\b|\bline \d+\b/],
  ]) {
    test(`${what}: nobody can say that it is good, so the way stays shut until it is repaired, and the person is told once what is wrong`, async (t) => {
      const place = await makeWay(t);
      const { config, world } = place;
      const harmed = harm(config.good);
      assert.notEqual(harmed, config.good);
      config.write(harmed);
      await place.isShut('before any round');
      const told = await place.minutes(3);
      place.newCore();
      told.push(...await place.minutes(2));
      await place.isShut('after the rounds');
      assert.equal(told.length, 1, inspect(told));
      assert.match(told[0], /^1: cs-one \S+ person$/);
      assert.deepEqual(place.letters(), []);
      const [{ text }] = place.shown;
      for (const fact of facts) {
        if (fact instanceof RegExp) assert.match(text, fact);
        else assert.ok(text.includes(fact(place)), text);
      }
      assert.equal(fs.readFileSync(world.sshConfig, 'utf8'), harmed, 'the file is left alone');

      config.write(config.good);
      assert.deepEqual(await place.minutes(1), []);
      await place.goesThrough('repaired');
    });
  }

  test('nothing changed, and a round cannot look for another reason: the way stays open, and nobody is told of it', async (t) => {
    const place = await makeWay(t);
    await place.round();
    await place.world.core({ gh: path.join(place.world.root, 'no such gh') }).round();
    await place.goesThrough('found good before');
    assert.deepEqual((await place.pass()).told, []);
  });

  test('after an update of the plugin: the round renews the copy of the script and looks at the settings, so one that is on goes on', async (t) => {
    const place = await makeWay(t);
    const { config } = place;
    place.isFromBefore();
    assert.deepEqual(await place.minutes(1), []);
    place.isRenewed();
    await place.goesThrough('after one round');

    place.isFromBefore();
    config.write(config.good + HURTS);
    assert.equal((await place.minutes(1)).length, 1);
    await place.isShut('updated beside a setting that hurts');
  });

  for (const [what, harm] of [
    ['damaged settings in its record', (place) => place.damageSettings()],
    ['an entry of ours without its end', ({ config }) => config.write(withoutItsEnd(config.good))],
  ]) {
    test(`after an update of the plugin, and the only one that is on has ${what}: the script is renewed all the same, so its way is shut`, async (t) => {
      const place = await makeWay(t);
      await harm(place);
      place.isFromBefore();
      await place.round(MINUTE);
      place.isRenewed();
      await place.isShut('after one round', /\w+ \w+ \w+/);
    });
  }

  // `ssh -G` runs what a person has in a "Match exec", which can be slow or do something.
  test('the round asks ssh only when a file changed, and what is opened asks each time', async (t) => {
    const place = await makeWay(t);
    const { config, one, world } = place;
    const [log, script] = ['runs', 'of-the-person.sh'].map((name) => path.join(world.root, name));
    fs.writeFileSync(script, `#!/bin/sh\nprintf x >> '${log}'\nexit 1\n`, { mode: 0o755 });
    const runs = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').length : 0);
    const write = (text) => config.write(`${text}\nMatch exec "${script}"\n  Compression yes\n`);
    const isLookedAt = async (what, work) => {
      const before = runs();
      const answer = await work();
      assert.ok(runs() > before, `${what}: ssh was asked`);
      return answer;
    };
    const staysQuiet = async (what, look) => {
      const before = runs();
      for (let i = 1; i <= 3; i += 1) {
        assert.deepEqual(await place.minutes(1), [], `${what}, round ${i}`);
        await look(`${what}, round ${i}`);
      }
      assert.equal(runs() - before, 0, `${what}: runs of the person's command in three rounds without a change`);
    };

    write(config.good);
    assert.deepEqual(await isLookedAt('changed', () => place.minutes(1)), []);
    await staysQuiet('good', place.goesThrough);
    write(config.good + HURTS);
    assert.equal((await isLookedAt('a setting that hurts', () => place.minutes(1))).length, 1);
    await staysQuiet('it hurts', place.isShut);
    write(config.good);
    assert.deepEqual(await isLookedAt('repaired', () => place.minutes(1)), []);
    await staysQuiet('repaired', place.goesThrough);

    await isLookedAt('a look inside', () => place.core.check(one.name, { connection: place.core.connectionTo(one.host) }));
    await isLookedAt('a start', () => place.core.startWithEntry(one.name));
  });
});

describe('the connections of Orca: a record in which the settings of the plugin are damaged', () => {
  test('refused from the next round on, the person is told once what helps, and without that part the way is open again', async (t) => {
    const place = await makeWay(t, { count: 2 });
    const { one, world, all: [, other] } = place;
    const repair = await place.damageSettings();
    assert.deepEqual(await place.round(MINUTE), { 'cs-one': 'unreadable', 'cs-two': 'agents-work' });
    const why = /\w+ \w+ \w+/;
    await place.isShut('after one round', why);
    await place.goesThrough('the other one', other);

    assert.deepEqual((await place.pass()).told, ['cs-one unreadable person']);
    const [notification] = place.shown;
    assertNews('unreadable', one, { notification });
    for (const fact of [new RegExp(`\\b${one.id}\\.json\\b`), /["'`]settings\b/, /\b(?:take|remove|delete|cut)\b/i, /\bdefaults?\b|\busual\b/i]) {
      assert.match(notification.text, fact);
    }
    assert.deepEqual(await place.minutes(2), []);
    place.newCore();
    assert.deepEqual([await place.minutes(2), place.letters()], [[], []]);
    // What the plugin does for another one opens nothing here.
    await world.core().connection.remove(other.id);
    await place.isShut('after many rounds', why);

    repair();
    assert.deepEqual(await place.minutes(1), []);
    await place.goesThrough('without that part');
  });

  test('the SSH configuration stays the same all the time: the way is open again in the round after the repair', async (t) => {
    const place = await makeWay(t);
    await place.minutes(2);
    const repair = await place.damageSettings();
    await place.minutes(2);
    await place.isShut('damaged', /\w+ \w+ \w+/);
    repair();
    await place.minutes(1);
    await place.goesThrough('repaired');
  });
});

// Alone in the file at this moment, because the PATH is that of the whole process.
describe('another program comes first on the PATH of the plugin', () => {
  test('cksum fails: the person is told once that this is the reason, nothing new connects, and the round opens the way when it works again', async (t) => {
    const place = await makeWay(t);
    place.config.write(place.config.good + HARMLESS);
    const worksAgain = comesFirst(t, folderWithCksum(place.world.root, CKSUM_FAILS));
    const told = await place.minutes(2);
    place.newCore();
    told.push(...await place.minutes(2));
    worksAgain();
    assert.equal(told.length, 1, inspect(told));
    assert.match(told[0], /^1: cs-one \S+ person$/);
    assert.match(place.shown[0].text, /\bcksum\b/);
    await place.isShut('nobody could look');

    assert.deepEqual(await place.minutes(1), []);
    await place.goesThrough('it works again');
  });

  test('cksum fails: a stop and a deletion go through, and the plan has the reason', async (t) => {
    const [stops, goes] = [await makeOn(t, ['POST']), await makeOn(t, ['DELETE'])];
    comesFirst(t, folderWithCksum(stops.world.root, CKSUM_FAILS));
    assert.equal((await stops.core.stop(stops.name)).status, 'stopped');
    assert.equal(stops.onGitHub().state, 'Shutdown');
    await isDeletedUnseen(goes, /\bcksum\b/);
  });

  test('the file changes while the round looks at it: what stood there before is not taken for good', async (t) => {
    const place = await makeWay(t);
    const { config, world } = place;
    await place.round(); // the first one also looks at what is on the Codespace, and checks once more for that
    const [folder, good] = ['programs', 'good-config'].map((name) => path.join(world.root, name));
    fs.mkdirSync(folder);
    fs.writeFileSync(good, config.good);
    // Right before ssh reads it for the first time, somebody repairs it.
    fs.writeFileSync(path.join(folder, 'ssh'), `#!/bin/sh
mkdir '${folder}/once' 2>/dev/null && cat '${good}' > '${world.sshConfig}'
PATH='${process.env.PATH}' exec ssh "$@"
`, { mode: 0o755 });
    config.write(config.good + HURTS);
    const back = comesFirst(t, folder);
    await place.round(MINUTE);
    back();
    assert.equal(fs.readFileSync(world.sshConfig, 'utf8'), config.good, 'it was repaired during the round');

    config.write(config.good + HURTS);
    await place.isShut('the bad one was put back');
    await place.round(MINUTE);
    await place.isShut('and one round later');
    config.write(config.good);
    await place.round(MINUTE);
    await place.goesThrough('repaired');
  });
});
