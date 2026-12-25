// Task 7.1, second part, point 2: a mail address in a text from others is taken out, and what only looks a
// little like one stays, such as a package with its version or a picture for a sharp screen.
// Seam: `clean`, `shortName` and `short` of core/foreign-text.js. In a plan: test/core-delete.test.js.
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { clean, short, shortName } from '../core/foreign-text.js';
import { answerFor } from './helpers/long-text.js';

const ALL = { clean, shortName, short };
/** What stands around it in a text. */
const AROUND = [['', ''], ['see ', ', then'], ['(', ')'], ['<', '>'], ['"', '"'], ["'", "'"], ['at ', '. Then'], ['at ', '.'], ['is ', '; so'], ['is ', ': so'], ['is ', '!'], ['is ', '?']];

test('no mail address: a version, a picture for a sharp screen, and an ending that is no word stay as they are', () => {
  for (const name of [
    'lodash@4.17.21', 'node_modules/lodash@4.17.21/index.js', '@types/node@20.1.0', 'left-pad@1.3.0-2',
    'img/photo@2x.png', 'icon@3x.webp', 'icon@2x.jpg', 'logo@2x.svg', 'me@home', 'a@b.c',
  ]) {
    for (const [before, after] of AROUND) {
      const text = `${before}${name}${after}`;
      for (const [called, take] of Object.entries(ALL)) assert.equal(take(text), text, called);
    }
  }
});

test('a mail address goes, wherever it stands in the text, and what is around it stays', () => {
  for (const [who, where] of [
    ['somebody', 'private.example'], ['somebody', '163.com'], ['first.last+tag', 'mail.private.co.uk'], ['Some_Body-7', 'Private.EXAMPLE'],
    ['somebody', 'mail.4you.example'], ['somebody', 'my-place.example'], ['somebody', 'büro.example'],
    ['somebody', '2x.example'], ['somebody', '3x.com'], // no picture
  ]) {
    for (const [before, after] of [...AROUND, ['mailto:', ' now'], ['[', ']'], ['of ', '/inbox'], ['lodash@4.17.21 by ', ' and node@20.1.0']]) {
      const text = `${before}${who}@${where}${after}`;
      for (const [called, take] of Object.entries(ALL)) {
        const said = take(text);
        for (const part of [who, where, '@' + where.split('.')[0]]) assert.ok(!said.includes(part), `${called} leaves "${part}" of: ${text}\n${said}`);
        assert.ok(said.startsWith(before.trimEnd()), `${called} takes too much before it: ${text}\n${said}`);
        if (after.startsWith('/')) continue; // the path can go with it
        const word = /[a-z][\w@. ]*$/i.exec(after)?.[0].trim() ?? '';
        assert.ok(said.endsWith(word), `${called} takes too much after it: ${text}\n${said}`);
      }
    }
  }
});

test('an address beside another one, and one across the cut: nothing of either is left', () => {
  assert.doesNotMatch(clean('one@private.example,two@private.example;three@163.com'), /one|two|three|private|163/);
  for (const [take, limit] of [[shortName, 60], [short, 200]]) {
    for (let left = 1; left <= 26; left += 1) {
      const text = `${'a '.repeat(limit)}`.slice(0, limit - left - 1) + ' somebody@private.example and more';
      assert.doesNotMatch(take(text), /some|priv|@/, `${left} characters before the limit`);
      assert.ok(take(text).length <= limit);
    }
  }
});

test('an address right behind another one, with a sign between that an address may have: both go, and nothing else', () => {
  for (const two of ['a@example.com;b@example.org', 'a@example.com/b@example.org', 'a@example.com-b@example.org']) {
    for (const [called, take] of Object.entries(ALL)) assert.match(take(`see ${two}, then`), /^see (\[address removed\]){1,2}, then$/, `${called}: ${two}`);
  }
});

// Issue 38, point 2: a Codespace can send any text, such as a stash with a long message. With a time that grows
// with the square of the length, a million characters take more than half an hour.
describe('a million characters are done in seconds', { concurrency: 4 }, () => {
  const LONG = 1_000_000;
  const many = (piece) => piece.repeat(LONG / piece.length);
  const inTime = (name, work) => it(name, { timeout: 60_000 }, work);

  for (const [what, long] of [
    ['one letter', many('a')],
    ['letters and dots', many('a.')],
    ['many @', many('a@')],
    ['an @ and then many dots', `x@${many('a.')}`],
    ['a long word before what is no address', `${many('a')}@home`],
  ]) {
    inTime(`${what}: nothing is taken out`, async () => {
      const text = `see ${long} and the end`;
      assert.ok(await answerFor('foreign-text.js', 'clean', text) === text, 'the text is as it was');
    });
  }

  for (const [what, long] of [
    ['a long word before an address', `${many('a')}@private.example`],
    ['an address again and again', many('me@private.example;')],
  ]) {
    inTime(`${what}: no address is left`, async () => {
      const said = await answerFor('foreign-text.js', 'clean', `see ${long} and the end`);
      assert.ok(!said.includes('private') && !said.includes('@'), 'nothing of an address is left');
      // The front of a very long word may stay.
      assert.match(said.slice(0, 40), /^see (a+$|\[address removed\])/);
      assert.match(said.slice(-40), /\[address removed\];? and the end$/);
    });
  }

  for (const [name, limit] of [['shortName', 60], ['short', 200]]) {
    inTime(`${name} too, although it gives only the beginning`, async () => {
      const said = await answerFor('foreign-text.js', name, many('a'));
      assert.match(said, /^a{50}/);
      assert.ok(said.length <= limit);
    });
  }
});
