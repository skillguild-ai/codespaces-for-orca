// Issue 4, task 4.1: the key, the block in the person's SSH configuration, and the check of what
// really holds there ("The person's SSH configuration stays theirs", "Key not there yet", "The
// Codespace does not control the computer"). Seam: `core.connection`.
// `ssh -G -F <file>` and `ssh-keygen` are real and say what holds. ~/.ssh is never read or
// written: each test has its own file, and `Include` gets absolute paths only.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  asSshUsesIt, assertSameBytes, HOST, ID, makePlace, manyBytes, NAME, SCRIPT, sshSays,
} from './helpers/connection-place.js';
import { failsWith } from './helpers/world.js';

const test = nodeTest;

/** Three Codespaces. The number of the second begins with the whole number of the first. */
const ONE = { id: 5572, name: 'one-x5v7wq9r', host: 'cs-first' };
const TWO = { id: 55728, name: 'two-x5v7wq9r', host: 'cs-second' };
const THREE = { id: 728, name: 'three-x5v7wq9r', host: 'cs-third' };

const rights = (file) => fs.statSync(file).mode & 0o777;
const lines = (...all) => all.map((line) => `${line}\n`).join('');

/** ssh would connect to this host through the plugin's script. */
function isConnected(place, host = HOST) {
  const [command = ''] = place.says(host).get('proxycommand');
  return command.includes('connect.sh');
}

/** The two halves belong together, there is no passphrase, and only the person can read it. */
function assertGoodKey(key) {
  assert.ok(fs.existsSync(key), 'the private key is there');
  assert.equal(rights(key) & 0o077, 0, 'nobody else can read the private key');
  const derived = execFileSync('ssh-keygen', ['-y', '-P', '', '-f', key], { encoding: 'utf8' }).split(' ');
  const written = fs.readFileSync(`${key}.pub`, 'utf8').split(' ');
  assert.equal(written[0], 'ssh-ed25519');
  assert.equal(written[1].trim(), derived[1].trim(), 'the public half belongs to the private one');
}

/** The lines between the two markers of a block, with where they stand in the file. */
function insideOf(text, id) {
  const all = text.split('\n');
  const start = all.findIndex((line) => line.startsWith(`# >>> codespaces-for-orca ${id} `));
  const end = all.findIndex((line) => line.trimEnd() === `# <<< codespaces-for-orca ${id}`);
  assert.ok(start >= 0 && end > start + 1, `the file has the block of ${id}, in:\n${text}`);
  return { all, start, end, inside: all.slice(start + 1, end) };
}

/** What a person does with an editor: gives the text with some lines of the block changed. */
function editBlock(text, id, edit) {
  const { all, start, end, inside } = insideOf(text, id);
  return [...all.slice(0, start + 1), ...edit(inside), ...all.slice(end)].join('\n');
}
const userLine = (inside) => {
  const at = inside.findIndex((line) => /vscode/.test(line) && !line.trimStart().startsWith('#'));
  assert.ok(at >= 0, 'the block names the user vscode');
  return at;
};
const withLine = (line) => (inside) => inside.toSpliced(userLine(inside) + 1, 0, line);

const marked = (difference, sign) => difference.split('\n').filter((line) => line.startsWith(`${sign} `));

// ---- a first connection ----

test('add: the host is ready for Orca, with a new file, a key, and a copy of the script', async (t) => {
  const place = await makePlace(t);
  fs.rmdirSync(path.dirname(place.sshConfig));

  const answer = await place.connection().add(place.codespace());

  assert.deepEqual(answer, { host: HOST, key: place.key });
  const says = place.says();
  assert.deepEqual(says.get('user'), ['vscode']);
  assert.equal(asSshUsesIt(says.get('identityfile')[0]), place.key, 'the key of the plugin comes first');
  assert.deepEqual(says.get('identityagent'), ['none'], 'no agent is asked');
  assert.deepEqual(says.get('userknownhostsfile'), ['/dev/null'], 'host keys are not kept');
  assert.match(says.get('stricthostkeychecking')[0], /^(no|off|false)$/, 'and not checked');
  assert.deepEqual(says.get('forwardagent'), ['no']);
  assert.ok(isConnected(place));

  assertGoodKey(place.key);
  assertSameBytes(fs.readFileSync(path.join(place.recordsDir, 'connect.sh')), fs.readFileSync(SCRIPT), 'the copy of the script');
  assert.equal(rights(place.sshConfig), 0o600);
  assert.equal(rights(path.dirname(place.sshConfig)), 0o700);
  assert.ok(!isConnected(place, 'elsewhere'), 'no other host goes there');
  assert.deepEqual(await place.connection().check(ID), { host: HOST });
});

test('end to end: the command that ssh takes from the file connects, also with odd names of folders', async (t) => {
  const place = await makePlace(t, { odd: "it's 100% mine, %h and $HOME too" });
  await place.connection().add(place.codespace());
  await place.setPower('on');

  const bytes = manyBytes(300_000);
  const back = await place.throughProxyCommand(HOST, bytes);

  assertSameBytes(back.subarray(0, bytes.length), bytes, 'what came back');
  assert.equal(back.subarray(bytes.length).toString('latin1'), 'last words');
  assert.deepEqual(place.small.calls().map(({ argv }) => argv), [
    ['api', '--hostname', 'github.com', `user/codespaces/${NAME}`, '--jq', '.state'],
    ['codespace', 'ssh', '-c', NAME, '--stdio', '--', '-i', place.key],
  ]);
  assert.equal(asSshUsesIt(place.says().get('identityfile')[0]), place.key);
  assertGoodKey(place.key);
});

test('end to end: when the record says "off", the command from the file refuses without calling gh', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  await place.setPower('off');

  await assert.rejects(
    place.throughProxyCommand(HOST, Buffer.from('hello')),
    /0 of 5 bytes, and said:.*\w+ \w+ \w+/,
  );
  assert.deepEqual(place.small.started(), [], 'no call of gh');
});

test('gh by its name: found on the PATH now, and run by its full path later', async (t) => {
  const place = await makePlace(t);
  const child = await place.child(
    'call',
    { core: { ...place.coreOptions, gh: 'gh' }, name: 'add', args: [place.codespace()] },
    { PATH: `${path.dirname(place.gh)}:${process.env.PATH}` },
  );
  child.go();
  assert.deepEqual((await child.done()).answer, { host: HOST, key: place.key });

  await place.setPower('on');
  await place.throughProxyCommand(HOST, Buffer.from('hello')); // with a short PATH
  assert.equal(place.small.connections().length, 1);
});

test('gh is not there: said, and nothing is changed', async (t) => {
  const place = await makePlace(t);
  place.write('Host work\n');
  for (const gh of [path.join(place.root, 'no', 'gh'), 'gh-that-nobody-has']) {
    await failsWith(place.connection({ gh }).add(place.codespace()), 'gh-missing');
    assert.equal(place.text(), 'Host work\n');
    assert.ok(!fs.existsSync(place.key), 'no key');
  }
  await place.connection().add(place.codespace());
  assert.ok(isConnected(place), 'while it works with one that is there');
});

for (const [what, options] of Object.entries({
  'the folder of the records, with a "': (place) => ({ recordsDir: path.join(place.root, 'my "own" one', 'records') }),
  'the folder of the records, with a line break': (place) => ({ recordsDir: path.join(place.root, 'my\nown', 'records') }),
  'gh, with a "': (place) => ({ gh: place.makeGh('my "own" gh').gh }),
  'gh, with a line break': (place) => ({ gh: place.makeGh('my\nown gh').gh }),
})) {
  test(`bad-path: ${what}: refused, and the SSH configuration is not touched`, async (t) => {
    const place = await makePlace(t);
    const folder = path.dirname(place.sshConfig);
    fs.rmdirSync(folder);
    const connection = place.connection(options(place));
    await failsWith(connection.add(place.codespace()), 'bad-path');
    assert.ok(!fs.existsSync(folder), 'its folder is not made');

    fs.mkdirSync(folder);
    place.write('Host work\n');
    await failsWith(connection.add(place.codespace()), 'bad-path');
    assert.equal(place.text(), 'Host work\n');
    assert.deepEqual(fs.readdirSync(folder), ['config']);
  });
}

