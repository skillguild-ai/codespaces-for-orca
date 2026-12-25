// Whether a Codespace may be stopped for lack of work. Everything that asks or waits is elsewhere: this
// goes by what it is given, once a minute, and says "stop", "look", "stay" or "cannot-tell". Nothing here
// may ever stop a Codespace in doubt.
//
// `record.watch` is what one call leaves for the next:
//   at       the last look at which Orca told the agents
//   since    the first look of the unbroken row that ends there: before it nothing is known
//   used     the last sign of work in this row, or null
//   trouble  since when, and why, the plugin cannot tell; `again` is when the next look there makes sense, and
//            `began` when it was first so. A gap in the looks, such as a sleep of the computer, does not end that
import { shortName } from './foreign-text.js';
import { clock } from './on-time.js';
import { stopWouldDelete } from './read-back.js';
import { inWords } from './reasons.js';
import { settingsOf } from './settings.js';

const MINUTE_MS = 60_000;
const GAP_MS = 5 * MINUTE_MS; // looks further apart are no row, and an older look is no look
const AGAIN_MS = 5 * MINUTE_MS; // each look on the Codespace opens a connection
const TELL_AFTER_MS = 10 * MINUTE_MS;
const NEEDED = ['agents', 'terminals', 'terminal', 'desktop', 'everything'];

export function decide({ record, codespace, problem, agents, check, now }) {
  const { stopAfterMinutes, programsCount, stayOnUntil } = settingsOf(record, now);
  const limit = stopAfterMinutes * MINUTE_MS;
  const watch = watched(record, codespace, agents, now);
  const later = (ms) => new Date(now.getTime() + ms);

  const result = (what, at, code, text, tell = false) => ({
    do: what,
    at: at && iso(at),
    code,
    text,
    tell,
    note: {
      watch,
      agents: agents ? { at: iso(now), list: agents } : (record.agents ?? null),
      reason: { at: iso(now), code, text, ...(tell && { tell }) },
    },
  });
  const stay = (code, text, at = null) => {
    watch.trouble = null;
    return result('stay', at, code, text);
  };
  const cannotTell = (code, text, again) => {
    const before = watch.trouble;
    const since = isNear(before?.at, now) ? before.since : iso(now);
    watch.trouble = { began: before?.began ?? since, since, at: iso(now), code, text, again: again && iso(again) };
    const quiet = Date.parse(watch.used ?? watch.since ?? since);
    const tell = !stayOnUntil && now - Date.parse(since) >= TELL_AFTER_MS && now - quiet >= limit;
    return result('cannot-tell', again ?? later(MINUTE_MS), code, `${text} In doubt the plugin does not stop it, and while it is on it costs money. It can be stopped by hand.`, tell);
  };

  if (!codespace) return cannotTell('github-silent', `GitHub did not say how the Codespace ${record.name} is. ${problem}`);
  if (codespace.state !== 'Available') return stay('not-ready', `GitHub says ${codespace.state} about it.`);
  if (stopWouldDelete(codespace)) {
    return stay('stop-would-delete', 'The plugin does not stop it: GitHub would delete it with everything on it, or did not say how long it keeps it.');
  }
  if (stopAfterMinutes === 'never') return stay('never', 'It is set to be never stopped for lack of work.');
  if (stayOnUntil) return stay('stay-on-until', `It is set to stay on until ${clock(stayOnUntil)}, whatever happens there.`, new Date(stayOnUntil));
  if (!agents) return cannotTell('agents-silent', 'Orca on this computer does not say which agents are at work there.');

  const seen = check && isNear(check.at, now) ? check : null;
  const answer = seen?.answer;
  const all = [...agents, ...(answer?.agents ?? [])];
  const working = all.filter(isWorking);
  if (working.length > 0) {
    watch.used = iso(now);
    return stay('agents-work', `At work: ${names(working)}.`);
  }
  const unclear = all.filter(isUnclear);
  if (unclear.length > 0) {
    const text = `It is not clear whether an agent there is at work: ${names(unclear)}.`;
    return cannotTell('agent-unclear', text, agents.some(isUnclear) ? undefined : later(AGAIN_MS));
  }

  const quietSince = () => Date.parse(watch.used ?? watch.since);
  const over = () => new Date(quietSince() + limit);
  if (over() > now) {
    // After a gap the time begins anew, and nothing says that the next look will tell more than the last.
    watch.trouble = !watch.used && watch.trouble ? { began: watch.trouble.began } : null;
    return result('look', over(), 'not-yet', `No agent is at work. The plugin looks whether it can stop it at ${clock(over())}.`);
  }
  if (!seen) {
    const { trouble } = watch;
    if (trouble && new Date(trouble.again) > now) return cannotTell(trouble.code, trouble.text, new Date(trouble.again));
    return result('look', now, 'look-now', 'No agent was at work for the set time. The plugin looks on the Codespace now.');
  }

  const missing = seen.failed ?? whatIsMissing(answer);
  if (missing) return cannotTell('check-failed', `The look on the Codespace does not tell whether there is work. ${missing}`, later(AGAIN_MS));
  if (programsCount) {
    if (answer.terminals.some(({ program }) => program === true)) {
      watch.used = iso(now);
      return stay('program-runs', 'A program runs in a terminal there, and programs count as work.', over());
    }
    const isOpen = ({ orca, agent, program }) => orca !== false && agent !== true && program === null;
    if (answer.terminals.some(isOpen) || !answer.template?.noProgramSince) {
      return cannotTell('programs-unclear', 'Programs count as work, and it is not clear whether one ran in a terminal there.', later(AGAIN_MS));
    }
  }

  watch.used = iso(new Date(Math.max(quietSince(), lastSign(seen, programsCount))));
  watch.trouble = null;
  if (over() > now) return result('look', over(), 'used', `It was used at ${clock(watch.used)}. The plugin looks again at ${clock(over())}.`);
  // Between a look from before that end and the end somebody can have worked.
  if (Date.parse(seen.at) < over()) return result('look', now, 'look-now', 'The last look is from before the set time was over. The plugin looks on the Codespace now.');
  const waiting = names(all.filter(({ state }) => state === 'waiting' || state === 'blocked'));
  return result(
    'stop',
    now,
    'no-work',
    `There was no work for ${Math.floor((now - quietSince()) / MINUTE_MS)} minutes.${waiting && ` Waiting for a person: ${waiting}.`}`,
  );
}

