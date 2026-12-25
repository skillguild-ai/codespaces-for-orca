// Issue 5, task 5.3: what `check` tells about the desktop: whether it runs, and when somebody was at
// it last (spec time-and-cost, "No work, so it stops": "nobody at its desktop"). Seam: core/check.sh
// on the standard input of bash, and the part `desktop` of its answer. The lock is a real one, held
// by another process. Where the system has no `flock` (macOS), the stand-in of the template's tests
// takes its place.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { everyFile, makePlace, reasons } from './helpers/check-place.js';
import { FLOCK, inSeconds, onSystem, STATE, utc } from './helpers/template-place.js';
import { atEnd } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);
const OFF = { on: false, lastInputAt: null };

/** A place to look at with the state folder of the template in it. */
async function withState(t, parent = 'work') {
  const place = await makePlace(t);
  if (!onSystem('flock')) fs.writeFileSync(place.at('bin', 'flock'), FLOCK, { mode: 0o755 });
  const state = path.join(place[parent], STATE);
  fs.mkdirSync(state, { recursive: true });
  const lock = path.join(state, 'desktop.lock');
  return {
    place, state, lock,
    /** Somebody was at the desktop at this time, in seconds. */
    input(seconds) {
      const file = path.join(state, 'desktop-input');
      fs.writeFileSync(file, '');
      fs.utimesSync(file, seconds, seconds);
    },
    /** A desktop that runs: a process that holds the lock. Gives a function that ends it. */
    async runs() {
      const child = spawn('flock', [lock, 'sh', '-c', 'echo held; exec sleep 600'], { env: place.env, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
      // Its output is closed when the last of its processes is gone, and the lock is free then.
      const closed = once(child, 'close');
      const end = async () => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {} // it is gone
        await closed;
      };
      atEnd(t, end);
      const [said] = await once(child.stdout, 'data');
      assert.equal(String(said), 'held\n');
      child.stdout.resume();
      return end;
    },
    /** Whether nobody holds the lock. */
    isFree: () => spawnSync('flock', ['-n', lock, 'true'], { env: place.env }).status === 0,
  };
}

describe('the script: somebody at the desktop', { concurrency: 5 }, () => {
  test('it is on as long as another process holds the lock, and off when that one ended', async (t) => {
    const { place, lock, runs } = await withState(t);
    const end = await runs();

    const during = (await place.look()).answer;
    assert.deepEqual(during.desktop, { on: true, lastInputAt: null });
    assert.deepEqual(reasons(during, 'desktop'), []);

    await end();
    assert.ok(fs.existsSync(lock), 'the lock file stays');
    const after = (await place.look()).answer;
    assert.deepEqual(after.desktop, OFF);
    assert.deepEqual(reasons(after, 'desktop'), []);
  });

  test('no lock file: it is off, and that is sure', async (t) => {
    const { place } = await withState(t);
    const { answer } = await place.look();
    assert.deepEqual(answer.desktop, OFF);
    assert.deepEqual(reasons(answer, 'desktop'), []);
  });

  test('no folder of the template: it is off, and that is sure', async (t) => {
    const place = await makePlace(t);
    const { answer } = await place.look();
    assert.deepEqual(answer.desktop, OFF);
    assert.deepEqual(reasons(answer, 'desktop'), []);
    assert.deepEqual(reasons(answer, 'template'), ['template-not-there'], 'while the template is still not known');
  });

  test('the last input is told while it is on and when it is off, and is not the last key', async (t) => {
    const { place, input, runs } = await withState(t);
    const at = inSeconds(0, -600);
    input(at);
    const off = (await place.look()).answer;
    assert.deepEqual(off.desktop, { on: false, lastInputAt: utc(at) });
    assert.notEqual(off.lastKeyAt, utc(at));

    await runs();
    const later = inSeconds(0, -60);
    input(later);
    const on = (await place.look()).answer;
    assert.deepEqual(on.desktop, { on: true, lastInputAt: utc(later) });
    assert.notEqual(on.lastKeyAt, utc(later));
  });

  test('a last input in the future counts as now', async (t) => {
    const { place, input } = await withState(t);
    input(inSeconds(2));

    const { answer } = await place.look();

    const at = Date.parse(answer.desktop?.lastInputAt);
    assert.ok(at >= Date.parse(answer.startedAt) && at <= Date.parse(answer.endedAt),
      `${answer.desktop?.lastInputAt} is between ${answer.startedAt} and ${answer.endedAt}`);
  });

  test('a folder of the template in the second of the folders is found too', async (t) => {
    const { place, input, runs } = await withState(t, 'home');
    const at = inSeconds(0, -600);
    input(at);
    await runs();

    const { answer } = await place.look({ folders: [place.work, place.home] });

    assert.deepEqual(answer.desktop, { on: true, lastInputAt: utc(at) });
  });

  test('the look changes no file and makes none, and leaves the lock as it was', async (t) => {
    const { place, state, lock, input, runs, isFree } = await withState(t);
    const onlyInput = async (what) => {
      const before = everyFile(state);
      const { answer } = await place.look();
      assert.equal(typeof answer.desktop?.on, 'boolean', `${what}: the desktop was looked at`);
      assert.deepEqual(everyFile(state), before, what);
    };
    input(inSeconds(0, -600));
    await onlyInput('no lock file');

    fs.writeFileSync(lock, 'what the desktop wrote there\n');
    fs.utimesSync(lock, inSeconds(-5), inSeconds(-5));
    await onlyInput('a free lock');
    assert.ok(isFree(), 'the look let go of the lock');

    const end = await runs();
    fs.utimesSync(lock, inSeconds(-5), inSeconds(-5));
    await onlyInput('a held lock');
    assert.ok(!isFree(), 'the desktop still has its lock');
    await end();
  });

  test('no program flock: not known when there is a lock file, with the reason', async (t) => {
    const { place, lock, input } = await withState(t);
    fs.writeFileSync(lock, '');
    input(inSeconds(0, -600));

    const { answer } = await place.look({ env: { PATH: place.pathWithout('flock') } });

    assert.strictEqual(answer.desktop, null);
    assert.deepEqual(answer.notSeen.filter((each) => each.what === 'desktop'), [{ what: 'desktop', where: null, reason: 'no-flock' }]);
  });

  test('no program flock and no lock file: it is off, which is sure, and the last input is told', async (t) => {
    const { place, input } = await withState(t);
    const at = inSeconds(0, -600);
    input(at);

    const { answer } = await place.look({ env: { PATH: place.pathWithout('flock') } });

    assert.deepEqual(answer.desktop, { on: false, lastInputAt: utc(at) });
    assert.deepEqual(reasons(answer, 'desktop'), []);
  });

  it('a state folder that cannot be read: not known, never "off"', { timeout: 120_000, skip: process.getuid() === 0 && 'root reads everything' }, async (t) => {
    const { place, state, runs } = await withState(t);
    await runs();
    fs.chmodSync(state, 0o000);
    let answer;
    try {
      ({ answer } = await place.look());
    } finally {
      fs.chmodSync(state, 0o700);
    }

    assert.strictEqual(answer.desktop, null);
    assert.equal(reasons(answer, 'desktop').length, 1, `notSeen names the desktop: ${JSON.stringify(answer.notSeen)}`);
  });

  test('the file with the password of the desktop is not read', async (t) => {
    const { place } = await withState(t);
    const password = 'q7RtZ2mK';
    const folder = path.join(place.home, '.local/state/orca-template/desktop');
    fs.mkdirSync(folder, { recursive: true });
    // A pipe with the password in it: who reads it takes it out.
    execFileSync('mkfifo', [path.join(folder, 'password')]);
    const pipe = fs.openSync(path.join(folder, 'password'), fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    t.after(() => fs.closeSync(pipe));
    fs.writeSync(pipe, password);

    const { answer, output } = await place.look({ folders: [place.work, place.home], seconds: 15 });

    assert.deepEqual(answer.desktop, OFF);
    assert.ok(!output.includes(password), 'it is not in the output');
    const left = Buffer.alloc(100);
    assert.equal(left.toString('utf8', 0, fs.readSync(pipe, left)), password, 'nobody read it');
  });
});
