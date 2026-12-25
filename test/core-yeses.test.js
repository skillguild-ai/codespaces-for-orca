// Issue 7, task 7.2: what the person said yes to (interface 7.2, E). Seam: `createCore(...).yeses()`, over the
// plans that the two steps leave: once by going through them, and else as files, one for each way that a plan
// can end.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { assertNothingOf, HOUR, madeUpToken, makeWorld, MINUTE, START } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);
const at = (ms) => new Date(Date.parse(START) + ms).toISOString();
const idOf = (number) => number.toString(16).padStart(16, '0');

const yes = (words, ms = 0) => ({ words, at: at(ms) });
const creation = (name, more) => ({ kind: 'create', status: 'made', name, displayName: `shown as ${name}`, repository: 'octo-person/hello', ...more });
const about = (kind, status, name, more) => ({ kind, status, codespace: { id: 50_000_001, name }, ...more });

/** A world whose folder of plans has these, in this order. A text is written as it is. */
async function withPlans(t, plans) {
  const world = await makeWorld(t, { allows: [] });
  const folder = path.join(world.recordsDir, 'plans');
  fs.mkdirSync(folder, { recursive: true });
  plans.forEach((plan, i) => {
    const id = idOf(i + 1);
    fs.writeFileSync(path.join(folder, `${id}.json`), typeof plan === 'string' ? plan : JSON.stringify({ id, expiresAt: at(15 * MINUTE), account: 'octo-person', ...plan }));
  });
  return world;
}

describe('yeses', { concurrency: 6 }, () => {
  test('one Codespace made, resized and deleted: each with its name, the words and the time of the yes, the newest first', async (t) => {
    const world = await makeWorld(t, { allows: ['create', 'PATCH', 'DELETE'] });
    assert.deepEqual(await world.core().yeses(), [], 'before there is any plan');
    const { codespace: { name } } = await world.made(await world.plan(), 'yes, make it');
    world.turnOn(name);
    const refused = await world.plan(); // nobody says yes to it

    world.pass(HOUR);
    const size = await world.core().planSize(name, { cores: 4 });
    const resizedAt = new Date(world.now()).toISOString();
    await world.core().changeSize({ planId: size.id, yes: 'four cores, please' });

    world.pass(HOUR);
    const connection = ['/usr/bin/false']; // the look there fails, and the plan says so
    const end = await world.core().planDelete(name, { connection });
    const deletedAt = new Date(world.now()).toISOString();
    await world.core().delete({ planId: end.id, yes: 'away with it', connection });
    assert.ok(!world.onGitHub().some((one) => one.name === name && one._looksLeft !== 0), 'it is gone');

    const before = world.journal().length;
    assert.deepEqual(await world.core().yeses(), [
      { what: 'deleted', name, words: 'away with it', at: deletedAt },
      { what: 'resized', name, words: 'four cores, please', at: resizedAt },
      { what: 'made', name, words: 'yes, make it', at: START },
    ]);
    assert.ok(refused.id);
    assert.equal(world.journal().length, before, 'neither GitHub nor Orca is asked');
  });

  test('only what was done counts: no plan that was shown, sent, refused or is for something else, and none without a yes', async (t) => {
    const said = { yes: yes('go on') };
    const world = await withPlans(t, [
      creation('made-1', { yes: yes('made it', 1) }),
      creation('made-2', { kind: undefined, yes: yes('from before there were kinds', 2) }),
      about('size', 'done', 'resized-3', { yes: yes('bigger', 3) }),
      about('delete', 'done', 'deleted-4', { yes: yes('delete it', 4) }),
      about('delete', 'gone', 'deleted-5', { yes: yes('gone, but something is left', 5) }),
      ...['shown', 'approval', 'sent', 'used'].map((status) => creation(`not-${status}`, { status, ...said })),
      ...['shown', 'sent', 'used'].map((status) => about('size', status, `not-${status}`, said)),
      ...['shown', 'sent', 'used'].map((status) => about('delete', status, `not-${status}`, said)),
      ...['done', 'made'].map((status) => ({ kind: 'template', status, repository: 'octo-person/hello', ...said })),
      creation('no-yes'), about('size', 'done', 'no-yes'), about('delete', 'gone', 'no-yes'),
    ]);
    assert.deepEqual((await world.core().yeses()).map(({ what, name, words }) => [what, name, words]), [
      ['deleted', 'deleted-5', 'gone, but something is left'], ['deleted', 'deleted-4', 'delete it'], ['resized', 'resized-3', 'bigger'],
      ['made', 'made-2', 'from before there were kinds'], ['made', 'made-1', 'made it'],
    ]);
  });

  test('the 20 newest by the time of the yes, wherever their files stand', async (t) => {
    // 25 yeses, one each minute. The file of number i has the yes of minute (i * 7) mod 25.
    const minutes = Array.from({ length: 25 }, (_, i) => (i * 7) % 25);
    const world = await withPlans(t, minutes.map((minute) => creation(`minute-${minute}`, { yes: yes('yes', minute * MINUTE) })));
    const all = await world.core().yeses();
    assert.deepEqual(all.map(({ name }) => name), Array.from({ length: 20 }, (_, i) => `minute-${24 - i}`));
  });

  test('a damaged file is skipped, stays as it is, and hides no other', async (t) => {
    const world = await withPlans(t, ['{"id":"00', '', 'null', JSON.stringify({ ...creation('of-another-id'), id: idOf(99), yes: yes('yes') }), creation('well', { yes: yes('yes') })]);
    assert.deepEqual((await world.core().yeses()).map(({ name }) => name), ['well']);
    assert.equal(fs.readFileSync(path.join(world.recordsDir, 'plans', `${idOf(1)}.json`), 'utf8'), '{"id":"00');
  });

  test('the words: one line of at most 200 characters, with no token, link or mail address, also where they are cut', async (t) => {
    const token = madeUpToken('ghp_');
    const world = await withPlans(t, [
      creation('one', { yes: yes(`yes,\nmake it\u2028\u202E with ${token} for me@private.example at https://sign-in.example/x`, 1) }),
      // The token begins before the 200th character and ends after it.
      creation('two', { yes: yes(`${'yes '.repeat(45)}${token} ${'and more '.repeat(60)}`) }),
    ]);
    const [one, two] = await world.core().yeses();
    assert.match(one.words, /^yes, make it\b/);
    assert.match(two.words, /^yes yes yes .*\.\.\.$/);
    assert.ok(two.words.length <= 200, `${two.words.length} characters`);
    for (const { words } of [one, two]) {
      assertNothingOf(token, words, 'the words');
      assert.doesNotMatch(words, /private\.example|sign-in\.example|[\p{C}\u2028\u2029]/u);
    }
  });
});