const bad = {
  'bad-id': [{ id: '' }, { id: 'abc' }, { id: -1 }, { id: 1.5 }, { id: null }, { id: undefined }, { id: '12\nHost *' }],
  'bad-name': [
    ...['', ' ', 'a b', 'a/b', "a'b", '$(id)', 'a\nb', 'a%b', 'a_b', null, undefined, 7].map((name) => ({ name })),
    ...['', ' ', '*', 'cs-?', 'cs one', 'Cs-one', '-cs', '.cs', '_cs', '!cs', 'cs\n', 'cs-one\nHost *', 'cs%h', 'cs,b', '"cs"', 'zwölf', null, undefined, {}]
      .map((host) => ({ host })),
  ],
};
for (const [code, wishes] of Object.entries(bad)) {
  test(`${code}: refused, and nothing is changed`, async (t) => {
    const place = await makePlace(t);
    place.write('Host work\n');
    for (const wish of wishes) {
      await failsWith(place.connection().add(place.codespace(wish)), code);
      if (code === 'bad-id') {
        await failsWith(place.connection().check(wish.id), code);
        await failsWith(place.connection().remove(wish.id), code);
      }
    }
    assert.equal(place.text(), 'Host work\n');
    assert.ok(!fs.existsSync(place.key), 'no key was made');

    for (const host of ['0', 'c', 'cs.one_two-3']) {
      await place.connection().add(place.codespace({ host }));
      assert.ok(isConnected(place, host), `while ${host} is good`);
    }
  });
}

// ---- the key and the script ----

test('key: its comment names neither the person nor the computer', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());

  const inPublic = fs.readFileSync(`${place.key}.pub`, 'utf8');
  assert.match(inPublic, /^ssh-ed25519 \S+/);
  const inPrivate = execFileSync('ssh-keygen', ['-y', '-f', place.key], { encoding: 'utf8' });
  for (const text of [inPublic, inPrivate]) {
    const comment = text.trim().split(' ').slice(2).join(' ').toLowerCase();
    const words = comment.split(/[^a-z0-9]+/);
    for (const name of [os.userInfo().username, os.hostname(), os.hostname().split('.')[0]]) {
      assert.ok(!words.includes(name.toLowerCase()), `the comment "${comment}" names ${name}`);
      assert.ok(name.length < 4 || !comment.includes(name.toLowerCase()), `the comment "${comment}" names ${name}`);
    }
    assert.ok(!comment.includes('@'), comment);
  }
});

test('key: a good one is kept, for another Codespace too, and rights that are too wide are corrected', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(ONE);
  const before = [fs.readFileSync(place.key, 'utf8'), fs.readFileSync(`${place.key}.pub`, 'utf8')];

  await place.connection().add(TWO);
  fs.chmodSync(place.key, 0o644);
  await place.connection().add(ONE);

  assertGoodKey(place.key);
  assert.deepEqual([fs.readFileSync(place.key, 'utf8'), fs.readFileSync(`${place.key}.pub`, 'utf8')], before);
});

const damage = {
  'the private half is missing': (key) => fs.rmSync(key),
  'the public half is missing': (key) => fs.rmSync(`${key}.pub`),
  'the private half is empty': (key) => fs.writeFileSync(key, ''),
  'the public half is empty': (key) => fs.writeFileSync(`${key}.pub`, ''),
  'the private half is cut off': (key) => fs.writeFileSync(key, fs.readFileSync(key).subarray(0, 200)),
  'the public half belongs to another key': (key) => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'other', '-f', `${key}-other`]);
    fs.renameSync(`${key}-other.pub`, `${key}.pub`);
    fs.rmSync(`${key}-other`);
  },
};
for (const [name, harm] of Object.entries(damage)) {
  test(`key: ${name}: a good pair is there after the next add`, async (t) => {
    const place = await makePlace(t);
    await place.connection().add(place.codespace());
    assertGoodKey(place.key);
    harm(place.key);
    assert.throws(() => assertGoodKey(place.key), 'the pair is damaged now');

    await place.connection().add(place.codespace());
    assertGoodKey(place.key);
  });
}

test('script: a copy that is different is renewed', async (t) => {
  const place = await makePlace(t);
  const copy = path.join(place.recordsDir, 'connect.sh');
  await place.connection().add(place.codespace());
  fs.writeFileSync(copy, '#!/bin/bash\necho an older one\n');

  await place.connection().add(place.codespace());
  assertSameBytes(fs.readFileSync(copy), fs.readFileSync(SCRIPT), 'the copy of the script');
});

test('several processes at once: one key, every block, and all of it gone again', async (t) => {
  const place = await makePlace(t);
  const original = lines('# mine', 'Host work', '  User me');
  place.write(original);
  const all = Array.from({ length: 6 }, (_, i) => ({ id: 101 + i, name: `many-${i}`, host: `cs-many-${i}` }));

  const added = await place.together(all.map((one) => ['add', one]));
  assert.deepEqual(added.map(({ answer, error }) => answer ?? error), all.map(({ host }) => ({ host, key: place.key })));
  assertGoodKey(place.key);
  assert.equal(new Set(added.map(({ publicKey }) => publicKey)).size, 1, 'all got the same key');
  for (const { host } of all) assert.ok(isConnected(place, host), `${host} is there`);

  // Some go while others come: the key stays, for some are always there.
  const more = [ONE, TWO];
  const mixed = await place.together([
    ...all.slice(0, 3).map(({ id }) => ['remove', id]),
    ...more.map((one) => ['add', one]),
  ]);
  assert.deepEqual(mixed.map(({ error }) => error), Array(5).fill(undefined));
  for (const { host } of all.slice(0, 3)) assert.ok(!isConnected(place, host), `${host} is gone`);
  for (const { host } of [...all.slice(3), ...more]) assert.ok(isConnected(place, host), `${host} is there`);
  assert.equal(fs.readFileSync(`${place.key}.pub`, 'utf8'), added[0].publicKey);
  assertGoodKey(place.key);

  const removed = await place.together([...all.slice(3), ...more].map(({ id }) => ['remove', id]));
  assert.deepEqual(removed.map(({ answer, error }) => answer ?? error), Array(5).fill({ removed: true }));
  assert.equal(place.text(), original);
  assert.ok(!fs.existsSync(place.key), 'the key went with the last one');
});

// ---- byte for byte ----

const files = {
  'a usual one': lines('# mine', 'Host work', '  HostName work.example', '', 'Host *', '  ServerAliveInterval 30'),
  'no line break at the end': 'Host work\n  User me',
  'CRLF': 'Host work\r\n  User me\r\n\r\nHost *\r\n  Compression yes\r\n',
  'CRLF and no line break at the end': 'Host work\r\n  User me',
  'empty': '',
  'one line break': '\n',
  'empty lines at both ends': '\n\n\nHost work\n  User me\n\n\n\n',
  'bytes that are not UTF-8': Buffer.concat([Buffer.from('# caf\xe9 \xff\xfe\x80\n', 'latin1'), Buffer.from('Host work\n  User me\n# \xc3', 'latin1')]),
  'blocks of others': lines('# >>> another tool >>>', 'Host x', '# <<< another tool <<<', '# codespaces-for-orca 5572'),
};
for (const [name, content] of Object.entries(files)) {
  test(`byte for byte: ${name}, after one Codespace, and after three that go in any order`, async (t) => {
    const place = await makePlace(t);
    const original = Buffer.from(content);
    place.write(original);
    const beside = fs.readdirSync(path.dirname(place.sshConfig));

    await place.connection().add(ONE);
    assert.ok(isConnected(place, ONE.host), 'the block is there');
    assert.deepEqual(await place.connection().remove(ONE.id), { removed: true });
    assertSameBytes(place.read(), original, 'the file');

    for (const order of [[ONE, TWO, THREE], [THREE, TWO, ONE], [TWO, THREE, ONE]]) {
      for (const each of [ONE, TWO, THREE]) await place.connection().add(each);
      for (const [i, gone] of order.entries()) {
        for (const each of order.slice(i)) assert.ok(isConnected(place, each.host), `${each.host} is there`);
        await place.connection().remove(gone.id);
        assert.ok(!isConnected(place, gone.host), `${gone.host} is gone`);
      }
      assertSameBytes(place.read(), original, `the file after ${order.map(({ host }) => host)}`);
    }
    assert.deepEqual(fs.readdirSync(path.dirname(place.sshConfig)), beside, 'nothing is left beside it');
  });
}

