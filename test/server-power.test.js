// Issue 7, task 7.1: stop and start with the tools (specs time-and-cost, "Stopped stays stopped"; connection,
// "The person's SSH configuration stays theirs"). Seam: the real program bin/server.js over its standard
// input and output, with stand-ins for `gh`, `orca` and `ssh`.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { BUSY, codeIn, HOST, lookAnswer, makeServerPlace, refuses, tells, test } from './helpers/server-place.js';
import { sshSays } from './helpers/connection-place.js';
import { MINUTE } from './helpers/world.js';

const stop = ({ ours }, more = {}) => ['codespace_stop', { codespace: ours.name, ...more }];
const start = ({ ours }, more = {}) => ['codespace_start', { codespace: ours.name, ...more }];

describe('codespace_stop', { concurrency: 3 }, () => {
  test('nobody is at work: it is stopped on GitHub, and the record says so', async (t) => {
    const place = await makeServerPlace(t);
    tells(await place.ranger(...stop(place)), place.ours.name, /\bstopped\b/i);
    assert.equal(place.onGitHub().state, 'Shutdown');
    const { power, order } = await place.record();
    assert.deepEqual([power, order], ['off', undefined]);
  });

  test('an agent is at work: refused with its name, until `despite` names it; then the answer says what was cut off', async (t) => {
    const place = await makeServerPlace(t);
    const waiting = { ...BUSY, name: 'waiting-one', state: 'waiting', address: 'orca_session_id:22222222-2222-4333-8444-555555555555' };
    place.world.lookSays(lookAnswer({ agents: [BUSY, waiting] }));
    const before = await place.all();
    const text = refuses(await place.ranger(...stop(place)), 'busy-one', /\bdespite\b/, BUSY.address);
    assert.ok(!text.includes('waiting-one'), 'who waits for a person is not at work');
    refuses(await place.ranger(...stop(place, { despite: [waiting.address] })), 'busy-one');
    assert.deepEqual(await place.all(), before);

    tells(await place.ranger(...stop(place, { despite: [BUSY.address] })), 'busy-one', /\bstopped\b/i);
    assert.equal(place.onGitHub().state, 'Shutdown');
    assert.deepEqual(place.orders(), ['stop']);
  });

  test('two at work and `despite` names one of them: refused, and the other one is named', async (t) => {
    const place = await makeServerPlace(t);
    const second = { ...BUSY, tool: 'codex', name: 'second-one', address: 'orca_session_id:33333333-2222-4333-8444-555555555555' };
    place.world.lookSays(lookAnswer({ agents: [BUSY, second] }));
    refuses(await place.ranger(...stop(place, { despite: [BUSY.address] })), 'second-one');
    assert.deepEqual(place.orders(), []);
    tells(await place.ranger(...stop(place, { despite: [BUSY.address, second.address] })), 'busy-one', 'second-one');
  });

  for (const [name, agents, more] of [['nobody at work', [], {}], ['an agent cut off', [BUSY], { despite: [BUSY.address] }]]) {
    test(`with ${name} it is the bot's own stop: no letter and no notification about it, but about the next one, by the person`, async (t) => {
      const place = await makeServerPlace(t);
      const { world, ours } = place;
      const news = async () => {
        const shown = [];
        const { told, problems } = await place.core().tellNews({ tell: async (title) => void shown.push(title) });
        return { told: told.map(({ event, to }) => `${event} ${to}`), problems, shown, letters: place.asked('orchestration send').length };
      };
      world.lookSays(lookAnswer({ agents }));
      tells(await place.ranger(...stop(place, more)), /\bstopped\b/i);
      assert.equal((await place.record()).reason.code, 'asked-by-bot');
      const nothing = { told: [], problems: [], shown: [], letters: 0 };
      assert.deepEqual(await news(), nothing);
      world.pass(10 * MINUTE);
      assert.deepEqual(await news(), nothing, 'nor later');

      await place.core().start(ours.name);
      world.lookSays(lookAnswer()); // the agent is not there any more
      await place.core().stop(ours.name, { by: 'person' });
      assert.deepEqual(await news(), { ...nothing, told: ['stopped bot'], letters: 1 });
    });
  }
});

/** Ours is off, as after a stop. */
async function makeOff(t, options) {
  const place = await makeServerPlace(t, { record: { power: 'off' }, ...options });
  place.world.turnOff(place.ours.name);
  return place;
}
/** How to connect: the clicks in Orca 1.4.319, in their order, and none of an older one. */
const toConnect = (host) =>
  new RegExp(`^(?![^]*Add Target)[^]*Settings, Remote hosts\\b(?=[^]*SSH Hosts)[^]*\\b${host}(?![\\w-])[^]*\\bConnect\\b[^]*Sync ~/\\.ssh/config[^]*Restore removed hosts`);
