// Issue 7, task 7.2: a click on "Start" in the panel (interface 7.2b, 10). Without an entry in the SSH
// configuration Orca could not connect, so it is written first; one that is there is the person's to change, and
// stays. Seam: `createCore(...).startWithEntry(name)`, the file of the SSH configuration, and what went to
// GitHub. The start itself has its own tests (core-power).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeOwn, test } from './helpers/change-place.js';
import { CKSUM_FAILS, folderWithCksum } from './helpers/connection-place.js';
import { failsWith } from './helpers/world.js';

const PERSONS = 'Host work\n  User me\n  IdentityFile /tmp/mine\n\n# the end, without a line break';

/** An own that is off, with this SSH configuration (null: no file). */
async function make(t, { config = PERSONS, state = 'Shutdown' } = {}) {
  const own = await makeOwn(t, { allows: ['start'] });
  const { world, id, name } = own;
  world.change((now) => {
    now.courses = { stop: null, start: [[3, 'Starting'], [9, 'Available']] };
    now.watch = { record: path.join(world.recordsDir, `${id}.json`), sshConfig: world.sshConfig, block: `# >>> codespaces-for-orca ${id} ` };
  });
  if (state === 'Shutdown') world.turnOff(name);
  await world.records.change(id, (current) => ({ ...current, power: state === 'Shutdown' ? 'off' : 'on' }));
  fs.mkdirSync(path.dirname(world.sshConfig), { recursive: true });
  if (config !== null) fs.writeFileSync(world.sshConfig, config);
  return Object.assign(own, {
    config: () => (fs.existsSync(world.sshConfig) ? fs.readFileSync(world.sshConfig, 'utf8') : null),
    write: (text) => fs.writeFileSync(world.sshConfig, text),
    addEntry: (host, options) => world.core(options).connection.add({ id, name, host }),
    start: () => world.core().startWithEntry(name),
    async isOn() {
      const { power, order } = await own.record();
      assert.deepEqual([power, order, own.onGitHub().state], ['on', undefined, 'Available']);
    },
    async isUntouched() {
      const { power, order } = await own.record();
      assert.deepEqual([power, order, own.onGitHub().state, world.starts()], ['off', undefined, 'Shutdown', []], 'no start was asked for');
    },
  });
}

