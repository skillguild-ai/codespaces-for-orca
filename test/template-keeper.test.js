// Issue 5, task 5.2: the keeper, which keeps a Codespace on while an agent works or for a time that
// was set (spec time-and-cost, "On while agents work" and "Stay on for a given time"). Seam:
// template/keeper.sh as a process of its own, its log, and the calls that arrive at an HTTP/2
// server of the test through the real curl. Orca is a stand-in (helpers/template-place.js).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agentList, agentOfOrca, agentsOfOrca, listedAgent, notUsable, withHidden } from './helpers/check-place.js';
import { agents, damagedSettings, inSeconds, makeTemplatePlace, NOTIFY, utc, waitFor } from './helpers/template-place.js';
import {
  closedShell, ELSEWHERE, INPUT_ELSEWHERE, newAddress, openApart, openTerminal, STRANGE_NAME, WAITS_WITH_INPUT_ELSEWHERE,
} from './helpers/terminals.js';
import { isAlive } from './helpers/world.js';

const test = it;
const onLinux = (name, work) => it(name, { skip: process.platform !== 'linux' && 'only Linux has /proc and /dev/pts' }, work);
const NO_ANSWER = 'Orca did not answer; agents: not known';
/** This agent is in all terminals of other test files (helpers/terminals.js). */
const elsewhere = agentOfOrca({ address: ELSEWHERE, paneKey: ELSEWHERE, state: 'done', hasLivePty: false });

/** From now on each round of the keeper says this in the log. */
async function says(place, line, what, rounds = 1) {
  assert.deepEqual(await place.next(rounds), Array(rounds).fill(line), what);
}

/** And in none of these rounds is GitHub called. */
async function saysWithoutCall(place, line, what) {
  await says(place, line, what);
  const before = place.calls.length;
  await says(place, line, what, 2);
  assert.equal(place.calls.length, before, `no call: ${what}`);
}

