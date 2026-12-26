// Issue 5: the plugin page and the README look better. The pictures that orca-plugin.json names keep
// the rules of Orca's plugin directory (docs/reference/plugin-manifest.md in Orca's repository, read
// 2026-12-26), the description stands alone within 200 characters, and GitHub gets a social preview.
// Nothing here reaches the network or asks `gh` or `orca`; the real files are only read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KB = 1024;
const MB = 1024 * KB;
const SOCIAL_PREVIEW = 'docs/social-preview.png';

// Orca's rules for each kind of picture. Orca counts a KB as 1024 bytes.
const RULES = {
  icon: { name: 'an icon', minWidth: 128, minHeight: 128, square: true, maxBytes: 256 * KB, limit: '256 KB' },
  cover: { name: 'a cover', minWidth: 800, minHeight: 500, square: false, maxBytes: 1024 * KB, limit: '1024 KB' },
  screenshot: { name: 'a screenshot', minWidth: 1280, minHeight: 800, square: false, maxBytes: 1536 * KB, limit: '1536 KB' },
};
const MAX_SCREENSHOTS = 6;
const TOTAL_MAX_BYTES = 8 * MB;
const ALT_MAX = 160;
const CAPTION_MAX = 120;
const THEMES = ['light', 'dark'];
const DESCRIPTION_MAX = 200;

// ---------------------------------------------------------------------------------------------
// The checks. Each takes plain values (a manifest object, a Map of path to bytes) and returns the
// problems as texts for people; an empty list means all is well.

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Reads a PNG's size from its IHDR chunk and walks its chunks. Returns { width, height, animated } or { problem }. */
function readPng(bytes) {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((byte, at) => bytes[at] === byte)) return { problem: 'is not a PNG file' };
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width;
  let height;
  let animated = false;
  let pixels = false;
  let first = true;
  for (let at = 8; ; ) {
    if (at + 8 > view.length) return { problem: 'is cut off: it ends before its IEND chunk' };
    const length = view.readUInt32BE(at);
    const type = view.toString('latin1', at + 4, at + 8);
    if (at + 12 + length > view.length) return { problem: `is cut off: its ${type} chunk runs past the end of the file` };
    if (first) {
      if (type !== 'IHDR') return { problem: 'has no IHDR chunk at its start, so its size cannot be read' };
      if (length !== 13) return { problem: 'has an IHDR chunk of the wrong length, so its size cannot be read' };
      width = view.readUInt32BE(at + 8);
      height = view.readUInt32BE(at + 12);
      first = false;
    }
    if (type === 'acTL') animated = true;
    if (type === 'IDAT') pixels = true;
    if (type === 'IEND') {
      if (!pixels) return { problem: 'has no image data (no IDAT chunk), so it has no pixels to show' };
      return { width, height, animated };
    }
    at += 12 + length;
  }
}

/** Why this path is not a plain relative path from the repository root with "/" between parts, or null. */
function pathFault(file) {
  if (file.startsWith('/')) return 'starts with "/"';
  if (file.includes('\\')) return 'has a backslash';
  const parts = file.split('/');
  if (parts.includes('')) return 'has an empty part';
  if (parts.includes('.')) return 'has a "." part';
  if (parts.includes('..')) return 'has a ".." part';
  return null;
}

/** The problems of one picture: its path, whether the file is there, PNG, static, its pixels and its bytes. */
function pictureFileProblems(label, kind, file, files, present) {
  if (typeof file !== 'string' || file.trim() === '') return [`${label} has no path`];
  const fault = pathFault(file);
  if (fault) return [`the path of ${label} "${file}" ${fault}; it must be a plain relative path from the repository root with "/" between parts`];
  if (!files.has(file)) return [`${label} ${file} is not in the repository with exactly that name (capital letters count)`];
  present.set(file, files.get(file).length);
  const rule = RULES[kind];
  const problems = [];
  const bytes = files.get(file);
  const png = readPng(bytes);
  if (png.problem) {
    problems.push(`${label} ${file} ${png.problem}`);
  } else {
    if (png.animated) problems.push(`${label} ${file} is animated (it has an acTL chunk); it must be a static PNG`);
    const size = `${png.width}x${png.height}`;
    if (png.width < rule.minWidth || png.height < rule.minHeight) {
      problems.push(`${label} ${file} is ${size} pixels; ${rule.name} must be at least ${rule.minWidth}x${rule.minHeight}`);
    }
    if (rule.square && png.width !== png.height) problems.push(`${label} ${file} is ${size} pixels; ${rule.name} must be square`);
  }
  if (bytes.length > rule.maxBytes) {
    problems.push(`${label} ${file} is ${bytes.length} bytes; ${rule.name} may be at most ${rule.limit} (${rule.maxBytes} bytes)`);
  }
  return problems;
}

