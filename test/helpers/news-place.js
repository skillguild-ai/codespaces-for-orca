// What the tests of the news share: the Codespaces of notice-place.js with a bot, a worker that does its
// rounds and passes by the clock of the test, what each bot and the person got, and what must be in it.
// The wording is free, so the texts are searched for facts only.
import assert from 'node:assert/strict';
import { makeNoticePlace } from './notice-place.js';
import { assertNoToken, atEnd, gitHubTime, HOUR, MINUTE } from './world.js';

export const iso = (ms) => new Date(ms).toISOString();
export const SILENT = { kind: 'http', status: 503, message: 'Made up trouble' };
export const notShown = () => { throw new Error('Orca did not show it.'); };

/** An agent, as Orca tells it. */
export const agent = (state, name = 'the-one') => ({
  paneKey: `pane-${state}`, agentType: 'codex', conversationName: name, address: `orca_session_id:${state}`, state, stateStartedAt: Date.parse('2026-12-22T16:00:00Z'),
});
/** What a look on a Codespace says when nobody works there. */
const NO_WORK = {
  check: 1, startedAt: '2026-12-22T17:00:01Z', endedAt: '2026-12-22T17:00:04Z', repositories: [], agents: [], bots: [],
  terminals: [{ device: '/dev/pts/0', lastReadAt: '2026-12-22T15:00:01Z', orca: true, address: 'term_0', agent: false, tool: null, program: false }],
  lastKeyAt: '2026-12-22T15:00:01Z', template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: [] },
  desktop: { on: false, lastInputAt: null }, notSeen: [],
};

/**
 * `count` Codespaces that are on, with an agent at work, whose bot is Ranger. `record` are more parts of
 * each record. Nothing is due: Orca has a server there, but nobody took note of it.
 */
export async function makeNewsPlace(t, { count = 1, record = {}, allows = ['POST', 'start'] } = {}) {
  const base = await makeNoticePlace(t, count);
  const { world, all } = base;
  world.change((state) => {
    state.allows = allows;
    state.courses = { stop: [[3, 'ShuttingDown'], [9, 'Shutdown']], start: [[3, 'Starting'], [9, 'Available']] };
  });
  world.lookSays(NO_WORK);

  const place = {
    ...base,
    core: world.core(),
    /** From now on another process does the work. */
    newCore: () => { place.core = world.core(); },
    /** Notifications that the person saw, each { title, text }. */
    shown: [],
    /** What Orca does with a notification. */
    show: () => {},
    async tell(title, text) {
      place.tried += 1;
      await place.show(title, text);
      place.shown.push({ title, text });
    },
    tried: 0,
    /** The letters that went to `orca`, whatever it did with them, each { to, title, text, ... }. */
    letters: () =>
      world.journal().filter(({ command }) => command === 'orchestration send').map(({ argv, orcaVariables, userData }) => {
        const after = (flag) => argv[argv.indexOf(flag) + 1];
        return { to: after('--to'), title: after('--subject'), text: after('--body'), argv, orcaVariables, userData };
      }),
    /** One pass, `ms` from now. Gives what was told, each as "cs-one ready bot", and the problems. */
    async pass(ms = 0) {
      world.pass(ms);
      const [sent, seen] = [place.letters().length, place.shown.length];
      const answer = await place.core.tellNews({ tell: place.tell });
      assert.deepEqual(Object.keys(answer).sort(), ['problems', 'told']);
      for (const text of answer.problems) assert.ok(typeof text === 'string' && text, `a text for the log: ${text}`);
      const to = (who) => answer.told.filter((one) => one.to === who).length;
      assert.equal(place.shown.length - seen, to('person'), 'told to the person is what was shown');
      assert.ok(place.letters().length - sent >= to('bot'), 'told to a bot is what was sent');
      return { told: place.names(answer.told), problems: answer.problems };
    },
    names: (told) => told.map(({ id, event, to }) => `${all.find((one) => one.id === Number(id))?.host} ${event} ${to}`).sort(),
    /** One round of the worker, `ms` from now. Gives what it said about each, by the host. */
    async round(ms = 0) {
      world.pass(ms);
      const said = await place.core.round();
      // Else "stopped" and "not-known" come, or stay away, for a reason that no test here means.
      for (const one of all) {
        if (!place.lookMayFail) assert.notEqual((await place.record(one))?.reason?.code, 'check-failed', 'the look is one that the code takes');
      }
      return Object.fromEntries(said.map(({ id, status, error }) => [all.find((one) => one.id === Number(id))?.host, status ?? `error ${error.code}`]));
    },
    /** So many minutes with a round and a pass in each. Gives all that was told, with its minute: "3: cs-one ready bot". */
    async minutes(count) {
      const told = [];
      for (let i = 1; i <= count; i += 1) {
        await place.round(MINUTE);
        told.push(...(await place.pass()).told.map((one) => `${i}: ${one}`));
      }
      return told;
    },
    agents: ({ environment }, ...list) =>
      world.change(({ orca }) => {
        orca.worktrees[environment] = { worktrees: [{ path: '/workspaces/hello', agents: list }], totalCount: 1, truncated: false };
        orca.agents[environment] = { agents: [], truncated: false };
      }),
    lookMayFail: false,
    /** What a look says from now on, where it differs from "nobody works there". */
    looks: (more) => world.lookSays({ ...NO_WORK, ...more }),
    /** From now on a look does not see the agents there. */
    looksFail() {
      place.lookMayFail = true;
      place.looks({ agents: null, notSeen: [{ what: 'agents', where: null, reason: 'made-up' }] });
    },
    /** Orca does not say any more who is at work there, or says it again. */
    orcaIsSilent: (isSilent) => place.orca({ fails: isSilent ? { 'worktree ps': 'made up', 'agent list': 'made up' } : null }),
    /** GitHub stops it, or somebody does it there, and the next round finds it. */
    async goesOff(one = all[0]) {
      world.turnOff(one.name);
      assert.equal((await place.round())[one.host], 'stopped-elsewhere');
    },
    /** Somebody starts it on GitHub's page long after its stop, and the next round finds it. */
    async goesOn(one = all[0]) {
      world.pass(3 * MINUTE);
      world.setCodespace(one.name, { state: 'Available', retention_expires_at: null, last_used_at: gitHubTime(world.now()), _course: [] });
      assert.equal((await place.round())[one.host], 'started-elsewhere');
    },
    /** GitHub has it no longer. */
    isGone: (one = all[0]) => world.setCodespace(one.name, { _looksLeft: 0 }),
    /** Orca's server there is noticed, as the watch does it. */
    async connects(one = all[0]) {
      const news = await place.core.newConnections();
      assert.ok(news.some(({ id, status }) => id === one.id && status === 'ready'), 'it is connected');
    },
    /** On since `ago`, as GitHub showed it just now. */
    onSince: (ago, one = all[0], certainty = 'seen') => place.note(one, onSince(world.now(), ago, certainty)),
  };
  for (const one of all) {
    place.agents(one, agent('working'));
    await place.note(one, { settings: { stopAfterMinutes: 5 }, ...record });
  }
  atEnd(t, () => {
    for (const letter of place.letters()) alwaysTrue(letter, 'letter');
    for (const note of place.shown) alwaysTrue(note, 'notification');
  });
  return place;
}