describe('keeper.sh: when it calls', { concurrency: 5 }, () => {
  test('it calls while at least one agent works, whatever the workspace as a whole says', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['waiting', 'working', 'waiting'], { status: 'permission' }));
    place.keeper();

    await says(place, 'call ok; agents: waiting=2 working=1', 'one works beside two that wait', 2);
    assert.ok(place.calls.length >= 2, 'a call in each round');

    place.orca(agents(['waiting', 'blocked', 'waiting', 'done'], { status: 'working' }));
    await saysWithoutCall(place, 'nobody at work; agents: blocked=1 done=1 waiting=2', 'nobody works');

    place.orca(agents([], { status: 'working' }));
    await saysWithoutCall(place, 'nobody at work; agents: none', 'there is no agent');

    place.orca(agents(['working', 'working']));
    await says(place, 'call ok; agents: working=2', 'they work again');
  });

  test('without a usable answer from Orca it does not call, says so, and goes on with a minute between the rounds', async (t) => {
    const place = await makeTemplatePlace(t);
    const startedAt = Date.now();
    place.keeper();
    await saysWithoutCall(place, NO_ANSWER, 'Orca is not there');

    const working = JSON.stringify(agents(['working']));
    for (const [what, answer] of Object.entries({
      'an error': { sh: 'echo "the server does not run" >&2; exit 1' },
      'nothing': { sh: 'exit 0' },
      'a text': 'Welcome to Orca!',
      'half an answer': working.slice(0, -10),
      'not ok': working.replace('true', 'false'),
      'another shape': { ok: true, result: { worktrees: 'none' } },
      'an empty object': {},
      'a whole answer, and then an error': { sh: `echo '${working}'; exit 3` },
    })) {
      place.orca(answer);
      await saysWithoutCall(place, NO_ANSWER, what);
    }

    place.orca(agents(['working']));
    await says(place, 'call ok; agents: working=1', 'Orca is there again');
    const log = place.log();
    assert.match(log[0], /^\S+Z keeper starts$/);
    assert.ok(place.sleeps() >= log.length - 2, `a minute after each round: ${place.sleeps()} for ${log.length} lines`);
    for (const line of log) {
      const at = Date.parse(line.slice(0, 20));
      assert.ok(at >= startedAt - 1000 && at <= Date.now(), `the time is now, in UTC: ${line}`);
    }
  });

  test('an answer of another shape is no answer, and never "nobody at work"', async (t) => {
    const place = await makeTemplatePlace(t);
    place.minuteIs(0.1);
    const worktrees = (value) => ({ ok: true, result: { worktrees: value, truncated: false } });
    // Beside each of these stands what would be a good answer: an agent that waits.
    const good = { path: '/workspaces/hello', status: 'working', agents: [{ state: 'waiting' }] };
    place.orca(worktrees([good]));
    place.keeper();
    await says(place, 'nobody at work; agents: waiting=1', 'the shape that is right');

    for (const [what, value] of Object.entries({
      'no worktrees': undefined,
      'worktrees that are no list': { hello: good },
      'a worktree without agents': [good, { path: '/workspaces/other', status: 'working' }],
      'agents that are no list': [good, { ...good, agents: { claude: { state: 'waiting' } } }],
      'an agent without a state': [good, { ...good, agents: [{ status: 'working' }] }],
      'null as the state': [good, { ...good, agents: [{ state: null }] }],
      'a state that is no text': [good, { ...good, agents: [{ state: { name: 'working' } }] }],
    })) {
      place.orca(worktrees(value));
      await saysWithoutCall(place, NO_ANSWER, what);
    }
  });

  test('a list that Orca cut off: an agent at work counts, and without one it is no answer', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['waiting', 'working'], { truncated: true }));
    place.keeper();
    await says(place, 'call ok; agents: waiting=1 working=1', 'one works');

    for (const states of [['waiting', 'done'], []]) {
      place.orca(agents(states, { truncated: true }));
      await saysWithoutCall(place, NO_ANSWER, `one that works could be missing beside: ${states}`);
    }

    const until = inSeconds(3);
    place.stayOn(until);
    await says(place, `call ok; agents: not known; stay on until ${utc(until)}`, 'a set time counts all the same');
  });

  test('an agent whose state is missing or no text does not hide one that works, and without one it is no answer', async (t) => {
    const place = await makeTemplatePlace(t);
    place.minuteIs(0.1);
    place.keeper();
    for (const [what, state] of [['missing', undefined], ['null', null], ['no text', { name: 'waiting' }]]) {
      place.orca(agents([state, 'working', 'waiting']));
      for (const line of await place.next(2)) assert.match(line, /^call ok; agents: (.* )?working=1$/, `${what}, beside one that works`);

      place.orca(agents([state, 'waiting']));
      await saysWithoutCall(place, NO_ANSWER, `${what}, and nobody else works`);
    }
  });

  test('an Orca that hangs is ended after 20 seconds. No call, unless a time is set', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca({ sh: place.HANG });
    place.keeper();
    await waitFor(() => place.log().length === 2, 'the first round to end');
    assert.equal(place.log()[1].slice(21), NO_ANSWER);
    assert.equal(place.calls.length, 0);

    const until = inSeconds(3);
    place.stayOn(until);
    assert.deepEqual(await place.next(1), [`call ok; agents: not known; stay on until ${utc(until)}`]);
    const [first] = place.hanging();
    await waitFor(() => !isAlive(first), 'the hanging Orca to be ended');

    place.orca(agents([]));
    await waitFor(() => place.log().at(-1).includes('agents: none; stay on until'), 'Orca to be asked again');
  });

  test('a set time: it calls without an agent at work, and follows each change of the settings', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['waiting']));
    const until = inSeconds(3);
    place.keeper();
    await saysWithoutCall(place, 'nobody at work; agents: waiting=1', 'no time is set');

    place.stayOn(until);
    await says(place, `call ok; agents: waiting=1; stay on until ${utc(until)}`, 'a time is set', 2);
    assert.ok(place.calls.length >= 2);

    const later = inSeconds(5);
    place.settings({ minutesWithoutWork: 45, stayOnUntil: utc(later), more: { names: [null, 'stayOnUntil'] } });
    await says(place, `call ok; agents: waiting=1; stay on until ${utc(later)}`, 'a later time, beside names that nobody knows');

    for (const none of [{ minutesWithoutWork: 45 }, { minutesWithoutWork: 45, stayOnUntil: null }, {}]) {
      place.settings(none);
      await saysWithoutCall(place, 'nobody at work; agents: waiting=1', `no time in ${JSON.stringify(none)}`);
    }

    place.stayOn(until);
    await says(place, `call ok; agents: waiting=1; stay on until ${utc(until)}`, 'a time is set again');
    fs.rmSync(path.join(place.state, 'settings.json'));
    await saysWithoutCall(place, 'nobody at work; agents: waiting=1', 'the file is gone');
  });

  test('a set time runs out by itself', async (t) => {
    const place = await makeTemplatePlace(t);
    const now = place.clockAt(Date.UTC(2031, 0, 15, 9, 30)) / 1000;
    place.orca(agents([]));
    place.keeper();
    await waitFor(() => place.log().length > 1, 'the keeper to run');
    const until = now + 60;
    const counts = `call ok; agents: none; stay on until ${utc(until)}`;
    place.stayOn(until, { writtenAt: now });
    await says(place, counts, 'the time counts');

    // From now on the keeper waits between two rounds until the test lets it go, and the clock moves meanwhile.
    let pause = place.holdSleeps('60');
    let seen = 0;
    const between = async () => {
      await waitFor(() => pause.held().length > seen, 'the keeper to wait between two rounds');
      seen = pause.held().length;
      return [place.log().length, place.calls.length];
    };
    let [lines, calls] = await between();
    /** The clock goes to this moment while the keeper waits. Gives the first line after it, and the calls of that round. */
    const goOnAt = async (seconds) => {
      const before = [lines, calls];
      place.clockAt(seconds * 1000);
      pause.letGo();
      pause = place.holdSleeps('60');
      [lines, calls] = await between();
      return [place.log()[before[0]]?.slice(21), calls - before[1]];
    };
    assert.equal((await goOnAt(until - 1))[0], counts, 'the next round, one second before the end');
    // It counts only while it is later than now.
    assert.deepEqual(await goOnAt(until), ['nobody at work; agents: none', 0], 'the next round, at the end: no call');
    pause.letGo();
    await saysWithoutCall(place, 'nobody at work; agents: none', 'the time is over');
  });

  test('a time counts up to 12 hours after now and after the file was written', async (t) => {
    const place = await makeTemplatePlace(t);
    const now = place.clockAt(Date.UTC(2031, 0, 15, 9, 30)) / 1000;
    place.minuteIs(0.1);
    place.orca(agents([]));
    place.keeper();
    await waitFor(() => place.log().length > 1, 'the keeper to run');
    // [what, the time that is set, when the file was written, what the log says], in seconds from
    // now, which stands still. On the edges: 12 hours still count, one second more does not.
    const [counts, tooLate, past] = ['counts', '; settings damaged', ''];
    const hour = 3600;
    for (const [what, until, writtenAt, said] of [
      ['just inside 12 hours', 12 * hour, 0, counts],
      ['just outside 12 hours', 12 * hour + 1, 0, tooLate],
      ['written long ago, inside 12 hours after that', hour, -11 * hour, counts],
      ['written long ago, outside 12 hours after that', hour, -11 * hour - 1, tooLate],
      ['inside 12 hours after a file from the future, but not after now', 12 * hour + 1, 5 * hour, tooLate],
      ['a little left', 1, 0, counts],
      ['a little ago', -1, 0, past],
      ['days ago', -100 * hour, 0, past],
    ]) {
      const time = now + until;
      place.stayOn(time, { writtenAt: now + writtenAt });
      if (said === counts) await says(place, `call ok; agents: none; stay on until ${utc(time)}`, what);
      else await saysWithoutCall(place, `nobody at work; agents: none${said}`, what);
    }
  });

  test('damaged settings set no time, are written into the log, are never run, and do not end the keeper', async (t) => {
    const place = await makeTemplatePlace(t);
    place.minuteIs(0.1);
    place.orca(agents([]));
    const keeper = place.keeper();
    const [ran, good] = [place.at('ran'), inSeconds(3)];
    for (const [what, text] of Object.entries(damagedSettings(ran))) {
      place.settings(text);
      await says(place, 'nobody at work; agents: none; settings damaged', what);
    }
    assert.ok(!fs.existsSync(ran));
    assert.equal(place.calls.length, 0);

    const file = path.join(place.state, 'settings.json');
    fs.rmSync(file);
    fs.mkdirSync(file);
    for (const line of await place.next(2)) assert.match(line, /^nobody at work; agents: none(; settings damaged)?$/, 'a folder in its place');
    fs.rmdirSync(file);

    place.settings('{');
    place.orca(agents(['working']));
    await says(place, 'call ok; agents: working=1; settings damaged', 'an agent at work counts all the same');
    place.orca(agents([]));

    place.stayOn(good);
    await says(place, `call ok; agents: none; stay on until ${utc(good)}`, 'a good one counts again');
    assert.ok(isAlive(keeper.pid), 'it is still the same keeper');
  });
});

