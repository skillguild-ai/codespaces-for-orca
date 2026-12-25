// Issue 5, task 5.2: what `check` tells about the template: how long the Codespace must stay on,
// the end of the keeper's log, and what runs or failed (specs template, "the status SHALL name the
// failure", and time-and-cost, "Stay on for a given time"). Seam: core/check.sh on the standard
// input of bash, and the part `template` of its answer.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { everyFile, makePlace, reasons } from './helpers/check-place.js';
import { damagedSettings, inSeconds, makeCodespace, STATE, utc } from './helpers/template-place.js';
import { assertNothingOf, madeUpToken, TOKEN_KINDS } from './helpers/world.js';

const test = (name, work) => it(name, { timeout: 120_000 }, work);

/** A place to look at in which the template has its state folder. */
async function withTemplate(t, parent = 'work') {
  const place = await makePlace(t);
  const state = path.join(place[parent], STATE);
  fs.mkdirSync(path.join(state, 'notes'), { recursive: true });
  const write = (name, text, writtenAt = inSeconds(0)) => {
    fs.writeFileSync(path.join(state, name), text);
    fs.utimesSync(path.join(state, name), writtenAt, writtenAt);
  };
  return { place, state, write };
}

const stayOn = (seconds) => `${JSON.stringify({ stayOnUntil: utc(seconds) })}\n`;
const NOTHING = { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] };