describe('startWithEntry', { concurrency: 6 }, () => {
  test('no entry: it is written before the start goes out, as `connect` writes it, and the answer is that of a start', async (t) => {
    const [own, usual] = [await make(t), await make(t)];
    await usual.addEntry('codespace-made-by-the-plugin');
    const answer = await own.start();
    assert.deepEqual(answer, await usual.world.core().start(usual.name));
    assert.equal(answer.status, 'on');
    await own.isOn();
    assert.deepEqual(own.world.starts().map(({ seen }) => seen.block), [true], 'the entry was there when the start went out');

    const written = own.config();
    assert.ok(written.endsWith(PERSONS), 'what the person wrote stays');
    assert.match(written, /^Host codespace-made-by-the-plugin$/m);
    await own.world.core().connect({ id: own.id, name: own.name, displayName: 'made by the plugin' });
    assert.equal(own.config(), written, 'and `connect` finds nothing to change');
  });

  test('no file for it either, and one that is on already: the entry is written, and no start goes out', async (t) => {
    const own = await make(t, { config: null, state: 'Available' });
    assert.equal((await own.start()).status, 'on');
    assert.match(own.config(), /^Host codespace-made-by-the-plugin$/m);
    assert.deepEqual(own.world.starts(), []);
  });

  for (const [what, change] of [
    ['as it was written', (text) => text],
    ['changed by the person', (text) => text.replace('  ConnectTimeout 120', '  ConnectTimeout 7\n  # mine')],
  ]) {
    test(`an entry that is there, ${what}: it stays to the byte, and the start goes on`, async (t) => {
      const own = await make(t);
      await own.addEntry('my-own-name');
      const before = own.config();
      own.write(change(before));
      if (what !== 'as it was written') assert.notEqual(own.config(), before);
      const config = own.config();
      assert.equal((await own.start()).status, 'on');
      await own.isOn();
      assert.equal(own.config(), config);
    });
  }

  // Issue 55: each start looks first, also when the entry was written long ago.
  for (const [where, line, harm] of [
    ['elsewhere in the file', '  RemoteForward 9000 localhost:9000', (text, line) => `${text}\nHost *\n${line}\n`],
    ['inside the entry itself', '  ForwardAgent yes', (text, line) => text.replace('  User vscode\n', `  User vscode\n${line}\n`)],
  ]) {
    test(`an entry that is there, and a setting that hurts it ${where}: refused with its line, nothing starts and nothing is written; without the line it starts`, async (t) => {
      const own = await make(t);
      await own.addEntry('my-own-name');
      const good = own.config();
      const config = harm(good, line);
      own.write(config);
      const { message } = await failsWith(own.start(), 'settings-differ');
      const number = config.split('\n').indexOf(line) + 1;
      assert.ok(number > 0 && message.includes(own.world.sshConfig), message);
      assert.match(message, new RegExp(`\\bline ${number}\\b`));
      await own.isUntouched();
      assert.equal(own.config(), config);

      own.write(good);
      assert.equal((await own.start()).status, 'on');
      await own.isOn();
    });
  }

  for (const [what, change, code, fact] of [
    ['an entry without its end', (text) => text.replace(/^# <<< codespaces-for-orca .*\n/m, ''), 'block-unclear', /\b(?:take|remove|delete)\b/i],
    ['an entry that is there twice', (text) => `${text}\n${text}`, 'block-unclear', /\b(?:take|remove|delete)\b/i],
    ['a file that ssh cannot read', (text) => `${text}\nHost work\n  NoSuchSetting yes\n`, 'ssh-config-bad', /nosuchsetting/i],
  ]) {
    test(`${what}: nobody can say what holds, so each start is refused and says what to do, nothing starts and nothing is written`, async (t) => {
      const own = await make(t);
      await own.addEntry('my-own-name');
      const config = change(own.config());
      assert.notEqual(config, own.config());
      own.write(config);
      for (const start of [own.start, () => own.world.core().start(own.name)]) {
        const { message } = await failsWith(start(), code);
        assert.match(message, fact);
        await own.isUntouched();
        assert.equal(own.config(), config);
      }
    });
  }

  test('an entry from when `gh` was in another place: it stays too', async (t) => {
    const own = await make(t);
    const elsewhere = path.join(own.world.root, 'gh-of-before');
    fs.copyFileSync(own.world.gh, elsewhere);
    await own.addEntry('cs-one', { gh: elsewhere });
    const config = own.config();
    assert.ok(config.includes('gh-of-before'));
    assert.equal((await own.start()).status, 'on');
    assert.equal(own.config(), config);
  });

  test('one that the plugin did not make: refused, nothing is written and nothing started', async (t) => {
    const own = await make(t);
    own.world.turnOff(own.stranger.name);
    await failsWith(own.world.core().startWithEntry(own.stranger.name), 'not-made-here');
    assert.equal(own.config(), PERSONS);
    assert.equal(own.onGitHub(own.stranger.name).state, 'Shutdown');
    assert.deepEqual(own.world.starts(), []);
  });

  test('the entry cannot be written: that is said, and no start is asked for', async (t) => {
    const hurt = await make(t, { config: 'Host *\n  RemoteForward 9000 localhost:9000\n' });
    await failsWith(hurt.start(), 'settings-differ');
    assert.equal(hurt.config(), 'Host *\n  RemoteForward 9000 localhost:9000\n');
    await hurt.isUntouched();

    const closed = await make(t);
    fs.chmodSync(closed.world.sshConfig, 0o400);
    await failsWith(closed.start(), 'ssh-config-failed');
    assert.equal(closed.config(), PERSONS);
    await closed.isUntouched();
  });
});

// Alone in the file at this moment, because the PATH is that of the whole process.
describe('a start while the program cksum fails', () => {
  test('refused, and it is named: Orca could not connect after it; nothing starts and nothing is written', async (t) => {
    const own = await make(t);
    await own.addEntry('my-own-name');
    const config = own.config();
    const { PATH } = process.env;
    t.after(() => { process.env.PATH = PATH; });
    process.env.PATH = `${folderWithCksum(own.world.root, CKSUM_FAILS)}:${PATH}`;
    for (const start of [own.start, () => own.world.core().start(own.name)]) {
      assert.match((await failsWith(start(), 'sum-failed')).message, /\bcksum\b/);
      await own.isUntouched();
      assert.equal(own.config(), config);
    }
    process.env.PATH = PATH;
    assert.equal((await own.start()).status, 'on');
  });
});