test('no file: made by the first, gone after the last one, and its folder stays', async (t) => {
  const place = await makePlace(t);
  fs.rmdirSync(path.dirname(place.sshConfig));
  await place.connection().add(ONE);
  await place.connection().add(TWO);

  await place.connection().remove(ONE.id);
  assert.ok(isConnected(place, TWO.host), 'the other one stays');
  await place.connection().remove(TWO.id);

  assert.deepEqual(fs.readdirSync(path.dirname(place.sshConfig)), []);
});

test('what the person wrote in the meantime stays, at both ends and between the blocks', async (t) => {
  for (const original of [null, '', 'Host work\n  User me\n']) {
    const place = await makePlace(t);
    if (original !== null) place.write(original);
    await place.connection().add(ONE);
    place.write(`# between\n${place.text()}`);
    await place.connection().add(TWO);
    place.write(`# above\n${place.text()}Host later\n  User you`);
    assert.ok(isConnected(place, ONE.host) && isConnected(place, TWO.host));

    await place.connection().remove(ONE.id);
    await place.connection().remove(TWO.id);
    assert.equal(place.text(), `# above\n# between\n${original ?? ''}Host later\n  User you`);
  }
});

test('the key and the script stay as long as another Codespace is there, and go with the last', async (t) => {
  const place = await makePlace(t);
  const script = path.join(place.recordsDir, 'connect.sh');
  await place.connection().add(ONE);
  await place.connection().add(TWO);

  assert.deepEqual(await place.connection().remove(THREE.id), { removed: false }, 'one that was never there');
  assert.deepEqual(await place.connection().remove(ONE.id), { removed: true });
  assertGoodKey(place.key);
  assert.ok(fs.existsSync(script));

  assert.deepEqual(await place.connection().remove(TWO.id), { removed: true });
  for (const file of [place.key, `${place.key}.pub`, script]) assert.ok(!fs.existsSync(file), `${file} is gone`);
  assert.deepEqual(await place.connection().remove(TWO.id), { removed: false }, 'a second time');
});

test('the same again changes nothing, and other facts replace the block where it stands', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  User me\n';
  place.write(original);
  await place.connection().add(ONE);
  await place.connection().add(TWO);
  place.write(`# above\n${place.text()}`);
  const before = place.text();
  await place.connection().add(ONE);
  await place.connection().add(TWO);
  assert.equal(place.text(), before);

  await place.connection().add({ ...ONE, host: 'cs-renamed' });
  assert.ok(isConnected(place, 'cs-renamed'));
  assert.ok(!isConnected(place, ONE.host), 'the old name leads nowhere');
  assert.ok(isConnected(place, TWO.host), 'the other one is as it was');
  const order = (text) => [ONE, TWO].map(({ id }) => insideOf(text, id).start);
  const [first, second] = order(before);
  const [firstNow, secondNow] = order(place.text());
  assert.equal(first < second, firstNow < secondNow, 'the blocks stand in the same order');
  assert.ok(place.text().startsWith('# above\n') && place.text().endsWith(original));

  const other = place.makeGh('another gh');
  await place.connection({ gh: other.gh }).add(place.codespace({ host: 'cs-other' }));
  await place.connection({ gh: place.gh }).add(place.codespace({ host: 'cs-other' }));
  await place.connection({ gh: other.gh }).add(place.codespace({ host: 'cs-other' }));
  await place.setPower('on');
  await place.throughProxyCommand('cs-other', Buffer.from('hello'));
  assert.deepEqual([other.connections().length, place.small.connections().length], [1, 0], 'the new gh is used');

  for (const id of [ONE.id, TWO.id, ID]) await place.connection().remove(id);
  assert.equal(place.text(), `# above\n${original}`);
});

// ---- the file itself ----

test('rights: those of the file stay', async (t) => {
  for (const mode of [0o600, 0o644, 0o640]) {
    const place = await makePlace(t);
    place.write('Host work\n');
    fs.chmodSync(place.sshConfig, mode);
    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
    assert.equal(rights(place.sshConfig), mode, 'with the block');
    await place.connection().remove(ID);
    assert.equal(rights(place.sshConfig), mode, 'without it');
  }
});

for (const [name, content] of [['a file', 'Host work\n  User me'], ['a file that is not there yet', null]]) {
  test(`a link to a link to ${name}: both stay links, and the target is written`, async (t) => {
    const place = await makePlace(t);
    const dotfiles = path.join(place.root, 'home', 'dotfiles');
    fs.mkdirSync(dotfiles);
    const target = path.join(dotfiles, 'the real one');
    if (content !== null) fs.writeFileSync(target, content, { mode: 0o640 });
    fs.symlinkSync('the real one', path.join(dotfiles, 'ssh-config'));
    fs.symlinkSync('../dotfiles/ssh-config', place.sshConfig);
    const links = () => [place.sshConfig, path.join(dotfiles, 'ssh-config')].map((link) => fs.readlinkSync(link));

    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
    assert.deepEqual(links(), ['../dotfiles/ssh-config', 'the real one']);
    assert.equal(rights(target), content === null ? 0o600 : 0o640);

    await place.connection().remove(ID);
    assert.deepEqual(links(), ['../dotfiles/ssh-config', 'the real one']);
    if (content === null) assert.ok(!fs.existsSync(target), 'the target is gone again');
    else assert.equal(fs.readFileSync(target, 'utf8'), content);
    assert.deepEqual(fs.readdirSync(dotfiles).sort(), content === null ? ['ssh-config'] : ['ssh-config', 'the real one']);
  });
}

