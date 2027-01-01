// Issue 77: AGENTS.md stays accurate about active OpenSpec changes, archive ordering,
// independent PR review, deterministic event-driven tests, public-PR hygiene, and
// referenced test paths. Reads only repository files; writes nothing and spawns nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const AGENTS = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
const WITHOUT_FENCES = AGENTS.replace(/^ *```.*?^ *```/gms, '');

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTerm(text, term) {
  return new RegExp(`(?<![\\w-])${escapeRegExp(term)}(?![\\w-])`).test(text);
}

/** Markdown sections at level 2 (each `##` heading through the next `##` heading). */
function topSections(markdown) {
  const lines = markdown.split('\n');
  const sections = [];
  let current = null;
  let inFence = false;
  for (const line of lines) {
    if (/^ *```/.test(line)) {
      inFence = !inFence;
      if (current) current.lines.push(line);
      continue;
    }
    if (!inFence && /^## /.test(line)) {
      if (current) sections.push({ heading: current.heading, text: current.lines.join('\n') });
      current = { heading: line.trim(), lines: [line] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  if (current) sections.push({ heading: current.heading, text: current.lines.join('\n') });
  return sections;
}

/** Paragraphs and bullet items flattened to single lines so wrapped lines match naturally. */
function blocksOf(markdown) {
  const stripped = markdown.replace(/^ *```.*?^ *```/gms, '');
  const blocks = [];
  for (const chunk of stripped.split(/\n{2,}/)) {
    let current = [];
    const flush = () => {
      if (current.length === 0) return;
      blocks.push(current.join(' ').replace(/\s+/g, ' ').trim());
      current = [];
    };
    for (const line of chunk.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) {
        flush();
        continue;
      }
      if (/^(?:[-*]|\d+\.)\s+/.test(trimmed) || /^#+\s+/.test(trimmed)) {
        flush();
      }
      current.push(trimmed);
    }
    flush();
  }
  return blocks;
}

/** OpenSpec active change directory names under openspec/changes/. */
function activeChanges() {
  const dir = path.join(ROOT, 'openspec', 'changes');
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'archive')
    .map((entry) => entry.name)
    .sort();
}

/** Spec delta sections (`ADDED`/`MODIFIED`/`REMOVED`) and requirement names for each active change. */
function readChangeDeltas(changes) {
  const result = new Map();
  for (const change of changes) {
    const specsDir = path.join(ROOT, 'openspec', 'changes', change, 'specs');
    const added = [];
    const modified = [];
    if (fs.existsSync(specsDir)) {
      for (const domain of fs.readdirSync(specsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
        const specFile = path.join(specsDir, domain, 'spec.md');
        if (!fs.existsSync(specFile)) continue;
        const lines = fs.readFileSync(specFile, 'utf8').split('\n');
        let mode = null;
        for (const line of lines) {
          const sectionMatch = /^## (ADDED|MODIFIED|REMOVED) Requirements\b/.exec(line);
          if (sectionMatch) {
            mode = sectionMatch[1];
            continue;
          }
          const reqMatch = /^### Requirement:\s*(.+)$/.exec(line);
          if (!reqMatch) continue;
          const key = `${domain}: ${reqMatch[1].trim()}`;
          if (mode === 'ADDED') added.push(key);
          if (mode === 'MODIFIED') modified.push(key);
        }
      }
    }
    result.set(change, { added, modified });
  }
  return result;
}

/** Whether `text` explicitly orders `first` before `second`. */
function statesBefore(text, first, second) {
  const a = escapeRegExp(first);
  const b = escapeRegExp(second);
  const flat = text.replace(/\s+/g, ' ');
  const forward = new RegExp(`(?<![\\w-])${a}(?![\\w-])[^.;]{0,120}\\b(?:before|then)\\b[^.;]{0,120}(?<![\\w-])${b}(?![\\w-])`, 'i');
  const arrow = new RegExp(`(?<![\\w-])${a}(?![\\w-])[^.;]{0,60}(?:->|→|=>|›|>)[^.;]{0,60}(?<![\\w-])${b}(?![\\w-])`, 'i');
  const backward = new RegExp(`(?<![\\w-])${b}(?![\\w-])[^.;]{0,120}\\b(?:after|depends?\\s+on|builds?\\s+on|follows?)\\b[^.;]{0,120}(?<![\\w-])${a}(?![\\w-])`, 'i');
  const orderedLists = [
    ...flat.matchAll(/\barchiv(?:e|ing)\s+(?:in\s+)?order\s*:[^.]*/gi),
    ...flat.matchAll(/\barchiv(?:e|ing)\b[^.]*\bin\s+that\s+order\b/gi),
  ];
  const inOrderedList = orderedLists.some(([phrase]) => {
    const firstAt = phrase.search(new RegExp(`(?<![\\w-])${a}(?![\\w-])`));
    const secondAt = phrase.search(new RegExp(`(?<![\\w-])${b}(?![\\w-])`));
    return firstAt !== -1 && secondAt !== -1 && firstAt < secondAt;
  });
  return forward.test(flat) || arrow.test(flat) || backward.test(flat) || inOrderedList;
}

/** Sections or full file text that match the given heading pattern. */
function matchingSectionText(headingPattern) {
  const matched = topSections(WITHOUT_FENCES).filter((s) => headingPattern.test(s.heading));
  return matched.map((s) => s.text).join('\n\n');
}

const SECTIONS = topSections(WITHOUT_FENCES);
const BLOCKS = blocksOf(WITHOUT_FENCES);

test('OpenSpec changes: every active change directory under openspec/changes/ is named in AGENTS.md', () => {
  const changes = activeChanges();
  assert.ok(changes.length > 0, 'openspec/changes/ has active changes');
  for (const change of changes) {
    assert.ok(hasTerm(WITHOUT_FENCES, change), `AGENTS.md names active OpenSpec change ${change}`);
  }
});

test('OpenSpec archive rule: base-spec change must be archived before dependent changes that modify its specs', () => {
  const changes = activeChanges();
  const deltas = readChangeDeltas(changes);
  const baseChange = 'add-codespaces-plugin';
  assert.ok(changes.includes(baseChange), `${baseChange} is present in openspec/changes/`);
  assert.equal(deltas.get(baseChange).modified.length, 0, `${baseChange} only adds base specs`);
  const dependents = changes.filter((name) => name !== baseChange && deltas.get(name).modified.length > 0);
  assert.ok(dependents.length > 0, 'there are dependent changes that modify base specs');

  const archiveBlocks = BLOCKS.filter((block) => /\barchiv(?:e|ed|ing)\b/i.test(block));
  const archiveText = archiveBlocks.join('\n');
  assert.ok(archiveBlocks.length > 0, 'AGENTS.md documents OpenSpec archiving');

  const baseInfoText = BLOCKS.filter((block) => hasTerm(block, baseChange)).join(' ');
  const baseRuleBlocks = archiveBlocks.filter((block) => hasTerm(block, baseChange));
  assert.ok(
    baseRuleBlocks.length > 0,
    `AGENTS.md names ${baseChange} in the OpenSpec archive rule`,
  );

  const baseRuleText = baseRuleBlocks.join(' ');
  assert.match(
    baseInfoText,
    /\bbase\s+specs?\b|\bcreates?\b[^.;]{0,50}\bspecs?\b|\bfirst\b[^.;]{0,40}\bspecs?\b/i,
    `AGENTS.md states that ${baseChange} creates the base specs`,
  );
  assert.ok(
    /\b(?:first|before|prior\s+to)\b/i.test(baseRuleText) ||
      dependents.every((dep) => statesBefore(archiveText, baseChange, dep)),
    `AGENTS.md states that ${baseChange} must be archived before dependent changes`,
  );
  assert.ok(
    /\bdependent\b|\bmodif(?:y|ies|ying)\b/i.test(baseRuleText) ||
      dependents.every((dep) => statesBefore(archiveText, baseChange, dep)),
    'AGENTS.md connects the archive rule to dependent changes that modify those specs',
  );
  for (const dep of dependents) {
    assert.ok(
      !statesBefore(archiveText, dep, baseChange),
      `AGENTS.md must not order ${dep} before ${baseChange}`,
    );
  }
});

test('OpenSpec archive order: overlapping dependent changes state plan-holds-24-hours before support-ghe-host', () => {
  const changes = activeChanges();
  if (!changes.includes('plan-holds-24-hours') || !changes.includes('support-ghe-host')) return;
  const deltas = readChangeDeltas(changes);
  const shared = deltas.get('plan-holds-24-hours').modified.filter((req) => deltas.get('support-ghe-host').modified.includes(req));
  assert.ok(shared.length > 0, 'plan-holds-24-hours and support-ghe-host both modify at least one requirement');

  const archiveText = BLOCKS.filter((block) => /\barchiv(?:e|ed|ing)\b/i.test(block)).join('\n');
  assert.ok(
    statesBefore(archiveText, 'plan-holds-24-hours', 'support-ghe-host'),
    `AGENTS.md orders plan-holds-24-hours before support-ghe-host (shared modified requirement: ${shared.join(', ')})`,
  );
  assert.ok(
    !statesBefore(archiveText, 'support-ghe-host', 'plan-holds-24-hours'),
    'AGENTS.md must not order support-ghe-host before plan-holds-24-hours',
  );
});

test('PR review rule: requires independent cross-company/different-provider review before merge, verified review record at merged head, and no self-approval', () => {
  const reviewBlocks = BLOCKS.filter(
    (block) => /\b(?:pull\s+requests?|PRs?)\b/i.test(block) && /\breview(?:ed|s|ing|er)?\b/i.test(block),
  );
  const reviewSections = SECTIONS.filter(
    (section) => /\b(?:pull\s+requests?|PRs?|review|merg(?:e|ing))\b/i.test(section.heading),
  );
  const text = [...new Set([...reviewSections.map((s) => s.text), ...reviewBlocks])].join('\n\n').replace(/\s+/g, ' ');
  assert.ok(text.length > 0, 'AGENTS.md has a pull-request review rule');

  assert.match(text, /\bmerg(?:e|ed|es|ing)\b/i, 'PR review rule applies before merging');
  assert.match(
    text,
    /\bindependent\b|\banother\s+(?:person|reviewer|session|agent)\b|\bsomeone\s+(?:else|other)\b|\bseparate\s+(?:reviewer|session|agent)\b/i,
    'PR review rule requires an independent reviewer',
  );
  assert.match(
    text,
    /\bcross[- ](?:company|provider|vendor)\b|\b(?:different|another|distinct|separate)[- ](?:model[- ])?(?:compan(?:y|ies)|providers?|vendors?)\b|\bnot\s+(?:(?:be\s+)?from|(?:be\s+)?by|use|using|with|share)?\s*(?:the|a)\s+same\s+(?:model[- ])?(?:company|provider|vendor)\b|\b(?:company|provider|vendor)\s+other\s+than\b/i,
    'PR review rule requires a cross-company / different-provider reviewer',
  );
  assert.match(text, /\bverif(?:y|ied|iable)\b/i, 'PR review rule requires a verified review');
  assert.match(text, /\brecord(?:ed|s)?\b/i, 'PR review rule requires a review record');
  assert.match(
    text,
    /\b(?:merged\s+head|head\s+(?:commit|SHA)|same\s+(?:head|commit|SHA)|at\s+(?:the\s+)?(?:merged\s+)?head|head\s+being\s+merged|commit\s+being\s+merged)\b/i,
    'PR review rule ties the verified review record to the merged head',
  );
  assert.match(
    text,
    /\b(?:no|never|without|forbids?|disallows?|prohibits?|must\s+not|cannot|can't)\b[^.]{0,30}\bself[- ]approv(?:al|ing|e)\b|\bself[- ]approv(?:al|e)\b[^.]{0,30}\b(?:not|never|forbidden|disallowed|prohibited|must\s+not|cannot|can't)\b|\b(?:no|never|do\s+not|don't|cannot|must\s+not)\b[^.]{0,30}\bapprove\s+(?:your|their|its|one's)\s+own\b/i,
    'PR review rule forbids self-approval',
  );
});

test('Tests rule: requires deterministic, event-driven tests with no sleeps/timing retries, clean teardown on interruption, and no weakened assertions', () => {
  const testsText = matchingSectionText(/\btests?\b/i).replace(/\s+/g, ' ');
  assert.ok(testsText.length > 0, 'AGENTS.md has a Tests section');

  assert.match(testsText, /\bdeterministic\b/i, 'Tests section requires deterministic tests');
  assert.match(
    testsText,
    /\bevent[- ]driven\b|\bwait(?:s|ing)?\s+(?:for|on)\s+events?\b|\bevents?\b[^.]{0,40}\b(?:instead|rather|not)\b[^.]{0,40}\b(?:time|sleep|clock|timer)/i,
    'Tests section requires event-driven tests',
  );
  assert.match(
    testsText,
    /\b(?:no|avoid|never|without|don't|do\s+not|not)\b[^.]{0,60}\b(?:wall[- ]clock\s+)?sleeps?\b|\bsleeps?\b[^.]{0,30}\b(?:forbidden|banned|avoided|not\s+allowed)\b/i,
    'Tests section forbids wall-clock sleeps',
  );
  assert.match(
    testsText,
    /\b(?:no|avoid|never|without|don't|do\s+not|not)\b[^.]{0,80}\b(?:(?:timing|timed|polling|sleep)(?:[- ]based)?[- ]?retr(?:y|ies)|retr(?:y|ies)\s+(?:loops?|on\s+time|with\s+delays?))\b|\b(?:timing|timed|polling|sleep)(?:[- ]based)?[- ]?retr(?:y|ies)\b[^.]{0,30}\b(?:forbidden|banned|avoided|not\s+allowed)\b/i,
    'Tests section forbids timing retries',
  );
  assert.match(
    testsText,
    /\bteardown\b|\bclean(?:ly|ing)?\s+up\b|\bcleanup\b|\btear(?:s|ing)?\s+down\b/i,
    'Tests section requires clean teardown',
  );
  assert.match(
    testsText,
    /\binterrupt(?:ed|ion|s)?\b|\bSIGINT\b|\bSIGTERM\b|\bsignal(?:s|ed)?\b|\bcancel(?:led|ed|lation)?\b|\babort(?:ed)?\b/i,
    'Tests section covers teardown on interruption',
  );
  assert.match(
    testsText,
    /\b(?:no|never|do\s+not|don't|without|not)\b[^.]{0,50}\b(?:weaken|loosen|relax)(?:ing|ed|s)?\b[^.]{0,50}\b(?:assertions?|checks?|tests?)\b/i,
    'Tests section forbids weakening assertions to reach green',
  );
});

test('Tests rule: preserves separate test authorship before implementation', () => {
  const testsText = matchingSectionText(/\btests?\b/i).replace(/\s+/g, ' ');
  assert.ok(testsText.length > 0, 'AGENTS.md has a Tests section');
  assert.match(
    testsText,
    /\btests?\b[^.]{0,60}\bbefore\b[^.]{0,30}\b(?:code|implementation)\b|\bwrite\s+tests?\s+before\b/i,
    'Tests section requires tests before implementation',
  );
  assert.match(
    testsText,
    /\b(?:someone\s+other|separate|independent|fresh\s+(?:agent\s+)?session|different\s+(?:person|author|session))\b/i,
    'Tests section requires separate test authorship',
  );
  assert.match(
    testsText,
    /\b(?:does\s+not|do\s+not|don't|must\s+not|never)\b[^.]{0,40}\b(?:change|edit|modify)\b[^.]{0,30}\b(?:them|the\s+tests?)\b|\b(?:implementer|code(?:'s)?\s+author|author\s+of\s+the\s+code)\b[^.]{0,50}\b(?:does\s+not|must\s+not|never)\b/i,
    'Tests section keeps the code author from editing the tests',
  );
});

test('Public-PR hygiene checklist: noreply author/committer email, no private paths/secrets/emails/internal identifiers, and guards kept intact', () => {
  const hygieneSections = SECTIONS.filter((s) => /\b(?:hygiene|public|pull\s+requests?|PRs?|limits?)\b/i.test(s.heading));
  const hygieneBlocks = BLOCKS.filter((b) => /\b(?:hygiene|noreply|public[- ]PR|public[- ]text|internal\s+identifiers?|committer)\b/i.test(b));
  const text = [...new Set([...hygieneSections.map((s) => s.text), ...hygieneBlocks])].join('\n\n').replace(/\s+/g, ' ');
  assert.ok(text.length > 0, 'AGENTS.md has public-PR hygiene rules');

  assert.match(text, /\bnoreply\b/i, 'hygiene checklist requires a GitHub noreply email');
  assert.match(text, /\bauthor\b/i, 'hygiene checklist covers the author email');
  assert.match(text, /\bcommitter\b/i, 'hygiene checklist covers the committer email');
  assert.match(
    text,
    /\b(?:no|never|without|exclude|strip|remove|keep\s+out)\b[^.]{0,120}\b(?:private|local|home|machine)\s+paths?\b/i,
    'hygiene checklist excludes private paths',
  );
  assert.match(
    text,
    /\b(?:no|never|without|exclude|strip|remove|keep\s+out)\b[^.]{0,120}\bsecrets?\b/i,
    'hygiene checklist excludes secrets',
  );
  assert.match(
    text,
    /\b(?:no|never|without|exclude|strip|remove|keep\s+out)\b[^.]{0,120}\b(?:personal\s+|private\s+)?(?:e-?mails?|mail\s+address(?:es)?)\b/i,
    'hygiene checklist excludes private/personal emails',
  );
  assert.match(
    text,
    /\b(?:no|never|without|exclude|strip|remove|keep\s+out)\b[^.]{0,120}\binternal\s+(?:identifiers?|names?|ids?|labels?)\b/i,
    'hygiene checklist excludes internal identifiers',
  );
  assert.match(
    text,
    /\b(?:keep|preserve|maintain|leave|do\s+not\s+(?:remove|break|weaken|drop))\b[^.]{0,80}\b(?:public[- ]text|copy|hygiene|text)\b[^.]{0,40}\b(?:guards?|checks?|tests?)\b/i,
    'hygiene checklist keeps existing public-text/copy/hygiene guards intact',
  );
});

test('Referenced test paths: every test/ or test-orca/ file path cited in AGENTS.md exists in the repository', () => {
  const refs = [...new Set([...AGENTS.matchAll(/(?<![\w/.-])((?:test|test-orca)\/[A-Za-z0-9._/-]*[A-Za-z0-9_-])(?![\w/*-])/g)].map((m) => m[1]))];
  for (const ref of refs) {
    const resolved = path.resolve(ROOT, ref);
    assert.ok(resolved.startsWith(`${ROOT}${path.sep}`), `referenced path stays inside repo: ${ref}`);
    const dir = path.dirname(resolved);
    const base = path.basename(resolved);
    assert.ok(
      fs.existsSync(dir) && fs.readdirSync(dir).includes(base),
      `AGENTS.md references missing path: ${ref}`,
    );
  }
});

test('Public-repo safety: AGENTS.md contains no local absolute home paths or non-noreply email addresses', () => {
  assert.doesNotMatch(
    AGENTS,
    /(?<![A-Za-z0-9_])\/(?:Users|Volumes|home)\//,
    'AGENTS.md must not contain local absolute home or volume paths',
  );
  assert.doesNotMatch(
    AGENTS,
    /[A-Za-z]:\\Users\\/,
    'AGENTS.md must not contain Windows user home paths',
  );

  const imageExt = /\.(?:png|jpe?g|webp|svg|gif)$/i;
  const emails = [...AGENTS.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)]
    .map((m) => m[0])
    .filter((value) => !imageExt.test(value));
  for (const email of emails) {
    assert.match(
      email,
      /@(?:users\.)?noreply\.github\.com$/i,
      `AGENTS.md contains a non-noreply email address: ${email}`,
    );
  }
});
