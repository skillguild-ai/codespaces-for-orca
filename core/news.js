// The news about the Codespaces. Each goes to one place, once: as a letter to the paired or managing bot,
// or, when there is none or the letter did not go, as a notification to the person.
//
// `record.news` holds the last of each kind, by the name of the event:
//   key    what makes it a new one, such as the time of the stop
//   state  sending  a letter is about to go. Written before it goes, so it never goes twice
//          sent     Orca took the letter
//          due      it is for the person, who has not seen it so far
//          told     the person saw the notification
//   at     since when it is in this state
//   title, text  the notification, as long as it may be needed
import { join } from 'node:path';
import { openBotWatch } from './bots.js';
import { newsText } from './news-texts.js';
import { isGone, onTime } from './on-time.js';
import { redact } from './secrets.js';
import { settingsOf } from './settings.js';
import { openStore } from './store.js';
import { openTell } from './tell.js';

const EVERY_MS = 15_000;
const FRESH_MS = 5 * 60_000; // the round notes GitHub's word at least this often
// A letter takes 60 seconds at most. Whoever began one longer ago has died since.
const SENDING_MS = 2 * 60_000;
// What the bot asked for itself, what failed for somebody who has the answer, and what repeats a stop is not told.
const TOLD_STOPS = ['no-work', 'asked', 'stopped-elsewhere', 'gone'];

// By its name, what the record says has happened: the key, or nothing.
const EVENTS = {
  // Not for one that GitHub may have no longer.
  'no-bot': (record, now) => record.noBot && record.reason?.code !== 'gone' && isSeen(record, now) && !isGone(record.lastSeen.state) && record.noBot.at,
  ready: (record) => isOn(record) && record.connected?.at,
  ending(record, now) {
    const { tellBeforeEndMinutes } = settingsOf(record, now);
    if (!isOn(record) || !isSeen(record, now) || tellBeforeEndMinutes === 0) return null;
    const { since, endsAt } = onTime(record.on, record.lastSeen.state) ?? {};
    const left = Date.parse(endsAt) - now;
    return left > 0 && left <= tellBeforeEndMinutes * 60_000 && since;
  },
  stopped: ({ power, order, reason, stoppedAt }) => power === 'off' && !order && TOLD_STOPS.includes(reason?.code) && stoppedAt,
  'not-known': (record) => isOn(record) && record.reason?.tell && record.watch?.trouble?.began,
  'not-kept': (record) => isOn(record) && record.notKept?.at,
  'way-changed': (record) => isOn(record) && record.wayChanged?.at,
};
const isOn = ({ power, order }) => power === 'on' && !order;
const isSeen = ({ lastSeen }, now) => Boolean(lastSeen) && Math.abs(now - Date.parse(lastSeen.at)) <= FRESH_MS;

// ---- A record that cannot be read has no place for a note, so there is one beside it

export const openUnreadable = (recordsDir) =>
  openStore(join(recordsDir, 'news'), (note, id) => String(note?.id) === id && typeof note.at === 'string');

export const noteUnreadable = ({ unreadable, now }, id, name) =>
  unreadable.hold(String(id), 10_000, async (file) => {
    const { status } = await file.read();
    if (status !== 'ok') await file.write({ id, name, at: now().toISOString() });
  });

export async function forgetUnreadable({ unreadable }, id) {
  if ((await unreadable.read(id)).status !== 'missing') await unreadable.hold(String(id), 10_000, (file) => file.remove());
}

// ---- One pass

