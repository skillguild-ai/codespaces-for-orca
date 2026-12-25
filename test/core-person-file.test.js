// Issue 4, task 4.1: "The person's SSH configuration stays theirs". Another program may write the
// file while the plugin works on it: its change must not be lost. Seam: `editFile`, below
// `core.connection`, because only here can a test write exactly between the reading and the
// replacement. The files are real.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { editFile } from '../core/person-file.js';
import { failsWith, temporaryFolder } from './helpers/world.js';

const test = (name, work) => nodeTest(name, { timeout: 60_000 }, work);
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

const BLOCK = '# a block\n';
/** One character for each byte, as `change` gets it: the two bytes of an "é", and one that is no UTF-8. */
const ORIGINAL = 'Host work\n  User me # caf\xc3\xa9 \xff';

/** A file in a folder of its own, with this content or, for null, not there. */
async function aFile(t, content) {
  const file = path.join(await temporaryFolder(t), 'config');
  const write = (text) => fs.writeFileSync(file, text, 'latin1');
  if (content !== null) write(content);
  return {
    file,
    write,
    read: () => (fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : null),
    beside: () => fs.readdirSync(path.dirname(file)).filter((name) => name !== 'config'),
  };
}

const putBlockOnTop = (text) => BLOCK + (text ?? '');

test('nobody else writes: change is called once with the bytes, and its answer is what is there', async (t) => {
  for (const [before, change, after] of [
    [ORIGINAL, putBlockOnTop, BLOCK + ORIGINAL],
    [null, putBlockOnTop, BLOCK],
    [BLOCK, () => null, null],
  ]) {
    const { file, read, beside } = await aFile(t, before);
    const got = [];
    const answer = await editFile(file, async (text) => {
      got.push(text);
      await nextTurn();
      return change(text);
    });
    assert.deepEqual(got, [before]);
    assert.equal(answer, after);
    assert.equal(read(), after);
    assert.deepEqual(beside(), []);
  }
});

// What is there at first, what another program makes of it while `change` works for the first
// time, what `change` answers, and what must be there in the end.
const NEWS = `${ORIGINAL}\nHost news\n`;
const meanwhile = {
  'appends to the file': { before: ORIGINAL, news: NEWS, change: putBlockOnTop, after: BLOCK + NEWS },
  'changes one letter, so that the file is as long as before': {
    before: ORIGINAL, news: ORIGINAL.replace('me', 'us'), change: putBlockOnTop, after: BLOCK + ORIGINAL.replace('me', 'us'),
  },
  'makes the file, which was not there': { before: null, news: 'Host news\n', change: putBlockOnTop, after: `${BLOCK}Host news\n` },
  'deletes the file': { before: ORIGINAL, news: null, change: putBlockOnTop, after: BLOCK },
  'writes into a file that was to be deleted': {
    before: BLOCK,
    news: `${BLOCK}Host news\n`,
    change: (text) => text.replace(BLOCK, '') || null,
    after: 'Host news\n',
  },
};
for (const [name, { before, news, change, after }] of Object.entries(meanwhile)) {
  test(`another program ${name}: change is asked again with that, and nothing is lost`, async (t) => {
    const { file, write, read, beside } = await aFile(t, before);
    const got = [];
    const answer = await editFile(file, async (text) => {
      got.push(text);
      if (got.length === 1) {
        if (news === null) fs.rmSync(file);
        else write(news);
      }
      await nextTurn();
      return change(text);
    });
    assert.equal(read(), after);
    assert.deepEqual(got, [before, news], 'what change was asked with');
    assert.equal(answer, after);
    assert.deepEqual(beside(), [], 'nothing is left beside it');
  });
}

test('another program deletes the file right before the plugin does: no error, for that was wanted', async (t) => {
  const { file, read, beside } = await aFile(t, BLOCK);
  // No file system lets a test in between, so the call that deletes is the moment.
  const { rm, unlink } = fs.promises;
  let deletedBefore = 0;
  const second = (real) => (target, ...more) => {
    if (target === file && fs.existsSync(file)) {
      fs.rmSync(file);
      deletedBefore += 1;
    }
    return real(target, ...more);
  };
  const put = (functions) => {
    Object.assign(fs.promises, functions);
    syncBuiltinESMExports();
  };
  t.after(() => put({ rm, unlink }));
  put({ rm: second(rm), unlink: second(unlink) });

  assert.equal(await editFile(file, () => null), null);
  assert.equal(deletedBefore, 1, 'the other program was there first');
  assert.equal(read(), null);
  assert.deepEqual(beside(), []);
});

for (const [name, change] of [['a new content', putBlockOnTop], ['no file', () => null]]) {
  test(`another program writes at every try, while change answers ${name}: it gives up, and the last news are there`, async (t) => {
    const { file, write, read, beside } = await aFile(t, ORIGINAL);
    let tries = 0;
    const promise = editFile(file, async (text) => {
      tries += 1;
      write(`news ${tries}\n`);
      await nextTurn();
      return change(text);
    });
    await failsWith(promise, 'ssh-config-failed');
    assert.ok(tries > 1, 'it did try again');
    assert.equal(read(), `news ${tries}\n`);
    assert.deepEqual(beside(), [], 'nothing is left beside it');
  });
}