/** The problems of an alt text, or of a caption. */
function textProblems(what, text, max) {
  if (typeof text !== 'string') return [`${what} is missing`];
  if (text.trim() === '') return [`${what} is blank`];
  if (max !== undefined && text.length > max) return [`${what} is ${text.length} characters; it may be at most ${max}`];
  return [];
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The problems of the icon, the cover and the screenshots that the manifest names. */
function pictureProblems(manifest, files) {
  const problems = [];
  const present = new Map(); // each file once, for the total

  if (manifest.icon === undefined) problems.push('the manifest names no icon');
  else if (typeof manifest.icon !== 'string') problems.push('the icon must be a path text');
  else problems.push(...pictureFileProblems('the icon', 'icon', manifest.icon, files, present));

  if (manifest.cover === undefined) problems.push('the manifest names no cover');
  else if (!isObject(manifest.cover)) problems.push('the cover must be an object with a path and an alt');
  else {
    problems.push(...pictureFileProblems('the cover', 'cover', manifest.cover.path, files, present));
    problems.push(...textProblems('the alt text of the cover', manifest.cover.alt, ALT_MAX));
  }

  const shots = manifest.screenshots;
  if (shots === undefined) problems.push('the manifest names no screenshots');
  else if (!Array.isArray(shots)) problems.push('the screenshots must be a list');
  else {
    if (shots.length === 0) problems.push(`the screenshots list is empty; it needs 1 to ${MAX_SCREENSHOTS}`);
    if (shots.length > MAX_SCREENSHOTS) problems.push(`the manifest names ${shots.length} screenshots; at most ${MAX_SCREENSHOTS} are allowed`);
    shots.forEach((shot, at) => {
      const label = `screenshot ${at + 1}`;
      if (!isObject(shot)) {
        problems.push(`${label} must be an object with a path, an alt and a caption`);
        return;
      }
      problems.push(...pictureFileProblems(label, 'screenshot', shot.path, files, present));
      problems.push(...textProblems(`the alt text of ${label}`, shot.alt, ALT_MAX));
      problems.push(...textProblems(`the caption of ${label}`, shot.caption, CAPTION_MAX));
      if (shot.theme !== undefined && !THEMES.includes(shot.theme)) {
        problems.push(`the theme of ${label} is ${JSON.stringify(shot.theme)}; it must be "light" or "dark" when it is given`);
      }
    });
  }

  const total = [...present.values()].reduce((sum, length) => sum + length, 0);
  if (total > TOTAL_MAX_BYTES) {
    problems.push(`the pictures of the manifest are ${total} bytes together; all together may be at most 8 MB (${TOTAL_MAX_BYTES} bytes)`);
  }
  return problems;
}

/** The problems of the manifest's description. */
function descriptionProblems(manifest) {
  const text = manifest.description;
  if (typeof text !== 'string') return ['the manifest has no description'];
  if (text.trim() === '') return ['the description is blank'];
  if (text.length > DESCRIPTION_MAX) {
    return [`the description is ${text.length} characters; it must be at most ${DESCRIPTION_MAX}, because Orca's directory cuts it after 300 and the first 200 must stand alone`];
  }
  return [];
}

/** The problems of GitHub's social preview at docs/social-preview.png. */
function socialPreviewProblems(files) {
  if (!files.has(SOCIAL_PREVIEW)) return [`the social preview ${SOCIAL_PREVIEW} is not in the repository with exactly that name (capital letters count)`];
  const bytes = files.get(SOCIAL_PREVIEW);
  const problems = [];
  const png = readPng(bytes);
  if (png.problem) problems.push(`the social preview ${SOCIAL_PREVIEW} ${png.problem}`);
  else if (png.width !== 1280 || png.height !== 640) {
    problems.push(`the social preview ${SOCIAL_PREVIEW} is ${png.width}x${png.height} pixels; it must be exactly 1280x640`);
  }
  if (bytes.length >= MB) problems.push(`the social preview ${SOCIAL_PREVIEW} is ${bytes.length} bytes; it must be under 1 MB (${MB} bytes)`);
  return problems;
}

/** All the problems of the plugin page: pictures, description and social preview. */
function pageProblems(manifest, files) {
  return [...pictureProblems(manifest, files), ...descriptionProblems(manifest), ...socialPreviewProblems(files)];
}

// ---------------------------------------------------------------------------------------------
// Made-up PNGs for the tests on the checks.

function chunk(type, data = Buffer.alloc(0)) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG of these pixels; `bytes` pads its IDAT chunk to that exact file length; `animated` adds an acTL chunk. */
function png(width, height, { bytes, animated = false } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const head = [Buffer.from(PNG_SIGNATURE), chunk('IHDR', ihdr)];
  if (animated) {
    const actl = Buffer.alloc(8);
    actl.writeUInt32BE(2, 0); // frames
    head.push(chunk('acTL', actl));
  }
  const tail = chunk('IEND');
  const bare = Buffer.concat([...head, chunk('IDAT', Buffer.alloc(16)), tail]).length;
  const fill = bytes === undefined ? 16 : 16 + bytes - bare;
  assert.ok(fill >= 0, `a made-up PNG cannot be as small as ${bytes} bytes`);
  return Buffer.concat([...head, chunk('IDAT', Buffer.alloc(fill)), tail]);
}

/** A manifest and its files that keep every rule, away from the limits. Each test changes one thing. */
function good() {
  const manifest = {
    description: 'Lets you run your Orca work in GitHub Codespaces.',
    icon: 'docs/icon.png',
    cover: { path: 'docs/cover.png', alt: 'The panel with two made-up Codespaces.' },
    screenshots: [
      { path: 'docs/screenshot-light.png', alt: 'The panel in light.', caption: 'Which Codespaces are on.', theme: 'light' },
      { path: 'docs/screenshot-dark.png', alt: 'The panel in dark.', caption: 'Which Codespaces are on.', theme: 'dark' },
    ],
  };
  const files = new Map([
    ['docs/icon.png', png(256, 256)],
    ['docs/cover.png', png(1600, 1000)],
    ['docs/screenshot-light.png', png(2560, 1600)],
    ['docs/screenshot-dark.png', png(2560, 1600)],
    [SOCIAL_PREVIEW, png(1280, 640)],
  ]);
  return { manifest, files };
}

/** The made-up case has exactly one problem, and it is the one this pattern names. */
function onlyProblem({ manifest, files }, pattern) {
  const problems = pageProblems(manifest, files);
  assert.equal(problems.length, 1, `expected one problem like ${pattern}, got: ${JSON.stringify(problems)}`);
  assert.match(problems[0], pattern);
}

function noProblem({ manifest, files }) {
  assert.deepEqual(pageProblems(manifest, files), []);
}

// ---------------------------------------------------------------------------------------------
// (a) The checks, on made-up manifests and PNGs.

test('checks: a manifest away from every limit has no problem', () => {
  noProblem(good());
});

test('checks: accepted at the exact pixel and text limits: icon 128x128, cover 800x500, screenshot 1280x800, alt of 160, description of 200, 6 screenshots', () => {
  const page = good();
  page.files.set('docs/icon.png', png(128, 128));
  page.files.set('docs/cover.png', png(800, 500));
  page.manifest.description = 'd'.repeat(200);
  page.manifest.cover.alt = 'a'.repeat(160);
  page.manifest.screenshots = Array.from({ length: 6 }, (_, at) => ({ path: `docs/shot-${at}.png`, alt: 'a'.repeat(160), caption: `Shot ${at}.` }));
  for (let at = 0; at < 6; at++) page.files.set(`docs/shot-${at}.png`, png(1280, 800));
  noProblem(page);
});

test('checks: accepted at the exact byte limit of each picture: icon 256 KB, cover 1024 KB, screenshot 1536 KB', () => {
  const page = good();
  page.files.set('docs/icon.png', png(256, 256, { bytes: 256 * KB }));
  page.files.set('docs/cover.png', png(1600, 1000, { bytes: 1024 * KB }));
  page.files.set('docs/screenshot-light.png', png(2560, 1600, { bytes: 1536 * KB }));
  noProblem(page);
});

/** Pictures that are 8 MB together, each within its own limit. */
function eightMegabytes() {
  const page = good();
  page.files.set('docs/icon.png', png(128, 128, { bytes: 112 * KB }));
  page.files.set('docs/cover.png', png(800, 500, { bytes: 400 * KB }));
  page.manifest.screenshots = Array.from({ length: 5 }, (_, at) => ({ path: `docs/shot-${at}.png`, alt: 'Shot.', caption: 'Shot.' }));
  for (let at = 0; at < 5; at++) page.files.set(`docs/shot-${at}.png`, png(1280, 800, { bytes: 1536 * KB }));
  return page;
}

test('checks: accepted when the pictures are exactly 8 MB together', () => {
  noProblem(eightMegabytes());
});

test('checks: refused when the pictures are one byte over 8 MB together', () => {
  const page = eightMegabytes();
  page.files.set('docs/icon.png', png(128, 128, { bytes: 112 * KB + 1 }));
  onlyProblem(page, /pictures of the manifest are 8388609 bytes together; all together may be at most 8 MB/);
});

test('checks: a picture that two entries name counts once in the total', () => {
  const page = eightMegabytes();
  page.manifest.screenshots.push({ path: 'docs/shot-0.png', alt: 'Shot again.', caption: 'Shot again.' });
  noProblem(page);
});

test('checks: a manifest with no icon is refused for that', () => {
  const page = good();
  delete page.manifest.icon;
  onlyProblem(page, /manifest names no icon/);
});

test('checks: an icon that is not a path text is refused for that', () => {
  const page = good();
  page.manifest.icon = { path: 'docs/icon.png' };
  onlyProblem(page, /icon must be a path text/);
});

test('checks: a manifest with no cover is refused for that', () => {
  const page = good();
  delete page.manifest.cover;
  onlyProblem(page, /manifest names no cover/);
});

test('checks: a cover that is only a path text is refused for not being {path, alt}', () => {
  const page = good();
  page.manifest.cover = 'docs/cover.png';
  onlyProblem(page, /cover must be an object with a path and an alt/);
});

test('checks: a cover with no path is refused for that', () => {
  const page = good();
  delete page.manifest.cover.path;
  onlyProblem(page, /the cover has no path/);
});

test('checks: a manifest with no screenshots is refused for that', () => {
  const page = good();
  delete page.manifest.screenshots;
  onlyProblem(page, /manifest names no screenshots/);
});

test('checks: screenshots that are not a list are refused for that', () => {
  const page = good();
  page.manifest.screenshots = page.manifest.screenshots[0];
  onlyProblem(page, /screenshots must be a list/);
});

test('checks: an empty screenshots list is refused for that', () => {
  const page = good();
  page.manifest.screenshots = [];
  onlyProblem(page, /screenshots list is empty; it needs 1 to 6/);
});

test('checks: 7 screenshots are refused for their number only', () => {
  const page = good();
  page.manifest.screenshots = Array.from({ length: 7 }, (_, at) => ({ path: 'docs/screenshot-light.png', alt: `Shot ${at}.`, caption: `Shot ${at}.` }));
  onlyProblem(page, /names 7 screenshots; at most 6 are allowed/);
});

test('checks: a screenshot entry that is only a path text is refused for that', () => {
  const page = good();
  page.manifest.screenshots[1] = 'docs/screenshot-dark.png';
  onlyProblem(page, /screenshot 2 must be an object with a path, an alt and a caption/);
});

for (const [bad, fault] of [
  ['/docs/icon.png', /starts with "\/"/],
  ['docs\\icon.png', /has a backslash/],
  ['./docs/icon.png', /has a "\." part/],
  ['docs/../docs/icon.png', /has a "\.\." part/],
  ['docs//icon.png', /has an empty part/],
  ['docs/icon.png/', /has an empty part/],
]) {
  test(`checks: the icon path ${JSON.stringify(bad)} is refused because it ${fault.source.replace(/\\/g, '')}`, () => {
    const page = good();
    page.manifest.icon = bad;
    onlyProblem(page, new RegExp(`path of the icon .* ${fault.source}; it must be a plain relative path`));
  });
}

test('checks: the cover and screenshot paths are held to the same path rule', () => {
  const cover = good();
  cover.manifest.cover.path = '../cover.png';
  onlyProblem(cover, /path of the cover "\.\.\/cover\.png" has a "\.\." part/);
  const shot = good();
  shot.manifest.screenshots[0].path = '/docs/screenshot-light.png';
  onlyProblem(shot, /path of screenshot 1 "\/docs\/screenshot-light\.png" starts with "\/"/);
});

test('checks: a picture whose file is not there is refused for that', () => {
  const page = good();
  page.files.delete('docs/cover.png');
  onlyProblem(page, /the cover docs\/cover\.png is not in the repository with exactly that name/);
});

test('checks: a path with other capital letters than the file is refused as not there', () => {
  const page = good();
  page.manifest.icon = 'docs/Icon.png';
  onlyProblem(page, /the icon docs\/Icon\.png is not in the repository with exactly that name \(capital letters count\)/);
});

test('checks: a picture that is not a PNG is refused for that', () => {
  const page = good();
  page.files.set('docs/icon.png', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]));
  onlyProblem(page, /the icon docs\/icon\.png is not a PNG file/);
});