const edit = (place, line) => place.writeConfig(place.config().replace('  ForwardAgent no\n', line));

describe('codespace_start', { concurrency: 3 }, () => {
  test('a stopped one is on again, with its entry for SSH as it was', async (t) => {
    const place = await makeOff(t);
    const before = place.config();
    tells(await place.ranger(...start(place)), place.ours.name, /\bon\b/i);
    assert.deepEqual([place.orders(), place.onGitHub().state, (await place.record()).power], [['start'], 'Available', 'on']);
    assert.equal(place.config(), before);
  });

  for (const [what, make] of [['a stopped one', makeOff], ['one that is on', makeServerPlace]]) {
    test(`${what} without an entry for SSH: the entry is there again, and the clicks name it`, async (t) => {
      const place = await make(t, { connected: false });
      const answer = await place.ranger(...start(place));
      assert.equal(place.hosts().length, 1, 'one entry');
      tells(answer, toConnect(place.hosts()[0]));
      assert.equal(place.onGitHub().state, 'Available');
      assert.deepEqual(place.orders(), make === makeOff ? ['start'] : []);
    });
  }

  test('two whose names on GitHub have no Latin letter and no digit: each gets a host of its own, from its GitHub name', async (t) => {
    const place = await makeServerPlace(t, { connected: false, ours: { displayName: '你好 世界' }, record: { displayName: '你好 世界' } });
    const { world, ours, other } = place;
    world.setCodespace(other.name, { display_name: 'Привет!' });
    const { record } = await world.records.read(ours.id);
    await world.records.change(other.id, () => ({ ...record, id: other.id, name: other.name, displayName: 'Привет!' }));
    for (const name of [ours.name, other.name]) {
      tells(await place.ranger('codespace_start', { codespace: name }), toConnect(`codespace-${name}`));
    }
    assert.deepEqual(place.hosts().sort(), [`codespace-${ours.name}`, `codespace-${other.name}`].sort());
    for (const host of place.hosts()) assert.equal(sshSays(world.sshConfig, host).get('user')[0], 'vscode', `the real ssh finds ${host}`);
  });

  test('the name of the host: from the display name when that has a Latin letter or a digit, else from the name on GitHub; and it stays', async (t) => {
    const place = await makeServerPlace(t, { connected: false });
    const { connection, connect } = place.core();
    let id = 91_000;
    for (const [displayName, host] of [
      ['hello one', 'codespace-hello-one'], ['Hello_World x5v7', 'codespace-hello-world-x5v7'], ['机器 7', 'codespace-7'], ['我的 b 机器', 'codespace-b'],
      [undefined, 'codespace-its-name-1'], ['机器', 'codespace-its-name-1'], ['🚀 -- !', 'codespace-its-name-1'], ['', 'codespace-its-name-1'],
    ]) {
      id += 1;
      await connect({ id, name: 'its-name-1', displayName });
      assert.equal(await connection.host(id), host, `for ${displayName}`);
      await connect({ id, name: 'its-name-1', displayName: '改名' });
      assert.equal(await connection.host(id), host, 'an entry that is there keeps its name');
      await connection.remove(id);
    }
  });

  test('the person changed the entry: refused with the difference and a code, and only this code goes through', async (t) => {
    const place = await makeOff(t);
    const whole = place.config();
    edit(place, '  ForwardAgent no\n  Compression yes\n');
    const edited = place.config();
    const code = codeIn(refuses(await place.ranger(...start(place)), /\+ +Compression yes/, 'agreedTo'));
    refuses(await place.ranger(...start(place, { agreedTo: code === 'abcd1234' ? 'abcd1235' : 'abcd1234' })), /\+ +Compression yes/);
    assert.equal(place.config(), edited);
    assert.deepEqual(place.orders(), [], 'a refused start costs nothing');

    tells(await place.ranger(...start(place, { agreedTo: code })));
    assert.equal(place.config(), whole, 'the entry is the one of the plugin again');
    assert.deepEqual([place.hosts(), place.orders()], [[HOST], ['start']]);
  });

  test('the person changed the entry once more after the yes: the code of before does not count, and there is another one', async (t) => {
    const place = await makeServerPlace(t);
    edit(place, '  ForwardAgent no\n  Compression yes\n');
    const code = codeIn(refuses(await place.ranger(...start(place))));
    place.writeConfig(place.config().replace('Compression yes', 'Compression no'));
    const edited = place.config();
    const other = codeIn(refuses(await place.ranger(...start(place, { agreedTo: code })), /\+ +Compression no/));
    assert.notEqual(other, code);
    assert.equal(place.config(), edited);
  });
});
