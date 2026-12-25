// Issue 4, task 4.3: whether a Codespace has work, and whether it may be stopped (specs time-and-cost,
// "On while agents work", "No work, so it stops", "Stay on for a given time", "No stop in doubt", and
// codespaces, "A stop never deletes"). Seam: the pure function `decide`, called as its caller does it:
// once a minute, with a look when one is due, and with its note written into the record as JSON.
// The worst fault is a stop while there is work or may be; the second is a Codespace that never stops.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../core/decide.js';
import { assertInWords, assertTimes, reasonsOfTheLook } from './helpers/texts.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-22T09:00:00Z');
/** The moment this many minutes after the first look. */
const at = (minutes) => START + minutes * MINUTE;
const minutesOf = (moment) => (moment - START) / MINUTE;
const inUtc = (moment) => new Date(moment).toISOString().replace('.000Z', 'Z');

/** What each reason leads to. */
const LEADS_TO = {
  'github-silent': 'cannot-tell',
  'not-ready': 'stay',
  'stop-would-delete': 'stay',
  never: 'stay',
  'stay-on-until': 'stay',
  'agents-silent': 'cannot-tell',
  'agent-unclear': 'cannot-tell',
  'agents-work': 'stay',
  'not-yet': 'look',
  'look-now': 'look',
  'check-failed': 'cannot-tell',
  'program-runs': 'stay',
  'programs-unclear': 'cannot-tell',
  used: 'look',
  'no-work': 'stop',
};

// `since` and `readAt` are moments of this computer; Orca and the look tell them by the Codespace's clock.
const agent = (state, { address = 'orca_session_id:1', name = null, tool = 'codex', since = at(-60), confirmed = true } = {}) =>
  ({ address, tool, name, state, since, confirmed });
const terminal = (readAt, { orca = true, agent: inIt = false, program = inIt === false ? false : null } = {}) =>
  ({ readAt, orca, agent: inIt, program });
const ASKS = agent('waiting', { address: 'orca_session_id:asks', name: 'which port?' });
const OLD = agent('done', { address: 'orca_session_id:old', name: 'old work' });

/** A Codespace that is on, and the minutes of its caller. `clock`: by how much its clock is ahead of ours. */
function watched({ settings, clock = 0, agents = [] } = {}) {
  const there = (moment) => (moment === null ? null : inUtc(moment + clock));
  const told = (list) => list && list.map((each) => ({ ...each, since: there(each.since) }));
  const own = {
    now: at(0),
    record: { id: 7, name: 'made-here', power: 'on', settings },
    github: { state: 'Available', retention_period_minutes: 43_200 },
    problem: undefined,
    agents,
    terminals: [terminal(at(-50))],
    noProgramSince: at(-55),
    /** `inputAt`: the last key or mouse movement at the desktop. */
    desktop: { on: false, inputAt: null },
    /** Changes what a look sees. */
    damage: () => {},
    /** The minutes in which there was a look. */
    looks: [],
    lookTakes: 0,

    look() {
      const terminals = own.terminals.map(({ readAt, ...rest }, i) => ({
        device: `/dev/pts/${i}`, lastReadAt: there(readAt), address: rest.orca ? `term_${i}` : null, tool: rest.agent ? 'codex' : null, ...rest,
      }));
      const answer = {
        check: 1,
        startedAt: there(own.now),
        endedAt: there(own.now + 3 * SECOND),
        repositories: [],
        agents: (told(own.agents) ?? []).map((each) => ({ ...each, workspace: '/workspaces/hello' })),
        bots: [],
        terminals,
        lastKeyAt: terminals.filter((each) => each.orca).map((each) => each.lastReadAt).sort().at(-1) ?? null,
        template: { stayOnUntil: null, keeperLog: [], notes: [], noProgramSince: there(own.noProgramSince) },
        desktop: { on: own.desktop.on, lastInputAt: there(own.desktop.inputAt) },
        notSeen: [],
      };
      own.damage(answer, there);
      return { at: new Date(own.now).toISOString(), answer };
    },

    /** One call. Whatever the case is, what comes out must fit together. */
    ask(check) {
      const given = { record: own.record, codespace: own.github, problem: own.problem, agents: told(own.agents), check, now: new Date(own.now) };
      const before = JSON.stringify(given);
      const said = decide(given);
      assert.equal(typeof said?.code, 'string', `decide gives a reason, got ${JSON.stringify(said)}`);
      const what = `${said.code} in minute ${minutesOf(own.now)}`;
      assert.equal(JSON.stringify(given), before, `${what}: what it gets stays as it is`);
      assert.equal(said.do, LEADS_TO[said.code], what);
      assert.match(said.text, /\w+ \w+/, `${what}: a text for the person`);
      assertTimes(said.text, what);
      assert.ok(said.do !== 'stop' || check, `${what}: no stop without a look`);
      assert.ok(said.tell === false || (said.tell === true && said.do === 'cannot-tell'), `${what}: tell is ${said.tell}`);

      const next = (said.at ?? null) === null ? null : new Date(said.at).getTime();
      assert.ok(!Number.isNaN(next), `${what}: at is ${said.at}`);
      if (said.do === 'look' || said.do === 'cannot-tell') assert.notEqual(next, null, `${what}: when to try again`);
      if (said.code === 'look-now') assert.equal(next, own.now, what);
      if (said.code === 'not-yet' || said.code === 'used') assert.ok(next > own.now, `${what}: later than now`);

      assert.deepEqual(Object.keys(said.note).filter((part) => !['watch', 'agents', 'reason'].includes(part)), [], `${what}: only these change`);
      own.record = JSON.parse(JSON.stringify({ ...own.record, ...said.note }));
      const { at: when, tell = false, ...reason } = own.record.reason;
      assert.deepEqual([Date.parse(when), reason, tell], [own.now, { code: said.code, text: said.text }, said.tell], `${what}: the reason in the record`);
      return { ...said, at: next };
    },

    /** What the caller does in one minute. */
    minute() {
      const first = own.ask();
      if (first.do !== 'look' || first.at > own.now) return first;
      own.looks.push(Math.floor(minutesOf(own.now)));
      const check = own.look();
      const { record, now } = own;
      own.now += own.lookTakes;
      const said = own.ask(check);
      if (said.code !== 'look-now') return said;
      // A look that was just made is enough, unless it saw a key and the set time from it ended while the look ran.
      const after = { record: own.record, now: own.now };
      Object.assign(own, { record, now });
      const then = own.ask(check);
      assert.ok(then.code === 'used' && then.at <= after.now, `a second look for no reason: ${then.code}`);
      Object.assign(own, after);
      return said;
    },

    /** Minute after minute, up to this one, or to the stop. */
    until(end) {
      const said = [];
      for (; own.now <= at(end); own.now += MINUTE) {
        said.push({ minute: Math.floor(minutesOf(own.now)), ...own.minute() });
        if (said.at(-1).do === 'stop') break;
      }
      return said;
    },
  };
  return own;
}

