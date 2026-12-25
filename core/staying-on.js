// Whether a Codespace still stays on by itself while agents work there. The keeper on it (template/keeper.sh)
// calls GitHub once a minute then, and its log says what became of each call.
//
// Only calls that failed tell something. When they were taken and it stopped all the same, that looks like a
// stop by hand or by the 12 hours: the last call is always from the minute before the stop.

// The keeper calls once a minute, and the shortest idle time that GitHub allows is 5 minutes.
const FAILED_CALLS = 5;
const CALL = /^(\S+) call (ok|failed)(?=[ ;]|$)/;

// What the person can do then.
export const STAY_CONNECTED = 'Leave this computer on and connected while agents work there.';

// Gives `notKept` of the record after this look: { at, lastCallAt } when staying on does not work. Without a
// clear word in the log, what was known before stays.
export function notKeptAfter(before, { at, answer }) {
  const calls = (answer.template?.keeperLog ?? []).map((line) => CALL.exec(line)).filter(Boolean);
  const last = calls.slice(-FAILED_CALLS);
  if (last.at(-1)?.[2] === 'ok') return undefined;
  if (last.length < FAILED_CALLS || last.some(([, , what]) => what === 'ok')) return before;
  return { at: before?.at ?? at, lastCallAt: timeOf(last.at(-1)[1]) };
}

// Others can write into that log. Only a time that exists, in the form of the keeper.
function timeOf(word) {
  const time = Date.parse(word);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(word) || Number.isNaN(time)) return null;
  return new Date(time).toISOString() === word.replace('Z', '.000Z') ? word : null; // else no such day
}
