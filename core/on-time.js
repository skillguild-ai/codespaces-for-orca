// How long a Codespace has been on, as far as the plugin saw it. GitHub does not tell when one was
// started, and the machine's own start time is no proof: it can be older than the Codespace.
import { addUse } from './use.js';

const WATCHED_GAP_MS = 5 * 60_000; // looks at most this far apart count as watching
export const LIMIT_MS = 12 * 3_600_000; // GitHub stops every Codespace after 12 hours

// A time in a text: 2026-12-22 17:00 UTC
export const clock = (time) => `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

const STOPPED = ['Shutdown', 'Archived'];
const GONE = ['Deleted', 'Moved', 'Failed'];
const UNCLEAR = ['Unknown', 'Unavailable'];

export const isStopped = (state) => STOPPED.includes(state);
export const isGone = (state) => GONE.includes(state);
export const isUnclear = (state) => UNCLEAR.includes(state);
const isOn = (state) => ![...STOPPED, ...GONE, ...UNCLEAR].includes(state);

// The parts of a record that a look at the time `now` changes, at which GitHub gave this Codespace.
// `seen` holds the same parts from the look before.
export function noteState(seen, codespace, now) {
  const { state, machine } = codespace;
  if (UNCLEAR.includes(state)) return {};
  const at = now.toISOString();
  const { lastSeen } = seen;
  const looks = lastSeen && { from: lastSeen.at, wasOn: isOn(lastSeen.state), isOn: isOn(state), watched: isWatched(lastSeen, now) };
  // The time since the look before was that of the size that ran then.
  const use = looks && addUse(seen.use, { ...looks, cores: machine && (seen.running?.machine ?? sizeOf(machine)).cores, now });
  if (!isOn(state)) return { lastSeen: { state, at }, on: null, running: null, ...use };
  return { lastSeen: { state, at }, lastSeenOnAt: at, on: onSince(seen, now), running: runningOf(seen, codespace), ...use };
}

const sizeOf = (machine) => (machine ? { name: machine.name, cores: machine.cpus, label: machine.display_name } : null);

// GitHub names a new size at once, but the old machine runs until the next start. So the one that it named at
// the first look of a run counts for all of it. Only a start moves `last_used_at`; without it the run counts as the same.
function runningOf({ running }, { machine, last_used_at: usedAt = null }) {
  if (running?.machine && (usedAt === null || running.usedAt === usedAt)) return running;
  return { machine: sizeOf(machine), usedAt };
}

// The size that runs, or that the next start brings when it is off. `nextMachine`: another one that comes with the next start.
export function sizesOf(seen, codespace) {
  const named = sizeOf(codespace.machine);
  const isRunning = !isStopped(codespace.state) && !isGone(codespace.state);
  const machine = (isRunning && seen?.running && runningOf(seen, codespace).machine) || named;
  return { machine, nextMachine: named && named.name !== machine.name ? named : null };
}

const isWatched = (lastSeen, now) => Math.abs(now - new Date(lastSeen.at)) <= WATCHED_GAP_MS;

function onSince({ lastSeen, on }, now) {
  if (!lastSeen) return UNKNOWN;
  // One that the list had no longer was not watched since: its start is not known.
  if (isGone(lastSeen.state)) return UNKNOWN;
  const watched = isWatched(lastSeen, now);
  if (!isOn(lastSeen.state)) return watched ? { since: lastSeen.at, certainty: 'seen' } : UNKNOWN;
  // On at both looks. With a longer gap it may have been stopped and started in between.
  if (!on?.since || now - new Date(on.since) > LIMIT_MS) return UNKNOWN;
  return watched ? on : { ...on, certainty: 'estimate' };
}

const UNKNOWN = { since: null, certainty: 'unknown' };

// The answer for the person: null when it is not on.
export function onTime(on, state) {
  if (isStopped(state) || GONE.includes(state)) return null;
  const { since, certainty } = (!UNCLEAR.includes(state) && on) || UNKNOWN;
  return { since, endsAt: since && new Date(new Date(since).getTime() + LIMIT_MS).toISOString(), certainty };
}
