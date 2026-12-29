// Issue 4, task 4.1: bin/connect.sh, the command that ssh runs as the connection to a Codespace.
// "Stopped stays stopped": it connects only while the record says "on" and GitHub says
// "Available", ends when that is over, and leaves nothing behind.
// Seam: the script as ssh starts it, with real pipes and /bin/bash. Only `gh` is a stand-in.
import { describe, it as nodeIt } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertSameBytes, CKSUM_FAILS, folderLoggingCommands, folderWithCksum, ID, makeCheckedPlace, makePlace, manyBytes, NAME,
} from './helpers/connection-place.js';
import { isAlive, until } from './helpers/world.js';

const it = nodeIt;

/** Exit code 1, a sentence on standard error, nothing on standard output, nothing left. */
async function refuses(run, { what = 'its start', flushTicks = false, forbidPause = false } = {}) {
  const end = await run.ends(what, { flushTicks, forbidPause, forbidConnect: true });
  assert.equal(end.code, 1, 'the exit code');
  assert.match(run.errors, /\w+ \w+ \w+/, 'it says why on standard error');
  assert.equal(run.out().toString('latin1'), '', 'nothing on standard output');
  await run.leavesNothing();
  return end;
}

/** The person can do something with it. A damaged record shuts the way too, so the SSH configuration is not the only cause. */
function saysWhatHelps({ errors }) {
  assert.match(errors, /\bplugin\b[^.]*\b(?:on|enabled?|running|runs)\b/i, 'the plugin has to be switched on');
  assert.match(errors, /\bminute\b/i, 'or a minute has to pass');
  assert.match(errors, /\brecord\b|\b(?:may|might|can|could|perhaps|maybe|usually|often|reasons?|causes?)\b/i, 'it claims no single cause');
}

/** A connection that stands: bytes went through it, and its processes were seen. */
async function connected(place, options) {
  const run = await place.start(options);
  await run.echoes(Buffer.from('SSH-2.0-test\r\n'));
  assert.equal(place.small.connections().length, 1, 'one connection of gh');
  await run.lookedAt(2);
  assert.ok(run.family.has(place.small.connections()[0].pid), 'gh runs as a process of the script');
  return run;
}

/** Waits until the script asked GitHub. */
const asked = (place, run) =>
  until(() => {
    const silent = run.isSilent(); // looked at first, so that no call can come after it
    if (place.small.asks().length > 0) return true;
    assert.ok(!silent, `the script ended and never asked GitHub; it said: ${run.errors || 'nothing'}`);
    return false;
  }, 'GitHub to be asked');

const pretty = (record) => `${JSON.stringify(record, null, 2)}\n`;