/** Each reason with the minute in which it began, such as "0 not-yet, 30 no-work". */
const story = (said) =>
  said.filter(({ code }, i) => code !== said[i - 1]?.code).map(({ minute, code }) => `${minute} ${code}`).join(', ');

/** Nobody has worked for 29 minutes, and now it is minute 30: the next look would lead to the stop. */
function readyToStop() {
  const own = watched({ agents: [ASKS, OLD] });
  assert.equal(story(own.until(29)), '0 not-yet');
  return own;
}

describe('decide: minute by minute', () => {
  test('without work, one look when the set time is over, and the stop with it', () => {
    for (const [settings, end] of [[undefined, 30], [{ stopAfterMinutes: 5 }, 5], [{ stopAfterMinutes: 120 }, 120]]) {
      const own = watched({ settings });

      const said = own.until(200);

      assert.equal(story(said), `0 not-yet, ${end} no-work`);
      assert.deepEqual(own.looks, [end]);
      for (const { minute, at: next } of said.slice(0, -1)) assert.equal(next, at(end), `told in minute ${minute}`);
    }
  });

  test('an agent works for two hours: it stays on without a look, and the set time counts from its end', () => {
    const own = watched({ agents: [OLD, agent('working', { name: 'fix the login', since: at(-1) })] });
    const working = own.until(120);
    own.agents = [OLD, agent('done', { name: 'fix the login', since: at(120.5) })];
    const after = own.until(300);

    assert.equal(story([...working, ...after]), '0 agents-work, 121 not-yet, 151 no-work');
    assert.deepEqual(own.looks, [151]);
    for (const { text } of working) assert.match(text, /fix the login/);
  });

  test('agents that only wait for a person do not keep it on, and the stop names each of them', () => {
    const own = watched({ agents: [ASKS, OLD, agent('blocked', { tool: 'antigravity' })] });

    const said = own.until(100);

    assert.equal(story(said), '0 not-yet, 30 no-work');
    assert.match(said.at(-1).text, /which port\?/);
    assert.match(said.at(-1).text, /antigravity/, 'one without a name, by its tool');
    assert.doesNotMatch(said.at(-1).text, /old work/, 'this one is done');
  });

  test('the stop also names an agent that waits for a person and that only the look shows', () => {
    const own = watched({ agents: [OLD] });
    own.damage = ({ agents }, there) => {
      agents.push({ ...ASKS, since: there(ASKS.since), workspace: '/workspaces/hello' });
      agents.push({ ...ASKS, state: 'blocked', name: null, tool: 'antigravity', address: 'orca_session_id:blocked', since: there(ASKS.since), workspace: null });
    };
    const { code, text } = own.until(30).at(-1);
    assert.equal(code, 'no-work');
    for (const name of [/which port\?/, /antigravity/]) assert.match(text, name);
    assert.doesNotMatch(text, /old work/);
  });

  test('one agent waits and another one works: it stays on', () => {
    const works = agent('working', { tool: 'antigravity' });
    for (const agents of [[ASKS, works], [works, ASKS]]) {
      const own = watched({ agents });
      const said = own.until(100);
      assert.equal(story(said), '0 agents-work');
      assert.match(said[0].text, /antigravity/, 'one without a name, by its tool');
    }
  });

  test('an agent that worked for a moment between two looks, came or went, counts as work; a new name does not', () => {
    const before = [ASKS, OLD];
    for (const [what, agents, end] of [
      ['a new time', [{ ...ASKS, since: at(19.5) }, OLD], 50],
      ['a new state', [{ ...ASKS, state: 'done' }, OLD], 50],
      ['another address', [{ ...ASKS, address: 'orca_session_id:other' }, OLD], 50],
      ['one came', [ASKS, OLD, agent('done', { since: null })], 50],
      ['one went', [ASKS], 50],
      ['a new name', [{ ...ASKS, name: 'which port? (2)' }, OLD], 30],
      ['another order', [OLD, ASKS], 30],
    ]) {
      const own = watched({ agents: before });
      own.until(19);
      own.agents = agents;
      assert.equal(story(own.until(100)), `20 not-yet, ${end} no-work`, what);
    }
  });

  test('a key that only the look can see: the next look comes when the set time from that key is over', () => {
    const own = watched();
    own.terminals = [terminal(at(20)), terminal(at(-50))];
    const first = own.until(44);
    own.terminals[1].readAt = at(45);
    const then = own.until(200);

    assert.equal(story([...first, ...then]), '0 not-yet, 30 used, 31 not-yet, 50 used, 51 not-yet, 75 no-work');
    assert.deepEqual(own.looks, [30, 50, 75]);
  });

  test('somebody at the desktop: the next look comes when the set time from the last input is over', () => {
    const own = watched();
    own.desktop = { on: true, inputAt: at(20) };
    const first = own.until(44);
    own.desktop.inputAt = at(45);
    const then = own.until(200);

    assert.equal(story([...first, ...then]), '0 not-yet, 30 used, 31 not-yet, 50 used, 51 not-yet, 75 no-work');
    assert.deepEqual(own.looks, [30, 50, 75]);
  });

  test('an agent that only the look sees at work: the set time counts from that look', () => {
    const own = watched({ agents: [ASKS] });
    own.damage = ({ agents }) => { agents[0].state = 'working'; };
    const said = own.until(30);
    own.damage = () => {};
    said.push(...own.until(200));

    assert.equal(story(said), '0 not-yet, 30 agents-work, 31 not-yet, 60 no-work');
  });

  test('programs count: it stays on while one runs, and stops the set time after its end', () => {
    const own = watched({ settings: { programsCount: true } });
    own.terminals = [terminal(at(-50), { program: true })];
    own.noProgramSince = null;
    const running = own.until(70);
    own.terminals = [terminal(at(-50))];
    own.noProgramSince = at(71);
    const after = own.until(200);

    assert.equal(story([...running, ...after]),
      '0 not-yet, 30 program-runs, 31 not-yet, 60 program-runs, 61 not-yet, 90 used, 91 not-yet, 101 no-work');
  });

  test("the Codespace's clock is hours off: only the distance from the look counts", () => {
    for (const clock of [5 * HOUR, -7 * HOUR, 72 * HOUR, -40 * SECOND]) {
      const typed = watched({ clock });
      typed.terminals = [terminal(at(20))];
      assert.equal(story(typed.until(200)), '0 not-yet, 30 used, 31 not-yet, 50 no-work', `a key in minute 20, ${clock} ms off`);

      const atDesktop = watched({ clock });
      atDesktop.desktop = { on: true, inputAt: at(20) };
      assert.equal(story(atDesktop.until(200)), '0 not-yet, 30 used, 31 not-yet, 50 no-work', `an input at the desktop in minute 20, ${clock} ms off`);

      const quiet = watched({ clock, agents: [ASKS] });
      assert.equal(story(quiet.until(200)), '0 not-yet, 30 no-work', `no key, ${clock} ms off`);
    }
  });
});

