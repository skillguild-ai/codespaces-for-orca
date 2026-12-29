// Issue 5, task 5.3: the password of the desktop, read when the person asks for it (specs template,
// "Desktop and Chrome are options", and agent-tools: no agent reads it). Seam:
// `createCore(...).desktopPassword(name, options)`. `gh` is the stand-in with its small GitHub. The
// connection is a small program that leaves a mark when it runs, and gives the script that it gets to
// a real bash, whose home folder is one of the test: that is the Codespace.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stopTimers, untilInRealTime } from './helpers/clock.js';
import {
  allBytesIn, assertNothingOf, elsewhere, everythingIn, failsWith, isAlive, madeUpToken, makeWorld, settledOf,
} from './helpers/world.js';

const test = it;
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const PASSWORD = 'q7RtZ2mK';

/** A Codespace that the plugin made and that is on. `holds` is what its file with the password has in it. */
async function makeOwn(t, holds) {
  const { name, id, ...codespace } = elsewhere(7, { displayName: 'made by the plugin' });
  const world = await makeWorld(t, { codespaces: [{ id, name, ...codespace }] });
  await world.records.change(id, () => ({ id, name, power: 'on' }));
  const folder = path.join(world.homeThere, '.local/state/orca-template/desktop');
  const has = (content) => {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'password'), content);
  };
  if (holds !== undefined) has(holds);

  let count = 0;
  /** A connection to it. `sh` runs before the script, as what a login shell prints, and `end` after it. */
  const connection = ({ sh = '', end = '' } = {}) => {
    count += 1;
    const at = (part) => path.join(world.root, `connection-${count}-${part}`);
    fs.writeFileSync(at('program'), `#!/bin/sh
printf '%s\\0' "$@" > ${quoted(at('arguments'))}
echo run >> ${quoted(at('ran'))}
cat > ${quoted(at('input'))}
${sh}
HOME=${quoted(world.homeThere)} bash -s < ${quoted(at('input'))}
code=$?
${end}
exit $code
`, { mode: 0o755 });
    return Object.assign([at('program')], {
      ran: () => fs.existsSync(at('ran')),
      input: () => fs.readFileSync(at('input'), 'utf8'),
      arguments: () => fs.readFileSync(at('arguments'), 'utf8').split('\0').slice(0, -1),
    });
  };
  /** Asks a new core, as another process would. */
  const ask = async (to, options = {}, whose = name) => {
    const core = world.core();
    assert.equal(typeof core.desktopPassword, 'function', 'the function desktopPassword() of the core is missing');
    return core.desktopPassword(whose, { connection: to, ...options });
  };
  return { world, name, id, folder, has, connection, ask };
}

/** The password is in no part of the error. */
const saysNothingOf = (secret, error) => assert.ok(!everythingIn(error).includes(secret), 'the content is not in the error');

