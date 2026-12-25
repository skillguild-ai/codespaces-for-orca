// How long a Codespace was on this month, and about what that cost. GitHub tells its own numbers only to a
// sign-in with the right to read the whole account, so the plugin adds up what it sees itself.
//
//   use  { month, onMs, unseenMs, dollars }: the month in UTC; `unseenMs` is time in which it may have been on
//        and nobody looked, or its size was not told; `dollars` is null once the price of its size is not known
import { priceOf } from './prices.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const monthOf = (now) => now.toISOString().slice(0, 7);

// A duration in hours and minutes, shared by the panel and the tools.
export function long(ms) {
  const minutes = Math.max(0, Math.floor(ms / MINUTE_MS)); // the clocks here and at GitHub differ
  const [h, min] = [Math.floor(minutes / 60), minutes % 60];
  if (h === 0) return `${min} min`;
  return h >= 10 || min === 0 ? `${h} h` : `${h} h ${min} min`;
}

// `from` is the look before, and `watched` whether it is near enough. Gives nothing when there is nothing to add.
export function addUse(use, { from, wasOn, isOn, watched, cores, now }) {
  const month = monthOf(now);
  const ms = now - Math.max(Date.parse(from), Date.parse(`${month}-01T00:00:00Z`));
  if (ms <= 0 || !(wasOn || (isOn && !watched))) return {};
  const { onMs, unseenMs, dollars } = useOf({ use }, now);
  // GitHub leaves the machine out for a moment now and then. That is no unknown size.
  if (!watched || cores == null) return { use: { month, onMs, unseenMs: unseenMs + ms, dollars } };
  const price = priceOf(cores);
  return { use: { month, onMs: onMs + ms, unseenMs, dollars: price && dollars !== null ? dollars + (ms / HOUR_MS) * price.perHour : null } };
}

// That of the present month.
export const useOf = (record, now) => {
  const month = monthOf(now);
  return record?.use?.month === month ? record.use : { month, onMs: 0, unseenMs: 0, dollars: 0 };
};
