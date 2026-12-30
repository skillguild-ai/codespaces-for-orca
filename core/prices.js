// GitHub's list prices in US dollars.
import { DEFAULT_HOST } from './host.js';

export const PRICES_READ_ON = '2026-12-22';
const SOURCE = 'https://docs.github.com/en/billing/concepts/product-billing/github-codespaces';
const PER_HOUR = new Map([
  [2, 0.18],
  [4, 0.36],
  [8, 0.72],
  [16, 1.44],
  [32, 2.88],
]);
export const STORAGE_PER_GB_MONTH = 0.07;
export const CORES = [...PER_HOUR.keys()];
export const listPriceNote = (githubHost = DEFAULT_HOST) =>
  `GitHub's list prices, read on ${PRICES_READ_ON}` +
  (githubHost === DEFAULT_HOST ? ', before any free hours.' : '. Organizations and enterprises have no free hours.');
export const LIST_PRICES = `These are ${listPriceNote()}`;
export const dollars = (amount) => `${amount.toFixed(2)} US dollars`;

// null for a size that GitHub's table did not have on that day.
export function priceOf(cores) {
  if (!PER_HOUR.has(cores)) return null;
  return {
    currency: 'USD',
    perHour: PER_HOUR.get(cores),
    storagePerGbMonth: STORAGE_PER_GB_MONTH,
    readOn: PRICES_READ_ON,
    source: SOURCE,
  };
}