// Orca hides each checkout that it did not make itself, with its agents, from `worktree ps`. They are
// in `agent list`. So the keeper asks for both, and goes by both.
describe('keeper.sh: agents in workspaces that the sidebar hides', { concurrency: 4 }, () => {
  const hidden = (state, paneKey = 'hidden-tab:1') => listedAgent({ state, paneKey });

  test('an agent at work there keeps the Codespace on, and each agent counts once', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(...withHidden(agents(['waiting', 'done']), hidden('working')));
    place.keeper();
    await says(place, 'call ok; agents: done=1 waiting=1 working=1', 'one works in a hidden workspace', 2);
    assert.ok(place.calls.length >= 2, 'a call in each round');

    place.orca(...withHidden(agents([]), hidden('working')));
    await says(place, 'call ok; agents: working=1', 'it is the only agent');

    place.orca(...withHidden(agents(['working']), hidden('waiting'), hidden('done', 'hidden-tab:2')));
    await says(place, 'call ok; agents: done=1 waiting=1 working=1', 'one works in a workspace that is shown');

    place.orca(...withHidden(agents(['done']), hidden('waiting'), hidden('done', 'hidden-tab:2')));
    await saysWithoutCall(place, 'nobody at work; agents: done=2 waiting=1', 'nobody works in either');
  });

  const ofBoth = { 'worktree ps': (states) => agents(states), 'agent list': (states) => agentList(states.map((state, i) => hidden(state, `hidden-tab:${i}`))) };
  for (const [failing, other] of [['worktree ps', 'agent list'], ['agent list', 'worktree ps']]) {
    const answers = (bad, states) => (failing === 'agent list' ? [ofBoth[other](states), bad] : [bad, ofBoth[other](states)]);

    test(`no usable answer to "${failing}": an agent at work in "${other}" counts, and without one it is never "nobody at work"`, async (t) => {
      const place = await makeTemplatePlace(t);
      place.minuteIs(0.1);
      place.keeper();
      for (const [what, bad] of Object.entries(notUsable(ofBoth[failing](['working'])))) {
        place.orca(...answers(bad, ['waiting', 'working']));
        await says(place, 'call ok; agents: waiting=1 working=1', `${what}, and one works in the other`);

        place.orca(...answers(bad, ['waiting']));
        await saysWithoutCall(place, NO_ANSWER, `${what}, and nobody works in the other`);
      }

      place.orca(...answers({ sh: 'exit 1' }, []));
      await saysWithoutCall(place, NO_ANSWER, 'the other has no agent at all');
      const until = inSeconds(3);
      place.stayOn(until);
      await says(place, `call ok; agents: not known; stay on until ${utc(until)}`, 'a set time counts all the same');
    });

    test(`"${failing}" is cut off: an agent at work in one of the two counts, and without one it is no answer`, async (t) => {
      const place = await makeTemplatePlace(t);
      place.keeper();
      const cutOff = (states) => {
        const answer = ofBoth[failing](states);
        return { ...answer, result: { ...answer.result, truncated: true } };
      };
      place.orca(...answers(cutOff(['waiting']), ['working', 'done']));
      await says(place, 'call ok; agents: done=1 waiting=1 working=1', 'one works in the whole list');

      place.orca(...answers(cutOff(['waiting', 'working']), ['done']));
      await says(place, 'call ok; agents: done=1 waiting=1 working=1', 'one works in what is left of the other');

      for (const [left, whole] of [[['waiting'], ['done']], [[], []]]) {
        place.orca(...answers(cutOff(left), whole));
        await saysWithoutCall(place, NO_ANSWER, `one that works could be missing beside: ${[...left, ...whole]}`);
      }
    });
  }

  test('an agent there whose state is missing or no text does not hide one that works, and without one it is no answer', async (t) => {
    const place = await makeTemplatePlace(t);
    place.minuteIs(0.1);
    place.keeper();
    for (const [what, state] of [['missing', undefined], ['null', null], ['no text', { name: 'waiting' }]]) {
      place.orca(...withHidden(agents(['working']), hidden(state)));
      for (const line of await place.next(2)) assert.match(line, /^call ok; agents: (.* )?working=1$/, `${what}, beside one that works`);

      place.orca(...withHidden(agents(['waiting']), hidden(state)));
      await saysWithoutCall(place, NO_ANSWER, `${what}, and nobody else works`);
    }
  });

  test('when one of the two lists hangs, it is ended, and an agent at work in the other counts', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['working']), { sh: place.HANG });
    place.keeper();
    await waitFor(() => place.log().length === 2, 'the first round to end');
    assert.equal(place.log()[1].slice(21), 'call ok; agents: working=1', '"agent list" hangs');

    place.orca({ sh: place.HANG }, agentList([hidden('working')]));
    assert.deepEqual(await place.next(1), ['call ok; agents: working=1'], '"worktree ps" hangs');
    const [first] = place.hanging();
    await waitFor(() => !isAlive(first), 'the hanging Orca to be ended');
  });
});