for (const [name, content] of [['a file', 'Host work\n  User me'], ['a file that is not there yet', null]]) {
  test(`the folder is a link, and in it a link to ${name}: the target counts from the real folder`, async (t) => {
    const place = await makePlace(t);
    const home = path.join(place.root, 'home');
    const dotfiles = path.join(place.root, 'dotfiles');
    fs.mkdirSync(path.join(dotfiles, 'ssh'), { recursive: true });
    fs.rmdirSync(path.join(home, '.ssh'));
    fs.symlinkSync('../dotfiles/ssh', path.join(home, '.ssh'));
    fs.symlinkSync('../real-config', place.sshConfig);
    const target = path.join(dotfiles, 'real-config');
    if (content !== null) fs.writeFileSync(target, content);
    const links = () => [path.join(home, '.ssh'), place.sshConfig].map((link) => fs.readlinkSync(link));

    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
    assert.match(fs.readFileSync(target, 'latin1'), /^# >>> codespaces-for-orca /);
    await place.connection().remove(ID);
    assert.equal(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null, content);
    assert.deepEqual(links(), ['../dotfiles/ssh', '../real-config']);
    assert.deepEqual(fs.readdirSync(home), ['.ssh'], 'nothing is written elsewhere');
  });
}

test('a file that the person made read-only: said, and left with its rights and its folder', async (t) => {
  for (const mode of [0o400, 0o444]) {
    const place = await makePlace(t);
    const isLeftAlone = async (work) => {
      const before = place.text();
      fs.chmodSync(place.sshConfig, mode);
      await failsWith(work(), 'ssh-config-failed');
      assert.equal(place.text(), before);
      assert.equal(rights(place.sshConfig), mode);
      assert.deepEqual(fs.readdirSync(path.dirname(place.sshConfig)), ['config']);
      fs.chmodSync(place.sshConfig, 0o600);
    };
    place.write('Host work\n');
    await isLeftAlone(() => place.connection().add(place.codespace()));
    await place.connection().add(place.codespace());
    await isLeftAlone(() => place.connection().remove(ID));
    assert.ok(isConnected(place), 'the block is still there');
  }
});

test('a file that cannot be read or written: said, and left', async (t) => {
  const place = await makePlace(t);
  const folder = path.join(place.root, 'a folder');
  fs.mkdirSync(folder);
  const notAFolder = path.join(place.root, 'a file');
  fs.writeFileSync(notAFolder, 'mine');
  for (const sshConfig of [folder, path.join(notAFolder, 'config')]) {
    await failsWith(place.connection({ sshConfig }).add(place.codespace()), 'ssh-config-failed');
  }
  assert.deepEqual(fs.readdirSync(folder), []);
  assert.equal(fs.readFileSync(notAFolder, 'utf8'), 'mine');
  await place.connection().add(place.codespace());
  assert.ok(isConnected(place), 'while a good place works');
});

test('one who reads the file all the time never sees half of it', async (t) => {
  const place = await makePlace(t);
  const original = `${'# a long line that a person wrote, again and again\n'.repeat(12_000)}Host work\n  User me\n`;
  place.write(original);
  const ending = path.join(place.root, 'ending');
  fs.writeFileSync(ending, original);
  const stop = path.join(place.root, 'stop');
  const reader = await place.child('watch', { file: place.sshConfig, ending, stop });
  reader.go();
  await reader.hears('watching');

  for (let i = 0; i < 8; i += 1) {
    await place.connection().add(ONE);
    await place.connection().add(TWO);
    await place.connection().remove(ONE.id);
    await place.connection().remove(TWO.id);
  }
  fs.writeFileSync(stop, '');
  const seen = await reader.done();

  assert.deepEqual(seen.wrong, []);
  assert.ok(seen.readings > 100, `it read ${seen.readings} times`);
  assert.deepEqual(seen.blocks.sort(), [0, 1, 2], 'it saw the file with none, one and two blocks');
});

// `Match exec` runs a command each time ssh reads the file, so also in the middle of `add`.
test('what another program writes while add is at work is not lost, also when the block goes again', async (t) => {
  const place = await makePlace(t);
  const flag = path.join(place.root, 'written');
  const program = path.join(place.root, 'other-program');
  const append = `[ -e '${flag}' ] || { : > '${flag}'; printf '# from another program\\n' >> '${place.sshConfig}'; }`;
  fs.writeFileSync(program, `#!/bin/sh\n${append}\n`, { mode: 0o755 });
  const harmless = lines(`Match exec "${program}"`, '  Compression yes');
  const hurtful = lines('Host *', '  RemoteForward 9000 localhost:9000');

  place.write(harmless);
  await place.connection().add(place.codespace());
  assert.ok(isConnected(place));
  await place.connection().remove(ID);
  assert.equal(place.text(), `${harmless}# from another program\n`);

  fs.rmSync(flag);
  place.write(harmless + hurtful);
  await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  assert.equal(place.text(), `${harmless}${hurtful}# from another program\n`);
});

// ---- other hosts ----

const above = lines('Compression yes', 'User someone', 'SendEnv LANG', 'Port 2200', 'IdentityFile /tmp/mine');
const whole = {
  'settings above the first Host line': `${above}\nHost work\n  User me\n\nHost *\n  ForwardAgent yes\n`,
  'only settings, and no Host line': above,
  'the same with CRLF and no line break at the end': above.replaceAll('\n', '\r\n').trimEnd(),
  'a Match for all at the end': `${above}Match all\n  ServerAliveInterval 17\n`,
};
for (const [name, content] of Object.entries(whole)) {
  test(`every other host means what it meant before: ${name}`, async (t) => {
    const place = await makePlace(t);
    place.write(content);
    const hosts = ['work', 'elsewhere', `${ONE.host}.example`, `x${ONE.host}`, 'localhost'];
    const before = hosts.map((host) => place.says(host).text);
    assert.match(before[1], /^compression yes$/m);
    assert.match(before[1], /^user someone$/m);

    for (const each of [ONE, TWO]) {
      await place.connection().add(each);
      assert.ok(isConnected(place, each.host));
      hosts.forEach((host, i) => assert.equal(place.says(host).text, before[i], `${host}, with ${each.host}`));
    }
  });
}

// ---- a person edits the block ----

test('a line that a person added: shown, left alone, and taken away only when the person agrees', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  User me';
  place.write(original);
  await place.connection().add(place.codespace());
  const ours = place.text();
  const edited = editBlock(ours, ID, withLine('  Port 2222'));
  place.write(edited);

  const errors = [
    await failsWith(place.connection().add(place.codespace()), 'block-edited'),
    await failsWith(place.connection().remove(ID), 'block-edited'),
  ];
  for (const { difference } of errors) {
    assert.deepEqual(marked(difference, '+').map((line) => line.slice(2).trim()), ['Port 2222']);
    assert.deepEqual(marked(difference, '-'), []);
  }
  await failsWith(place.connection().add(place.codespace({ agreedTo: 'yes' })), 'block-edited');
  await failsWith(place.connection().remove(ID, { agreedTo: '' }), 'block-edited');
  await failsWith(place.connection().add(place.codespace({ host: 'cs-renamed' })), 'block-edited');
  assert.equal(place.text(), edited, 'nothing was written');

  await place.connection().add(place.codespace({ agreedTo: errors[0].difference }));
  assert.equal(place.text(), ours, 'the block of the plugin is back');

  place.write(edited);
  assert.deepEqual(await place.connection().remove(ID, { agreedTo: errors[1].difference }), { removed: true });
  assert.equal(place.text(), original);
});

test('lines that a person took out or changed are shown as such', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  const ours = place.text();
  const { inside } = insideOf(ours, ID);
  const line = inside[userLine(inside)].trim();
  const bare = (difference, sign) => marked(difference, sign).map((each) => each.slice(2).trim());

  place.write(editBlock(ours, ID, (all) => all.toSpliced(userLine(all), 1)));
  const out = await failsWith(place.connection().add(place.codespace()), 'block-edited');
  assert.deepEqual([bare(out.difference, '-'), bare(out.difference, '+')], [[line], []]);

  const other = line.replace('vscode', 'root');
  place.write(editBlock(ours, ID, (all) => all.toSpliced(userLine(all), 1, `  ${other}`)));
  const changed = await failsWith(place.connection().remove(ID), 'block-edited');
  assert.deepEqual([bare(changed.difference, '-'), bare(changed.difference, '+')], [[line], [other]]);
});

test('an edited block and another name for Orca: only the edit is shown, and a yes to it is enough', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  const edited = editBlock(place.text(), ID, withLine('  Port 2222'));
  place.write(edited);
  const renamed = { host: 'cs-renamed' };

  const { difference } = await failsWith(place.connection().add(place.codespace(renamed)), 'block-edited');
  assert.equal(place.text(), edited);
  assert.deepEqual(marked(difference, '+').map((line) => line.slice(2).trim()), ['Port 2222']);
  assert.deepEqual(marked(difference, '-'), []);

  await place.connection().add(place.codespace({ ...renamed, agreedTo: difference }));
  assert.ok(isConnected(place, 'cs-renamed') && !isConnected(place));
  assert.deepEqual(place.says('cs-renamed').get('port'), ['22'], 'the edit is gone');
});

test('remove works without gh: at once, and for an edited block with the yes of the person', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  User me\n';
  place.write(original);
  const withoutGh = place.connection({ gh: path.join(place.root, 'no', 'gh') });
  await place.connection().add(place.codespace());
  const ours = place.text();
  assert.deepEqual(await withoutGh.remove(ID), { removed: true });
  assert.equal(place.text(), original);

  const edited = editBlock(ours, ID, withLine('  Port 2222'));
  place.write(edited);
  const { difference } = await failsWith(withoutGh.remove(ID), 'block-edited');
  assert.equal(place.text(), edited);
  const added = marked(difference, '+').map((line) => line.slice(2).trim());
  // Without gh the plugin cannot know its own line with the command.
  assert.deepEqual(added.filter((line) => !line.startsWith('ProxyCommand ')), ['Port 2222']);
  assert.doesNotMatch(difference, /^. # (>>>|<<<) /m, 'no line that marks the block');
  assert.deepEqual(await withoutGh.remove(ID, { agreedTo: difference }), { removed: true });
  assert.equal(place.text(), original);
});