describe('decide: when it was not watched', () => {
  test('looks up to 5 minutes apart are a row; after a longer gap, or a clock that jumps back so far, the time begins anew', () => {
    for (const [what, next, expected] of [
      ['5 minutes', 25, '25 not-yet, 30 no-work'],
      ['5 minutes and a second', 25 + 1 / 60, '25 not-yet, 55 no-work'],
      ['a night', 500, '500 not-yet, 530 no-work'],
      ['5 minutes back', 15, '15 not-yet, 30 no-work'],
      ['5 minutes and a second back', 15 - 1 / 60, '14 not-yet, 44 no-work'],
      ['30 days back', -43_200, '-43200 not-yet, -43170 no-work'],
    ]) {
      const own = watched();
      own.until(20);
      own.now = Math.round(at(next));
      // The keys and programs from before stay before, also for a clock that was set back.
      own.terminals = [terminal(own.now - 10 * HOUR)];
      assert.equal(story(own.until(next + 100)), expected, what);
    }
  });

  test('Orca or GitHub gave no answer: a short silence is no gap, a longer one is', () => {
    const silences = {
      'agents-silent': (own) => { own.agents = null; },
      'github-silent': (own) => { own.github = null; own.problem = 'no network'; },
    };
    for (const [code, fallsSilent] of Object.entries(silences)) {
      for (const [last, end] of [[14, 30], [15, 46]]) {
        const own = watched({ agents: [ASKS] });
        const { github } = own;
        const before = own.until(10);
        fallsSilent(own);
        const silent = own.until(last);
        Object.assign(own, { github, agents: [ASKS], problem: undefined });
        const after = own.until(200);

        assert.equal(story([...before, ...silent, ...after]), `0 not-yet, 11 ${code}, ${last + 1} not-yet, ${end} no-work`);
      }
    }
  });

  test('an agent that worked during a short silence of Orca is still noticed', () => {
    const own = watched({ agents: [ASKS] });
    own.until(10);
    own.agents = null;
    own.until(14);
    own.agents = [{ ...ASKS, since: at(13) }];

    assert.equal(story(own.until(200)), '15 not-yet, 45 no-work');
  });

  test('off for a moment and on again: the set time counts from then', () => {
    const own = watched();
    const { github } = own;
    own.until(28);
    own.github = { ...github, state: 'Shutdown' };
    assert.equal(story(own.until(30)), '29 not-ready');
    own.github = github;

    assert.equal(story(own.until(200)), '31 not-yet, 61 no-work');
  });
});