describe('keeper.sh: when programs count', { concurrency: 3 }, () => {
  test('without a yes to programsCount the lines are as before, and with it they have a part more', async (t) => {
    const place = await makeTemplatePlace(t);
    const until = inSeconds(3);
    place.keeper();
    for (const programsCount of [undefined, null, false]) {
      place.settings({ programsCount });
      await says(place, NO_ANSWER, `programsCount is ${programsCount}`);
    }

    place.settings({ programsCount: true });
    await saysWithoutCall(place, `${NO_ANSWER}; program in a terminal: not known`, 'without an answer of Orca no program is known');
    place.orca(agents(['waiting'], { truncated: true }));
    await saysWithoutCall(place, `${NO_ANSWER}; program in a terminal: not known`, 'nor with a list that Orca cut off');

    place.settings({ programsCount: true, stayOnUntil: utc(until) });
    await says(place, `call ok; agents: not known; program in a terminal: not known; stay on until ${utc(until)}`, 'a set time counts all the same');

    place.orca(agents(['waiting']));
    for (const programsCount of [null, false]) {
      place.settings({ programsCount, stayOnUntil: utc(until) });
      await says(place, `call ok; agents: waiting=1; stay on until ${utc(until)}`, `a set time counts beside programsCount ${programsCount}`);
    }
  });

  test('beside an agent at work the line tells of the programs too, also when a list is cut off or missing', async (t) => {
    const place = await makeTemplatePlace(t);
    place.settings({ programsCount: true });
    const working = [{ ...elsewhere, state: 'working' }];
    place.orca(agentsOfOrca(working));
    place.keeper();
    const line = 'call ok; agents: working=1; program in a terminal: no';
    await says(place, line, 'two whole lists', 2);

    // There is no terminal in which an agent could be missing.
    place.orca(agentsOfOrca(working, { truncated: true }));
    await says(place, line, 'both are cut off');
    place.orca(agentsOfOrca(working), { sh: 'exit 1' });
    await says(place, line, 'no second list');
  });
});