test('a yes to one edit is no yes to the next', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  const ours = place.text();
  place.write(editBlock(ours, ID, withLine('  Port 2222')));
  const { difference } = await failsWith(place.connection().add(place.codespace()), 'block-edited');

  const twice = editBlock(place.text(), ID, withLine('  Compression yes'));
  place.write(twice);
  const again = await failsWith(place.connection().add(place.codespace({ agreedTo: difference })), 'block-edited');
  await failsWith(place.connection().remove(ID, { agreedTo: difference }), 'block-edited');
  assert.equal(place.text(), twice, 'nothing was written');
  assert.deepEqual(marked(again.difference, '+').map((line) => line.slice(2).trim()).sort(), ['Compression yes', 'Port 2222']);

  await place.connection().add(place.codespace({ agreedTo: again.difference }));
  assert.equal(place.text(), ours);
});

test('an edit in one block does not hold up another Codespace', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(ONE);
  await place.connection().add(TWO);
  place.write(editBlock(place.text(), ONE.id, withLine('  Port 2222')));

  await place.connection().add(TWO);
  await place.connection().remove(TWO.id);
  assert.ok(!isConnected(place, TWO.host));
  assert.deepEqual(place.says(ONE.host).get('port'), ['2222'], 'and the edit is still there');
  await failsWith(place.connection().remove(ONE.id), 'block-edited');
});

test('another kind of line ending is no edit', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  User me\n';
  place.write(original);
  await place.connection().add(place.codespace());
  place.write(place.text().replace(/\r?\n/g, '\r\n'));

  await place.connection().add(place.codespace());
  assert.ok(isConnected(place));
  assert.deepEqual(await place.connection().remove(ID), { removed: true });
  assert.equal(place.text(), original.replaceAll('\n', '\r\n'));
});

/** The text with the first line of the block of `id` changed. */
function editFirstLine(text, id, edit) {
  const { all, start } = insideOf(text, id);
  return all.with(start, edit(all[start])).join('\n');
}

// Orca knows the host by the name in this line, and the script connects to the Codespace that it names.
for (const [what, from, to] of [['name of the Codespace', NAME, 'another-x5v7wq9r'], ['name for Orca', HOST, 'cs-another']]) {
  test(`another ${what} in the first line of the block is an edit too: left alone, and taken away only with the yes of the person`, async (t) => {
    const place = await makePlace(t);
    const original = 'Host work\n  User me\n';
    place.write(original);
    await place.connection().add(place.codespace());
    const ours = place.text();
    const edited = editFirstLine(ours, ID, (line) => line.replace(` ${from} `, ` ${to} `));
    assert.notEqual(edited, ours);
    place.write(edited);

    const { difference } = await failsWith(place.connection().add(place.codespace()), 'block-edited');
    await failsWith(place.connection().remove(ID), 'block-edited');
    await failsWith(place.connection().add(place.codespace({ agreedTo: 'yes' })), 'block-edited');
    assert.equal(place.text(), edited, 'nothing was written');

    await place.connection().add(place.codespace({ agreedTo: difference }));
    assert.equal(place.text(), ours, 'the block of the plugin is back');
  });
}

for (const end of ['\n', '\r\n']) {
  test(`a block of an older version, whose check sum is over its inside alone, is no edit${end === '\n' ? '' : ', also with CRLF'}: renewed and removed without a question`, async (t) => {
    const place = await makePlace(t);
    const original = 'Host work\n  User me\n';
    place.write(original);
    await place.connection().add(place.codespace());
    const ours = place.text();
    // It had a line less, and its sum is that of the lines between the two markers, each with its line end.
    const shorter = editBlock(ours, ID, (inside) => inside.filter((line) => line !== '  GatewayPorts no'));
    assert.notEqual(shorter, ours);
    const sum = createHash('sha256').update(insideOf(shorter, ID).inside.map((line) => `${line}\n`).join('')).digest('hex').slice(0, 16);
    const old = editFirstLine(shorter, ID, (line) => line.replace(/[0-9a-f]{16}$/, sum)).replaceAll('\n', end);

    place.write(old);
    await place.connection().add(place.codespace());
    assert.equal(place.text(), ours.replaceAll('\n', end), 'renewed');
    place.write(old);
    assert.deepEqual(await place.connection().remove(ID), { removed: true });
    assert.equal(place.text(), original.replaceAll('\n', end));

    // What a person changed in it since is an edit still.
    const edited = editBlock(old.replaceAll('\r\n', '\n'), ID, withLine('  Port 2222')).replaceAll('\n', end);
    place.write(edited);
    await failsWith(place.connection().add(place.codespace()), 'block-edited');
    assert.equal(place.text(), edited);
  });
}

const unclear = {
  'the first line is missing': (all, start) => all.toSpliced(start, 1),
  'the last line is missing': (all, start, end) => all.toSpliced(end, 1),
  'the first line is there twice': (all, start) => all.toSpliced(start, 0, all[start]),
  'the last line is there twice': (all, start, end) => all.toSpliced(end, 0, all[end]),
  'the whole block is there twice': (all, start, end) => all.toSpliced(end + 1, 0, ...all.slice(start, end + 1)),
  'a note stands behind the last line': (all, start, end) => all.with(end, `${all[end]} # my note`),
  'the last line of another block stands inside': (all, start) => all.toSpliced(start + 2, 0, `# <<< codespaces-for-orca ${ID + 1}`),
};
for (const [name, harm] of Object.entries(unclear)) {
  test(`block-unclear: ${name}: the file is left as it is`, async (t) => {
    const place = await makePlace(t);
    place.write('Host work\n  User me\n');
    await place.connection().add(place.codespace());
    const { all, start, end } = insideOf(place.text(), ID);
    const harmed = harm(all, start, end).join('\n');
    place.write(harmed);

    await failsWith(place.connection().add(place.codespace()), 'block-unclear');
    await failsWith(place.connection().remove(ID), 'block-unclear');
    assert.equal(place.text(), harmed);
  });
}

test('a comment that only looks like a marker stays, and does not hinder the last clean-up', async (t) => {
  const comment = '# >>> codespaces-for-orca notes\n';
  for (const original of [null, 'Host work\n']) {
    const place = await makePlace(t);
    if (original !== null) place.write(original);
    await place.connection().add(place.codespace());
    place.write(`${comment}${place.text()}`);
    assert.deepEqual(await place.connection().remove(ID), { removed: true });
    assert.equal(place.text(), `${comment}${original ?? ''}`, 'only what the person wrote is left');
    assert.deepEqual(fs.readdirSync(place.recordsDir).filter((name) => /^(ssh-key|connect\.sh)/.test(name)), []);
  }
});

// ---- what a person's own entries bring in ----

// The setting as the person writes it, its name and its value as `ssh -G` prints them. Where
// something must hold instead, `holds` says what.
const takenBack = [
  { line: 'ForwardAgent yes', setting: 'forwardagent', hurts: 'yes', holds: /^no$/ },
  { line: 'ForwardX11 yes', setting: 'forwardx11', hurts: 'yes', holds: /^no$/ },
  { line: 'ControlMaster auto', setting: 'controlmaster', hurts: 'auto', holds: /^(no|false)$/ },
  { line: 'ControlPath /tmp/control', setting: 'controlpath', hurts: '/tmp/control' },
  { line: 'ProxyJump bastion', setting: 'proxyjump', hurts: 'bastion' },
  { line: 'ProxyUseFdpass yes', with: 'ProxyCommand /usr/bin/true', setting: 'proxyusefdpass', hurts: 'yes', holds: /^no$/ },
  { line: 'RemoteCommand uptime', setting: 'remotecommand', hurts: 'uptime' },
  { line: 'RequestTTY force', setting: 'requesttty', hurts: 'force' },
  { line: 'PermitLocalCommand yes', with: 'LocalCommand uptime', setting: 'permitlocalcommand', hurts: 'yes', holds: /^no$/ },
  { line: 'GatewayPorts yes', setting: 'gatewayports', hurts: 'yes', holds: /^no$/ },
  { line: 'IdentityAgent /tmp/agent', setting: 'identityagent', hurts: '/tmp/agent', holds: /^none$/ },
  { line: 'PKCS11Provider /tmp/provider.so', setting: 'pkcs11provider', hurts: '/tmp/provider.so' },
  { line: 'PreferredAuthentications password', setting: 'preferredauthentications', hurts: 'password' },
  { line: 'ConnectTimeout 1', setting: 'connecttimeout', hurts: '1' },
  { line: 'ClearAllForwardings yes', setting: 'clearallforwardings', hurts: 'yes', holds: /^no$/ }, // Orca forwards ports
];
for (const { line, with: extra, setting, hurts, holds } of takenBack) {
  test(`"Host *" with ${line}: does not hold for the Codespace, and stays for the others`, async (t) => {
    const place = await makePlace(t);
    const original = lines('Host *', `  ${line}`, ...(extra ? [`  ${extra}`] : []));
    place.write(original);
    assert.ok(place.says('elsewhere').get(setting).includes(hurts), 'it is a setting that ssh takes');

    await place.connection().add(place.codespace());

    const values = place.says().get(setting);
    assert.ok(!values.includes(hurts), `${setting} is ${values}`);
    if (holds) assert.match(values.join(), holds);
    assert.ok(isConnected(place), 'the way of the plugin holds');
    assert.ok(place.says('elsewhere').get(setting).includes(hurts), 'as before for another host');
    assert.deepEqual(await place.connection().check(ID), { host: HOST });
  });
}