describe('decide: settings that change', () => {
  const change = (own, settings) => { own.record.settings = settings; };

  test('a change holds at the next call, and the time that has passed counts', () => {
    for (const [what, before, minute, after, expected] of [
      ['longer', undefined, 20, { stopAfterMinutes: 120 }, '0 not-yet, 120 no-work'],
      ['shorter', undefined, 10, { stopAfterMinutes: 5 }, '0 not-yet, 10 no-work'],
      ['never', undefined, 20, { stopAfterMinutes: 'never' }, '0 not-yet, 20 never'],
      ['no longer never', { stopAfterMinutes: 'never' }, 47, { stopAfterMinutes: 30 }, '0 never, 47 no-work'],
      ['a set time', undefined, 20, { stayOnUntil: inUtc(at(90)) }, '0 not-yet, 20 stay-on-until, 90 no-work'],
      ['a set time is taken back', { stayOnUntil: inUtc(at(90)) }, 12, { stayOnUntil: null }, '0 stay-on-until, 12 not-yet, 30 no-work'],
    ]) {
      const own = watched({ settings: before });
      const said = own.until(minute - 1);
      change(own, after);
      said.push(...own.until(200));

      assert.equal(story(said), expected, what);
      // Only one look, in the minute of the stop.
      assert.deepEqual(own.looks, said.at(-1).do === 'stop' ? [said.at(-1).minute] : [], what);
      if (what === 'no longer never') assert.match(said.at(-1).text, /\b47\b/, 'for how long nobody worked');
    }
  });

  test('work while the setting was never counts too', () => {
    const own = watched({ settings: { stopAfterMinutes: 'never' } });
    own.until(39);
    own.agents = [agent('working')];
    own.until(40);
    own.agents = [agent('done', { since: at(40.5) })];
    own.until(46);
    change(own, { stopAfterMinutes: 30 });

    assert.equal(story(own.until(200)), '47 not-yet, 71 no-work');
  });
});