// One after the other: the keeper looks at all terminals of the computer, so those of another test
// here would count. Those of other files have the agent `elsewhere` in them (helpers/terminals.js).
describe('keeper.sh: a program in a terminal, for the keeper and for `check`', { concurrency: 1 }, () => {
  const orcaWith = (...agentsHere) => agentsOfOrca([elsewhere, ...agentsHere]);
  const agentAt = (address) => agentOfOrca({ address, state: 'waiting', hasLivePty: true });
  const open = (t, more) => openTerminal(t, newAddress(), { pane: null, shell: 'bash', ...more });

  async function makeCounting(t) {
    const place = await makeTemplatePlace(t);
    place.orca(orcaWith());
    place.settings({ programsCount: true });
    place.keeper();
    return place;
  }

  /** The keeper says this word, and calls only for a yes. `check` finds a program in the same case. */
  async function bothSay(place, word, what, states = 'done=1') {
    const line = `agents: ${states}; program in a terminal: ${word}`;
    if (word === 'yes') await says(place, `call ok; ${line}`, what, 2);
    else await saysWithoutCall(place, `nobody at work; ${line}`, what);
    const { terminals } = await place.look();
    assert.ok(Array.isArray(terminals), 'check looked at the terminals');
    assert.equal(terminals.some((each) => each.program === true), word === 'yes', `check, ${what}: ${JSON.stringify(terminals)}`);
    return terminals;
  }

  /** What `check` tells of this terminal: [orca, agent, program]. */
  const toldOf = (terminals, { device }) => {
    const found = terminals.filter((each) => each.device === device);
    assert.equal(found.length, 1, `${device} is told once: ${JSON.stringify(terminals)}`);
    return [found[0].orca, found[0].agent, found[0].program];
  };

  onLinux('it calls while a program is in front of a shell, and stops when it ends', async (t) => {
    const place = await makeCounting(t);
    await bothSay(place, 'no', 'no terminal');
    const [terminal] = [await open(t), await open(t)];
    await bothSay(place, 'no', 'two shells at their prompt');

    const end = await terminal.start();
    await bothSay(place, 'yes', 'a program in one of them');

    await end();
    await bothSay(place, 'no', 'it has ended');

    await terminal.start({ behind: '&' });
    await terminal.prompt();
    await bothSay(place, 'no', 'a job in the background');

    const until = inSeconds(3);
    place.settings({ programsCount: true, stayOnUntil: utc(until) });
    await says(place, `call ok; agents: done=1; program in a terminal: no; stay on until ${utc(until)}`, 'a set time counts beside it');

    place.settings({ programsCount: true });
    await terminal.start({ before: 'exec' });
    await bothSay(place, 'no', 'a program in place of the shell');
  });

  onLinux('a program counts only in a terminal of Orca where surely no agent is', async (t) => {
    const place = await makeCounting(t);
    await (await openTerminal(t, undefined, { shell: 'bash' })).start();
    await bothSay(place, 'no', 'a terminal that is not of Orca');

    const terminal = await open(t);
    await terminal.start();
    place.orca(orcaWith(agentAt(terminal.address)));
    await bothSay(place, 'no', 'an idle agent in the terminal', 'done=1 waiting=1');

    place.orca(orcaWith({ ...agentAt(newAddress()), paneKey: 'of the terminal:that is gone' }));
    await bothSay(place, 'yes', 'an agent whose own terminal is gone, while Orca says that its tab lives', 'done=1 waiting=1');

    const nowhere = { ...agentAt(null), paneKey: null };
    place.orca(orcaWith(nowhere));
    await bothSay(place, 'not known', 'an agent that is alive, and Orca does not say where', 'done=1 waiting=1');
    place.orca(orcaWith({ ...nowhere, hasLivePty: undefined }));
    await bothSay(place, 'not known', 'an agent of which Orca says neither where nor whether it is alive', 'done=1 waiting=1');
    place.orca(orcaWith({ ...nowhere, hasLivePty: false }));
    await bothSay(place, 'yes', 'an agent that has no terminal any more', 'done=1 waiting=1');

    place.orca({ sh: 'exit 1' });
    await saysWithoutCall(place, `${NO_ANSWER}; program in a terminal: not known`, 'Orca does not answer');

    place.orca(orcaWith());
    await bothSay(place, 'yes', 'no agent any more');
  });

  onLinux('an agent is found by its pane key alone, or by its address alone', async (t) => {
    const place = await makeCounting(t);
    const pane = `pane of ${newAddress()}`;
    const terminal = await open(t, { pane });
    await terminal.start();
    for (const [what, names] of [['pane key', { address: null, paneKey: pane }], ['address', { address: terminal.address, paneKey: null }]]) {
      place.orca(orcaWith({ ...agentAt(null), ...names }));
      await bothSay(place, 'no', `an idle agent there, by its ${what}`, 'done=1 waiting=1');
    }
  });

  onLinux('a list that is cut off or missing: of a terminal without a known agent nothing is known, also beside an agent at work', async (t) => {
    const place = await makeCounting(t);
    const terminal = await open(t);
    await terminal.start();
    const working = { ...elsewhere, state: 'working' };
    const whole = agentsOfOrca([working]);
    const second = agentList([listedAgent({ paneKey: ELSEWHERE })]);
    const cutOff = (answer) => ({ ...answer, result: { ...answer.result, truncated: true } });
    for (const [what, answers] of Object.entries({
      'both are cut off': [cutOff(whole), cutOff(second)],
      'the first is cut off': [cutOff(whole), second],
      'the second is cut off': [whole, cutOff(second)],
      'no first list': [{ sh: 'exit 1' }, second],
      'no second list': [whole, { sh: 'exit 1' }],
    })) {
      place.orca(...answers);
      await says(place, 'call ok; agents: working=1; program in a terminal: not known', what);
      assert.deepEqual(toldOf((await place.look()).terminals, terminal), [true, null, null], `check: ${what}`);
    }

    place.orca(agentsOfOrca([working, agentAt(terminal.address)], { truncated: true }));
    await says(place, 'call ok; agents: waiting=1 working=1; program in a terminal: no', 'the agent there is in what is left of the list');
  });

  onLinux('one of the four agent tools in front is an agent, whatever Orca says, and a name that only looks like one is a program', async (t) => {
    const place = await makeCounting(t);
    place.minuteIs(0.1);
    const terminal = await open(t);
    const [agent, program] = [['no', [true, true, null]], ['yes', [true, false, true]]];
    for (const [what, options, [word, told]] of [
      ['a script claude', { name: 'claude' }, agent],
      ['a script codex, run by node', { name: 'codex', by: 'node' }, agent],
      ['a script copilot, run by node', { name: 'copilot', by: 'node' }, agent],
      ['a program agy', { by: 'agy' }, agent],
      ['a program that was started by its name alone', { before: '(exec -a claude /bin/bash', behind: ')' }, agent],
      ['an editor with a file whose name ends in claude.txt', { name: 'notes-claude.txt', by: 'vim' }, program],
      ['a name that ends in claude', { name: 'not-claude' }, program],
      ['a name that begins with codex', { name: 'codex-tests', by: 'node' }, program],
      ['a folder with the name of a tool', { name: 'claude/run' }, program],
      ['the name of a tool as the third word', { behind: 'claude' }, program],
    ]) {
      const end = await terminal.start(options);
      assert.deepEqual(toldOf(await bothSay(place, word, what), terminal), told, `check: ${what}`);
      await end();
    }

    await terminal.start({ name: 'claude', behind: '&' });
    await terminal.start();
    assert.deepEqual(toldOf(await bothSay(place, 'yes', 'an agent tool in the background, and a program in front'), terminal), program[1]);
  });

  onLinux('the keeper and `check` find the same terminals, and say the same of each', async (t) => {
    const place = await makeCounting(t);
    place.minuteIs(0.1);
    const opened = {};
    const openAs = async (what, options, more) => {
      opened[what] = await open(t, more);
      if (options) await opened[what].start(options);
    };
    await openAs('a shell at its prompt');
    await openAs('a program in front', {});
    await openAs('a program in the background', { behind: '&' });
    await openAs('a program in place of the shell', { before: 'exec' });
    await openAs('a shell with its input elsewhere, and a program in front', INPUT_ELSEWHERE);
    await openAs('a shell with its input elsewhere, that waits', WAITS_WITH_INPUT_ELSEWHERE);
    await openAs('claude in front', { name: 'claude' });
    await openAs('codex in front, run by node', { name: 'codex', by: 'node' });
    await openAs('the first process is gone', { behind: '&' });
    await opened['the first process is gone'].loseFirst();
    const byRoot = process.getuid() === 0; // it can read every environment
    if (!byRoot) await openAs('nobody can read whose it is', {}, { shell: closedShell(place.at('closed')) });
    opened['a terminal of somebody else'] = await openTerminal(t, undefined, { shell: 'bash' });
    await opened['a terminal of somebody else'].start();
    // Neither is a terminal, and the second one has a terminal of another session as its input.
    openApart(t, newAddress(), { pane: null });
    openApart(t, newAddress(), { pane: null, device: opened['a program in front'].device });

    // [what the keeper says, what `check` tells]: with two whole lists, and with two that are cut off.
    const [unknown, nobodys, others] = [['not known', [true, null, null]], ['no', [null, null, null]], ['no', [false, null, null]]];
    const [idle, runs, agent] = [['no', [true, false, false]], ['yes', [true, false, true]], ['no', [true, true, null]]];
    const expected = {
      'a shell at its prompt': [idle, unknown],
      'a program in front': [runs, unknown],
      'a program in the background': [idle, unknown],
      'a program in place of the shell': [idle, unknown],
      'a shell with its input elsewhere, and a program in front': [runs, unknown],
      'a shell with its input elsewhere, that waits': [idle, unknown],
      'claude in front': [agent, agent],
      'codex in front, run by node': [agent, agent],
      'the first process is gone': [nobodys, nobodys],
      ...(byRoot ? {} : { 'nobody can read whose it is': [nobodys, nobodys] }),
      'a terminal of somebody else': [others, others],
    };
    assert.deepEqual(Object.keys(expected).sort(), Object.keys(opened).sort());

    // The keeper has one word for all terminals. So in each round an idle agent is in all but one.
    for (const [what, [whole, cutOff]] of Object.entries(expected)) {
      const terminal = opened[what];
      const inOthers = Object.values(opened).filter((each) => each !== terminal && each.address).map((each) => agentAt(each.address));

      place.orca(orcaWith(...inOthers));
      const terminals = await bothSay(place, whole[0], what, `done=1 waiting=${inOthers.length}`);
      assert.deepEqual(toldOf(terminals, terminal), whole[1], `check: ${what}`);

      place.orca(agentsOfOrca([{ ...elsewhere, state: 'working' }, ...inOthers], { truncated: true }));
      await says(place, `call ok; agents: waiting=${inOthers.length} working=1; program in a terminal: ${cutOff[0]}`, `the lists are cut off: ${what}`);
      assert.deepEqual(toldOf((await place.look()).terminals, terminal), cutOff[1], `check, the lists are cut off: ${what}`);
    }
  });

  onLinux('an agent in a hidden workspace is found by its pane key, and one that ended says nothing about the others', async (t) => {
    const place = await makeCounting(t);
    const pane = `pane of ${newAddress()}`;
    const terminal = await open(t, { pane });
    await terminal.start();
    await bothSay(place, 'yes', 'no agent is there');

    place.orca(...withHidden(orcaWith(), listedAgent({ state: 'waiting', paneKey: pane })));
    await bothSay(place, 'no', 'an idle agent of a hidden workspace in the terminal', 'done=1 waiting=1');

    // As after a start of the Codespace: the terminal is gone, and both lists still have its agent.
    const { address, ...ended } = agentOfOrca({ state: 'done', paneKey: `pane of ${newAddress()}` });
    place.orca(orcaWith(ended));
    await bothSay(place, 'yes', 'an agent that ended before a stop', 'done=2');

    place.orca(...withHidden(orcaWith(), listedAgent({ state: 'done', paneKey: `pane of ${newAddress()}` })));
    await bothSay(place, 'yes', 'the same in a hidden workspace', 'done=2');
  });

  onLinux('a program does not count until the person says so, and a change holds from the next round on', async (t) => {
    const place = await makeCounting(t);
    await (await open(t)).start();
    await bothSay(place, 'yes', 'programs count');

    for (const settings of [{ programsCount: false }, {}, { programsCount: null }]) {
      place.settings(settings);
      await saysWithoutCall(place, 'nobody at work; agents: done=1', JSON.stringify(settings));
    }
    place.settings({ programsCount: 'yes', stayOnUntil: utc(inSeconds(3)) });
    await saysWithoutCall(place, 'nobody at work; agents: done=1; settings damaged', 'damaged settings');

    place.settings({ programsCount: true });
    await bothSay(place, 'yes', 'programs count again');
  });

  onLinux('strange names of the shell and of the program change nothing', async (t) => {
    const place = await makeCounting(t);
    const shell = place.at(STRANGE_NAME);
    fs.copyFileSync('/bin/bash', shell);
    const terminal = await open(t, { shell });
    await bothSay(place, 'no', 'the shell at its prompt');

    await terminal.start({ name: STRANGE_NAME });
    await bothSay(place, 'yes', 'the program in front of it');
  });
});