test('PreferredAuthentications and ConnectTimeout of the person: the key can still be used, with time', async (t) => {
  const place = await makePlace(t);
  place.write(lines('PreferredAuthentications password', 'ConnectTimeout 1'));
  await place.connection().add(place.codespace());
  const says = place.says();
  const [ways = 'publickey'] = says.get('preferredauthentications');
  assert.ok(ways.split(',').includes('publickey'), ways);
  const [timeout = 'none'] = says.get('connecttimeout');
  assert.ok(timeout === 'none' || Number(timeout) >= 30, `ConnectTimeout is ${timeout}`);
});

// Not in the list of the interface, but each of these breaks the connection: it must not hold
// while `add` says that all is well.
for (const [line, setting, hurts] of [
  ['PubkeyAuthentication no', 'pubkeyauthentication', /^(no|false)$/],
  ['SessionType none', 'sessiontype', /^none$/],
  ['StdinNull yes', 'stdinnull', /^yes$/],
  // These two do not break it, but open a network device, and show another certificate of the person.
  ['Tunnel yes', 'tunnel', /^(yes|point-to-point|ethernet)$/],
  ['CertificateFile /tmp/mine-cert.pub', 'certificatefile', /mine-cert/],
]) {
  test(`"Host *" with ${line}: does not hold for the Codespace, or is refused`, async (t) => {
    const place = await makePlace(t);
    const original = lines('Host *', `  ${line}`);
    place.write(original);
    assert.match(place.says('elsewhere').get(setting)[0], hurts);

    let refused = null;
    await place.connection().add(place.codespace()).catch((error) => (refused = error));
    if (refused) {
      assert.equal(refused.code, 'settings-differ', refused.message);
      const named = refused.differences.find((one) => one.setting === setting);
      assert.deepEqual(named?.from.map((each) => each.line), [2], refused.message);
      assert.equal(place.text(), original);
    } else {
      assert.ok(isConnected(place));
      assert.doesNotMatch(place.says().get(setting).join(), hurts);
    }
  });
}

// Where the first value is the person's, nothing in the entry of the plugin helps.
const aboveIt = (line, text) => `Host cs-*\n${line}\n${text}`;
const insideIt = (line, text) => editBlock(text, ID, withLine(line));
const insteadOfNo = (line, text) => editBlock(text, ID, (inside) => inside.map((each) => (each === '  ForwardAgent no' ? line : each)));
for (const [where, line, setting, hurts, put] of [
  ['above the block', 'Tunnel yes', 'tunnel', /^(yes|point-to-point|ethernet)$/, aboveIt],
  ['inside the block', 'Tunnel yes', 'tunnel', /^(yes|point-to-point|ethernet)$/, insideIt],
  ['above the block', 'CertificateFile /tmp/mine-cert.pub', 'certificatefile', /mine-cert/, aboveIt],
  // ssh takes the path of an agent also after a "no".
  ['inside the block, beside the "no"', 'ForwardAgent /tmp/agent.sock', 'forwardagent', /agent\.sock/, insideIt],
  ['inside the block, instead of the "no"', 'ForwardAgent /tmp/agent.sock', 'forwardagent', /agent\.sock/, insteadOfNo],
]) {
  test(`check: ${line} ${where} is refused and named`, async (t) => {
    const place = await makePlace(t);
    await place.connection().add(place.codespace());
    place.write(put(`  ${line}`, place.text()));
    assert.match(place.says().get(setting)[0], hurts, 'it holds');
    const { differences, message } = await failsWith(place.connection().check(ID), 'settings-differ');
    const number = place.text().split('\n').indexOf(`  ${line}`) + 1;
    assert.deepEqual(differences.map((one) => [one.setting, one.from.map((each) => each.line)]), [[setting, [number]]]);
    if (put === aboveIt) return;
    // To leave the host out would switch the entry of the plugin off.
    assert.doesNotMatch(message, /!(?:originalhost )?cs-one/);
    assert.match(message, /\b(?:take|remove|delete)\b/i, 'what to do with the line');
  });
}

const harmless = [
  ['another key of the person', 'IdentityFile /tmp/mine'],
  ['words about the language and the terminal', 'SendEnv LANG LC_* TERM', 'SendEnv LC_ALL COLORTERM', 'SetEnv LC_ALL=C TERM=xterm'],
  ['a word about the language with an underscore more', 'SendEnv LC_TERMINAL LC_TERMINAL_VERSION'],
  ['no certificate', 'CertificateFile none'],
  ['usual settings that do no harm', 'ServerAliveInterval 60', 'ServerAliveCountMax 5', 'Compression yes', 'HashKnownHosts yes', 'AddKeysToAgent yes', 'LogLevel ERROR'],
];
for (const [name, ...settings] of harmless) {
  test(`"Host *" with ${name} is no reason to refuse`, async (t) => {
    const place = await makePlace(t);
    place.write(lines('Host *', ...settings.map((line) => `  ${line}`)));
    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
    assert.equal(place.says().get('identityfile')[0], place.key, 'the key of the plugin comes first');
    assert.deepEqual(await place.connection().check(ID), { host: HOST });
  });
}

/**
 * The error names this one setting with this one place. `line` counts in the file as it is
 * after the call: that is the file in which the person looks.
 */
function assertNames(error, { setting, is, should = null, file, line, entry, text }) {
  assert.deepEqual([...new Set(error.differences.map((one) => one.setting))], [setting]);
  const [difference] = error.differences;
  if (is !== undefined) assert.equal(difference.is, is);
  assert.equal(difference.should, should);
  const from = error.differences.flatMap((one) => one.from);
  assert.deepEqual(
    from.map((one) => ({ ...one, file: fs.realpathSync(one.file) })),
    [{ file: fs.realpathSync(file), line, entry, text }],
  );
  assert.equal(fs.readFileSync(file, 'latin1').split('\n')[line - 1].trim(), text, 'the line stands there');
  for (const part of [from[0].file, String(line), entry ?? '']) {
    assert.ok(error.message.includes(part), `the message names ${part}: ${error.message}`);
  }
}