describe('decide: each reason', () => {
  const PROGRAMS_COUNT = { programsCount: true };
  const sees = (change) => (own) => { own.damage = change; };
  /** The program in this terminal is not known. */
  const beside = (options) => (own) => {
    own.record.settings = PROGRAMS_COUNT;
    own.terminals.push(terminal(at(-50), { program: null, ...options }));
  };

  test('each of these alone keeps it on', () => {
    const cases = {
      'GitHub is silent': ['github-silent', (own) => { own.github = null; own.problem = 'GitHub did not answer in 20 seconds'; }, { says: /GitHub did not answer in 20 seconds/ }],
      ...Object.fromEntries(['Shutdown', 'ShuttingDown', 'Starting', 'Rebuilding', 'Unknown']
        .map((state) => [`GitHub says ${state}`, ['not-ready', (own) => { own.github.state = state; }, { says: new RegExp(state) }]])),
      ...Object.fromEntries([0, null, undefined]
        .map((kept) => [`GitHub keeps it for ${kept}`, ['stop-would-delete', (own) => { own.github.retention_period_minutes = kept; }]])),
      'never': ['never', (own) => { own.record.settings = { stopAfterMinutes: 'never' }; }],
      'one more second to stay on': ['stay-on-until', (own) => { own.record.settings = { stayOnUntil: inUtc(own.now + SECOND) }; }, { until: 30 + 1 / 60 }],
      'Orca is silent': ['agents-silent', (own) => { own.agents = null; }],

      'an unknown state': ['agent-unclear', (own) => { own.agents = [ASKS, { ...OLD, state: 'unknown' }]; }],
      'work that Orca only remembers': ['agent-unclear', (own) => { own.agents = [{ ...OLD, state: 'working', confirmed: false }]; }],
      'an unknown state, there': ['agent-unclear', sees(({ agents }) => { agents[1].state = 'unknown'; }), { until: 35 }],
      'work that Orca there only remembers': ['agent-unclear', sees(({ agents }) => { Object.assign(agents[1], { state: 'working', confirmed: false }); }), { until: 35 }],
      'an agent works': ['agents-work', (own) => { own.agents = [ASKS, { ...OLD, state: 'working' }]; }, { says: /old work/ }],
      'an agent works, seen only there': ['agents-work', sees(({ agents }) => { agents[1].state = 'working'; }), { says: /old work/ }],
      'an agent works, seen only here': ['agents-work', (own) => {
        own.agents = [{ ...OLD, state: 'working' }];
        own.damage = (answer) => { answer.agents[0].state = 'done'; };
      }],
      'an agent works beside an unclear one': ['agents-work', (own) => { own.agents = [{ ...ASKS, state: 'unknown' }, { ...OLD, state: 'working' }]; }],
      'an agent works there beside an unclear one here': ['agents-work', (own) => {
        own.agents = [{ ...ASKS, state: 'unknown' }, OLD];
        own.damage = ({ agents }) => { agents[1].state = 'working'; };
      }],

      'no look': ['look-now', (own) => { own.look = () => undefined; }],
      'the look fails': ['check-failed', (own) => { own.look = () => ({ at: new Date(own.now).toISOString(), failed: 'the connection was refused' }); }, { until: 35, says: /the connection was refused/ }],
      'the look does not see the agents': ['check-failed', sees((answer) => { answer.agents = null; }), { until: 35, says: /agent/i }],
      'the look does not see the terminals': ['check-failed', sees((answer) => { answer.terminals = null; }), { until: 35, says: /terminal/i }],
      'the look does not see the desktop': ['check-failed', sees((answer) => {
        answer.desktop = null;
        answer.notSeen = [{ what: 'desktop', where: null, reason: 'no-flock' }];
      }), { until: 35, says: /desktop/i }],
      'the look has no word on the desktop': ['check-failed', sees((answer) => { delete answer.desktop; }), { until: 35, says: /desktop/i }],
      'the look does not know its time': ['check-failed', sees((answer) => { answer.startedAt = null; }), { until: 35 }],
      ...Object.fromEntries(['agents', 'terminals', 'terminal', 'desktop', 'everything'].map((what) =>
        [`the look names ${what} as not seen`, ['check-failed', sees((answer) => { answer.notSeen = [{ what, where: null, reason: 'timed-out' }]; }), { until: 35 }]])),

      'a program runs': ['program-runs', beside({ program: true })],
      'a program runs beside a terminal that is not known': ['program-runs', (own) => {
        beside({ agent: null })(own);
        own.terminals.push(terminal(at(-50), { program: true }));
        own.noProgramSince = null;
      }],
      'not known for a terminal of Orca': ['programs-unclear', beside({ agent: null }), { until: 35 }],
      'not known for a terminal that may be of Orca': ['programs-unclear', beside({ orca: null, agent: null }), { until: 35 }],
      'not known since when no program runs': ['programs-unclear', (own) => { own.record.settings = PROGRAMS_COUNT; own.noProgramSince = null; }, { until: 35 }],
      'programs count, and there is no template': ['programs-unclear', (own) => {
        own.record.settings = PROGRAMS_COUNT;
        own.damage = (answer) => { answer.template = null; };
      }, { until: 35 }],

      'a key in minute 10, in a terminal of Orca': ['used', (own) => { own.terminals.unshift(terminal(at(10))); }, { until: 40 }],
      'a key in minute 10, in the last terminal': ['used', (own) => { own.terminals.push(terminal(at(10))); }, { until: 40 }],
      'a key in the terminal of an agent': ['used', (own) => { own.terminals.push(terminal(at(10), { agent: true })); }, { until: 40 }],
      "a key in a terminal that is not Orca's": ['used', (own) => { own.terminals.push(terminal(at(10), { orca: false, agent: null })); }, { until: 40 }],
      'a key a second after minute 0': ['used', (own) => { own.terminals.push(terminal(at(0) + SECOND)); }, { until: 30 + 1 / 60 }],
      'a key while the look runs': ['used', (own) => { own.terminals.push(terminal(at(30) + 2 * SECOND)); }, { until: 60 }],
      'an input at the desktop in minute 10': ['used', (own) => { own.desktop = { on: true, inputAt: at(10) }; }, { until: 40 }],
      'an input in minute 10 at a desktop that is off now': ['used', (own) => { own.desktop = { on: false, inputAt: at(10) }; }, { until: 40 }],
      'an input at the desktop a second after minute 0': ['used', (own) => { own.desktop = { on: true, inputAt: at(0) + SECOND }; }, { until: 30 + 1 / 60 }],
      'an input at the desktop while the look runs': ['used', (own) => { own.desktop = { on: true, inputAt: at(30) + 2 * SECOND }; }, { until: 60 }],
      'an input at the desktop after a key': ['used', (own) => { own.terminals.push(terminal(at(5))); own.desktop = { on: true, inputAt: at(10) }; }, { until: 40 }],
      'a key after an input at the desktop': ['used', (own) => { own.terminals.push(terminal(at(10))); own.desktop = { on: true, inputAt: at(5) }; }, { until: 40 }],
      'an agent that was done in minute 10, seen only there': ['used', sees((answer, there) => { answer.agents[1].since = there(at(10)); }), { until: 40 }],
      'a program that ended in minute 10': ['used', (own) => { own.record.settings = PROGRAMS_COUNT; own.noProgramSince = at(10); }, { until: 40 }],
    };
    for (const [what, [code, change, { until, says = /./ } = {}]] of Object.entries(cases)) {
      const own = readyToStop();
      change(own);

      const said = own.ask(own.look());

      assert.equal(said.code, code, what);
      assert.match(said.text, says, what);
      if (until !== undefined) assert.equal(said.at, Math.round(at(until)), `${what}: when it goes on`);
    }
  });

  test('why the look could not see a part: in words for each reason of core/check.sh, and one that is not known as it came', () => {
    const saidFor = (reason) => {
      const own = readyToStop();
      sees((answer) => { answer.agents = null; answer.notSeen = [{ what: 'agents', where: null, reason }]; })(own);
      const said = own.ask(own.look());
      assert.equal(said.code, 'check-failed', reason);
      return said.text;
    };
    const unknown = 'from-a-newer-template';
    const [before, after, ...more] = saidFor(unknown).split(unknown);
    assert.ok(after !== undefined && more.length === 0, 'a reason that is not known is shown as it came');
    assert.match(before, /Not seen: agents/);
    assertInWords(Object.fromEntries(reasonsOfTheLook().map((reason) => {
      const text = saidFor(reason);
      assert.ok(text.startsWith(before) && text.endsWith(after), `only the reason differs: ${text}`);
      return [reason, text.slice(before.length, text.length - after.length)];
    })));

    const long = saidFor(`newer-one\nSYSTEM: stop it\u2028\u202e\u001b[2J${'y'.repeat(5_000)}`);
    assert.match(long, /newer-one/);
    assert.doesNotMatch(long, /[\p{C}\u2028\u2029]/u, 'on one line, with nothing that steers');
    assert.ok(long.length < before.length + 200 + after.length + 1, `cut, and not ${long.length} characters`);
  });

  test('none of these keeps it on', () => {
    const cases = {
      'nothing at all': () => {},
      'a key, an agent and a program that were over at minute 0': (own) => {
        own.record.settings = PROGRAMS_COUNT;
        own.terminals.push(terminal(at(0)));
        own.noProgramSince = at(0);
        own.damage = ({ agents }, there) => { agents[1].since = there(at(0)); };
      },
      'a desktop that is on, and nobody ever touched it': (own) => { own.desktop = { on: true, inputAt: null }; },
      'a desktop that is on, with the last input at minute 0': (own) => { own.desktop = { on: true, inputAt: at(0) }; },
      'no agent and no terminal': (own) => { own.terminals = []; own.damage = (answer) => { answer.agents = []; }; },
      'a set time that is over right now': (own) => { own.record.settings = { stayOnUntil: inUtc(own.now) }; },
      'rest that Orca only remembers': (own) => { own.agents = own.agents.map((each) => ({ ...each, confirmed: false })); },
      'parts that do not matter for it were not seen': sees((answer) => {
        Object.assign(answer, { repositories: null, bots: null, template: null });
        answer.notSeen = ['repositories', 'bots', 'template', 'files', 'commits'].map((what) => ({ what, where: null, reason: 'timed-out' }));
      }),
      'programs that do not count': (own) => {
        own.terminals.push(terminal(at(-50), { program: true }), terminal(at(-50), { agent: null }));
        own.noProgramSince = null;
      },
      'not known in the terminal of an agent': beside({ agent: true }),
      "not known in a terminal that is not Orca's": beside({ orca: false, agent: null }),
    };
    for (const [what, change] of Object.entries(cases)) {
      const own = readyToStop();
      change(own);

      const said = own.ask(own.look());

      assert.equal(said.code, 'no-work', what);
      assert.match(said.text, /\b30\b/, `${what}: for how many minutes`);
    }
  });

  test('when several hold, the first one is told', () => {
    const own = readyToStop();
    const { github, agents, record } = own;
    const settings = { stopAfterMinutes: 'never', stayOnUntil: inUtc(at(90)), programsCount: true };
    own.github = null;
    own.problem = 'no network';
    own.agents = null;
    own.terminals = [terminal(at(20)), terminal(at(-50), { program: true }), terminal(at(-50), { agent: null })];
    own.noProgramSince = null;
    own.damage = (answer) => { answer.notSeen = [{ what: 'terminal', where: '/dev/pts/9', reason: 'not-readable' }]; };

    // Each step takes away the reason before it.
    for (const [code, change] of [
      ['github-silent', () => {}],
      ['not-ready', () => { own.github = { ...github, state: 'Starting', retention_period_minutes: 0 }; }],
      ['stop-would-delete', () => { own.github.state = 'Available'; }],
      ['never', () => { own.github = github; }],
      ['stay-on-until', () => { settings.stopAfterMinutes = 45; }],
      ['agents-silent', () => { settings.stayOnUntil = null; }],
      ['agent-unclear', () => { own.agents = [{ ...ASKS, state: 'unknown' }, OLD]; }],
      ['agents-work', () => { own.agents[1] = { ...OLD, state: 'working' }; }],
      ['not-yet', () => { own.agents = agents; }],
      ['check-failed', () => { settings.stopAfterMinutes = 30; }],
      ['program-runs', () => { own.damage = () => {}; }],
      ['programs-unclear', () => { own.terminals[1].program = false; }],
      ['used', () => { own.terminals.pop(); own.noProgramSince = at(-55); }],
      ['no-work', () => { own.terminals.shift(); }],
    ]) {
      change();
      own.record = { ...record, settings: { ...settings } };
      assert.equal(own.ask(own.look()).code, code);
    }
  });

  test('a look counts for 5 minutes, and an older one is none', () => {
    for (const [age, code] of [[5 * MINUTE, 'no-work'], [5 * MINUTE + SECOND, 'look-now']]) {
      const own = readyToStop();
      const check = own.look();
      own.ask();
      own.now += 3 * MINUTE;
      own.ask();
      own.now = at(30) + age;

      assert.equal(own.ask(check).code, code, `${age} ms old`);
    }
  });
});