// Gives the function for one pass over all records. `tell` shows a notification, and fails when it was not
// shown.
export function openNews({ orca, records, unreadable, now }) {
  const lookAtBots = openBotWatch({ orca, records, now });
  // What became of an event, until it is written down: the record can be busy just then.
  const outcomes = new Map();

  return async function tellNews({ tell }) {
    const told = [];
    const problems = await lookAtBots();
    const guarded = (name, work) =>
      work().catch((error) => {
        // It was deleted meanwhile.
        if (error.code !== 'not-made-here') problems.push(`${name}: its news could not be told: ${error.what ?? error.message}`);
      });

    async function tellAll(place, facts, due) {
      for (const [event, key] of due(facts)) if (facts.news?.[event]?.key !== key) await guarded(place.name, () => begin(place, event, key, due));
      const present = (await place.read()) ?? {};
      for (const [event, note] of Object.entries(present.news ?? {})) {
        // What is over is not shown any more, such as a stop after which it is on again.
        const isDue = due(present).some((one) => one[0] === event && one[1] === note.key);
        await guarded(place.name, () => goOn(place, event, note, isDue));
      }
    }

    // Writes down what is to be told, and sends the letter when it is one.
    async function begin(place, event, key, due) {
      let letter = null;
      let bot;
      const at = now().toISOString();
      await place.change((facts) => {
        letter = null;
        if (facts.news?.[event]?.key === key || !due(facts).some((one) => one[0] === event && one[1] === key)) return facts;
        const text = newsText(event, facts, now());
        bot = facts.noBot ? null : facts.bot;
        letter = bot && text.letter ? { title: text.title, body: text.letter } : null;
        const note = { key, state: letter ? 'sending' : 'due', at, title: text.title, text: text.notification };
        return { ...facts, news: { ...facts.news, [event]: note } };
      });
      if (!letter) return;
      const { isSent, code } = await orca.sendLetter(bot.id, letter.title, letter.body);
      if (isSent) told.push({ id: place.id, event, to: 'bot' });
      else problems.push(`${place.name}: Orca did not take the letter to its bot for sure (${code ?? 'no clear answer'}), so it goes to the person.`);
      await become(place, event, { key, state: 'sending' }, isSent ? 'sent' : 'due');
    }

    async function goOn(place, event, note, isDue) {
      const outcome = outcomeOf(place, event, note);
      if (isOver(note.state)) return void outcomes.delete(outcome);
      let state = outcomes.has(outcome) ? await become(place, event, note, outcomes.get(outcome)) : note.state;
      if (state === 'sending' && Math.abs(now() - Date.parse(note.at)) < SENDING_MS) return;
      if (state === 'sending' && isDue) state = await become(place, event, note, 'due');
      if (state !== 'due' || !isDue) return;
      try {
        await tell(note.title, note.text);
      } catch (error) {
        problems.push(`${place.name}: the notification failed: ${error?.message ?? error}`);
        return;
      }
      told.push({ id: place.id, event, to: 'person' });
      await become(place, event, note, 'told');
    }

    // Gives the state in which the event is then: another core can have been faster. Null when it is there no
    // more.
    async function become(place, event, note, state) {
      const outcome = outcomeOf(place, event, note);
      outcomes.set(outcome, state);
      let found = null;
      await place.change((facts) => {
        const present = facts.news?.[event];
        found = present?.key === note.key ? present.state : null;
        // Nothing that was told gets due again, whoever comes late.
        if (!found || isOver(found)) return facts;
        found = state;
        const { title, text, ...rest } = present;
        return { ...facts, news: { ...facts.news, [event]: { ...rest, ...(!isOver(state) && { title, text }), state, at: now().toISOString() } } };
      });
      outcomes.delete(outcome);
      return found;
    }

    await Promise.all([
      ...(await records.ids()).map(async (id) => {
        const { record } = await records.read(id);
        if (!record) return;
        const place = {
          id,
          name: record.name,
          read: async () => (await records.read(id)).record,
          change: (update) => records.mustChange(record, update, { waitMs: 1_000 }),
        };
        await tellAll(place, record, (facts) => Object.entries(EVENTS).map(([event, keyOf]) => [event, keyOf(facts, now())]).filter(([, key]) => key));
      }),
      ...(await unreadable.keys()).filter((id) => /^[1-9][0-9]*$/.test(id)).map(async (id) => {
        const { status } = await records.read(id);
        const place = {
          id,
          name: id,
          read: async () => (await unreadable.read(id)).value,
          change: (update) => unreadable.hold(id, 1_000, async (file) => {
            const { value } = await file.read();
            if (value) await file.write(update(value));
          }),
        };
        const facts = await place.read();
        if (status !== 'unreadable') await guarded(id, () => forgetUnreadable({ unreadable }, id));
        else if (facts) await tellAll(place, facts, ({ at }) => [['unreadable', at]]);
      }),
    ]);
    // A name in a record that was written by hand can be anything.
    return { told, problems: problems.map((problem) => redact(problem)) };
  };
}

const isOver = (state) => state === 'sent' || state === 'told';
const outcomeOf = ({ id }, event, { key }) => [id, event, key].join(' ');

// ---- The loop

// Does a pass every `everyMs`, one after the other. Gives a function that ends it.
export function startNews({ core, host, log, everyMs = EVERY_MS }) {
  const tell = openTell(host);
  // The same trouble at each pass is one line, until it is over.
  let known = new Set();
  let stopped = false;
  let timer;

  async function pass() {
    const { problems } = await core.tellNews({ tell }).catch((error) => ({ problems: [`The news failed: ${error?.message ?? error}`] }));
    if (stopped) return;
    const before = known;
    known = new Set(problems);
    for (const problem of known) if (!before.has(problem)) log(problem);
  }

  function next() {
    if (stopped) return;
    // A log that fails must not end the loop.
    timer = setTimeout(() => pass().then(next, next), everyMs);
    timer.unref();
  }

  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