describe('the script: what the template wrote down', { concurrency: 5 }, () => {
  test('no template: not known, with the reason, and the rest is still told', async (t) => {
    const place = await makePlace(t);
    const { repo } = await place.cloned();

    const { answer } = await place.look();

    assert.equal(answer.template, null);
    assert.deepEqual(reasons(answer, 'template'), ['template-not-there']);
    assert.deepEqual(answer.repositories?.map((each) => each.path), [repo]);
  });

  test('a template that wrote nothing yet: no time, no log and no notes, and nothing is "not seen"', async (t) => {
    const { place, state } = await withTemplate(t);

    const { answer } = await place.look();
    assert.deepEqual(answer.template, NOTHING);
    assert.deepEqual(answer.notSeen.filter((each) => each.what === 'template'), []);

    fs.rmdirSync(path.join(state, 'notes'));
    assert.deepEqual((await place.look()).answer.template, NOTHING, 'also without the folder of the notes');
  });

  test('the time that is set, the last 60 lines of the log, and the notes by name with their time', async (t) => {
    const { place, write } = await withTemplate(t);
    const until = inSeconds(3);
    const lines = Array.from({ length: 75 }, (_, i) => `2026-12-22T17:00:00Z call ok; agents: working=${i + 1}`);
    write('settings.json', JSON.stringify({ minutesWithoutWork: 45, stayOnUntil: utc(until), more: [null] }));
    write('keeper.log', `${lines.join('\n')}\n`);
    write('notes/own', 'failed\nexit code 7\nthe "package" is not there\n', 1797967822);
    write('notes/claude', 'running\n', 1797967900);
    write('notes/agent-tools', 'failed\nnobody knows: cluade', 1797967700);

    const { template } = (await place.look()).answer;

    assert.equal(template?.stayOnUntil, utc(until));
    assert.deepEqual(template.keeperLog, lines.slice(15));
    assert.deepEqual(template.notes.map(({ text, ...note }) => ({ ...note, text: text.trimEnd() })), [
      { what: 'agent-tools', state: 'failed', since: utc(1797967700), text: 'nobody knows: cluade' },
      { what: 'claude', state: 'running', since: utc(1797967900), text: '' },
      { what: 'own', state: 'failed', since: utc(1797967822), text: 'exit code 7\nthe "package" is not there' },
    ]);
  });

  test('a template in the second of the folders is found too', async (t) => {
    const { place, write } = await withTemplate(t, 'home');
    write('keeper.log', '2026-12-22T17:00:00Z keeper starts\n');

    const { answer } = await place.look({ folders: [place.work, place.home] });

    assert.deepEqual(answer.template, { ...NOTHING, keeperLog: ['2026-12-22T17:00:00Z keeper starts'] });
    assert.deepEqual(reasons(answer, 'template'), []);
  });

  test('only a time that counts for the keeper is told', async (t) => {
    const { place, write } = await withTemplate(t);
    // [what, the time in seconds from now, when the file was written, is it told]. Two minutes of
    // room, for a slow computer.
    const [hour, room] = [3600, 120];
    for (const [what, until, writtenAt, told] of [
      ['just inside 12 hours', 12 * hour - room, 0, true],
      ['just outside 12 hours', 12 * hour + room, 0, false],
      ['less than 12 hours after the file was written', hour, -11 * hour + room, true],
      ['more than 12 hours after the file was written', hour, -11 * hour - room, false],
      ['past', -room, -hour, false],
    ]) {
      const time = inSeconds(0, until);
      write('settings.json', stayOn(time), inSeconds(0, writtenAt));
      assert.deepEqual((await place.look()).answer.template, { ...NOTHING, stayOnUntil: told ? utc(time) : null }, what);
    }
  });

  test('a set time is told whatever stands beside it on programs', async (t) => {
    const { place, write } = await withTemplate(t);
    const until = inSeconds(3);
    for (const programsCount of [true, false, null]) {
      write('settings.json', JSON.stringify({ programsCount, stayOnUntil: utc(until) }));
      assert.deepEqual((await place.look()).answer.template, { ...NOTHING, stayOnUntil: utc(until) }, `programsCount is ${programsCount}`);
    }
  });

  test('since when no program runs in a terminal: the unbroken row of lines at the end of the log that say so', async (t) => {
    const { place, write } = await withTemplate(t);
    const now = inSeconds(0);
    const ago = (minutes) => utc(now - minutes * 60);
    const line = (minutes, word = 'no') => `${ago(minutes)} nobody at work; agents: waiting=1; program in a terminal: ${word}`;
    /** One line for each minute, from the first to the last. */
    const lines = (from, to = 0) => Array.from({ length: from - to + 1 }, (_, i) => line(from - i));
    const more = `${ago(5)} call ok; agents: none; program in a terminal: no; stay on until ${utc(now + 3600)}; settings damaged`;
    for (const [what, log, since] of [
      ['all lines say no, more than the 60 that are told', lines(90), 90],
      ['a program ran', [...lines(20, 11), line(10, 'yes'), ...lines(9)], 9],
      ['it was not known', [...lines(20, 11), line(10, 'not known'), ...lines(9)], 9],
      ['programs did not count', [...lines(20, 11), `${ago(10)} nobody at work; agents: waiting=1`, ...lines(9)], 9],
      ['the keeper began again', [...lines(20, 11), `${ago(10)} keeper starts`, ...lines(9)], 9],
      ['what a program wrote there', [...lines(20, 11), 'my own words; program in a terminal: no', ...lines(9)], 9],
      ['5 minutes without a line', [...lines(20, 12), ...lines(7)], 20],
      ['more than 5 minutes without a line', [...lines(20, 13), ...lines(7)], 7],
      ['lines with more behind it', [...lines(9, 6), more, ...lines(4)], 9],
      ['the last line is 4 minutes old', lines(20, 4), 20],
      ['the last line is more than 5 minutes old', lines(20, 6), null],
      ['a program runs now', [...lines(20, 1), line(0, 'yes')], null],
      ['an empty log', [], null],
    ]) {
      write('keeper.log', log.map((each) => `${each}\n`).join(''));

      const { template } = (await place.look()).answer;

      assert.strictEqual(template?.noProgramSince, since && ago(since), what);
    }
  });

  test('damaged settings are no set time, are never run, and cost nothing of the rest', async (t) => {
    const { place, write } = await withTemplate(t);
    write('notes/own', 'failed\nexit code 7\n');
    for (const [what, text] of Object.entries(damagedSettings(place.at('ran')))) {
      write('settings.json', text);
      const { template } = (await place.look()).answer;
      assert.deepEqual([template?.stayOnUntil, template?.notes.length], [null, 1], what);
    }
    assert.ok(!fs.existsSync(place.at('ran')));
  });

  it('a state folder that cannot be read: not known, and the reason is another one', { timeout: 120_000, skip: process.getuid() === 0 && 'root reads everything' }, async (t) => {
    const { place, state } = await withTemplate(t);
    fs.chmodSync(state, 0o000);
    let answer;
    try {
      ({ answer } = await place.look());
    } finally {
      fs.chmodSync(state, 0o700);
    }

    assert.equal(answer.template, null);
    assert.deepEqual(reasons(answer, 'template'), ['not-readable']);
  });

  test('a long text is cut to 2000 characters, and no piece of a token is left', async (t) => {
    const { place, write } = await withTemplate(t);
    const known = 'made-up-value-of-this-codespace';
    const tokens = [...TOKEN_KINDS.map(madeUpToken), known];
    write('notes/codex', `failed\n${'文ß x '.repeat(1000)}\n`);
    // One token at every place where a cut could go through it.
    write('notes/copilot', `failed\n${`${tokens[0]} `.repeat(150)}`);
    write('notes/own', `failed\nbefore ${tokens.join(' ')} after\n`);
    write('keeper.log', `${tokens.map((token) => `2026-12-22T17:00:00Z call failed (${token}); agents: working=1`).join('\n')}\n`);

    const { answer, output } = await place.look({ env: { GITHUB_TOKEN: known } });

    const [codex, copilot, own] = answer.template?.notes ?? [];
    assert.deepEqual([codex?.what, copilot?.what, own?.what], ['codex', 'copilot', 'own']);
    for (const { text } of [codex, copilot]) assert.ok([...text].length <= 2000 && [...text].length > 1000, `${[...text].length} characters`);
    assert.match(own.text, /before .* after/);
    assert.equal(answer.template.keeperLog.length, tokens.length, 'the lines are still told');
    assertNothingOf(tokens, output, 'the output');
  });

  test('of a long text the end is told, because the error stands last', async (t) => {
    const { place, write } = await withTemplate(t);
    write('notes/own', `failed\nthe first line\n${'and so on\n'.repeat(400)}the error stands last\n`);

    const [{ text }] = (await place.look()).answer.template?.notes ?? [];

    assert.match(text.trimEnd(), /the error stands last$/);
    assert.doesNotMatch(text, /the first line/);
    assert.ok(text.length <= 2000 && text.length > 1900, `${text.length} characters`);
  });

  test('strange signs in a note or in the log cost nothing of the rest', async (t) => {
    const { place, write } = await withTemplate(t);
    const { repo } = await place.cloned();
    write('notes/claude', Buffer.from('failed\n\x1b[31mred\x1b[0m \0 "quote" \\ \xff\xfe 50%\r', 'latin1'));
    write('notes/own', 'failed\nthe disk is full\n');
    write('keeper.log', Buffer.from('2026-12-22T17:00:00Z call failed (\xff"\\\x07); agents: none\n2026-12-22T17:01:00Z call ok; agents: none\n', 'latin1'));

    const { answer } = await place.look();

    const [claude, own] = answer.template?.notes ?? [];
    assert.deepEqual([claude?.what, claude?.state, own?.what, own?.state], ['claude', 'failed', 'own', 'failed']);
    assert.match(claude.text, /red[^]*"quote" \\/);
    assert.equal(own.text.trimEnd(), 'the disk is full');
    assert.equal(answer.template.keeperLog.length, 2);
    assert.equal(answer.template.keeperLog[1], '2026-12-22T17:01:00Z call ok; agents: none');
    assert.deepEqual(answer.repositories?.map((each) => each.path), [repo]);
  });

  test('the look changes nothing of it', async (t) => {
    const { place, state, write } = await withTemplate(t);
    write('settings.json', stayOn(inSeconds(3)));
    write('keeper.log', '2026-12-22T17:00:00Z keeper starts\n');
    write('notes/own', 'failed\nexit code 7\n');
    const before = everyFile(state);

    const { answer } = await place.look();

    assert.equal(answer.template?.notes.length, 1);
    assert.deepEqual(everyFile(state), before);
  });

  test('no jq: the template is not known either', async (t) => {
    const { place } = await withTemplate(t);

    const { answer } = await place.look({ env: { PATH: place.pathWithout('jq') } });

    assert.strictEqual(answer.template, null);
    assert.deepEqual(answer.notSeen, [{ what: 'everything', where: null, reason: 'no-jq' }]);
  });
});