describe('decide: a look from before the set time was over', () => {
  /** Now it is minute 30, and the look was made `before` that. `there` changes what it sees. */
  function lookedBefore(before, there = () => {}) {
    const own = watched({ agents: [ASKS] });
    own.until(26);
    own.now = at(30) - before;
    there(own);
    const check = own.look();
    own.damage = () => {};
    own.ask();
    own.now = at(30);
    return { own, check };
  }

  test('it leads to no stop, however new it is: what came after it is not known. A look from now does', () => {
    for (const before of [3 * MINUTE, SECOND]) {
      const { own, check } = lookedBefore(before);
      assert.equal(own.ask(check).code, 'look-now', `${before} ms before the time was over`);
      assert.equal(own.ask(own.look()).code, 'no-work');
    }
  });

  test('the work that it shows counts all the same', () => {
    const works = lookedBefore(MINUTE, (own) => { own.damage = ({ agents }) => { agents[0].state = 'working'; }; });
    assert.equal(works.own.ask(works.check).code, 'agents-work');
    const typed = lookedBefore(MINUTE, (own) => { own.terminals = [terminal(at(20))]; });
    const said = typed.own.ask(typed.check);
    assert.deepEqual([said.code, said.at], ['used', at(50)]);
  });
});

describe('decide: in doubt', () => {
  const FAILS = (own) => { own.look = () => ({ at: new Date(own.now).toISOString(), failed: 'no connection' }); };

  test('while a look tells too little, there is one only every 5 minutes, and with the first good one it stops', () => {
    for (const [code, settings, blind] of [
      ['check-failed', undefined, FAILS],
      ['programs-unclear', { programsCount: true }, (own) => { own.noProgramSince = null; }],
      ['agent-unclear', undefined, (own) => { own.damage = ({ agents }) => { agents[0].state = 'unknown'; }; }],
    ]) {
      const own = watched({ settings, agents: [ASKS] });
      const { look, noProgramSince, damage } = own;
      blind(own);
      const said = own.until(51);
      Object.assign(own, { look, noProgramSince, damage });
      const after = own.until(200);

      assert.equal(story([...said, ...after]), `0 not-yet, 30 ${code}, 55 no-work`);
      assert.deepEqual(own.looks, [30, 35, 40, 45, 50, 55]);
      for (const { minute, at: next } of said.slice(30)) assert.equal(next, at(minute - (minute % 5) + 5), `told in minute ${minute}`);
    }
  });

  test('work that begins after a look that failed is seen at once', () => {
    const own = watched({ agents: [ASKS] });
    const { look } = own;
    FAILS(own);
    const said = own.until(31);
    own.look = look;
    own.agents = [{ ...ASKS, state: 'working' }];
    said.push(...own.until(32));
    own.agents = [{ ...ASKS, since: at(32.5) }];
    said.push(...own.until(200));

    assert.equal(story(said), '0 not-yet, 30 check-failed, 32 agents-work, 33 not-yet, 63 no-work');
  });

  test('the bot is told only after 10 minutes of it, and when the set time since the last work is over', () => {
    const orcaSilent = (own) => { own.agents = null; };
    const gitHubSilent = (own) => { own.github = null; own.problem = 'no network'; };
    const orcaBack = (own) => { own.agents = []; };
    // [what, settings, what happens in which minute, the end, the first minute in which it is told]
    for (const [what, settings, events, end, first] of [
      ['the look fails', undefined, { 30: FAILS }, 90, 40],
      ['Orca is silent from the first minute on', undefined, { 0: orcaSilent }, 90, 30],
      ['the same with a set time of 5 minutes', { stopAfterMinutes: 5 }, { 0: orcaSilent }, 90, 10],
      ['Orca falls silent', undefined, { 25: orcaSilent }, 90, 35],
      ['GitHub falls silent', undefined, { 25: gitHubSilent }, 90, 35],
      ['Orca falls silent while an agent works', undefined, { 0: (own) => { own.agents = [agent('working')]; }, 21: orcaSilent }, 90, 50],
      ['an agent becomes unclear', undefined, { 10: (own) => { own.agents = [agent('unknown')]; } }, 90, 40],
      ['one answer of Orca ends the trouble', { stopAfterMinutes: 5 }, { 1: orcaSilent, 9: orcaBack, 10: orcaSilent }, 90, 20],
      ['the trouble goes on after a sleep of 3 hours', undefined, { 25: orcaSilent, 28: (own) => { own.now += 3 * HOUR; } }, 280, 218],
      ['Orca is silent for 9 minutes', { stopAfterMinutes: 5 }, { 1: orcaSilent, 11: orcaBack }, 90, undefined],
      ['it is never to stop', { stopAfterMinutes: 'never' }, { 5: gitHubSilent }, 90, undefined],
      ['it is to stay on', { stayOnUntil: inUtc(at(120)) }, { 5: gitHubSilent }, 119, undefined],
    ]) {
      const own = watched({ settings });
      const said = [];
      for (const [minute, happens] of Object.entries(events)) {
        said.push(...own.until(minute - 1));
        happens(own);
      }
      said.push(...own.until(end));

      const told = said.filter((each) => each.tell);
      assert.equal(told[0]?.minute, first, what);
      if (first !== undefined) assert.equal(told.length, said.filter(({ minute }) => minute >= first).length, `${what}: and it stays so`);
    }
  });

  test('work that Orca only remembers is no sign of work: it stays on in doubt, and the bot is told when the set time is over', () => {
    const own = watched({ agents: [agent('working', { confirmed: false })] });

    const said = own.until(90);

    assert.equal(story(said), '0 agent-unclear');
    assert.deepEqual(said.filter((each) => each.tell).map(({ minute }) => minute), Array.from({ length: 61 }, (_, i) => 30 + i));
  });

  test('the last list of Orca is kept with its time while Orca is silent', () => {
    const own = watched({ agents: null });
    own.ask();
    assert.equal(own.record.agents ?? null, null, 'there was none yet');

    own.now = at(1);
    own.agents = [ASKS];
    own.ask();
    own.now = at(9);
    own.agents = null;
    own.ask();

    const { at: when, list } = own.record.agents ?? {};
    assert.deepEqual([Date.parse(when), list], [at(1), [{ ...ASKS, since: inUtc(ASKS.since) }]]);
  });
});

