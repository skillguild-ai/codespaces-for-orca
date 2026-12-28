// Issue 4, task 4.2, first half: the plugin notices that Orca's own server stands on a Codespace, and
// adds the repository there (specs/connection, "First connection"; design, "Creation" 9).
// Seam: `createCore(...).newConnections()`. `gh` and `orca` are stand-ins that share one list of
// calls: anything but a look at one Codespace, the lists of hosts and servers, `repo add` and
// `repo list` fails the test.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from './helpers/change-place.js';
import { addRepository, askGitHub, LISTS, listRepositories, makeNoticePlace, ready, server, sshHost } from './helpers/notice-place.js';
import { failsWith, lockRefused, MINUTE, settledOf, startChild, until } from './helpers/world.js';

/** An error for a person, as `failsWith` checks it, that comes in an entry and not as a rejection. */
const assertError = (error, says) => failsWith(Promise.reject(error), error?.code).then(({ message }) => assert.match(message, says));
/**
 * `work` waits for the lock of the record of `one` when the look holds it. Gives whether it was done while the look
 * stood still: true when it ended, false when it waits for that lock. Called right after `work` began: a lock is
 * asked for only after a step on the disk.
 */
async function doneMeanwhile(t, place, one, work) {
  const waits = lockRefused(t, path.join(place.world.recordsDir, `${one.id}.lock`));
  const ended = settledOf(work);
  await until(() => ended() || waits(), 'it to end, or to wait for the lock of the record');
  return ended();
}

/** What Orca answers when the project is not in that folder, or the way to the server is closed. */
const NO_PROJECT = 'Not a valid git repository, made up';
/** From now on `repo add` fails for these. */
const addingFails = (...all) => ({ fails: Object.fromEntries(all.map(({ environment }) => [`repo add ${environment}`, NO_PROJECT])) });
/** A project that Orca has on the server of `one`. */
const project = (one, where, key) => ({ id: `repo-${where}`, path: where, environment: one.environment, ...(key !== undefined && { gitRemoteIdentity: key && { canonicalKey: key } }) });
const keyOf = ({ repository }) => `github.com/${repository}`;
const byId = (told) => told.toSorted((a, b) => a.id - b.id);

/** The entry of one that failed: the folder where it was looked for, and the error of `repo add`. */
async function assertFailed(entry, one) {
  const { error, ...rest } = entry ?? {};
  assert.deepEqual(rest, { ...ready(one), status: 'failed' });
  await assertError(error, /Not a valid git repository/);
}
/** Nobody was asked for more than the two lists, and for none of them twice. */
function assertListsAtMost(asked, what) {
  assert.deepEqual(asked.filter((line, i) => !LISTS.includes(line) || asked.indexOf(line) !== i), [], what);
}

