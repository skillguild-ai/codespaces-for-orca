// Issue 3, task 3.1: one record per Codespace, safe when several processes write at once and
// when one of them dies. Seam: `openRecords`. Files, locks and processes are real.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openRecords } from '../core/records.js';
import {
  allBytesIn, assertNothingOf, assertNoToken, failsWith, madeUpToken, makeLockClock, mixed, startChild, temporaryFolder,
  textWithTokens, TOKEN_KINDS, until,
} from './helpers/world.js';

const test = nodeTest;
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

const ID = 87654321;

async function openIn(t) {
  const dir = path.join(await temporaryFolder(t), 'not', 'there yet');
  return { dir, records: openRecords(dir), file: path.join(dir, `${ID}.json`) };
}

test('record: missing before the first change, then a JSON file named by the id, with every field kept', async (t) => {
  const { records, file } = await openIn(t);
  assert.deepEqual(await records.read(ID), { status: 'missing' });

  const record = { id: ID, power: 'on', name: 'hello-x5v7wq9r', hours: { until: null, list: [1, 'två'] } };
  let before = 'never called';
  const written = await records.change(ID, (current) => {
    before = current;
    return record;
  });

  assert.equal(before, null, 'there was none');
  assert.deepEqual(written, record);
  assert.deepEqual(await records.read(ID), { status: 'ok', record });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), record);
});

test('record: the id as digits in a string is the same Codespace, and another id is another', async (t) => {
  const { records } = await openIn(t);
  await records.change(ID, () => ({ id: ID, power: 'on' }));
  await records.change(String(ID), (current) => ({ ...current, power: 'off' }));

  assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power: 'off' } });
  assert.deepEqual(await records.read(String(ID)), { status: 'ok', record: { id: ID, power: 'off' } });
  assert.deepEqual(await records.read(ID + 1), { status: 'missing' });
});

const unreadable = {
  'an empty file': '',
  'half a record': `{"id":${ID},"power":"o`,
  'no JSON': 'on',
  'a list': '[]',
  'null': 'null',
  'a word': '"on"',
  'the record of another Codespace': `{"id":${ID + 1},"power":"on"}`,
  'a power that nobody knows': `{"id":${ID},"power":"asleep"}`,
  'no power': `{"id":${ID}}`,
};

for (const [name, text] of Object.entries(unreadable)) {
  test(`unreadable: ${name} is told apart from missing, on and off, and no change touches it`, async (t) => {
    const { dir, records, file } = await openIn(t);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, text);

    const answer = await records.read(ID);
    assert.equal(answer?.status, 'unreadable');
    assert.match(answer.reason, /\w+/, 'it says why');
    await failsWith(records.change(ID, () => ({ id: ID, power: 'off' })), 'record-unreadable');
    assert.equal(fs.readFileSync(file, 'utf8'), text, 'the file is as it was');

    // The same file with a good record in it is read.
    for (const power of ['on', 'stopping', 'off']) {
      fs.writeFileSync(file, `{"id":${ID},"power":"${power}"}`);
      assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power } });
    }
  });
}

test('bad id: refused, and nothing is touched', async (t) => {
  const { dir, records } = await openIn(t);
  let called = 0;
  const bad = [
    '', ' ', 'abc', '12a', '../12', '12/34', '12.json', '1.5', '-1', '٣', -1, 1.5, 1e21, NaN,
    Infinity, null, undefined, true, {}, [12],
  ];
  for (const id of bad) {
    await failsWith(records.read(id), 'bad-id');
    await failsWith(records.change(id, () => {
      called += 1;
      return { id: 12, power: 'on' };
    }), 'bad-id');
  }
  assert.equal(called, 0, 'no update was asked');
  assert.ok(!fs.existsSync(dir) || allBytesIn(dir) === '', 'nothing was written');

  await records.change(12, () => ({ id: 12, power: 'on' }));
  assert.equal((await records.read(12)).status, 'ok', 'while a good id works');
});

test('bad record: refused, and what was there stays, also when nothing was there', async (t) => {
  const { records } = await openIn(t);
  const good = { id: ID, power: 'stopping', note: 'as it was' };
  await records.change(ID, () => good);

  const bad = [
    undefined, null, 'on', 7, [], {}, { power: 'on' }, { id: ID }, { id: ID + 1, power: 'on' },
    { id: ID, power: 'asleep' }, { id: ID, power: 'On' }, { id: ID, power: null },
  ];
  for (const result of bad) {
    await failsWith(records.change(ID, () => result), 'bad-record');
    await failsWith(records.change(12, () => result), 'bad-record');
  }

  assert.deepEqual(await records.read(ID), { status: 'ok', record: good });
  assert.deepEqual(await records.read(12), { status: 'missing' });
});