describe('keeper.sh: the call', { concurrency: 3 }, () => {
  // The port is fixed, so this stays one test. Here curl is the system's own, with nothing in between.
  test('what arrives at GitHub: method, address, headers and the 22 bytes, without a token of the person', async (t) => {
    const place = await makeTemplatePlace(t, { callPort: 16634 });
    place.orca(agents(['working']));
    place.keeper(); // its environment has no token
    await says(place, 'call ok; agents: working=1', 'GitHub takes it');

    const { headers, body } = place.calls[0];
    assert.deepEqual([headers[':method'], headers[':path'], headers[':authority']], ['POST', NOTIFY, '127.0.0.1:16634']);
    assert.deepEqual([headers['content-type'], headers.te], ['application/grpc', 'trailers']);
    assert.equal(body.toString('hex'), '00000000110a046f72636112096b656570416c697665');

    place.github.grpcStatus = '12';
    const [line] = await place.next();
    assert.match(line, /^call failed \(.*12.*\); agents: working=1$/);
  });

  test('a proxy in the environment does not touch the call', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['working']));
    const none = Object.fromEntries(Object.keys(place.env).filter((name) => /proxy/i.test(name)).map((name) => [name, undefined]));
    for (const name of ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY']) {
      place.keeper({ env: { ...none, [name]: 'http://127.0.0.1:1' } }); // nobody listens there
      await says(place, 'call ok; agents: working=1', name);
      await place.stop();
    }
  });

  test('a call that fails is written down with what came back, and the next one is made all the same', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['working']));
    place.keeper();
    const good = { ...place.github };
    for (const [what, answer, said] of [
      ['refused in the trailer', { grpcStatus: '7' }, /7/],
      ['refused in the header', { grpcStatus: '12', where: 'header' }, /12/],
      ['another HTTP status', { status: 503 }, /503/],
      ['no word whether it went well', { grpcStatus: null }, /./],
    ]) {
      Object.assign(place.github, good, answer);
      const before = place.calls.length;
      for (const line of await place.next(2)) {
        const [, back] = /^call failed \((.+)\); agents: working=1$/.exec(line) ?? assert.fail(`${what}: ${line}`);
        assert.match(back, said, what);
      }
      assert.ok(place.calls.length >= before + 2, `${what}: it is tried in each round`);

      Object.assign(place.github, good);
      await says(place, 'call ok; agents: working=1', `after "${what}"`);
    }
    Object.assign(place.github, good, { where: 'header' });
    await says(place, 'call ok; agents: working=1', 'the good word can stand in the header too');

    await place.closeGitHub();
    for (const line of await place.next(2)) assert.match(line, /^call failed \(.+\); agents: working=1$/, 'nobody listens');
  });

  test('a call that hangs is ended, and the next one is made', async (t) => {
    const place = await makeTemplatePlace(t);
    place.github.silent = true;
    place.orca(agents(['working']));
    place.keeper();

    await waitFor(() => place.log().length > 1, 'the call to be given up');
    assert.match(place.log()[1], /^\S+ call failed \(.+\); agents: working=1$/);

    place.github.silent = false;
    await waitFor(() => place.log().at(-1).endsWith(' call ok; agents: working=1'), 'a good call after it');
  });
});