describe('new connections', { concurrency: 8 }, () => {
  test('the server stands: the repository is added without a question to GitHub, noted, and told once', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const before = await place.record(one);
    place.world.pass(7 * MINUTE);

    assert.deepEqual(await place.look(), [ready(one)]);
    assert.deepEqual(place.asked(), [...LISTS, addRepository(one)]);
    const connected = { at: new Date(place.world.now()).toISOString(), path: one.path, server: one.environment, name: one.host };
    assert.deepEqual(await place.record(one), { ...before, connected });

    place.world.pass(MINUTE);
    assert.deepEqual(await place.look(), []);
    assert.deepEqual(place.asked(), LISTS, 'the server is the same, so there is nothing to add');
    assert.deepEqual((await place.record(one)).connected, connected);
  });

  test('left out without a word, and nobody is asked', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const { records, recordsDir, sshConfig } = place.world;
    const [record, config] = [place.text(one), fs.readFileSync(sshConfig, 'utf8')];
    const stray = path.join(recordsDir, 'not-an-id.json');
    const power = (word) => () => records.change(one.id, (now) => ({ ...now, power: word }));
    for (const [name, happen] of [
      ['stopping', power('stopping')],
      ['off', power('off')],
      ['a word that is none of the three', () => fs.writeFileSync(one.file, record.replace('"on"', '"On"'))],
      ['a record cut off', () => fs.writeFileSync(one.file, record.slice(0, 40))],
      ['no record', () => fs.rmSync(one.file)],
      ['a file that is no record', () => { fs.rmSync(one.file); fs.writeFileSync(stray, '{}'); }],
      ['no SSH configuration', () => fs.rmSync(sshConfig)],
      ['a host of the person, and no block', () => fs.writeFileSync(sshConfig, `Host ${one.host}\n  User me\n`)],
    ]) {
      await happen();
      assert.deepEqual(await place.look(), [], name);
      assert.deepEqual(place.asked(), [], name);
      fs.writeFileSync(one.file, record);
      fs.writeFileSync(sshConfig, config);
      fs.rmSync(stray, { force: true });
    }
    assert.deepEqual(await place.look(undefined, { recordsDir: path.join(recordsDir, 'not-there') }), []);
    assert.deepEqual(place.asked(), []);
    assert.deepEqual(await place.look(), [ready(one)], 'and with all in its place it is told');
  });

  // ---- Which server is ours

  /** Servers with the name of our host that are not on it: in WSL, paired by hand, and on another SSH host. */
  const notOurs = ({ host }) => [
    server(host, { id: 'env-wsl', orcadDeployment: { kind: 'wsl', distro: 'made-up' } }),
    server(host, { id: 'env-by-hand', orcadDeployment: undefined }),
    server(host, { id: 'env-other-host', orcadDeployment: { sshTargetId: 't-work' } }),
  ];
  const otherHosts = ({ host }) => [sshHost('work'), sshHost(`${host}-two`), { id: 'local', kind: 'local', name: host }];

  for (const [name, more] of [['the name of our host', {}], ['a name that the person gave it', { name: 'my server' }]]) {
    test(`our server has ${name}, among others with our name: it is taken by its SSH host`, async (t) => {
      const place = await makeNoticePlace(t);
      const [one] = place.all;
      const [wsl, ...others] = notOurs(one);
      const [work, ...hosts] = otherHosts(one);
      place.orca({ hosts: [work, sshHost(one.host), ...hosts], environments: [wsl, server(one.host, more), ...others] });
      assert.deepEqual(await place.look(), [ready(one)]);
      assert.deepEqual(place.asked(), [...LISTS, addRepository(one)]);
      const { server: id, name: noted } = (await place.record(one)).connected;
      assert.deepEqual([id, noted], [one.environment, more.name ?? one.host]);
    });
  }

  test('no server that is surely ours: no news, only the lists are asked for, and nothing is noted', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const before = place.text(one);
    const [ours, hosts] = [server(one.host), [sshHost(one.host), ...otherHosts(one)]];
    const twin = sshHost(one.host, { id: 't-twin' });
    for (const [name, orca] of [
      ['no server at all', { hosts, environments: [] }],
      ['only others with our name', { hosts, environments: notOurs(one) }],
      ['a deployment that is null', { hosts, environments: [server(one.host, { orcadDeployment: null })] }],
      ['Orca has no SSH host of our name', { hosts: otherHosts(one), environments: [ours, ...notOurs(one)] }],
      ['Orca has no host', { hosts: [], environments: [ours] }],
      ['the person gave our host another name', { hosts: [sshHost(one.host, { name: 'my host' })], environments: [ours] }],
      ['two SSH hosts of our name, one with a server', { hosts: [...hosts, twin], environments: [ours] }],
      ['two SSH hosts of our name, the other way round', { hosts: [twin, ...hosts], environments: [ours] }],
      ['two SSH hosts of our name, each with a server', { hosts: [...hosts, twin], environments: [ours, server(one.host, { id: 'env-twin', orcadDeployment: { sshTargetId: 't-twin' } })] }],
      ['Orca does not run, so its list has no SSH hosts', { running: false, hosts, environments: [ours] }],
    ]) {
      place.orca({ running: true, ...orca });
      assert.deepEqual(await place.look(), [], name);
      assertListsAtMost(place.asked(), name);
      assert.equal(place.text(one), before, name);
    }
    place.orca({ running: true, hosts, environments: [ours] });
    assert.deepEqual(await place.look(), [ready(one)]);
  });

  test('what Orca says about the connection of the host is not used: adding is the proof', async (t) => {
    const place = await makeNoticePlace(t, 2);
    const [first, second] = place.all;
    place.orca({ hosts: [sshHost(first.host, { connected: false, connectionStatus: 'disconnected' }), sshHost(second.host, { connected: undefined, connectionStatus: undefined })] });
    assert.deepEqual(byId(await place.look()), [first, second].map(ready));
  });

  // ---- When the adding fails

  test('the adding fails and GitHub does not say Available, though Orca says connected: no news, and the next look tries again', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const before = place.text(one);
    const codespace = place.world.onGitHub().find(({ id }) => id === one.id);
    place.world.change((state) => { state.looksUntilOff = null; });
    // Orca still has the project from another folder. That is no proof either while the Codespace is off.
    place.orca({ ...addingFails(one), repos: [project(one, '/workspaces/custom', keyOf(one))] });
    const asked = [askGitHub(one), ...LISTS, addRepository(one)];
    const quiet = async (name) => {
      assert.deepEqual(await place.look(), [], name);
      assert.deepEqual(place.asked(), asked, name);
      assert.equal(place.text(one), before, name);
    };
    for (const state of ['Shutdown', 'ShuttingDown', 'Starting', 'Provisioning', 'Unavailable', 'Rebuilding']) {
      place.world.setCodespace(one.name, { state });
      await quiet(state);
    }
    place.world.setCodespace(one.name, { state: 'Available', id: one.id + 1_000 });
    await quiet('another Codespace has the name now');
    place.world.setCodespace(one.name, { id: codespace.id });
    for (const trouble of [
      { kind: 'http', status: 502, message: 'Made up: bad gateway' }, { kind: 'http', status: 404, message: 'Not Found' }, { kind: 'network' }, { kind: 'signed-out' },
    ]) {
      place.world.trouble(trouble);
      await quiet(JSON.stringify(trouble));
    }
    place.world.trouble();
    place.orca({ fails: null });
    assert.deepEqual(await place.look(), [ready(one)]);
  });

  test('it is Available, the adding fails, and Orca has no project of this repository there: failed, with the folder and the reason', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const before = place.text(one);
    const near = [`${keyOf(one)}-two`, `gitlab.com/${one.repository}`, `github.com/octo-org/${one.repository.split('/')[1]}`, one.repository, undefined, null]
      .map((key, i) => project(one, `/workspaces/near-${i}`, key));
    const listFails = (more) => ({ fails: { ...addingFails(one).fails, ...more } });
    for (const [name, orca] of [
      ['no project', {}],
      ['others, also without a remote', { repos: [...near, { ...project(one, '/workspaces/no-key'), gitRemoteIdentity: {} }] }],
      ['the list of projects fails', listFails({ 'repo list': 'The list broke, made up' })],
      ['the list of projects is no JSON', { says: { 'repo list': 'no JSON' } }],
      ['the answer has no list', { says: { 'repo list': JSON.stringify({ id: 'made-up', ok: true, result: {} }) } }],
    ]) {
      place.orca({ repos: [], says: {}, ...addingFails(one), ...orca });
      const told = await place.look();
      assert.equal(told.length, 1, name);
      await assertFailed(told[0], one);
      assert.deepEqual(place.asked(), [askGitHub(one), ...LISTS, addRepository(one), listRepositories(one)], name);
      assert.equal(place.text(one), before, name);
    }
    place.orca({ fails: null, repos: [], says: {} });
    assert.deepEqual(await place.look(), [ready(one)], 'the next look tries again');
  });

  test('the person added the project from another folder: ready, with that folder, whatever the capitals', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const custom = '/workspaces/custom/app';
    const others = [project(one, '/workspaces/a'), project(one, '/workspaces/b', null), project(one, '/workspaces/c', 'github.com/octo-org/other')];
    for (const [key, repository] of [
      [keyOf(one), one.repository], [keyOf(one).toLowerCase(), one.repository], [`github.com/${one.repository.toUpperCase()}`, one.repository],
      [keyOf(one), one.repository.toLowerCase()],
    ]) {
      await place.note(one, { connected: undefined, repository });
      place.orca({ ...addingFails(one), repos: [...others, project(one, custom, key), project(one, '/workspaces/d', 'github.com/octo-org/last')] });
      assert.deepEqual(await place.look(), [{ ...ready(one), repository, path: custom }], key);
      const { path: where, server: id } = (await place.record(one)).connected;
      assert.deepEqual([where, id], [custom, one.environment]);
      assert.equal(place.asked().filter((line) => line.startsWith('gh ')).length, 1, 'GitHub was asked once');
      assert.deepEqual(await place.look(), [], 'told once');
      assert.deepEqual(place.asked(), LISTS);
    }
  });

  // ---- Connected again

  for (const [name, earlier] of [['another server', { server: 'env-earlier' }], ['no server, as an older version wrote it', {}]]) {
    test(`connected before, and the record names ${name}: it is added, noted anew, and told once`, async (t) => {
      const place = await makeNoticePlace(t);
      const [one] = place.all;
      await place.note(one, { connected: { at: '2026-12-20T08:00:00.000Z', path: '/workspaces/earlier', ...earlier } });
      const before = await place.record(one);

      place.orca(addingFails(one));
      const [failed, ...more] = await place.look();
      await assertFailed(failed, one);
      assert.deepEqual([more, await place.record(one)], [[], before], 'as long as it fails, nothing is written');
      place.asked();

      place.orca({ fails: null });
      place.world.pass(MINUTE);
      assert.deepEqual(await place.look(), [ready(one)]);
      assert.deepEqual(place.asked(), [...LISTS, addRepository(one)]);
      const connected = { at: new Date(place.world.now()).toISOString(), path: one.path, server: one.environment, name: one.host };
      assert.deepEqual(await place.record(one), { ...before, connected });
      assert.deepEqual(await place.look(), []);
      assert.deepEqual(place.asked(), LISTS);
    });
  }

  test('its server goes away and another comes: quiet, then told again', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    assert.deepEqual(await place.look(), [ready(one)]);
    const noted = place.text(one);
    place.orca({ hosts: [], environments: [], repos: [] });
    assert.deepEqual(await place.look(), []);
    assert.equal(place.text(one), noted);
    place.asked();
    const again = { ...one, environment: 'env-again' };
    place.orca({ hosts: [sshHost(one.host, { id: 't-again' })], environments: [server(one.host, { id: 'env-again', orcadDeployment: { sshTargetId: 't-again' } })] });
    assert.deepEqual(await place.look(), [ready(one)]);
    assert.deepEqual(place.asked(), [...LISTS, addRepository(again)]);
    assert.equal((await place.record(one)).connected.server, 'env-again');
  });

  // ---- Only the new ones

  test('onlyNew: not connected before, and on for less than 30 minutes; else nobody is asked', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const since = (minutes) => ({ on: { since: new Date(place.world.now() - minutes * MINUTE).toISOString(), certainty: 'seen' } });
    const at = '2026-12-20T08:00:00.000Z';
    for (const [name, more, how] of [
      ['31 minutes', since(31)],
      ['30 minutes', since(30)],
      ['a day', since(24 * 60)],
      ['no "on"', { on: undefined }],
      ['"on" is null', { on: null }],
      ['not known since when', { on: { since: null, certainty: 'unknown' } }],
      ['connected before', { ...since(1), connected: { at, path: one.path, server: one.environment } }],
      ['connected before to another server', { ...since(1), connected: { at, path: one.path, server: 'env-earlier' } }],
      ['connected before, no server noted', { ...since(1), connected: { at, path: one.path } }],
      ['new, but it is to be left out', since(1), { except: [one.id] }],
      ['new, but it is to stop', { ...since(1), power: 'stopping' }],
    ]) {
      await place.note(one, { power: 'on', connected: undefined, ...more });
      const before = place.text(one);
      assert.deepEqual(await place.look({ onlyNew: true, ...how }), [], name);
      assert.deepEqual([place.asked(), place.text(one)], [[], before], name);
    }
    await place.note(one, { power: 'on', connected: undefined, ...since(29) });
    assert.deepEqual(await place.look({ onlyNew: true, except: [] }), [ready(one)]);
    assert.deepEqual(place.asked(), [...LISTS, addRepository(one)]);

    await place.note(one, { connected: undefined, ...since(31) });
    assert.deepEqual(await place.look({ onlyNew: false }), [ready(one)], 'a full look finds an older one too');
  });

  test('onlyNew: of several, those that are new and not left out', async (t) => {
    const place = await makeNoticePlace(t, 3);
    const [first, second, third] = place.all;
    const since = new Date(place.world.now() - MINUTE).toISOString();
    for (const one of [first, second]) await place.note(one, { on: { since, certainty: 'seen' } });
    assert.deepEqual(await place.look({ onlyNew: true, except: [first.id] }), [ready(second)]);
    assert.deepEqual(place.asked(), [...LISTS, addRepository(second)]);
    assert.deepEqual(await place.look({ onlyNew: true, except: [first.id] }), []);
    assert.deepEqual(place.asked(), [], 'none is left, so nobody is asked');
    assert.deepEqual(byId(await place.look()), [first, third].map(ready));
  });

  test('Orca does not give one of its two lists: orca-failed, and nothing else happens', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    const before = place.text(one);
    for (const [command, notList] of [['host list', { hosts: { 0: sshHost(one.host) } }], ['environment list', { environments: { 0: server(one.host) } }]]) {
      const answer = (result) => ({ says: { [command]: JSON.stringify({ id: 'made-up', ok: true, result }) } });
      for (const trouble of [{ fails: command }, { says: { [command]: 'no JSON' } }, answer({}), answer(null), answer(notList)]) {
        const name = `${command}: ${JSON.stringify(trouble)}`;
        place.orca({ fails: null, says: {}, ...trouble });
        await failsWith(place.look(), 'orca-failed');
        // The two can go at once: then one may still run when the other has failed.
        assert.deepEqual(place.asked().filter((line) => !LISTS.includes(line)), [], name);
      }
    }
    place.orca({ fails: null, says: {} });
    await failsWith(place.look(undefined, { orca: path.join(place.world.root, 'no-orca') }), 'orca-failed');
    assert.equal(place.text(one), before);
    place.asked();
    assert.deepEqual(await place.look(), [ready(one)]);
  });

  test('one fails, one is off and one works: each has its own answer, and one look at the lists is enough for all', async (t) => {
    const place = await makeNoticePlace(t, 3);
    const [off, works, fails] = place.all;
    const before = [off, fails].map(place.text);
    place.world.setCodespace(off.name, { state: 'Shutdown' });
    place.orca(addingFails(off, fails));

    const told = byId(await place.look());
    assert.equal(told.length, 2);
    assert.deepEqual(told[0], ready(works));
    await assertFailed(told[1], fails);
    assert.deepEqual([off, fails].map(place.text), before);
    assert.deepEqual(place.asked(), [...LISTS, ...[off, fails].map(askGitHub), ...place.all.map(addRepository), listRepositories(fails)].sort());

    place.orca({ fails: null });
    assert.deepEqual(byId(await place.look()), [ready(off), ready(fails)]);
    assert.deepEqual(place.asked(), [...LISTS, addRepository(off), addRepository(fails)].sort());
  });

  test('a block without an end does not keep the other Codespace from being looked at', async (t) => {
    const place = await makeNoticePlace(t, 2);
    const [broken, whole] = place.all;
    const { sshConfig } = place.world;
    fs.writeFileSync(sshConfig, fs.readFileSync(sshConfig, 'utf8').replace(`# <<< codespaces-for-orca ${broken.id}\n`, ''));
    const told = await place.look();
    assert.deepEqual(told.filter(({ status }) => status === 'ready'), [ready(whole)]);
  });

  for (const [name, connected] of [['', undefined], [', connected again', { at: '2026-12-20T08:00:00.000Z', path: '/workspaces/earlier', server: 'env-earlier' }]]) {
    test(`two looks at once with one core${name}: one of them tells it`, async (t) => {
      const place = await makeNoticePlace(t, 2);
      for (const one of place.all) await place.note(one, { connected });
      const core = place.world.core();
      const told = (await Promise.all([core.newConnections(), core.newConnections()])).flat();
      assert.deepEqual(byId(told), place.all.map(ready));
    });
  }

  test('two looks at once from two processes: one of them tells it', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    place.world.change((state) => { state.holdAt = 'orca repo add'; });
    // These two would send the question to the Orca of another computer: the stand-in refuses them.
    const elsewhereOrca = { ORCA_ENVIRONMENT: 'made-up', ORCA_PAIRING_CODE: 'made-up' };
    const child = await startChild(t, 'call', { ...place.world.childOptions, method: 'newConnections', args: [] }, elsewhereOrca);
    child.go();
    await place.world.reached('orca repo add', child.done().catch(() => {}));
    const here = place.look();
    // It may go through, or wait for the other: both are right.
    await doneMeanwhile(t, place, one, here);
    place.world.release('orca repo add');
    const { result, error } = await child.done();
    assert.equal(error, undefined);
    assert.deepEqual([...result, ...(await here)], [ready(one)]);
    assert.equal((await place.record(one)).connected.path, one.path);
  });

  for (const point of ['orca host list', 'orca environment list', 'orca repo add', 'orca repo list']) {
    test(`the record goes away during "${point}": no news, and no new record`, async (t) => {
      const place = await makeNoticePlace(t);
      const [one] = place.all;
      // Only when the adding fails, it asks for the projects.
      if (point === 'orca repo list') place.orca({ ...addingFails(one), repos: [project(one, one.path, keyOf(one))] });
      place.world.change((state) => { state.holdAt = point; });
      const look = place.look();
      await place.world.reached(point, look);
      const removal = place.world.records.remove(one.id);
      const gone = await doneMeanwhile(t, place, one, removal);
      place.world.release(point);
      // When the look held the record, it was there until the end of the look.
      assert.deepEqual(await look, gone ? [] : [ready(one)]);
      await removal;
      assert.equal(place.text(one), null);
    });
  }

  test('what another part writes into the record meanwhile stays, the word for a stop above all', async (t) => {
    const place = await makeNoticePlace(t);
    const [one] = place.all;
    place.world.change((state) => { state.holdAt = 'orca repo add'; });
    const look = place.look();
    await place.world.reached('orca repo add', look);
    const change = place.world.records.change(one.id, (now) => ({ ...now, power: 'stopping', note: 'new' }));
    await doneMeanwhile(t, place, one, change);
    place.world.release('orca repo add');
    await look;
    await change;
    const { power, note, kept } = await place.record(one);
    assert.deepEqual({ power, note, kept }, { power: 'stopping', note: 'new', kept: ['as it is'] });
  });
});