const refused = [
  ['remoteforward', 'RemoteForward 9000 localhost:9000', '9000 [localhost]:9000'],
  ['remoteforward', 'RemoteForward 9001'],
  ['remoteforward', 'remoteforward = 9000 localhost:9000', '9000 [localhost]:9000'],
  ['remoteforward', 'RemoteForward\t9000\tlocalhost:9000', '9000 [localhost]:9000'],
  ['localforward', 'LocalForward 9000 localhost:9000', '9000 [localhost]:9000'],
  ['dynamicforward', 'DynamicForward 1080', '1080'],
  ['sendenv', 'SendEnv MY_SECRET', 'MY_SECRET'],
  ['sendenv', 'SendEnv MY_LC_X', 'MY_LC_X'],
  ['sendenv', 'SendEnv *', '*'],
  ['sendenv', 'SendEnv L*', 'L*'],
  ['setenv', 'SetEnv MY_SECRET=word', 'MY_SECRET=word'],
];
for (const [setting, text, is] of refused) {
  test(`"Host *" with ${JSON.stringify(text)}: refused and named, and the block goes again`, async (t) => {
    const place = await makePlace(t);
    const original = lines('# mine', 'Host work', '  User me', '', 'Host *', '  Compression yes', `  ${text}`);
    place.write(original);
    assert.equal(place.says('elsewhere').get(setting).length, 1, 'it is a setting that ssh takes');

    const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');

    assert.equal(place.text(), original, 'the person\'s entry is left alone, and there is no block');
    assertNames(error, {
      setting, is: is ?? place.says('elsewhere').get(setting)[0], file: place.sshConfig, line: 7, entry: 'Host *', text,
    });
    // Without that line it works: it was the reason.
    place.write(original.replace(`  ${text}\n`, ''));
    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
  });
}

test('one bad word beside a good one, in two entries: both lines are named', async (t) => {
  const place = await makePlace(t);
  place.write(lines('Host cs-*', '  SendEnv LANG MY_SECRET', 'Host *', '  SendEnv LC_*', '  SendEnv MY_TOKEN_NAME'));
  const { differences } = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  const values = differences.map(({ is }) => is).join(' ');
  assert.match(values, /MY_SECRET/);
  assert.match(values, /MY_TOKEN_NAME/);
  const places = new Set(differences.flatMap(({ from }) => from).map(({ line, entry, text }) => `${line} ${entry}: ${text}`));
  assert.deepEqual([...places].sort(), ['2 Host cs-*: SendEnv LANG MY_SECRET', '5 Host *: SendEnv MY_TOKEN_NAME']);
});

// The lines under `Host *`, and for each value that is refused the numbers of the lines that bring it in.
for (const [settings, culprits] of [
  [['SendEnv LANG LC_*', 'SendEnv *'], { '*': [3] }],
  [['SendEnv LANG', 'SendEnv L'], { L: [3] }],
  [['SendEnv AB', 'SendEnv A B'], { AB: [2], A: [3], B: [3] }],
  [['SetEnv A=1 B=2', 'SetEnv AB=3 C=A'], { 'A=1': [2], 'B=2': [2] }],
]) {
  test(`only the line with exactly this word is named: ${settings.join(', ')}`, async (t) => {
    const place = await makePlace(t);
    place.write(lines('Host *', ...settings.map((line) => `  ${line}`)));
    const { differences } = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.deepEqual(Object.fromEntries(differences.map(({ is, from }) => [is, from.map(({ line }) => line)])), culprits);
  });
}

// Forms whose place ssh does not tell. The plugin may find the place, or say that it did not.
for (const entry of ['Match=all', 'Match final all']) {
  test(`${entry}: its line is named, or it is said that the place was not found, and no other line is blamed`, async (t) => {
    const place = await makePlace(t);
    place.write(lines('Host *', '  SendEnv LANG', entry, '  SendEnv MY_SECRET'));
    const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.deepEqual(error.differences.map(({ is }) => is), ['MY_SECRET']);
    const [{ from }] = error.differences;
    if (from.length === 0) assert.match(error.message, /not found/);
    else assert.deepEqual(from.map(({ line }) => line), [4]);
  });
}

test('a setting above the first Host line is named without an entry, also with CRLF', async (t) => {
  for (const end of ['\n', '\r\n']) {
    const place = await makePlace(t);
    const original = lines('# mine', 'RemoteForward 9000 localhost:9000', 'Host work', '  User me').replaceAll('\n', end);
    place.write(original);
    const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.equal(place.text(), original);
    assertNames(error, {
      setting: 'remoteforward', is: '9000 [localhost]:9000', file: place.sshConfig, line: 2, entry: null,
      text: 'RemoteForward 9000 localhost:9000',
    });
  }
});

test('entries that do not hold for the Codespace are not blamed, though they say the same', async (t) => {
  const place = await makePlace(t);
  const forward = '  RemoteForward 9000 localhost:9000';
  const others = lines('Host other', forward, 'Host * !cs-one', forward, 'Match host other', forward);
  place.write(others);
  await place.connection().add(place.codespace());
  assert.ok(isConnected(place), 'none of them holds, so it is no reason to refuse');
  await place.connection().remove(ID);

  place.write(`${others}${lines('Host work cs-?ne', forward)}${others}`);
  const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  assertNames(error, {
    setting: 'remoteforward', is: '9000 [localhost]:9000', file: place.sshConfig, line: 8, entry: 'Host work cs-?ne',
    text: forward.trim(),
  });
  assert.doesNotMatch(error.message, /Host other|Host \*|Match/);
});

for (const entry of ['Match host "cs-*"', 'Match all', 'Match originalhost cs-one user vscode', 'match user=vscode']) {
  test(`${entry}: refused and named`, async (t) => {
    const place = await makePlace(t);
    const original = lines('Match host other', '  LocalForward 9000 localhost:9000', entry, '  LocalForward 9000 localhost:9000');
    place.write(original);
    const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.equal(place.text(), original);
    assertNames(error, {
      setting: 'localforward', is: '9000 [localhost]:9000', file: place.sshConfig, line: 4, entry,
      text: 'LocalForward 9000 localhost:9000',
    });
  });
}

const bringsIn = lines('# notes', '', 'Host *', '  RemoteForward 9000 localhost:9000');
const includes = {
  'by its path': (folder) => {
    fs.writeFileSync(path.join(folder, 'mine.conf'), bringsIn);
    return `Include ${folder}/mine.conf`;
  },
  'by a pattern, among others': (folder) => {
    for (const name of ['a.conf', 'z.conf']) fs.writeFileSync(path.join(folder, name), 'Host work\n  Compression yes\n');
    fs.writeFileSync(path.join(folder, 'mine.conf'), bringsIn);
    fs.writeFileSync(path.join(folder, 'mine.old'), bringsIn);
    return `Include ${folder}/*.conf`;
  },
  'through another one': (folder) => {
    fs.writeFileSync(path.join(folder, 'mine.conf'), bringsIn);
    fs.writeFileSync(path.join(folder, 'first.conf'), `Include ${folder}/mine.conf\n`);
    return `Include ${folder}/first.conf`;
  },
  'in quotes': (folder) => {
    fs.writeFileSync(path.join(folder, 'mine.conf'), bringsIn);
    return `Include "${folder}/mine.conf"`;
  },
};
for (const [name, prepare] of Object.entries(includes)) {
  test(`a file that is included ${name}: that file, its line and its entry are named`, async (t) => {
    const place = await makePlace(t);
    const folder = path.join(place.root, name === 'in quotes' ? 'my files' : 'files');
    fs.mkdirSync(folder);
    const original = `${prepare(folder)}\n\nHost work\n  User me\n`;
    place.write(original);
    assert.equal(place.says('elsewhere').get('remoteforward').length, 1, 'ssh finds it');

    const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.equal(place.text(), original);
    assertNames(error, {
      setting: 'remoteforward', is: '9000 [localhost]:9000', file: path.join(folder, 'mine.conf'), line: 4, entry: 'Host *',
      text: 'RemoteForward 9000 localhost:9000',
    });
    assert.equal(fs.readFileSync(path.join(folder, 'mine.conf'), 'utf8'), bringsIn, 'it is left alone');
  });
}

test('a file that is included only for another host is not blamed', async (t) => {
  const place = await makePlace(t);
  const file = path.join(place.root, 'theirs.conf');
  fs.writeFileSync(file, bringsIn);
  const forOther = lines('Host other', `  Include ${file}`);
  place.write(forOther);
  assert.equal(place.says('other').get('remoteforward').length, 1, 'it holds for that host');
  await place.connection().add(place.codespace());
  assert.ok(isConnected(place), 'and not for the Codespace');
  await place.connection().remove(ID);

  place.write(`${forOther}${bringsIn}`);
  const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  assertNames(error, {
    setting: 'remoteforward', is: '9000 [localhost]:9000', file: place.sshConfig, line: 6, entry: 'Host *',
    text: 'RemoteForward 9000 localhost:9000',
  });
});