describe('keeper.sh: one at a time', { concurrency: 3 }, () => {
  test('a second one ends by itself and changes nothing', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['working']));
    const first = place.keeper();
    await says(place, 'call ok; agents: working=1', 'the first one runs');

    const second = place.keeper();
    await waitFor(() => !isAlive(second.pid), 'the second one to end');

    assert.ok(isAlive(first.pid), 'the first one runs on');
    await says(place, 'call ok; agents: working=1', 'and works on');
    assert.equal(place.log().filter((line) => line.endsWith(' keeper starts')).length, 1);
    assert.equal((await place.keepers()).length, 1);
  });

  for (const [what, orcaHangs] of [['its sleep', false], ['the Orca that it asked', true]]) {
    test(`after kill -9 a new one starts at once, while ${what} still lives`, async (t) => {
      const place = await makeTemplatePlace(t);
      place.minuteIs(600);
      place.orca(orcaHangs ? { sh: place.HANG } : agents([]));
      const first = place.keeper();
      const isLeft = async () => {
        const all = await place.processes();
        return all.some((each) => (orcaHangs ? place.hanging().includes(each.pid) : /sleep 600 ?$/.test(each.command)));
      };
      await waitFor(isLeft, `${what} to live`);
      const lines = place.log();

      process.kill(first.pid, 'SIGKILL');
      await waitFor(() => !isAlive(first.pid), 'the first one to be gone');
      assert.ok(await isLeft(), `${what} lives on`);
      place.orca(agents(['working']));
      place.keeper();

      await waitFor(() => place.log().length >= lines.length + 2, 'the new one to work');
      assert.deepEqual(place.log().slice(0, lines.length), lines, 'the log lives through it');
      assert.match(place.log().at(-2), / keeper starts$/);
      assert.match(place.log().at(-1), / call ok; agents: working=1$/);
    });
  }
});

