// A test file (FIXTURE_OWNED) that starts one process which stands until it is let go, and marks it:
// - gh: a call of gh held at "create" (world.js, gh-stand-in.js `hold`);
// - orca: a call of orca held at "orca bot list" (orca-stand-in.js `holdAt`);
// - ssh: a look over ssh held with holdLook (the ssh script of world.js);
// - watch: the watching child of child.js, started by startChild;
// - connection-watch: the watching child of connection-child.js, started by child('watch') of connection-place.js.
// The mark <mode>.json gives the pid of this test process (`pid`), the pid of the process that stands (`holder`),
// and the files with which a test asks it whether it still stands (`ping`, answered by `pong`). Then this process
// stays, until it is stopped or killed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { makePlace as makeConnectionPlace } from '../../helpers/connection-place.js';
import { makeNewsPlace } from '../../helpers/news-place.js';
import { makeNoticePlace } from '../../helpers/notice-place.js';
import { makeWorld, RANGER, startChild, until } from '../../helpers/world.js';
import { mark } from '../run/mark.js';
import { endsWithItsOwner } from './owner.js';

endsWithItsOwner();
const how = process.env.FIXTURE_OWNED;
const stays = () => new Promise(() => setInterval(() => {}, 2 ** 30)); // keeps the process; decides nothing
const inGitHub = (world, name) => path.join(world.childOptions.github, name);
/** The pids of the calls that stand held now, from their notes in the folder of the run. */
const heldPids = () => fs.readdirSync(process.env.CODESPACES_FOR_ORCA_NOTES)
  .flatMap((name) => /^held-(\d+)\.json$/.exec(name)?.[1] ?? []).map(Number);
/** The one child of this process whose command has `words`, as ps tells it. */
function childWith(words) {
  const lines = spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' }).stdout.split('\n');
  const found = lines.map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean)
    .filter(([, , ppid, command]) => Number(ppid) === process.pid && command.includes(words)).map(([, pid]) => Number(pid));
  if (found.length !== 1) throw new Error(`not one child with "${words}": ${found}`);
  return found[0];
}
/** The one held call of the run: its pid. */
function theHeld() {
  const held = heldPids();
  if (held.length !== 1) throw new Error(`not one held call: ${held}`);
  return held[0];
}

test(`owned.js: a process that stands, ${how}`, async (t) => {
  if (how === 'gh') {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ hold: 'request' });
    const creating = world.create(plan);
    creating.catch(() => {}); // it stays held
    await world.reached('create', creating);
    await world.holding('create', creating);
    const holder = Number(fs.readFileSync(inGitHub(world, 'pid-create'), 'utf8'));
    mark(how, { holder, ping: inGitHub(world, 'ping-create'), pong: inGitHub(world, 'pong-create') });
    return stays();
  }
  if (how === 'orca') {
    const { world, all: [one] } = await makeNoticePlace(t);
    world.change((state) => {
      Object.assign(state.orca, { running: true, fails: null, says: {}, bots: [RANGER] });
      state.holdAt = 'orca bot list';
    });
    const naming = world.core().nameBot(one.name, { bot: RANGER.id });
    naming.catch(() => {}); // it stays held
    await world.reached('orca bot list', naming);
    await world.holding('orca bot list', naming);
    mark(how, { holder: theHeld(), ping: inGitHub(world, 'ping-orca bot list'), pong: inGitHub(world, 'pong-orca bot list') });
    return stays();
  }
  if (how === 'ssh') {
    const place = await makeNewsPlace(t);
    place.world.holdLook();
    const round = place.round(0);
    round.catch(() => {}); // its look stays held
    await place.world.reached('look', round);
    mark(how, { holder: theHeld(), ping: inGitHub(place.world, 'ping-look'), pong: inGitHub(place.world, 'pong-look') });
    return stays();
  }
  if (how === 'watch') {
    const world = await makeWorld(t);
    const watcher = await startChild(t, 'watch', { ...world.childOptions, file: path.join(world.recordsDir, 'nothing.json') });
    watcher.go();
    await watcher.said('watching');
    mark(how, { holder: childWith('child.js watch'), ping: inGitHub(world, 'ping-watch'), pong: inGitHub(world, 'pong-watch') });
    return stays();
  }
  if (how === 'connection-watch') {
    const place = await makeConnectionPlace(t);
    const ending = path.join(place.root, 'ending');
    fs.writeFileSync(ending, '');
    const stop = path.join(place.root, 'stop');
    const reader = await place.child('watch', { file: place.sshConfig, ending, stop });
    reader.go();
    await reader.hears('watching');
    mark(how, { holder: childWith('connection-child.js watch'), ping: `${stop}.ping`, pong: `${stop}.pong` });
    return stays();
  }
  throw new Error(`FIXTURE_OWNED is gh, orca, ssh, watch or connection-watch, not ${how}`);
});