test('update that throws: its error comes through, the record stays, and the lock is free', async (t) => {
  const { records } = await openIn(t);
  await records.change(ID, () => ({ id: ID, power: 'on' }));
  const mine = new Error('the caller changed its mind');

  for (const update of [
    () => { throw mine; },
    async (current) => { current.power = 'off'; await nextTurn(); throw mine; },
  ]) {
    await assert.rejects(records.change(ID, update), (error) => error === mine);
    assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power: 'on' } });
  }

  // With no wait at all: a change that had to wait for a lock left behind would be record-busy.
  await records.change(ID, (current) => ({ ...current, power: 'off' }), { waitMs: 0 });
  assert.equal((await records.read(ID)).record.power, 'off');
});

test('at the same time: changes from three processes and from this one are all kept', async (t) => {
  const { dir, records } = await openIn(t);
  await records.change(ID, () => ({ id: ID, power: 'on', count: 0 }));
  const children = await Promise.all(
    [1, 2, 3].map(() => startChild(t, 'count', { recordsDir: dir, id: ID, times: 20 })),
  );

  for (const child of children) child.go();
  await Promise.all([
    ...children.map((child) => child.done()),
    ...Array.from({ length: 20 }, () =>
      // Another handle each time: the lock is on the Codespace, not on the handle.
      openRecords(dir).change(ID, async (current) => {
        await nextTurn();
        return { ...current, count: current.count + 1 };
      })),
  ]);

  assert.equal((await records.read(ID))?.record?.count, 80);
});

test('killed while it holds the lock: the old record stands, and the next change works at once', async (t) => {
  const { dir, records } = await openIn(t);
  await records.change(ID, () => ({ id: ID, power: 'on', note: 'old' }));

  const child = await startChild(t, 'hold', { recordsDir: dir, id: ID });
  child.go();
  await child.said('holding');
  await child.kill();

  assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power: 'on', note: 'old' } });
  // "At once": with no wait at all, a change that had to wait for the dead process would be record-busy.
  const written = await records.change(ID, (current) => ({ ...current, note: 'new' }), { waitMs: 0 });
  assert.deepEqual(written, { id: ID, power: 'on', note: 'new' });
});

test('killed while it writes: a reader sees a whole record at every moment, before and after', async (t) => {
  const { dir, records } = await openIn(t);
  await records.change(ID, () => ({ id: ID, power: 'on', count: 0, end: 0 }));

  const assertWhole = async () => {
    const { status, record, reason } = await records.read(ID);
    assert.equal(status, 'ok', reason);
    assert.equal(record.end, record.count, 'one record, not parts of two');
    if (record.count > 0) assert.equal(record.big, `${record.count} `.repeat(200_000));
    return record.count;
  };

  let last = 0;
  for (let round = 0; round < 6; round += 1) {
    const child = await startChild(t, 'write', { recordsDir: dir, id: ID });
    child.go();
    await child.said('count');
    const from = last;
    // Read all the time while it writes, and kill it in the middle of its work.
    let reads = 0;
    await until(async () => {
      last = await assertWhole();
      reads += 1;
      return last >= from + 5 + round && reads >= 10;
    }, 'the child to write more');
    await child.kill();

    const left = await assertWhole();
    // At once: with no wait at all, a change that had to wait would be record-busy.
    const next = await records.change(ID, (current) => {
      const count = current.count + 1;
      return { ...current, count, end: count, big: `${count} `.repeat(200_000) };
    }, { waitMs: 0 });
    assert.equal(next.count, left + 1);
    last = next.count;
  }
});

