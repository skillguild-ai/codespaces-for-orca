// Names and words that others wrote, such as the title of an agent, a branch or the message of a stash. They
// can hold anything, and a person or a bot reads them.
import { redact } from './secrets.js';

const NAME_LIMIT = 60;

export const cut = (text, limit, end = '…') => (text.length > limit ? text.slice(0, limit - end.length) + end : text);

// So that it cannot make a line of its own, or turn the text around.
export const oneLine = (line) => line.replace(/[\p{C}\u2028\u2029]+/gu, ' ');

// The end of an address has letters only. So the version in lodash@4.17.21 is none, and photo@2x.png is a picture.
// It looks only from the beginning of a word, and there takes addresses that touch together (a@b.example;c@d.example):
// from every letter, the time would grow with the square of the length.
const ADDRESS = /(?<![^\s@<>"'(:,])(?:[^\s@<>"'(:,]+@(?![23]x\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico|tiff?|heic)(?![\p{L}\p{N}]))(?:[\p{L}\p{N}_-]+\.)+\p{L}{2,}(?!\.?[\p{L}\p{N}]))+/giu;

// Also with no token, link or mail address.
export const clean = (text) =>
  oneLine(redact(text))
    .replace(/https?:\/\/\S+/gi, '[link removed]')
    .replace(ADDRESS, '[address removed]');

// Cleaned first: a half of a token would not be known as one.
export const shortName = (name) => cut(clean(name), NAME_LIMIT);
// The same for a place with more room, such as a plan or the answer of a tool.
export const short = (name) => cut(clean(name), 200, '...');