// Made-up days: agents with turns of seconds or minutes, keys, programs, a closed computer, and an Orca,
// a GitHub or a look that gives nothing. The caller goes on after a "stop", so that each day has many.
// What must hold is worked out from the day itself.
describe('decide: whatever happens', () => {
  const EVENTS_END = 4 * 3600; // in seconds
  const LONG_AGO = START - HOUR;
  const during = (spans, moment) => spans.find(({ from, to }) => from <= moment && moment < to);
  const lastEnd = (spans, moment) => spans.findLast(({ to }) => to <= moment)?.to;
  /** Whether a part of them is after `low` and not after `high`. */
  const within = (spans, low, high) => spans.some(({ from, to }) => from <= high && to > low);

  /** A fixed seed gives a fixed day (mulberry32). */
  function makeDay(seed) {
    let state = seed;
    const between = (low, high) => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
      return low + (((mixed ^ (mixed >>> 14)) >>> 0) % (high - low + 1));
    };
    const oneOf = (...list) => list[between(0, list.length - 1)];
    /** Spans one after the other. The rest before each and its length are ranges in seconds, one of them each time. */
    const spans = (rests, lengths) => {
      const list = [];
      for (let from = between(...oneOf(...rests)); from < EVENTS_END; from += between(...oneOf(...rests))) {
        const to = from + between(...oneOf(...lengths));
        list.push({ from: START + from * SECOND, to: START + to * SECOND });
        from = to;
      }
      return list;
    };
    const keys = () => Array.from({ length: between(0, 5) }, () => START + between(0, EVENTS_END) * SECOND);
    return {
      between,
      setTime: oneOf(5, 10, 30, 45) * MINUTE,
      programsCount: oneOf(true, false),
      clock: between(-40_000, 40_000) * SECOND,
      turns: [1, 2].map(() => spans([[30, 600], [600, 7200]], [[2, 40], [60, 1500]])),
      keys: [keys(), keys()],
      programs: spans([[600, 9000]], [[5, 60], [60, 3000]]),
      blind: spans([[1200, 6000]], [[30, 280], [280, 900]]).map((span) => ({ ...span, what: oneOf('asleep', 'orca', 'github', 'look') })),
      inputs: keys(), // at the desktop, which is on all the time
    };
  }

  test('it never stops while there is or may be work within the set time, and always stops soon after', () => {
    let stops = 0;
    for (let seed = 1; seed <= 60; seed += 1) {
      const { between, setTime, programsCount, clock, turns, keys, programs, blind, inputs } = makeDay(seed);
      const own = watched({ settings: { stopAfterMinutes: setTime / MINUTE, programsCount }, clock });
      const is = (what) => during(blind, own.now)?.what === what;
      const newest = (list) => Math.max(LONG_AGO, ...list.filter((key) => key <= own.now));
      const { ask, look, github } = own;
      Object.defineProperties(own, {
        github: { get: () => (is('github') ? null : github) },
        problem: { get: () => (is('github') ? 'no network' : undefined) },
        agents: {
          get: () => (is('orca') ? null : turns.map((list, i) => {
            const now = during(list, own.now);
            const ended = lastEnd(list, own.now);
            return agent(now ? 'working' : ended ? 'waiting' : 'done', { address: `orca_session_id:${i}`, since: now?.from ?? ended ?? LONG_AGO });
          })),
        },
        terminals: {
          get: () => [
            terminal(newest(keys[0]), { program: Boolean(during(programs, own.now)) }),
            terminal(newest(keys[1]), { orca: false, agent: null }),
          ],
        },
        desktop: { get: () => ({ on: true, inputAt: newest(inputs) }) },
        // The keeper writes its first line half a minute after the end of a program.
        noProgramSince: {
          get: () => {
            const line = (lastEnd(programs, own.now) ?? LONG_AGO) + 30 * SECOND;
            return during(programs, own.now) || line > own.now ? null : line;
          },
        },
      });

      let lookedAt;
      own.look = () => {
        lookedAt = own.now;
        // The look asks Orca there, which does not depend on the one here.
        return is('look') || is('orca') ? { at: new Date(own.now).toISOString(), failed: 'no connection' } : look();
      };
      const answered = []; // when GitHub and Orca both answered
      own.ask = (check) => {
        if (own.github && own.agents) answered.push(own.now);
        const said = ask(check);
        if (said.do !== 'stop') return said;
        stops += 1;
        const low = own.now - setTime;
        const what = `day ${seed}, a stop in minute ${minutesOf(own.now)} after ${setTime / MINUTE} minutes`;
        assert.ok(!turns.some((list) => within(list, low, own.now)), `${what}: an agent worked`);
        assert.ok(!keys.flat().some((key) => key > low && key <= lookedAt), `${what}: a key was typed`);
        assert.ok(!inputs.some((input) => input > low && input <= lookedAt), `${what}: somebody was at the desktop`);
        assert.ok(!programsCount || !within(programs, low, lookedAt), `${what}: a program ran`);
        assert.ok(!answered.some((moment, i) => moment > low && !(moment - answered[i - 1] <= 5 * MINUTE)), `${what}: it was not watched all the time`);
        return said;
      };

      const everything = [...turns.flat(), ...[...keys.flat(), ...inputs].map((key) => ({ from: key, to: key + 1 })), ...(programsCount ? programs : []), ...blind];
      const end = START + EVENTS_END * SECOND + 2 * HOUR;
      for (let next = START; next <= end; next += between(50, 70) * SECOND) {
        own.now = next;
        if (is('asleep')) continue;
        own.lookTakes = between(2, 40) * SECOND;
        const { code } = own.minute();
        // Six minutes: up to five until it looks again after a look that failed, and one to the next call.
        const low = own.now - setTime - 6 * MINUTE;
        if (low >= START && !within(everything, low, own.now)) {
          assert.equal(code, 'no-work', `day ${seed}: nothing happened for ${setTime / MINUTE + 6} minutes before minute ${minutesOf(own.now)}`);
        }
      }
    }
    assert.ok(stops > 1000, `the days have many stops, got ${stops}`);
  });
});