test('busy: after 10 seconds a change gives up, and never takes the lock of a process that lives', async (t) => {
  const { dir } = await openIn(t);
  // The locks wait on a clock that only this test moves.
  const clock = makeLockClock(t);
  const records = openRecords(dir, undefined, clock);
  await records.change(ID, () => ({ id: ID, power: 'on' }));
  const child = await startChild(t, 'hold', { recordsDir: dir, id: ID });
  child.go();
  await child.said('holding');

  let called = 0;
  let settled = false;
  const waiting = failsWith(records.change(ID, (current) => {
    called += 1;
    return { ...current, heldBy: 'nobody' };
  }), 'record-busy').finally(() => {
    settled = true;
  });
  waiting.catch(() => {}); // looked at below
  await until(() => clock.waits() > 0 || settled, 'the change to wait for the lock');
  assert.ok(!settled, 'it waits for the lock, and did not give up at once');
  // The lock is on one Codespace: another one can be changed, and this one can be read, with no tick at all.
  await records.change(12, () => ({ id: 12, power: 'off' }));
  assert.equal((await records.read(12)).status, 'ok');
  assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power: 'on' } });
  assert.ok(!settled, 'neither waited for the lock');

  // The time is what is tested here: it tries for 10 seconds, and not a moment less.
  clock.tick(9_999);
  await clock.triedAgain(() => settled);
  assert.ok(!settled, 'it did not give up early');
  assert.equal(called, 0, 'the update was not asked');
  clock.tick(1);
  await clock.triedAgain(() => settled);
  assert.ok(settled, 'it gave up after 10 seconds');
  await waiting;
  assert.equal(called, 0, 'the update was not asked');

  child.letGo();
  await child.done();
  assert.deepEqual(await records.read(ID), { status: 'ok', record: { id: ID, power: 'on', heldBy: 'child' } });
  assert.equal((await records.change(ID, (current) => ({ ...current, power: 'off' }))).power, 'off');
});

test('no secret: a token never reaches the disk, wherever it stands in the record', async (t) => {
  const { dir, records } = await openIn(t);
  const tokens = TOKEN_KINDS.map(madeUpToken);

  for (const token of tokens) {
    await records.change(ID, () => ({
      id: ID,
      power: 'on',
      name: 'hello-x5v7wq9r',
      words: `yes, and my token is ${token}, thanks`,
      token,
      deep: [{ list: [token] }],
    }));
    const bytes = fs.existsSync(dir) ? allBytesIn(dir) : '';
    assert.ok(bytes.includes('hello-x5v7wq9r'), 'the record was written');
    assert.ok(!bytes.includes(token), 'without the token');
    assertNoToken(bytes, 'the records folder');
  }

  const { status, record } = await records.read(ID);
  assert.equal(status, 'ok');
  assert.equal(record.name, 'hello-x5v7wq9r');
  assert.equal(record.power, 'on');
});

test('no secret: each kind is removed whole, whatever stands right before it', async (t) => {
  const { dir, records } = await openIn(t);
  const tokens = TOKEN_KINDS.map(madeUpToken);

  await records.change(ID, () => ({
    id: ID, power: 'on', words: textWithTokens(tokens), alone: tokens, deep: { list: [{ text: textWithTokens(tokens) }] },
  }));

  assertNothingOf(tokens, allBytesIn(dir), 'the records folder');
  const { status, record } = await records.read(ID);
  assert.equal(status, 'ok', 'it is still a record');
  for (const text of [record.words, record.deep.list[0].text]) {
    assert.match(text, /^start word/, 'the text before it is still there');
    assert.match(text, /end$/, 'and the text after it');
  }
});

test('no secret: the value of GH_TOKEN and GITHUB_TOKEN is on no disk, whatever it looks like', async (t) => {
  const { dir, records } = await openIn(t);
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    const secret = `made-up-${mixed(24, name.length)}`;
    const before = process.env[name];
    process.env[name] = secret;
    try {
      await records.change(ID, () => ({ id: ID, power: 'on', name: 'hello-x5v7wq9r', words: `yes\n${secret}` }));
    } finally {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    }
    const bytes = fs.existsSync(dir) ? allBytesIn(dir) : '';
    assert.ok(bytes.includes('hello-x5v7wq9r'), 'the record was written');
    assertNothingOf(secret, bytes, 'the records folder');
  }
});

test('names: what only looks a little like a token is kept as it is', async (t) => {
  const { records } = await openIn(t);
  const record = {
    id: ID,
    power: 'on',
    repositories: ['octo-person/gha_workflow_tools', 'octo-person/ghc_compiler_tests', 'octo-person/highs_and_lows_2026'],
    branch: 'gha_workflow_fix',
    tooShort: `ghp_${mixed(35)}`,
    otherPrefix: `gha_${mixed(40)}`,
    insideAWord: [`hi${madeUpToken('ghs_')}`, `7${madeUpToken('ghp_')}`],
  };
  await records.change(ID, () => record);
  assert.deepEqual(await records.read(ID), { status: 'ok', record });
});

test('access: only the owner can read or write a record, whatever the computer is set to', async (t) => {
  const { records, file } = await openIn(t);
  const before = process.umask(0);
  try {
    for (const power of ['on', 'off']) {
      await records.change(ID, () => ({ id: ID, power }));
      assert.ok(fs.existsSync(file), 'the record was written');
      assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
    }
  } finally {
    process.umask(before);
  }
});