test('checks: a PNG cut off inside its last chunk is refused as cut off', () => {
  const page = good();
  const whole = png(1600, 1000);
  page.files.set('docs/cover.png', whole.subarray(0, whole.length - 2));
  onlyProblem(page, /the cover docs\/cover\.png is cut off/);
});

test('checks: a PNG cut off inside its IHDR chunk is refused as cut off', () => {
  const page = good();
  page.files.set('docs/cover.png', png(1600, 1000).subarray(0, 20));
  onlyProblem(page, /the cover docs\/cover\.png is cut off/);
});

test('checks: a PNG with no IEND chunk is refused as cut off', () => {
  const page = good();
  const whole = png(1600, 1000);
  page.files.set('docs/cover.png', whole.subarray(0, whole.length - 12));
  onlyProblem(page, /the cover docs\/cover\.png is cut off: it ends before its IEND chunk/);
});

test('checks: a PNG with no IHDR chunk is refused because its size cannot be read', () => {
  const page = good();
  page.files.set('docs/screenshot-dark.png', Buffer.concat([Buffer.from(PNG_SIGNATURE), chunk('IDAT', Buffer.alloc(16)), chunk('IEND')]));
  onlyProblem(page, /screenshot 2 docs\/screenshot-dark\.png has no IHDR chunk/);
});