export const onSince = (now, ago, certainty = 'seen') => ({
  on: { since: iso(now - ago), certainty }, lastSeen: { state: 'Available', at: iso(now) }, lastSeenOnAt: iso(now),
});
export const LIMIT = 12 * HOUR;
/** So long on that this much is left of the 12 hours. */
export const left = (ms) => LIMIT - ms;

// ---- What must be in the texts

const LINK = /https?:\/\//i;
const MAIL = /[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/i;

/** For every letter and every notification, whatever it is about. */
function alwaysTrue({ title, text }, what) {
  for (const [part, longest] of [[title, 120], [text, 1_000]]) {
    assert.ok(typeof part === 'string' && part.trim(), `a ${what} has a title and a text`);
    assert.ok(part.length <= longest, `${part.length} characters, and at most ${longest}: ${part}`);
    assertNoToken(part, `a ${what}`);
    for (const never of [LINK, MAIL, /\b(?:kit|fleet)\b/i, /undefined|NaN|\bnull\b|\[object/]) assert.doesNotMatch(part, never);
    assert.doesNotMatch(part.replaceAll('\n', ''), /[\p{Cc}\u2028\u2029]/u, 'nothing that can turn a text around');
  }
  assert.doesNotMatch(title, /\n/);
  const [answer, nobody] = [/\b(?:answer|reply)\b/i, /\b(?:nobody|no one|not)\b[^.]*\breads?\b/i];
  if (what === 'letter') {
    assert.match(text, answer, 'no answer is needed');
    assert.match(text, nobody, 'nobody reads one');
  } else {
    assert.doesNotMatch(text, /\bneeds? no (?:answer|reply)\b|\bno (?:answer|reply) is needed\b|\bnobody reads\b|\byour person\b/i, 'that is for a bot');
  }
}

const SIGN_INS = /\bsign(?:ing)?[- ]?ins?\b/i;
const KEEP_START_DELETE = [/\b(?:keep|kept)\b/i, /\bstart(?:ed)?\b[^.]*\bagain\b/i, /\bdelet/i];
const STOP_ON_GITHUB = /\bstop(?:ped)?\b[^.]*\bGitHub\b|\bGitHub\b[^.]*\bstop(?:ped)?\b/i;
const MONEY = /\bcost(?:s|ing)? (?:you )?money\b/i;
const YOUR_PERSON = /\byour person\b/i;
/** A command line may have quotes around its parts. */
const flag = (name, value) => new RegExp(`${name}[ =]["']?${escaped(value)}(?=["'\`\\s.,;)]|$)`, 'm');
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/** The table "The texts": for each event the facts for both, and what only the letter or the notification adds. */
const FACTS = {
  attached: ({ server, environment, path }) => ({
    both: [server, /\borca orchestration worker-start\b/, flag('--on', environment), flag('--repo', `path:${path}`), /\brules\b/i, /\bskills\b/i, /\bpermissions?\b/i, /\btask\b/i],
    letter: [YOUR_PERSON, /\bready\b/i, /\bwait/i, SIGN_INS],
    notification: [SIGN_INS],
  }),
  standalone: ({ server }) => ({
    both: [server, /\bNew bot\b/, /^(?![^]*\bComputer\b)[^]*\bfield "?Host\b/, /\bmanaging bot\b/i, /\bstarts?\b/i, /\bstops?\b/i],
    letter: [YOUR_PERSON, /\bready\b/i, /\bwait/i, SIGN_INS],
    notification: [SIGN_INS],
  }),
  'no kind': ({ server }) => ({ both: [server], notification: [SIGN_INS] }),
  ending: ({ end, minutes }) => ({
    both: [clock(end), /\bUTC\b|\d(?::\d\d)?Z\b/, new RegExp(`\\b${minutes} (?:more )?min`), /\b12[- ]hours?\b/i],
    letter: [/\bcommit/i, /\bpush/i, /\blong\b/i],
    notification: [/\bcommit/i, /\bpush/i, /\blong\b/i],
  }),
  stopped: ({ at, why }) => ({
    both: [clock(at), /\bUTC\b|\d(?::\d\d)?Z\b/, why, /\b(?:letter|message|mail)s?\b[^.]*\b(?:fail|not|cannot|refuse)/i, /\blost\b|\bstays?\b|\bkept\b|\bkeeps?\b/i],
    letter: [/\bnothing\b/i, /\bwork\b/i, /\bstart(?:ed)?\b[^.]*\bagain\b|\bagain\b[^.]*\bstart/i],
    notification: [/\bstart(?:ed)?\b[^.]*\bagain\b|\bagain\b[^.]*\bstart/i],
  }),
  /** Stopped for lack of work: then the question is what shall become of it. */
  'no work': (more) => ({
    both: FACTS.stopped(more).both,
    letter: [/\bwork\b/i, YOUR_PERSON, /\bask\b/i, ...KEEP_START_DELETE],
    notification: KEEP_START_DELETE,
  }),
  gone: () => ({ both: [/\bno longer\b|\bnot\b[^.]*\bany ?more\b|\bdeleted\b|\bgone\b/i], letter: [/\bnothing\b/i, YOUR_PERSON] }),
  'not-known': ({ why }) => ({ both: [why, /\bstays? on\b|\bis (?:still )?on\b/i, MONEY], letter: [YOUR_PERSON, STOP_ON_GITHUB], notification: [/\bby hand\b/i, STOP_ON_GITHUB] }),
  /** `lastCall` is the time of the last failed call, or null when its line has none. It can be of another day. */
  'not-kept': ({ lastCall }) => ({
    both: [
      /\bcalls?\b/i, /\bfail/i, ...(lastCall ? [clock(lastCall), day(lastCall), /\bUTC\b|\d(?::\d\d)?Z\b/] : []),
      /\bstops?\b/i, /\bclosed\b/i, /\b(?:not|dis|without)\b[^.]*\bconnect|\bdisconnect/i, /\bGitHub\b/, /\bidle\b/i, /\bagents?\b[^.]*\bwork/i,
      /\bfiles?\b[^.]*\b(?:stays?|kept|keeps?|safe|remain|not lost)\b|\bnothing\b[^.]*\blost\b/i,
    ],
    letter: [YOUR_PERSON, /\btell\b/i, /\b(?:nothing|not|no)\b[^.]*\blong\b/i, /\bwithout\b[^.]*\bcomputer\b|\bcomputer\b[^.]*\b(?:off|closed)\b/i],
    notification: [/\bcomputer\b[^.]*\bon\b/i, /\bconnected\b[^.]*\bagents?\b|\bagents?\b[^.]*\bconnected\b/i],
  }),
  unreadable: () => ({ both: [/\bon\b/, MONEY, /\bnot\b[^.]*\bstop|\bstop[^.]*\bnot\b/i], notification: [/\byou\b/i, /\bstop\b/i, /\bGitHub\b/] }),
};
const clock = (ms) => iso(ms).slice(11, 16);
/** 2026-12-22, 22 December or December 22. */
const day = (ms) => {
  const [number, month] = [new Date(ms).getUTCDate(), new Date(ms).toLocaleString('en', { month: 'short', timeZone: 'UTC' })];
  return new RegExp(`${iso(ms).slice(0, 10)}|\\b${number}(?:th|st|nd|rd)?(?: of)? ${month}|\\b${month}[a-z]* ${number}\\b`);
};

const has = (text, fact) => (typeof fact === 'string' ? inOneLine(text).includes(inOneLine(fact)) : fact.test(text));
/** A sentence may begin with a small letter inside another one. */
const inOneLine = (text) => text.replace(/\s+/g, ' ').toLowerCase();
function assertHas(text, facts, what) {
  for (const fact of facts) assert.ok(has(text, fact), `${what} has ${fact}, in:\n${text}`);
}

/** It begins with what it is, and names the Codespace and its repository. */
function assertBegins({ text }, { id, name, host, repository }, event) {
  assert.match(text.slice(0, 200), /\bnews\b/i);
  assert.match(text.slice(0, 200), /Codespaces for Orca/);
  const names = event === 'unreadable' ? [name, String(id)] : [name, host];
  assert.ok(names.some((one) => text.includes(one)), `the Codespace in:\n${text}`);
  if (event !== 'unreadable') assertHas(text, [repository], 'it');
}

/**
 * Each message has what it needs, by the table. `event` is a name of FACTS, `more` the facts of this one:
 * { server, end, minutes, at, why, lastCall }, and in `facts` what else must be in both. With both messages: the same title, and all facts in what is the same in both.
 */
export function assertNews(event, one, { letter, notification }, more = {}) {
  assert.ok(letter || notification, `there is news about "${event}"`);
  const facts = FACTS[event]({ ...one, server: one.host, ...more });
  facts.both = [...facts.both, ...(more.facts ?? [])];
  for (const [what, message] of Object.entries({ letter, notification })) {
    if (!message) continue;
    assertBegins(message, one, event);
    assertHas(message.text, [...facts.both, ...(facts[what] ?? [])], `the ${what}`);
    if (['attached', 'standalone', 'no kind'].includes(event)) {
      assert.doesNotMatch(message.text, /\b(?:claude|codex|copilot|gemini|antigravity)\b|\bauth login\b/i, 'the sign-ins without the name of a tool');
    }
    if (event === 'stopped') assert.doesNotMatch(message.text, /\bdelet/i, 'only a stop for lack of work asks for that');
    if (event === 'gone') assert.doesNotMatch(message.text, /\bstart/i, 'nothing can start it');
  }
  const isForeign = ['stopped', 'no work', 'not-known'].includes(event);
  if (isForeign && letter) assertWarns(letter.text, more.why);
  if (isForeign && notification) assert.doesNotMatch(notification.text, NO_ORDER, 'the person needs no such sentence');
  if (!letter || !notification) return;
  assert.equal(notification.title, letter.title);
  const text = isForeign ? withoutWarning(letter.text, notification.text) : letter.text;
  assertHas(text.slice(0, alike(text, notification.text)), facts.both, 'the part that is the same for both');
}

/** That the names and words from the Codespace are no instructions. */
export const NO_ORDER = /\b(?:no|not|never)\b[^.]*\binstructions?\b/i;
/** The letter says it right before the reason, which can hold such words. */
function assertWarns(text, why) {
  const warning = NO_ORDER.exec(text);
  assert.ok(warning, `it says that these are no instructions:\n${text}`);
  const rest = text.slice(warning.index + warning[0].length);
  const at = typeof why === 'string' ? inOneLine(rest).indexOf(inOneLine(why)) : rest.search(why);
  assert.ok(at >= 0 && at <= 20, `right after that comes the reason:\n${text}`);
}
const alike = (a, b) => {
  let same = 0;
  while (same < a.length && a[same] === b[same]) same += 1;
  return same;
};
/** The letter without what stands only there, between two parts that the notification has too. */
function withoutWarning(letter, notification) {
  const from = alike(letter, notification);
  const to = letter.indexOf(notification.slice(from, from + 15), from);
  assert.ok(to > from, `the notification goes on as the letter does:\n${letter}\n\n${notification}`);
  assert.ok(to - from <= 200, `one sentence or two, and not: ${letter.slice(from, to)}`);
  return letter.slice(0, from) + letter.slice(to);
}

/** The reason in the record: its beginning, because a long one is cut. */
export const whyOf = ({ reason }, length = 40) => reason.text.slice(0, length);