describe('connect.sh', { concurrency: 12 }, () => {
  // ---- without "on" ----

  const on = { id: ID, name: NAME, power: 'on' };
  const notOn = {
    'the word is "off"': (place) => place.setPower('off'),
    'the word is "stopping"': (place) => place.setPower('stopping'),
    'the record is missing': () => {},
    'the record is empty': (place) => place.writeRecord(''),
    'the record is cut off after the word': (place) => place.writeRecord(pretty(on).replace(/\n\}\n$/, '')),
    'the record is cut off in the middle': (place) =>
      place.writeRecord(pretty({ ...on, note: 'something more' }).replace(/thing more[^]*$/, '')),
    'the record belongs to another Codespace': (place) => place.writeRecord(pretty({ ...on, id: ID + 1 })),
    'the record belongs to a Codespace whose id begins the same': (place) =>
      place.writeRecord(pretty({ ...on, id: ID * 10 })),
    'the word is one that nobody knows': (place) => place.writeRecord(pretty({ ...on, power: 'only' })),
    'the word is written in another way': (place) => place.writeRecord(pretty({ ...on, power: 'On' })),
    'there is no word': (place) => place.writeRecord(pretty({ id: ID, name: NAME })),
    '"on" stands only in other fields': (place) =>
      place.setPower('off', {
        note: '"power": "on"',
        lines: 'one\n  "power": "on",\ntwo',
        before: { id: ID, power: 'on' },
        powers: ['on', { power: 'on' }],
      }),
    'the record is a folder': (place) => fs.mkdirSync(place.recordFile, { recursive: true }),
  };
  for (const [name, prepare] of Object.entries(notOn)) {
    it(`refused at once, and gh is not called: ${name}`, async (t) => {
      const place = await makeCheckedPlace(t);
      await prepare(place);
      await refuses(await place.start());
      assert.deepEqual(place.small.started(), [], 'no call of gh');
    });
  }

  // Issue 55: the core looks at the SSH settings first, and the script sees whether it did.
  it('refused at once, and gh is not called: "on", but the core never made or checked an entry', async (t) => {
    const place = await makePlace(t);
    await place.setPower('on');
    const run = await place.start();
    await refuses(run);
    saysWhatHelps(run);
    assert.deepEqual(place.small.started(), [], 'no call of gh');
  });

  it('refused at once, and gh is not called: the plugin took its entry out, and somebody put the old file back', async (t) => {
    const place = await makePlace(t);
    await place.setPower('on');
    const names = () => fs.readdirSync(place.recordsDir).filter((name) => name.includes(String(ID)));
    const before = names();
    await place.connection().add(place.codespace());
    const withEntry = place.read();
    await place.connection().remove(ID);
    assert.deepEqual(names(), before, 'nothing about the entry stays beside the record');
    place.write(withEntry);
    await refuses(await place.start());
    assert.deepEqual(place.small.started(), [], 'no call of gh');
  });

  for (const [what, pathOf] of [
    ['is not there', ({ root }) => {
      // All other programs are, so that nothing else can be the reason.
      const folder = fs.mkdtempSync(path.join(root, 'programs-'));
      // /bin can be a link to /usr/bin, and a link can point nowhere: count names, not targets.
      const linked = new Set();
      for (const from of ['/bin', '/usr/bin']) {
        for (const name of fs.readdirSync(from)) {
          if (name === 'cksum' || linked.has(name)) continue;
          fs.symlinkSync(path.join(from, name), path.join(folder, name));
          linked.add(name);
        }
      }
      return folder;
    }],
    ['ends with an error, after the right sum', ({ root }) => `${folderWithCksum(root, CKSUM_FAILS)}:/usr/bin:/bin`],
  ]) {
    it(`refused at once, and gh is not called: the program cksum ${what}, and that is said`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      const run = await place.start({ env: { PATH: pathOf(place) } });
      await refuses(run);
      assert.match(run.errors, /\bcksum\b/);
      assert.deepEqual(place.small.started(), [], 'no call of gh');
    });
  }

  it('"on" is found in a record with much in it, wherever the word stands', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on', {
      note: '"power": "off"', before: { id: 12, power: 'off' }, list: [{ power: 'stopping' }, []], hours: null, name: 'zwölf "}',
    });
    const run = await place.start();
    await run.echoes(Buffer.from('here'));
  });

  for (const order of [['power', 'id', 'name'], ['power', 'name', 'id'], ['id', 'name', 'power']]) {
    it(`the names of the record in the order ${order.join(', ')}: connected, and it stays`, async (t) => {
      const place = await makeCheckedPlace(t);
      place.writeRecord(pretty(Object.fromEntries(order.map((name) => [name, on[name]]))));
      const run = await connected(place, { tick: true, roundSeconds: 3600 });
      await run.stepRounds(3);
      await run.echoes(Buffer.from('still there'));
    });
  }

  // ---- what GitHub says ----

  const notAvailable = {
    'Shutdown': { state: 'Shutdown' },
    'ShuttingDown': { state: 'ShuttingDown' },
    'Starting': { state: 'Starting' },
    'a state that nobody knows': { state: 'AvailableSoon' },
    'the word in small letters': { state: 'available' },
    'nothing': { state: null },
    'an error': { state: null, apiExit: 1, apiError: 'gh: Not Found (HTTP 404)\n' },
    'an error, with the good word on its output': { apiExit: 1, apiError: 'gh: something broke\n' },
  };
  for (const [name, behaviour] of Object.entries(notAvailable)) {
    it(`"on", but GitHub says ${name}: refused at once, asked once, not connected`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      place.small.behave(behaviour);
      await refuses(await place.start());
      assert.deepEqual(
        place.small.calls().map(({ argv }) => argv),
        [['api', '--hostname', 'github.com', `user/codespaces/${NAME}`, '--jq', '.state']],
      );
    });
  }

  it('gh fails without a word: refused as soon as it ended', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ state: null, apiExit: 1 });
    const run = await place.start({ clock: 0, limitSeconds: 30, roundSeconds: 3600, tick: true, trace: true });
    await refuses(run, { what: 'gh failed without a word', forbidPause: true });
    assert.ok(
      run.apiRounds() >= 1 && run.apiRounds() <= 2,
      `ended on gh's own exit without looping or waiting out a round (api rounds: ${run.apiRounds()})`,
    );
    assert.equal(run.pauses(), 0, 'never entered pause()');
    assert.deepEqual(place.small.started(), ['api --hostname'], 'asked once, and no connection');
  });

  for (const [name, api, settledRound] of [
    ['does not answer', 'hang', 2],
    ['says Available, and gh does not end', 'answer and stay', 3],
  ]) {
    it(`GitHub ${name}: refused after 30 seconds, and the call is ended, though it ignores SIGTERM`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      place.small.behave({ api, ignoresSignals: true });
      const run = await place.start({ clock: 0, roundSeconds: 3600, trace: true });
      await asked(place, run);
      await run.waitForApiRound(settledRound);
      run.setClock(29);
      await run.stepApi();
      assert.ok(run.apiRounds() >= settledRound + 1, `advanced past round ${settledRound} at 29s (saw ${run.apiRounds()})`);
      assert.ok(!run.isOver(), 'still waiting at 29 seconds');
      assert.ok(isAlive(place.small.asks()[0].pid), 'gh is still alive at 29 seconds');
      run.setClock(30);
      await run.stepApi();
      assert.equal(run.apiRounds(), settledRound + 1, 'no round after 30 seconds');
      await refuses(run, { what: '30 seconds without an answer' });
      assert.deepEqual(place.small.started(), ['api --hostname'], 'asked once, and no connection');
    });
  }

  it('GitHub answers in the last round before 30 seconds: still taken and connected', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hold' });
    const run = await place.start({ clock: 0, roundSeconds: 3600, trace: true });
    await asked(place, run);
    await run.waitForApiRound(2);
    run.setClock(29);
    await run.stepApi();
    assert.ok(run.apiRounds() >= 3, `advanced past round 2 at 29s (saw ${run.apiRounds()})`);
    assert.ok(!run.isOver(), 'still waiting at 29 seconds');
    place.small.release();
    await run.echoes(Buffer.from('through'));
    assert.deepEqual(place.small.started(), ['api --hostname', 'codespace ssh'], 'asked once, then connected');
  });

  it('GitHub does not answer and the round cap is reached: refused, and the call is ended', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hang', ignoresSignals: true });
    const run = await place.start({ clock: 0, limitSeconds: 30, maxRounds: 3, roundSeconds: 3600, trace: true });
    await asked(place, run);
    await run.waitForApiRound(2);
    await run.stepApi();
    assert.ok(run.apiRounds() >= 3, `reached round 3 before the cap (saw ${run.apiRounds()})`);
    assert.ok(!run.isOver(), 'still running before the round cap is hit');
    assert.ok(isAlive(place.small.asks()[0].pid), 'gh is still alive before the round cap');
    await run.stepApi();
    assert.equal(run.apiRounds(), 3, 'no round past the cap');
    await refuses(run, { what: 'the round cap was reached' });
    assert.deepEqual(place.small.started(), ['api --hostname'], 'asked once, and no connection');
  });

  it('GitHub does not answer on the real clock: refused after the time limit before the round cap', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hang', ignoresSignals: true });
    const run = await place.start({ limitSeconds: 2, maxRounds: 6, trace: true });
    const { ms } = await refuses(run, { what: 'the real-clock limit without an answer' });
    assert.ok(
      run.apiRounds() < 6,
      `stopped by real $SECONDS rather than the round cap (api rounds: ${run.apiRounds()})`,
    );
    assert.ok(ms >= 900, `waited on the real clock before refusing (${ms} ms)`);
    const started = place.small.started();
    assert.ok(
      started.length <= 1 && started.every((call) => call === 'api --hostname'),
      `at most one api call and never a connection: ${JSON.stringify(started)}`,
    );
    if (run.apiRounds() >= 2) {
      assert.deepEqual(started, ['api --hostname'], 'asked once, and no connection');
    }
  });

  for (const [change, power] of [['is no longer', 'stopping'], ['is still', 'on']]) {
    it(`the word ${change} "on" when GitHub answers: ${power === 'on' ? 'connected' : 'refused'}`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      place.small.behave({ api: 'hold' });
      const run = await place.start();
      await asked(place, run);
      // A long record with the word at its end: a connection that is started and only then ended by
      // the next look has the time to show itself.
      const list = Array.from({ length: 5_000 }, (_, i) => `line ${i}`);
      place.writeRecord(pretty({ id: ID, name: NAME, list, power }));
      place.small.release();
      if (power === 'on') {
        await run.echoes(Buffer.from('through'));
      } else {
        await refuses(run, { what: 'the answer of GitHub' });
        assert.deepEqual(place.small.started(), ['api --hostname'], 'a connection is not even started');
      }
    });
  }

  it('the SSH configuration changes while GitHub is asked: refused', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hold' });
    const run = await place.start();
    await asked(place, run);
    place.write(`${place.text()}\nHost *\n  RemoteForward 9000 localhost:9000\n`);
    place.small.release();
    await refuses(run, { what: 'the answer of GitHub' });
    saysWhatHelps(run);
    assert.deepEqual(place.small.started(), ['api --hostname'], 'a connection is not even started');
  });

  // ---- the connection ----

  it('"on" and Available: one question, one connection, with these arguments', async (t) => {
    const place = await makeCheckedPlace(t, { odd: "it's 100% $HOME mine" });
    await place.setPower('on');
    const run = await place.start();
    await run.echoes(Buffer.from('hello'));
    assert.deepEqual(place.small.calls().map(({ argv }) => argv), [
      ['api', '--hostname', 'github.com', `user/codespaces/${NAME}`, '--jq', '.state'],
      ['codespace', 'ssh', '-c', NAME, '--stdio', '--', '-i', place.key],
    ]);
  });

  it('gh gets the environment without what makes it print more or go elsewhere', async (t) => {
    const elsewhere = ['GITHUB_API_URL', 'GITHUB_SERVER_URL', 'VSCS_LOCATION', 'VSCS_TARGET', 'VSCS_TARGET_URL'];
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const run = await place.start({
      env: {
        GH_DEBUG: 'api', DEBUG: '1', GH_REPO: 'octo-org/other', GH_HOST: 'github.example',
        GH_FORCE_TTY: '1', CLICOLOR_FORCE: '1', GH_CONFIG_DIR: `${place.root}/gh config`,
        ...Object.fromEntries(elsewhere.map((name) => [name, 'https://github.example'])),
      },
    });
    await run.echoes(Buffer.from('hello'));
    assert.equal(place.small.calls().length, 2);
    for (const { kind, env } of place.small.calls()) {
      for (const name of ['GH_DEBUG', 'DEBUG', 'GH_REPO', 'GH_FORCE_TTY', 'CLICOLOR_FORCE', ...elsewhere]) {
        assert.equal(env[name], undefined, `${name} does not reach gh (${kind})`);
      }
      assert.equal(env.GH_HOST, 'github.com', kind);
      assert.equal(env.HOME, `${place.root}/home`, `gh finds the person's sign-in (${kind})`);
      assert.equal(env.GH_CONFIG_DIR, `${place.root}/gh config`, `also when it is elsewhere (${kind})`);
    }
  });

  it('the bytes go through both ways exactly, also those that ssh sent before the connection stood', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hold' });
    const run = await place.start();
    const early = Buffer.concat([Buffer.from('SSH-2.0-test\r\n\0\n\\n \n'), manyBytes(5_000, 3)]);
    run.send(early);
    await asked(place, run);
    place.small.release();
    await run.receives(early.length);
    assertSameBytes(run.out(), early, 'what was sent early');

    await run.echoes(manyBytes(3_000_000));
    await run.echoes(Buffer.from([0])); // one byte alone does not wait for more
    await run.echoes(Buffer.from('\n'));
    assert.equal(run.out().length, early.length + 3_000_002, 'and nothing else');
  });

  // ---- the end of the connection ----

  const noLongerOn = {
    'the word turns to "off"': (place) => place.setPower('off'),
    'the word turns to "stopping"': (place) => place.setPower('stopping'),
    'the record is gone': (place) => fs.rmSync(place.recordFile),
    'the record is damaged': (place) => place.writeRecord('{\n  "id": '),
    'the record is cut off behind the word "on"': (place) =>
      place.writeRecord(pretty({ ...on, note: 'something more' }).replace(/(?<="on",\n)[^]*$/, '')),
  };
  for (const [name, change] of Object.entries(noLongerOn)) {
    it(`the connection ends when ${name}`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      const run = await connected(place);
      const before = run.out();
      await change(place);
      await run.ends(name);
      await run.leavesNothing();
      assertSameBytes(run.out().subarray(0, before.length), before, 'standard output');
      // gh may still say something at its end. The script itself says nothing there.
      const after = run.out().subarray(before.length).toString('latin1');
      assert.ok(['', 'last words'].includes(after), `after it on standard output: ${JSON.stringify(after)}`);
      assert.equal(place.small.calls().length, 2, 'no further call of gh');
    });
  }

  it('a record that is written again and stays "on" ends nothing', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const run = await connected(place, { tick: true, roundSeconds: 3600 });
    await run.waitForPause(1);
    for (let i = 0; i <= 5; i += 1) {
      await place.setPower('on', { lastSeenOnAt: i });
      await run.stepRounds(1);
    }
    await run.echoes(Buffer.from('still there'));
    await place.setPower('off');
    await run.ends('the word turned to "off"', { flushTicks: true });
    await run.leavesNothing();
  });

  it('ssh closes its side: gh gets the time to finish, and its last bytes arrive', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const run = await connected(place);
    run.closeInput();
    await run.ends('the input was closed');
    await run.leavesNothing();
    assert.deepEqual(place.small.lines().slice(-2).map(({ event }) => event), ['input closed', 'finished']);
    assert.equal(run.out().toString('latin1'), 'SSH-2.0-test\r\nlast words');
  });

  for (const [name, ignoresSignals] of [['stays', false], ['stays and ignores SIGTERM', true]]) {
    for (const [how, leave] of [
      ['closes its side', (run) => run.closeInput()],
      ['is killed', (run) => run.hangUp()],
    ]) {
      it(`ssh ${how}, and gh ${name}: both end`, async (t) => {
        const place = await makeCheckedPlace(t);
        await place.setPower('on');
        place.small.behave({ connection: 'stays', ignoresSignals });
        const run = await connected(place);
        leave(run);
        await run.ends(`ssh ${how}`);
        await run.leavesNothing();
      });
    }
  }

  it('the word turns to "off", and gh ignores SIGTERM: both end', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ connection: 'stays', ignoresSignals: true });
    const run = await connected(place);
    await place.setPower('off');
    await run.ends('the word turned to "off"');
    await run.leavesNothing();
  });

  for (const signal of ['SIGHUP', 'SIGINT', 'SIGTERM']) {
    it(`${signal} to the script ends gh too, also one that ignores it`, async (t) => {
      const place = await makeCheckedPlace(t);
      await place.setPower('on');
      place.small.behave({ connection: 'stays', ignoresSignals: true });
      const run = await connected(place);
      process.kill(run.pid, signal);
      await run.ends(signal);
      await run.leavesNothing();
    });
  }

  it('SIGTERM while GitHub is asked: the script and that call end, and nothing is connected', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ api: 'hang', ignoresSignals: true });
    const run = await place.start();
    await asked(place, run);
    await run.lookedAt(2);
    process.kill(run.pid, 'SIGTERM');
    await run.ends('SIGTERM');
    await run.leavesNothing();
    assert.equal(place.small.calls().length, 1);
    assert.equal(run.out().length, 0);
  });

  it('gh ends by itself: all that it said arrives, and the script ends, though its input is open', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const bytes = manyBytes(2_000_000, 9);
    place.small.says(bytes);
    place.small.behave({ connection: 'says', sshExit: 1 });
    const run = await place.start();
    await run.receives(bytes.length);
    await run.ends('gh ended');
    assertSameBytes(run.out(), bytes, 'what gh said');
    await run.leavesNothing();
  });

  it('the process that started it ends: the connection goes on, until its input is closed', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    place.small.behave({ connection: 'stays', ignoresSignals: true });
    const run = await place.start({ leave: true, tick: true, roundSeconds: 3600 });
    await run.echoes(Buffer.from('one'));
    await run.lookedAt(2);
    await run.stepRounds(3);
    await run.echoes(Buffer.from('two'));
    run.closeInput();
    await run.ends('the input was closed', { flushTicks: true });
    await run.leavesNothing();
  });

  it('a connection that stands takes no sum of the SSH configuration, also not when that changes, and goes on', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const log = path.join(place.root, 'sums');
    fs.writeFileSync(log, '');
    const sums = () => fs.readFileSync(log, 'utf8').length;
    const run = await place.start({
      tick: true,
      roundSeconds: 3600,
      env: { PATH: `${folderWithCksum(place.root, `printf x >> '${log}'\nreal "$@"`)}:/usr/bin:/bin` },
    });
    await run.echoes(Buffer.from('here'));
    const before = sums();
    assert.ok(before > 0, 'its start took one');
    await run.stepRounds(3);
    place.write(`${place.text()}\nHost *\n  RemoteForward 9000 localhost:9000\n`);
    await run.stepRounds(3);
    assert.equal(sums(), before);
    await run.echoes(Buffer.from('still there'));
  });

  it('a connection that stands starts no process each second', async (t) => {
    const place = await makeCheckedPlace(t);
    await place.setPower('on');
    const cmdLog = path.join(place.root, 'commands.log');
    fs.writeFileSync(cmdLog, '');
    const loggedCommands = () => fs.readFileSync(cmdLog, 'utf8').split('\n').filter(Boolean);
    const run = await connected(place, {
      tick: true,
      roundSeconds: 3600,
      env: { PATH: folderLoggingCommands(place.root, cmdLog) },
    });
    await run.waitForPause(1);
    const beforeCmds = loggedCommands().length;
    assert.ok(beforeCmds > 0, 'startup commands were logged');
    await run.lookedAt(1);
    const known = new Set(run.family.keys());
    await run.stepRounds(10);
    assert.deepEqual(loggedCommands().slice(beforeCmds), [], 'no external command started in 10 watch rounds');
    await run.lookedAt(1);
    const more = [...run.family].filter(([pid]) => !known.has(pid));
    assert.deepEqual(more, [], `new processes in 10 watch rounds: ${more.map(([, command]) => command).join(' | ')}`);
    await run.echoes(Buffer.from('still there'));
    await place.setPower('off'); // and it did look at the word
    await run.ends('the word turned to "off"', { flushTicks: true });
    await run.leavesNothing();
  });
});