for (const [kind, label, file, width, height] of [
  ['icon', 'the icon', 'docs/icon.png', 256, 256],
  ['cover', 'the cover', 'docs/cover.png', 1600, 1000],
  ['screenshot', 'screenshot 1', 'docs/screenshot-light.png', 2560, 1600],
]) {
  test(`checks: an animated PNG (with an acTL chunk) as ${kind} is refused for not being static`, () => {
    const page = good();
    page.files.set(file, png(width, height, { animated: true }));
    onlyProblem(page, new RegExp(`${label} \\S+ is animated \\(it has an acTL chunk\\); it must be a static PNG`));
  });
}

test('checks: an icon of 127x127 is refused as too small', () => {
  const page = good();
  page.files.set('docs/icon.png', png(127, 127));
  onlyProblem(page, /icon docs\/icon\.png is 127x127 pixels; an icon must be at least 128x128/);
});

test('checks: an icon of 128x129 is refused as not square', () => {
  const page = good();
  page.files.set('docs/icon.png', png(128, 129));
  onlyProblem(page, /icon docs\/icon\.png is 128x129 pixels; an icon must be square/);
});

test('checks: an icon one byte over 256 KB is refused for its size', () => {
  const page = good();
  page.files.set('docs/icon.png', png(256, 256, { bytes: 256 * KB + 1 }));
  onlyProblem(page, /icon docs\/icon\.png is 262145 bytes; an icon may be at most 256 KB/);
});