describe('the password of the desktop', { concurrency: 6 }, () => {
  test('it is given with the name of the Codespace, with or without a line end in its file', async (t) => {
    const { name, has, connection, ask } = await makeOwn(t);
    for (const content of [`${PASSWORD}\n`, PASSWORD, '12345678\n', 'abcdefgh']) {
      has(content);
      assert.deepEqual(await ask(connection()), { name, password: content.trim() });
    }
  });

  test('other lines that the login shell prints before are not taken for it', async (t) => {
    const { name, connection, ask } = await makeOwn(t, `${PASSWORD}\n`);
    const greeting = "printf 'Welcome!\\n\\nWelcome1\\n{\"password\":\"Wrong123\"}\\nno line end'";
    for (const sh of ['echo Welcome1', `${greeting}; echo`]) {
      assert.deepEqual(await ask(connection({ sh })), { name, password: PASSWORD });
    }
  });

  test('the script goes to the standard input, and the arguments reach the program without a shell', async (t) => {
    const { connection, ask } = await makeOwn(t, PASSWORD);
    const words = ['two words', '$(exit 3)', "it's", '"', '*', '', '; exit 3', '-s'];
    const to = connection();

    assert.equal((await ask([...to, ...words])).password, PASSWORD);

    assert.deepEqual(to.arguments(), words, 'nothing is added to them');
    assert.match(to.input(), /\S/);
  });

  test('GitHub is only asked, never told to start or change something', async (t) => {
    const { world, connection, ask } = await makeOwn(t, PASSWORD);
    assert.equal((await ask(connection())).password, PASSWORD);
    assert.ok(world.calls().length > 0, 'GitHub was asked for the state');
    for (const call of world.calls()) assert.equal(`${call.kind} ${call.method}`, 'api GET');
  });

  test('in every state but Available nothing connects, and the error says that it is off', async (t) => {
    const { world, name, connection, ask } = await makeOwn(t, PASSWORD);
    world.change((state) => {
      state.looksUntilOff = null;
    });
    const to = connection();
    for (const state of ['Shutdown', 'Archived', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'Unknown', 'Rebuilding', 'a new word']) {
      world.setCodespace(name, { state });
      await failsWith(ask(to), 'codespace-off');
      assert.equal(world.onGitHub()[0].state, state, 'it stays as it is');
    }
    assert.ok(!to.ran(), 'nothing connected');

    world.setCodespace(name, { state: 'Available' });
    assert.equal((await ask(to)).password, PASSWORD, 'while it connects to one that is on');
  });

  test('GitHub does not know it, or does not answer: nothing connects', async (t) => {
    const { world, connection, ask } = await makeOwn(t, PASSWORD);
    const to = connection();
    await failsWith(ask(to, {}, 'not-there-x5v7wq9r'), 'not-found');
    world.trouble({ on: 'user/codespaces', kind: 'network' });
    await failsWith(ask(to), 'gh-failed');
    assert.ok(!to.ran());
  });

  test('a connection that is not a list of texts is refused', async (t) => {
    const { ask } = await makeOwn(t, PASSWORD);
    for (const connection of [undefined, null, 'ssh my-host', [], {}, 7, ['ssh', 7], ['ssh', null], [['ssh']]]) {
      await failsWith(ask(connection), 'bad-connection');
    }
  });

  test('no file, no folder, or an empty file: there is no desktop', async (t) => {
    const { folder, has, connection, ask } = await makeOwn(t);
    await failsWith(ask(connection()), 'desktop-not-there');
    fs.mkdirSync(folder, { recursive: true });
    await failsWith(ask(connection()), 'desktop-not-there');
    for (const empty of ['', '\n']) {
      has(empty);
      await failsWith(ask(connection()), 'desktop-not-there');
    }
  });

  test('something else in the file: there is no desktop, and the content is not in the error', async (t) => {
    const { has, connection, ask } = await makeOwn(t);
    for (const content of [
      'q7RtZ2m', 'q7RtZ2mK9', 'q7Rt-2mK', 'q7Rt 2mK', 'q7RtZ2m$', 'q7Rt\x1bZ2m', `${PASSWORD}\nW4xYp8Qs\n`, 'W4xYp8Qs and more words\n',
      madeUpToken('ghp_'), 'x'.repeat(100_000),
    ]) {
      has(content);
      const error = await failsWith(ask(connection()), 'desktop-not-there');
      for (const line of content.split('\n').filter(Boolean)) saysNothingOf(line, error);
      if (content.length > 20) assertNothingOf(content.slice(0, 200), everythingIn(error), 'the error');
    }
  });

  // What the Codespace says is not trusted: here the connection prints a last line of its own, and the
  // script does not run.
  const says = (line) => ({ sh: `printf '%s\\n' ${quoted(line)}; exit 0` });

  test('the last line of the connection: a text of 8 letters and digits is the password, and an empty one means no desktop', async (t) => {
    const { name, connection, ask } = await makeOwn(t);
    for (const password of ['AbCd1234', 'azAZ0909', '12345678']) {
      assert.deepEqual(await ask(connection(says(JSON.stringify({ password })))), { name, password });
    }
    await failsWith(ask(connection(says('{"password":""}'))), 'desktop-not-there');
  });

  // [what, the line, what of it must stand nowhere]
  for (const [what, line, content] of [
    ['an empty list', '{"password":[]}'],
    ['a number of 8 digits', '{"password":12345678}', '12345678'],
    ['a list with a good one in it', '{"password":["AbCd1234"]}', 'AbCd1234'],
    ['an object', '{"password":{"password":"AbCd1234"}}', 'AbCd1234'],
    ['true', '{"password":true}'],
    ['null', '{"password":null}'],
    ['no field "password"', '{"word":"AbCd1234"}', 'AbCd1234'],
    ['an empty object', '{}'],
    ['a list instead of an object', '["AbCd1234"]', 'AbCd1234'],
    ['a text instead of an object', '"AbCd1234"', 'AbCd1234'],
    ['a number instead of an object', '12345678', '12345678'],
    ['null instead of an object', 'null'],
    ['a short text', '{"password":"short"}'],
    ['7 letters and digits', '{"password":"AbCd123"}', 'AbCd123'],
    ['9 letters and digits', '{"password":"AbCd12345"}', 'AbCd1234'],
    ['a sign that is no letter or digit', '{"password":"AbCd-234"}', 'AbCd'],
    ['an underscore', '{"password":"AbCd_234"}', 'AbCd'],
    ['a letter that is not ASCII', '{"password":"AbCdé234"}', 'AbCd'],
    ['a digit that is not ASCII', '{"password":"AbCd٣234"}', 'AbCd'],
    ['a line end inside', '{"password":"AbCd\\n234"}', 'AbCd'],
    ['a line end behind a good one', '{"password":"AbCd1234\\n"}', 'AbCd1234'],
    ['a good one in a line of its own', '{"password":"x\\nAbCd1234\\ny"}', 'AbCd1234'],
  ]) {
    test(`the last line of the connection: ${what} is no password, and what was said stands nowhere`, async (t) => {
      const { world, connection, ask } = await makeOwn(t);

      const error = await failsWith(ask(connection(says(line))), 'desktop-bad-answer');

      for (const secret of [line, content].filter(Boolean)) {
        // A short line such as {} or null is in many texts.
        if (secret.length < 4 || secret === 'null') continue;
        saysNothingOf(secret, error);
        const names = fs.readdirSync(world.recordsDir, { recursive: true }).join('\n');
        assert.ok(!`${names}\n${allBytesIn(world.recordsDir)}`.includes(secret), 'it is not in the records folder');
      }
    });
  }

  test('the connection cannot be started, or ends with an error, also after a good answer', async (t) => {
    const { world, connection, ask } = await makeOwn(t, PASSWORD);
    await failsWith(ask([path.join(world.root, 'no such program')]), 'desktop-failed');
    const talkative = `echo ${PASSWORD}; echo "refused: ${PASSWORD} ${madeUpToken('gho_')}" >&2; exit 255`;
    for (const how of [{ end: 'exit 255' }, { sh: talkative }]) {
      saysNothingOf(PASSWORD, await failsWith(ask(connection(how)), 'desktop-failed'));
    }
  });

  test('it goes nowhere else: not into the records, and not into what another program is started with', async (t) => {
    const { world, connection, ask } = await makeOwn(t, PASSWORD);
    const to = connection();
    assert.equal((await ask(to)).password, PASSWORD);
    await failsWith(ask(connection({ end: 'exit 255' })), 'desktop-failed');

    const names = fs.readdirSync(world.recordsDir, { recursive: true }).join('\n');
    assert.ok(names.length > 0, 'there are records');
    assert.ok(!`${names}\n${allBytesIn(world.recordsDir)}`.includes(PASSWORD), 'it is not in the records folder');
    assert.ok(!JSON.stringify([world.calls(), world.looks(), to.arguments()]).includes(PASSWORD), 'it is in no argument');
  });
});