// What the look of now adds to the row.
function watched({ watch, agents: before }, codespace, agents, now) {
  const none = { at: null, since: null, used: null, trouble: null };
  if (codespace && codespace.state !== 'Available') return none;
  if (!codespace || !agents) return { ...none, ...watch };
  const inRow = isNear(watch?.at, now);
  const isSign = agents.some(isWorking) || (inRow && print(agents) !== print(before?.list ?? []));
  const used = (isSign && iso(now)) || (inRow && watch.used) || null;
  return { at: iso(now), since: inRow ? watch.since : iso(now), used, trouble: watch?.trouble ?? null };
}

// What moves when an agent worked, came or went. Its name can change without any work.
const print = (agents) => JSON.stringify(agents.map(({ address, state, since }) => JSON.stringify([address, state, since])).sort());

const isWorking = ({ state, confirmed }) => state === 'working' && confirmed !== false;
const isUnclear = ({ state, confirmed }) => state === 'unknown' || (state === 'working' && confirmed === false);

function whatIsMissing(answer) {
  const missing = answer.notSeen.filter(({ what }) => NEEDED.includes(what)).map(({ what, reason }) => `${what} (${inWords(reason)})`);
  if (missing.length === 0) missing.push(...['startedAt', 'agents', 'terminals', 'desktop'].filter((part) => !answer[part]));
  return missing.length > 0 ? `Not seen: ${missing.join(', ')}.` : null;
}

// The last sign of work in the answer, by the clock of this computer: that of the Codespace can be wrong,
// so only the time between two of its own counts.
function lastSign({ at, answer }, programsCount) {
  const times = [
    ...answer.terminals.map(({ lastReadAt }) => lastReadAt),
    ...answer.agents.map(({ since }) => since),
    answer.desktop.lastInputAt,
    programsCount && answer.template.noProgramSince,
  ];
  const last = Math.max(...times.filter(Boolean).map((time) => Date.parse(time)));
  return Date.parse(at) - Math.max(0, Date.parse(answer.startedAt) - last);
}

const isNear = (at, now) => Math.abs(now - Date.parse(at)) <= GAP_MS;
const iso = (time) => time.toISOString();
const names = (agents) => [...new Set(agents.map(({ name, tool }) => shortName(name ?? tool)))].join(', ');