for (const [width, height] of [[799, 500], [800, 499]]) {
  test(`checks: a cover of ${width}x${height} is refused as too small`, () => {
    const page = good();
    page.files.set('docs/cover.png', png(width, height));
    onlyProblem(page, new RegExp(`cover docs/cover\\.png is ${width}x${height} pixels; a cover must be at least 800x500`));
  });
}

test('checks: a cover one byte over 1024 KB is refused for its size', () => {
  const page = good();
  page.files.set('docs/cover.png', png(1600, 1000, { bytes: 1024 * KB + 1 }));
  onlyProblem(page, /cover docs\/cover\.png is 1048577 bytes; a cover may be at most 1024 KB/);
});

for (const [width, height] of [[1279, 800], [1280, 799]]) {
  test(`checks: a screenshot of ${width}x${height} is refused as too small`, () => {
    const page = good();
    page.files.set('docs/screenshot-dark.png', png(width, height));
    onlyProblem(page, new RegExp(`screenshot 2 docs/screenshot-dark\\.png is ${width}x${height} pixels; a screenshot must be at least 1280x800`));
  });
}

test('checks: a screenshot one byte over 1536 KB is refused for its size', () => {
  const page = good();
  page.files.set('docs/screenshot-light.png', png(2560, 1600, { bytes: 1536 * KB + 1 }));
  onlyProblem(page, /screenshot 1 docs\/screenshot-light\.png is 1572865 bytes; a screenshot may be at most 1536 KB/);
});