describe('the script with the real template', { concurrency: 3 }, () => {
  test('a token in the output of what failed leaves no piece in the answer, wherever a cut could go through it', async (t) => {
    const place = await makeCodespace(t);
    const [first, second] = [madeUpToken('github_pat_'), madeUpToken('ghp_')];
    /** Many characters, the token, and so much after it that this many from the end is its middle. */
    const through = (token, fromTheEnd, end = '\n', tail = '') => {
      const length = fromTheEnd - Math.floor(token.length / 2) - tail.length;
      return `${`${'.'.repeat(199)}${end}`.repeat(10)}${token}${`${end}${'.'.repeat(199)}`.repeat(10).slice(0, length - 1)}${end}${tail}`;
    };
    place.own(place.prints(through(first, 2000, '\n', through(second, 1500).slice(2000))), 'exit 7');
    place.choose('claude', 'codex', 'antigravity');
    for (const [name, text] of [['claude', through(second, 1500, ' ')], ['codex', through(second, 2000, ' ')], ['agy', through(first, 2000)]]) {
      place.has(name, { update: `${place.prints(text)}; exit 5` });
    }

    await place.startAndSettle();
    const answer = await place.look();

    assert.deepEqual(answer.template?.notes.map(({ what, state }) => [what, state]), ['antigravity', 'claude', 'codex', 'own'].map((what) => [what, 'failed']));
    assert.match(answer.template.notes[3].text, /\.{100}/, 'the end of the output is told');
    assertNothingOf([first, second], JSON.stringify(answer), 'the answer');
  });

  test('a tool that could not be installed, own commands that failed, and the log of the keeper are told', async (t) => {
    const place = await makeCodespace(t);
    place.choose('claude', 'codex');
    place.sites.codex.status = 500;
    place.own('echo "the package is not there"', 'exit 7');
    await place.startAndSettle();
    const until = inSeconds(2);
    place.stayOn(until);

    const { template } = await place.look();

    assert.deepEqual(template?.notes.map(({ what, state }) => [what, state]), [['codex', 'failed'], ['own', 'failed']]);
    assert.match(template.notes[1].text, /the package is not there/);
    assert.equal(template.stayOnUntil, utc(until));
    assert.match(template.keeperLog[0], / keeper starts$/);
  });
});