// Alone: while it runs, the timers stand still for every test of this process.
describe('the password of the desktop, at the time limit', () => {
  test('the time limit ends the connection and what it started, also when the password was already said', async (t) => {
    const { world, connection, ask } = await makeOwn(t, PASSWORD);
    const [pids, alone] = [path.join(world.root, 'pids'), path.join(world.root, 'ended by itself')];
    // After the password. Its child ends by itself after 50 seconds, and says so.
    const stubborn = connection({
      end: `trap '' TERM HUP; { sleep 50; : > ${quoted(alone)}; } & echo "$$ $!" > ${quoted(`${pids}.new`)}; mv ${quoted(`${pids}.new`)} ${quoted(pids)}; wait`,
    });
    const clock = stopTimers(t);

    const asking = ask(stubborn, { timeoutMs: 3000 });
    const ended = settledOf(asking);
    await untilInRealTime(() => fs.existsSync(pids) || ended(), 'the connection to say the password and start its child');
    clock.tick(3000);
    const error = await failsWith(asking, 'desktop-timed-out');

    saysNothingOf(PASSWORD, error);
    for (const pid of fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number)) {
      await untilInRealTime(() => !isAlive(pid), 'the connection and its child to be ended');
    }
    assert.equal(fs.existsSync(alone), false, 'the limit ended the child, it did not end by itself');
  });
});