test('checks: a cover with no alt text is refused for that', () => {
  const page = good();
  delete page.manifest.cover.alt;
  onlyProblem(page, /alt text of the cover is missing/);
});

test('checks: a cover with a blank alt text is refused for that', () => {
  const page = good();
  page.manifest.cover.alt = '  \n ';
  onlyProblem(page, /alt text of the cover is blank/);
});

test('checks: a cover alt text of 161 characters is refused as too long', () => {
  const page = good();
  page.manifest.cover.alt = 'a'.repeat(161);
  onlyProblem(page, /alt text of the cover is 161 characters; it may be at most 160/);
});

test('checks: a screenshot with no alt text is refused for that', () => {
  const page = good();
  delete page.manifest.screenshots[1].alt;
  onlyProblem(page, /alt text of screenshot 2 is missing/);
});

test('checks: a screenshot with a blank alt text is refused for that', () => {
  const page = good();
  page.manifest.screenshots[0].alt = ' ';
  onlyProblem(page, /alt text of screenshot 1 is blank/);
});

test('checks: a screenshot alt text of 161 characters is refused as too long', () => {
  const page = good();
  page.manifest.screenshots[1].alt = 'a'.repeat(161);
  onlyProblem(page, /alt text of screenshot 2 is 161 characters; it may be at most 160/);
});

test('checks: a screenshot with no caption is refused for that', () => {
  const page = good();
  delete page.manifest.screenshots[0].caption;
  onlyProblem(page, /caption of screenshot 1 is missing/);
});

test('checks: a screenshot with a blank caption is refused for that', () => {
  const page = good();
  page.manifest.screenshots[1].caption = '\t';
  onlyProblem(page, /caption of screenshot 2 is blank/);
});

// Orca's manifest schema (orca-plugin.v2.schema.json, Screenshot.caption, read 2026-12-26) caps a
// caption at 120 characters, and allows a theme of "light" or "dark" only, when one is given.

test('checks: accepted: a screenshot caption of exactly 120 characters', () => {
  const page = good();
  page.manifest.screenshots[0].caption = 'c'.repeat(120);
  noProblem(page);
});

test('checks: a screenshot caption of 121 characters is refused as too long', () => {
  const page = good();
  page.manifest.screenshots[1].caption = 'c'.repeat(121);
  onlyProblem(page, /caption of screenshot 2 is 121 characters; it may be at most 120/);
});

test('checks: accepted: a screenshot theme of "light", of "dark", or no theme at all', () => {
  for (const theme of ['light', 'dark']) {
    const page = good();
    page.manifest.screenshots[0].theme = theme;
    page.manifest.screenshots[1].theme = theme;
    noProblem(page);
  }
  const page = good();
  delete page.manifest.screenshots[0].theme;
  delete page.manifest.screenshots[1].theme;
  noProblem(page);
});

for (const [theme, shown] of [
  ['auto', '"auto"'],
  ['', '""'],
  ['Light', '"Light"'],
  [null, 'null'],
  [1, '1'],
]) {
  test(`checks: a screenshot theme of ${shown} is refused for not being "light" or "dark"`, () => {
    const page = good();
    page.manifest.screenshots[1].theme = theme;
    const escaped = shown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    onlyProblem(page, new RegExp(`theme of screenshot 2 is ${escaped}; it must be "light" or "dark" when it is given`));
  });
}

test('checks: a PNG with no IDAT chunk (signature, IHDR and IEND only) is refused for having no image data', () => {
  const page = good();
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1600, 0);
  ihdr.writeUInt32BE(1000, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const empty = Buffer.concat([Buffer.from(PNG_SIGNATURE), chunk('IHDR', ihdr), chunk('IEND')]);
  assert.equal(empty.length, 45, 'the made-up PNG is 45 bytes, with no pixels');
  page.files.set('docs/cover.png', empty);
  onlyProblem(page, /the cover docs\/cover\.png has no image data \(no IDAT chunk\)/);
});