test('the path of an agent under "Host *", which ssh takes though the entry of the plugin says "no": the line of the person is named', async (t) => {
  const place = await makePlace(t);
  const text = 'ForwardAgent /tmp/agent.sock';
  const original = lines('# mine', 'Host *', `  ${text}`);
  const named = { setting: 'forwardagent', should: 'no', file: place.sshConfig, entry: 'Host *', text };
  place.write(original);
  const error = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  assert.equal(place.text(), original);
  assertNames(error, { ...named, line: 3 });

  place.write('');
  await place.connection().add(place.codespace());
  place.write(`${place.text()}${original}`);
  assert.deepEqual(place.says().get('forwardagent'), ['/tmp/agent.sock'], 'it holds');
  assertNames(await failsWith(place.connection().check(ID), 'settings-differ'), { ...named, line: place.text().split('\n').indexOf(`  ${text}`) + 1 });
});

test('a certificate beside "CertificateFile none": refused, and only the line with the file is named', async (t) => {
  const place = await makePlace(t);
  const text = 'CertificateFile /tmp/mine-cert.pub';
  place.write(lines('Host *', '  CertificateFile none', `  ${text}`));
  assertNames(await failsWith(place.connection().add(place.codespace()), 'settings-differ'), {
    setting: 'certificatefile', file: place.sshConfig, line: 3, entry: 'Host *', text,
  });
});

// What the message tells the person to write, and the line when the person does so to the letter.
for (const [entry, hint, followed] of [
  ['Host *', '!cs-one', 'Host * !cs-one'],
  ['Match all', '!originalhost cs-one', 'Match !originalhost cs-one'], // "all" stands alone, or ssh refuses the file
  ['Match host "cs-*"', '!originalhost cs-one', 'Match host "cs-*" !originalhost cs-one'],
]) {
  test(`the hint for a line under ${entry} is ${hint}, and it works`, async (t) => {
    const place = await makePlace(t);
    const forward = '  RemoteForward 9000 localhost:9000';
    place.write(lines(entry, forward));
    const { message } = await failsWith(place.connection().add(place.codespace()), 'settings-differ');
    assert.ok(message.includes(hint), message);
    if (entry.startsWith('Match')) assert.doesNotMatch(message, /\bHost line\b|\s!cs-one/);
    else assert.doesNotMatch(message, /originalhost/);

    place.write(lines(followed, forward));
    await place.connection().add(place.codespace());
    assert.ok(isConnected(place));
    assert.equal(place.says('cs-elsewhere').get('remoteforward').length, 1, 'as before for another host');
  });
}

// ---- the check after a change of the file ----

for (const [line, host] of [[`Host = ${HOST}`, HOST], ['Host cs-renamed', 'cs-renamed']]) {
  test(`check: a person wrote "${line}" into the block: it is looked at for ${host}, and that one is named`, async (t) => {
    const place = await makePlace(t);
    await place.connection().add(place.codespace());
    const edited = editBlock(place.text(), ID, (inside) => inside.map((each) => (each === `Host ${HOST}` ? line : each)));
    place.write(edited);
    assert.ok(isConnected(place, host), 'ssh reads it so');
    assert.deepEqual(await place.connection().check(ID), { host });

    place.write(`${edited}${lines('Host *', '  RemoteForward 9000 localhost:9000')}`);
    const { message } = await failsWith(place.connection().check(ID), 'settings-differ');
    assert.match(message, new RegExp(`!${host}\\b`));
    if (host !== HOST) assert.doesNotMatch(message, /!cs-one\b/);
  });
}

test('what the check leaves for the script is replaced as a whole: who reads the one from before goes on to see all of it', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  const [name, ...others] = fs.readdirSync(place.recordsDir).filter((each) => each.includes(String(ID)));
  assert.ok(name && others.length === 0, 'one file for this Codespace, for it has no record here');
  const file = path.join(place.recordsDir, name);
  const before = fs.readFileSync(file, 'utf8');
  const reader = fs.openSync(file, 'r');
  t.after(() => fs.closeSync(reader));

  place.write(`${place.text()}${lines('Host work', '  User me')}`);
  await place.connection().check(ID);
  assert.notEqual(fs.readFileSync(file, 'utf8'), before, 'it was written anew');
  assert.equal(fs.readFileSync(reader, 'utf8'), before);
});

test('check: an entry that a person put above the block is named, and the file is left alone', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  const ours = place.text();
  assert.deepEqual(await place.connection().check(ID), { host: HOST });

  place.write(`# mine\nHost cs-*\n  ForwardAgent yes\n${ours}`);
  assert.deepEqual(place.says().get('forwardagent'), ['yes'], 'it holds: the first value wins');
  assertNames(await failsWith(place.connection().check(ID), 'settings-differ'), {
    setting: 'forwardagent', is: 'yes', should: 'no', file: place.sshConfig, line: 3, entry: 'Host cs-*', text: 'ForwardAgent yes',
  });

  place.write(`User someone\n${ours}`);
  assertNames(await failsWith(place.connection().check(ID), 'settings-differ'), {
    setting: 'user', is: 'someone', should: 'vscode', file: place.sshConfig, line: 1, entry: null, text: 'User someone',
  });
  assert.equal(place.text(), `User someone\n${ours}`);
});

test('check: ClearAllForwardings above the block would take the ports of Orca, so it is refused', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  place.write(`Host cs-*\n  ClearAllForwardings yes\n${place.text()}`);
  assertNames(await failsWith(place.connection().check(ID), 'settings-differ'), {
    setting: 'clearallforwardings', is: 'yes', should: 'no', file: place.sshConfig, line: 2, entry: 'Host cs-*',
    text: 'ClearAllForwardings yes',
  });
});

test('check: a key of the person above the block would be tried first, so it is refused', async (t) => {
  const place = await makePlace(t);
  await place.connection().add(place.codespace());
  place.write(`IdentityFile /tmp/mine\n${place.text()}`);
  const { differences } = await failsWith(place.connection().check(ID), 'settings-differ');
  assert.deepEqual(
    differences.map(({ setting, from }) => [setting, from.map(({ line, text }) => `${line}: ${text}`)]),
    [['identityfile', ['1: IdentityFile /tmp/mine']]],
  );
});

test('an entry that came later: check refuses and leaves the file, add refuses and takes the block out', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  User me\n';
  const later = 'Host *\n  DynamicForward 1080\n';
  place.write(original);
  await place.connection().add(place.codespace());
  place.write(`${place.text()}${later}`);
  const before = place.text();

  const error = await failsWith(place.connection().check(ID), 'settings-differ');
  assert.equal(place.text(), before);
  assertNames(error, {
    setting: 'dynamicforward', is: '1080', file: place.sshConfig, line: before.split('\n').indexOf('  DynamicForward 1080') + 1,
    entry: 'Host *', text: 'DynamicForward 1080',
  });

  await failsWith(place.connection().add(place.codespace()), 'settings-differ');
  assert.equal(place.text(), `${original}${later}`);
});

test('check: a Codespace without a block is not connected', async (t) => {
  const place = await makePlace(t);
  await failsWith(place.connection().check(ONE.id), 'not-connected');
  await place.connection().add(TWO);
  await failsWith(place.connection().check(ONE.id), 'not-connected');
  assert.deepEqual(await place.connection().check(TWO.id), { host: TWO.host });
});

test('a configuration that ssh cannot read: said in the words of ssh, and the file is as it was', async (t) => {
  const place = await makePlace(t);
  const original = 'Host work\n  NoSuchSetting yes\n';
  place.write(original);
  assert.throws(() => sshSays(place.sshConfig, 'work'), /nosuchsetting/i);

  const error = await failsWith(place.connection().add(place.codespace()), 'ssh-config-bad');
  assert.match(error.message, /nosuchsetting/i);
  assert.equal(place.text(), original);

  place.write('Host work\n');
  await place.connection().add(place.codespace());
  const broken = `${place.text()}  NoSuchSetting yes\n`;
  place.write(broken);
  assert.match((await failsWith(place.connection().check(ID), 'ssh-config-bad')).message, /nosuchsetting/i);
  assert.equal(place.text(), broken);
});