describe('keeper.sh: its log', { concurrency: 2 }, () => {
  const old = (count) => Array.from({ length: count }, (_, i) => `2026-12-21T09:00:00Z nobody at work; agents: none; old=${i + 1}`);

  test('it lives through a stop of the Codespace', async (t) => {
    const place = await makeTemplatePlace(t);
    place.orca(agents(['working']));
    place.keeper();
    await says(place, 'call ok; agents: working=1', 'it runs');
    await place.stop();
    const before = place.log();

    place.keeper();
    await waitFor(() => place.log().length > before.length + 1, 'the new one to write');

    assert.deepEqual(place.log().slice(0, before.length), before);
    assert.match(place.log()[before.length], / keeper starts$/);
  });

  for (const count of [2990, 9000]) {
    test(`with ${count} old lines it does not grow over about 3000, and the newest stay`, async (t) => {
      const place = await makeTemplatePlace(t);
      place.minuteIs(0.05);
      place.orca(agents([]));
      place.write(path.join(place.state, 'keeper.log'), `${old(count).join('\n')}\n`);
      place.keeper();
      let longest = 0;
      await waitFor(() => {
        // The first round may still find the old length.
        if (place.sleeps() > 1) longest = Math.max(longest, place.log().length);
        return place.sleeps() >= 40;
      }, '40 rounds');
      await place.stop();

      assert.ok(longest > 0 && longest <= 3100, `at most about 3000 lines, there were ${longest}`);
      const log = place.log();
      assert.ok(log.length >= 1000, `not everything is thrown away: ${log.length} lines are left`);
      const fresh = log.filter((line) => !line.includes('old='));
      assert.ok(fresh.length > 0, `the keeper wrote new lines into its log: it has ${log.length} lines, all of them old`);
      assert.match(fresh[0], / keeper starts$/);
      assert.ok(fresh.length >= 40, `every new line is there: ${fresh.length}`);
      const kept = log.slice(0, log.length - fresh.length);
      assert.deepEqual(kept, old(count).slice(count - kept.length), 'of the old lines the newest stay, in their order');
    });
  }
});