test('checks: a manifest with no description is refused for that', () => {
  const page = good();
  delete page.manifest.description;
  onlyProblem(page, /manifest has no description/);
});

test('checks: a blank description is refused for that', () => {
  const page = good();
  page.manifest.description = '   ';
  onlyProblem(page, /description is blank/);
});

test('checks: a description of 201 characters is refused as too long', () => {
  const page = good();
  page.manifest.description = 'd'.repeat(201);
  onlyProblem(page, /description is 201 characters; it must be at most 200/);
});

test('checks: accepted: a social preview of exactly 1280x640 at one byte under 1 MB', () => {
  const page = good();
  page.files.set(SOCIAL_PREVIEW, png(1280, 640, { bytes: MB - 1 }));
  noProblem(page);
});

test('checks: a missing social preview is refused for that', () => {
  const page = good();
  page.files.delete(SOCIAL_PREVIEW);
  onlyProblem(page, /social preview docs\/social-preview\.png is not in the repository with exactly that name/);
});

test('checks: a social preview that is not a PNG is refused for that', () => {
  const page = good();
  page.files.set(SOCIAL_PREVIEW, Buffer.from('GIF89a'));
  onlyProblem(page, /social preview docs\/social-preview\.png is not a PNG file/);
});

for (const [width, height] of [[1279, 640], [1280, 641], [2560, 1280]]) {
  test(`checks: a social preview of ${width}x${height} is refused for not being exactly 1280x640`, () => {
    const page = good();
    page.files.set(SOCIAL_PREVIEW, png(width, height));
    onlyProblem(page, new RegExp(`social preview docs/social-preview\\.png is ${width}x${height} pixels; it must be exactly 1280x640`));
  });
}

test('checks: a social preview of exactly 1 MB is refused for not being under 1 MB', () => {
  const page = good();
  page.files.set(SOCIAL_PREVIEW, png(1280, 640, { bytes: MB }));
  onlyProblem(page, /social preview docs\/social-preview\.png is 1048576 bytes; it must be under 1 MB/);
});

// ---------------------------------------------------------------------------------------------
// (b) The real files of the repository.

/**
 * Reads each of these files, finding each part of its path in the listing of its folder, so a
 * path whose capital letters differ from the file's name is not found, on a Mac as on Linux.
 */
function readNamed(paths) {
  const files = new Map();
  for (const file of paths) {
    if (typeof file !== 'string' || file === '' || pathFault(file)) continue;
    let dir = ROOT;
    let found = true;
    for (const part of file.split('/')) {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory() || !fs.readdirSync(dir).includes(part)) {
        found = false;
        break;
      }
      dir = path.join(dir, part);
    }
    if (found && fs.statSync(dir).isFile()) files.set(file, fs.readFileSync(dir));
  }
  return files;
}

const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'orca-plugin.json'), 'utf8'));

function namedPaths(manifest) {
  const paths = [manifest.icon, manifest.cover?.path];
  if (Array.isArray(manifest.screenshots)) paths.push(...manifest.screenshots.map((shot) => shot?.path));
  return paths;
}

test('real files: reading goes by the folder listing, so a path with wrong capitals is not found', () => {
  const cover = MANIFEST.cover?.path;
  assert.equal(typeof cover, 'string', 'orca-plugin.json names a cover path');
  assert.ok(readNamed([cover]).has(cover), `${cover} is found by its own name`);
  assert.equal(readNamed([cover.toUpperCase()]).size, 0, `${cover.toUpperCase()} is not found`);
});

test('real files: orca-plugin.json names an icon, a cover and 1 to 6 screenshots, and each keeps Orca\'s picture rules', () => {
  const problems = pictureProblems(MANIFEST, readNamed(namedPaths(MANIFEST)));
  assert.deepEqual(problems, [], `the pictures of orca-plugin.json break these rules:\n- ${problems.join('\n- ')}`);
});

test('real files: the description in orca-plugin.json is not blank and at most 200 characters', () => {
  const problems = descriptionProblems(MANIFEST);
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('real files: docs/social-preview.png is a PNG of exactly 1280x640 and under 1 MB', () => {
  const problems = socialPreviewProblems(readNamed([SOCIAL_PREVIEW]));
  assert.deepEqual(problems, [], problems.join('\n'));
});
