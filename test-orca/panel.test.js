// Issue 7, task 7.2: what a person sees in the panel and what a click does (specs agent-tools, "A small
// panel", "Clear errors"; time-and-cost, "Cost is told"; template, "Desktop and Chrome are options").
// Run by `orca plugin test`, like worker.test.js: Orca's own runtime draws the panel here, and its host
// refuses what Orca refuses. The worker is made up, but for the last test. How the worker answers for real
// is tested in test/panel-worker.test.js. Issue 41: the look, and the words that go with it.
// Issue 43: every day only the Codespaces; what is needed once stands behind "Settings".
import { afterEach, assert, beforeEach, hostError, mockHost, mount, mountWorker, test } from 'orca/testing';
import { mock } from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TZ = 'Asia/Tokyo'; // the person lives here, 9 hours before UTC
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const PASSWORD = 'q7RtZ2mK';
const ADDRESS = 'http://127.0.0.1:46080/vnc.html';
const MAKE_ONE = 'Make a Codespace for <owner/repository>.';
const ERROR = { what: 'Made up: it was refused.', state: 'Nothing was changed.', next: 'Try it again later.' };

const on = (more = {}) => ({
  name: 'hello-x5v7wq9r', title: 'hello world', repository: 'octo-person/hello', state: 'on', bot: 'Ranger',
  since: '2026-12-23T08:50:00.000Z', isEstimate: false, endsAt: '2026-12-23T14:34:00.000Z', deletesAt: null,
  cost: { onMs: 14 * HOUR, unseenMs: 0, dollars: 2.52, storagePerGbMonth: 0.07 }, hasDesktop: true, desktop: null, problems: [], outcome: null, ...more,
});
const off = (more = {}) => on({ name: 'docs-x5v7wq9r', title: 'docs site', state: 'off', since: null, endsAt: null, deletesAt: '2027-01-21T20:00:00.000Z', ...more });

let panel;
let useRealTime;
beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
  useRealTime = () => mock.timers.reset();
});
afterEach(async () => {
  await panel?.unmount();
  panel = undefined;
  useRealTime();
});

/**
 * A worker with these Codespaces: it notes what it is asked, `busy` is what is under way, and `outcomes` what became
 * of the last click at each, as with the real one.
 */
function makeWorker(codespaces, more = {}) {
  const worker = { codespaces, others: [], githubHost: 'github.com', pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, busy: {}, outcomes: {}, asked: [], ...more };
  const forget = (name) => { worker.outcomes = { ...worker.outcomes, [name]: undefined }; };
  const answers = {
    overview: () => ({
      at: worker.at ?? new Date().toISOString(), githubHost: worker.githubHost, pricesReadOn: worker.pricesReadOn, storagePerGbMonth: worker.storagePerGbMonth, others: worker.others, busy: worker.busy,
      codespaces: worker.codespaces.map((one) => ({ ...one, outcome: worker.outcomes[one.name] ?? null })),
    }),
    act({ name, what }) {
      worker.busy = { ...worker.busy, [name]: what };
      forget(name);
      return { begun: true };
    },
    dismiss({ name }) {
      forget(name);
      return { dismissed: true };
    },
    password: () => ({ password: PASSWORD }),
    yeses: () => ({ yeses: [{ what: 'deleted', name: 'old-x5v7wq9r', words: 'yes, throw it away', at: '2026-12-20T19:02:00.000Z' }] }),
    bots: () => ({ bots: [{ id: 'bot-1', name: 'Ranger' }, { id: 'bot-2', name: 'Scout' }] }),
    tools: ({ what }) => ({ hasTools: what === 'give', isOwn: what === 'give' }),
    hosts: () => ({ githubHost: worker.githubHost, hosts: [{ host: worker.githubHost, signedIn: true, state: 'success' }] }),
    'switch-host': ({ githubHost }) => {
      worker.githubHost = githubHost;
      return { githubHost };
    },
    ...more.answers,
  };
  const requests = Object.fromEntries(Object.keys(answers).map((name) => [name, (input) => {
    worker.asked.push([name, input]);
    return (worker.answers?.[name] ?? answers[name])(input);
  }]));
  worker.host = mockHost({ requests });
  worker.count = (name) => worker.asked.filter(([asked]) => asked === name).length;
  worker.of = (name) => worker.asked.filter(([asked]) => asked === name).map(([, input]) => input);
  /** The end of an act at the first one, with no panel there. */
  worker.ends = ({ address, ...payload }) => {
    const [{ name }] = worker.codespaces;
    const outcome = { at: new Date().toISOString(), notices: [], ...payload };
    worker.busy = {};
    if (outcome.notices.length > 0 || outcome.error || outcome.agents) worker.outcomes = { ...worker.outcomes, [name]: outcome };
  };
  /** The same as the worker posts it to a panel. */
  worker.acted = async (payload) => {
    worker.ends(payload);
    await panel.post('acted', { name: worker.codespaces[0].name, notices: [], ...payload });
  };
  return worker;
}

/** Loaded for each test, so that each says it when the panel is not there. */
async function show(worker) {
  panel = await mount(await import('../panel.tsx'), { host: worker.host });
  return panel;
}
/** Nothing went wrong that Orca would show, drop or refuse. */
function isWell() {
  assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []]);
}
const all = () => panel.findAll({}).length && JSON.stringify(panel.tree());
const inside = (parent, element) => !parent || element.path.startsWith(`${parent.path}/`);
/** The words in a part of the tree, as the kit puts them together: without the label of a bar. */
const textIn = (node) => (typeof node === 'string' ? node : [node.props.title, node.props.description, ...(node.props.items ?? []).flatMap(({ label, value }) => [label, value]), ...node.children.map(textIn)].join(' ').replace(/\s+/g, ' ').trim());
/** Each element in order, with those around others. `findAll` gives only the innermost. */
const every = () => {
  const found = [];
  const visit = (node, path) => {
    found.push({ type: node.type, props: node.props, path, text: textIn(node) });
    node.children.forEach((child, i) => typeof child !== 'string' && visit(child, `${path}/${child.key ?? `#${i}`}`));
  };
  const tree = panel.drawnTree();
  visit(tree, tree.key ?? '#0');
  return found;
};
const frames = () => every().filter(({ type, props }) => type === 'Box' && props.border);
/** The frame of one Codespace. */
const cardOf = (title) => frames().find((one) => one.text.includes(title)) ?? assert.fail(`no framed box for ${title}: ${all()}`);
/** The bars in a card: the label and the value of each. */
const bars = (title) => panel.findAll({ type: 'Progress' }).filter((one) => inside(cardOf(title), one)).map(({ props }) => [props.label, props.value]);
/** All that a person reads in a card, with the words at its bar. */
const said = (title) => [cardOf(title).text, ...bars(title).map(([label]) => label)].join(' ');
const factItems = (title) => {
  const [list, ...more] = panel.findAll({ type: 'KeyValue' }).filter((one) => inside(cardOf(title), one));
  assert.deepEqual([Boolean(list), more.length], [true, 0], `one list of facts for ${title}`);
  return list.props.items;
};
/** Its facts, in order. */
const facts = (title) => factItems(title).map(({ label, value }) => `${label}: ${value}`.replace(/\s/g, ' '));
const nameOf = ({ text, label }) => text || label;
/** The names of the buttons, in order. In a card: of this one. */
const buttons = (title) => panel.findAll({ role: 'button' }).filter((one) => inside(title && cardOf(title), one)).map(nameOf);
const press = (name) => panel.press(panel.findAll({ role: 'button' }).find((one) => nameOf(one) === name) ?? assert.fail(`no button "${name}" among ${buttons()}`));
/** What stands in the fields that a person can select. One for a secret would show dots. */
const fields = (title) => panel.findAll({ role: 'textbox' }).filter((one) => one.props.type !== 'password' && inside(title && cardOf(title), one)).map((one) => panel.valueOf(one));
const pass = async (ms) => {
  mock.timers.tick(ms);
  await panel.settled();
};
/** For what happens while an answer is still held: each act of the kit waits for all answers, so it is not awaited then. */
const soon = async (act, ms = 0) => {
  const done = act?.();
  if (ms > 0) mock.timers.tick(ms);
  for (let i = 0; i < 10; i += 1) {
    void panel.settled();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { done }; // in an object, so that it is not awaited here
};
/** Each question of this name gets an answer only when the test gives it: `held[0].resolve(answer)`. */
const hold = (worker, name) => {
  const held = [];
  worker.answers = { ...worker.answers, [name]: () => { held.push(Promise.withResolvers()); return held.at(-1).promise; } };
  return held;
};
const textsOf = (parent) => panel.findAll({ type: 'Text' }).filter((one) => inside(parent, one)).map(({ text }) => text);
const isMuted = (parent, words) => assert.ok(panel.findAll({ type: 'Text' }).some((one) => inside(parent, one) && one.text === words && one.props.muted), `muted "${words}" in: ${parent.text}`);
const has = (text, ...parts) => { for (const part of parts) assert.ok(part instanceof RegExp ? part.test(text) : text.includes(part), `${part} in: ${text}`); };
const hasNot = (text, ...parts) => { for (const part of parts) assert.ok(!(part instanceof RegExp ? part.test(text) : text.includes(part)), `no ${part} in: ${text}`); };
const badges = (title) => panel.findAll({ type: 'Badge' }).filter((one) => inside(cardOf(title), one)).map(({ text }) => text);
/** The frames of those made elsewhere: the ones without facts. Of each its name, its state, the tone of the state, whether the name is cut at one line, and all its texts. */
const elsewhere = () => frames().filter((frame) => !every().some((one) => one.type === 'KeyValue' && inside(frame, one))).map((frame) => {
  const [row, ...moreRows] = panel.findAll({ type: 'Row' }).filter((one) => inside(frame, one));
  const [[name, ...moreNames], [state, ...moreStates]] = ['Text', 'Badge'].map((type) => panel.findAll({ type }).filter((one) => row && inside(row, one)));
  assert.deepEqual([moreRows, moreNames, moreStates], [[], [], []], 'one line with one name and one state');
  return [name?.text, state?.text, state?.props.tone, Boolean(name?.props.truncate), textsOf(frame)];
});
const NOT_OURS = 'Not made by this plugin';
/** One that is on, or starts or stops, as `elsewhere` gives it. */
const WORDS_OF = { on: ['On', 'success'], starting: ['Starting', 'accent'], stopping: ['Stopping', 'accent'] };
const shownElsewhere = (name, state = 'on') => [name, ...WORDS_OF[state], false, [name, NOT_OURS]];
const headings = () => panel.findAll({ type: 'Heading' }).map(({ text }) => text);
const HOST = 'GitHub host';
const BOTS = 'Which bots may use the plugin';
const APPROVALS = 'Your approvals';
/** One of the three parts of Settings: the frame with this title. */
const part = (title) => frames().find((frame) => panel.findAll({ type: 'Heading' }).some((one) => inside(frame, one) && one.text === title && one.props.level === 2)) ?? assert.fail(`no part "${title}": ${all()}`);
const partText = (title) => part(title).text.replace(/\s/g, ' ');
const spinnersIn = (title) => panel.findAll({ type: 'Spinner' }).filter((one) => inside(part(title), one)).length;
const choice = () => panel.findAll({ role: 'combobox' }).find((one) => inside(part(BOTS), one)) ?? panel.find({ role: 'radiogroup' }) ?? assert.fail(`no choice of a bot: ${all()}`);
const hostChoice = () => panel.findAll({ role: 'combobox' }).find((one) => inside(part(HOST), one)) ?? null;
const hostButtons = () => panel.findAll({ role: 'button' }).filter((one) => inside(part(HOST), one)).map(nameOf);
const hasNoTextInput = () => assert.deepEqual(
  [panel.findAll({ role: 'textbox' }), every().filter(({ type }) => ['Input', 'Textarea'].includes(type))],
  [[], []],
  'no text input in Settings',
);
/** The button in the empty list. */
const CHOOSE = 'Choose which bot may use the plugin';
const isInSettings = () => assert.deepEqual([headings(), frames().length], [['Settings', HOST, BOTS, APPROVALS], 3]);
const isEveryday = () => assert.deepEqual(headings(), ['Codespaces']);
const SINCE_NOT_KNOWN = 'Since when it is on is not known. GitHub stops it 12 hours after its start.';

// ---- What it shows

test('one that is on and one that is off: state, repository, bot, time and cost, in the time of the person', async () => {
  await show(makeWorker([on(), off()]));
  isWell();
  has(cardOf('hello world').text, 'octo-person/hello');
  assert.deepEqual(facts('hello world'), ['Bot: Ranger', 'Stops by: 11:34 PM', 'This month: 14 h · about $2.52']);
  assert.deepEqual(bars('hello world').map(([label]) => label), ['On for 3 h 10 min of 12 h at most']);
  hasNot(said('hello world'), '14:34', '2:34', /not counted/i, /undefined|null|NaN|\[object/);
  assert.deepEqual([badges('hello world'), buttons('hello world')], [['On'], ['Open project', 'Stop', 'Open desktop', 'Show password']]);

  assert.deepEqual(facts('docs site'), ['Bot: Ranger', 'Deleted on: Jan 22, 2027, unless started', 'This month: 14 h · about $2.52']);
  hasNot(said('docs site'), 'On for', /\b21\b/, /undefined|null|NaN|\[object/);
  assert.deepEqual([badges('docs site'), buttons('docs site')], [['Off'], ['Start']]);
});

test('the other states have a word and no button; only one that has no desktop for sure offers none', async () => {
  const states = [['starting', 'Starting'], ['stopping', 'Stopping'], ['not-known', 'Not known']];
  await show(makeWorker([
    ...states.map(([state], i) => on({ name: `made-up-${i}`, title: `number ${i}`, state, since: null, endsAt: null, repository: null, bot: null })),
    on({ name: 'plain', title: 'plain one', hasDesktop: false }), on({ name: 'unclear', title: 'unclear one', hasDesktop: null }),
  ]));
  states.forEach(([, word], i) => {
    assert.deepEqual([badges(`number ${i}`), buttons(`number ${i}`)], [[word], []]);
    hasNot(said(`number ${i}`), /undefined|null|NaN|Invalid/);
  });
  assert.deepEqual(buttons('plain one'), ['Open project', 'Stop']);
  assert.deepEqual(buttons('unclear one'), ['Open project', 'Stop', 'Open desktop', 'Show password']);
  isWell();
});

test('what is not sure is told: an estimated time, hours that nobody watched, a price that is not known', async () => {
  const cost = on().cost;
  await show(makeWorker([
    on({ name: 'a', title: 'the sure one', cost: { ...cost, unseenMs: 59_000 } }), on({ name: 'b', title: 'the estimated one', isEstimate: true }),
    on({ name: 'c', title: 'the unwatched one', cost: { ...cost, unseenMs: 26 * HOUR } }), on({ name: 'd', title: 'the odd one', cost: { ...cost, dollars: null } }),
  ]));
  const abouts = (title) => said(title).match(/\babout\b/gi).length;
  assert.equal(abouts('the sure one'), 1, 'the cost alone');
  assert.equal(abouts('the estimated one'), 3, 'the bar and the end too');
  hasNot(cardOf('the sure one').text, /not counted/i);
  has(cardOf('the unwatched one').text, 'about $2.52', /26 h/, /not counted/i);
  assert.equal(facts('the odd one').at(-1), 'This month: 14 h · price not known');
  hasNot(cardOf('the odd one').text, /null|NaN|0\.00|\$/);
});

test('one that began after the time of the answer, by another clock, is on for 0 minutes and not for less', async () => {
  const since = new Date(NOW + 5 * MINUTE).toISOString();
  await show(makeWorker([on({ since }), on({ name: 'b', title: 'the estimated one', since, isEstimate: true })]));
  assert.deepEqual(bars('hello world'), [['On for 0 min of 12 h at most', 0]]);
  assert.deepEqual(bars('the estimated one'), [['On for about 0 min of 12 h at most', 0]]);
  isWell();
});

test('the exact words where others were misread', async () => {
  const worker = makeWorker([on({ desktop: { address: ADDRESS }, cost: { ...on().cost, unseenMs: 26 * HOUR } })], { answers: { tools: () => ({ hasTools: true, isOwn: false }) } });
  await show(worker);
  has(cardOf('hello world').text, 'Not watched for 26 h (for example while this computer was off): not counted.');
  const field = panel.findAll({ role: 'textbox' }).find((one) => panel.valueOf(one) === ADDRESS);
  assert.equal(field.label, 'Ready. Click Open in the browser, or copy this address');
  await press('Settings');
  isMuted(part(APPROVALS), 'Your yes to the last 20 Codespaces that were made, resized or deleted.');
  await panel.select(choice(), 'bot-1');
  has(partText(BOTS), 'This bot has the tools from the settings of your agent tool, so take them out there.');
  hasNot(buttons().join(), 'Take them back', 'Give the tools');
  isWell();
});

test('each problem with what the person can do, one made elsewhere that is on, and at the end where the real bill is', async () => {
  const problems = [
    { code: 'not-kept', text: 'Made up: it may stop.', next: 'Leave this computer on and connected while agents work there.' }, { code: 'no-bot', text: 'Made up: it has no bot.', next: 'Tell a bot to take it.' },
  ];
  await show(makeWorker([on({ problems, bot: null })], { others: [{ name: 'elsewhere-1', state: 'on' }, { name: 'elsewhere-2', state: 'not-known' }] }));
  isWell();
  const { text } = cardOf('hello world');
  has(text, ...problems.flatMap(({ text: said, next }) => [said, next]));
  assert.deepEqual(elsewhere(), [shownElsewhere('elsewhere-1')]);
  hasNot(all(), 'elsewhere-2');
  assert.deepEqual(buttons().filter((name) => name === 'Stop').length, 1, 'no button for those');
  assert.equal(textsOf().at(-1), 'Estimates, before free hours. Your real bill');
  isMuted(every()[0], 'Estimates, before free hours. Your real bill');
  assert.deepEqual(panel.findAll({ type: 'Link' }).map(({ text: words, props }) => [words, props.href]), [['Your real bill', 'https://github.com/settings/billing']]);
});

test('there is none, or only ones made elsewhere: the title says which, the sentence for the bot stands in a field, to be copied, and under it a button that opens Settings', async () => {
  for (const [states, title, shown] of [[[], 'No Codespace yet', []], [['off', 'not-known'], 'The plugin has made no Codespace yet', []], [['off', 'on'], 'The plugin has made no Codespace yet', ['elsewhere-1']]]) {
    const worker = makeWorker([], { others: states.map((state, i) => ({ name: `elsewhere-${i}`, state })) });
    await show(worker);
    isWell();
    const [list, ...more] = every().filter(({ type }) => type === 'EmptyState');
    assert.deepEqual([list?.props.title, list?.props.description, more], [title, 'Tell your bot what you want:', []]);
    assert.deepEqual(fields(), [MAKE_ONE]);
    assert.deepEqual(every().filter((one) => inside(list, one) && ['Textarea', 'Button', 'Text'].includes(one.type)).map(({ type, text, props }) => [type, text, props.variant, props.tone]), [['Textarea', '', undefined, undefined], ['Button', CHOOSE, 'outline', undefined]]);
    assert.deepEqual(buttons(), ['Look again', 'Settings', CHOOSE]);
    // The frames are only of those made elsewhere, and stand below the list.
    assert.deepEqual(elsewhere(), shown.map((name) => shownElsewhere(name)));
    assert.deepEqual(every().filter((one) => one.type === 'EmptyState' || frames().some(({ path }) => path === one.path)).map(({ type }) => type), ['EmptyState', ...shown.map(() => 'Box')]);
    hasNot(all(), 'This month', 'Estimates', 'Your real bill');

    const before = worker.asked.length;
    await press(CHOOSE);
    isInSettings();
    assert.deepEqual(worker.asked.slice(before).map(([name]) => name).sort(), ['bots', 'hosts', 'yeses'], 'and nothing else');
    isWell();
    await panel.unmount();
  }
});

/** The lines of a text in a field where so many characters fit in one. A word wraps whole. */
const linesOf = (text, width) => text.split(' ').reduce((lines, word) => {
  const longer = lines.length > 0 ? `${lines.at(-1)} ${word}` : word;
  return lines.length > 0 && longer.length <= width ? [...lines.slice(0, -1), longer] : [...lines, word];
}, []);

test('the sentence for the bot can be read whole in a sidebar of usual width, and selected', async () => {
  await show(makeWorker([]));
  const [field, ...more] = panel.findAll({ type: 'Textarea' });
  assert.deepEqual([panel.valueOf(field), more], [MAKE_ONE, []]);
  // Measured at 349 px: at least so many characters fit in a line in the empty list.
  const lines = linesOf(MAKE_ONE, 24);
  assert.ok(field.props.rows >= lines.length, `${field.props.rows} rows for ${lines.length} lines: ${MAKE_ONE}`);
  assert.ok(!field.disabled, 'it can be selected');
  isWell();
});

// ---- How it looks (issue 41)

test('the page and Settings: all of it is in one box of at most 640 pixels, and no box in it is too wide for a sidebar of 349', async () => {
  await show(makeWorker([on(), off()], { others: [{ name: 'elsewhere-1', state: 'on' }] }));
  for (const go of [isEveryday, async () => { await press('Settings'); isInSettings(); }]) {
    await go();
    const [page, ...more] = every().filter(({ type, props }) => type === 'Box' && props.maxWidth === 640);
    assert.ok(page && more.length === 0, `one box of 640: ${all()}`);
    assert.ok(!page.props.border, 'it has no frame');
    assert.deepEqual(every().filter((one) => one.path !== page.path && !inside(page, one) && !inside(one, page)).map(({ type, text }) => [type, text]), []);
    assert.deepEqual(every().filter(({ props }) => [props.width, props.minWidth].some((width) => typeof width === 'number' && width > 349)), []);
  }
  isWell();
});

test('one frame for each Codespace with all that belongs to it, one below them for each that is on and made elsewhere, and none in another', async () => {
  await show(makeWorker([on({ desktop: { address: ADDRESS } }), off({ repository: 'octo-person/docs' })], { others: [{ name: 'elsewhere-1', state: 'on' }] }));
  await press('Show password');
  const all3 = frames();
  assert.deepEqual(all3.map((frame) => ['hello world', 'docs site', 'elsewhere-1'].map((name) => frame.text.includes(name))), [[true, false, false], [false, true, false], [false, false, true]]);
  assert.deepEqual(all3.filter((one) => all3.some((other) => inside(other, one))), []);
  assert.deepEqual(every().filter(({ type }) => type === 'Card'), []);
  assert.deepEqual([fields('hello world'), fields('docs site'), fields('elsewhere-1')], [[ADDRESS, PASSWORD], [], []]);
  hasNot(cardOf('hello world').text, 'octo-person/docs');
  has(cardOf('docs site').text, 'octo-person/docs');
  isWell();
});

test('the frame of a Codespace has space at its edge on all four sides, and less than the 24 pixels of a Card', async () => {
  const PIXELS = { none: 0, xs: 4, sm: 8, md: 12, lg: 16 };
  await show(makeWorker([on(), off()], { others: [{ name: 'elsewhere-1', state: 'on' }] }));
  for (const title of ['hello world', 'docs site', 'elsewhere-1']) {
    const { padding = 'none', paddingX = padding, paddingY = padding } = cardOf(title).props;
    for (const space of [paddingX, paddingY]) assert.ok(PIXELS[space] > 0 && PIXELS[space] < 24, `${title}: left and right ${paddingX}, top and bottom ${paddingY}`);
  }
});

test('the title and under it the repository, each whole and cut at one line by Orca, also when it is long or not known', async () => {
  const [title, repository] = ['a long title '.repeat(20).trim(), `octo-person/${'long-'.repeat(20)}name`];
  await show(makeWorker([on({ title, repository }), off({ repository: null })]));
  for (const [name, words] of [[title, repository], ['docs site', 'repository not known']]) {
    const lines = panel.findAll({ type: 'Text' }).filter((one) => inside(cardOf(name), one)).slice(0, 2);
    assert.deepEqual(lines.map(({ text, props }) => [text, props.truncate]), [[name, true], [words, true]]);
    assert.deepEqual([lines[0].props.weight, lines[1].props.muted], ['semibold', true]);
  }
});

test('the bar: how long each one is on, as its part of 12 hours, never under 0 or over 100', async () => {
  const since = (hours) => new Date(NOW - hours * HOUR).toISOString();
  const cases = [
    ['just begun', { since: since(0) }, 'On for 0 min of 12 h at most', 0],
    ['three hours', { since: since(3) }, 'On for 3 h of 12 h at most', 25],
    ['nine hours or so', { since: since(9), isEstimate: true }, 'On for about 9 h of 12 h at most', 75],
    ['at its end', { since: since(12) }, 'On for 12 h of 12 h at most', 100],
    ['past its end', { since: since(14) }, 'On for 14 h of 12 h at most', 100],
  ];
  await show(makeWorker(cases.map(([title, more]) => on({ name: title, title, ...more }))));
  for (const [title, , label, value] of cases) {
    assert.deepEqual(bars(title), [[label, value]]);
    hasNot(cardOf(title).text, SINCE_NOT_KNOWN);
  }
  isWell();
});

test('no bar when the start or the end is not known, but a sentence; neither of them when it is not on', async () => {
  await show(makeWorker([
    on({ name: 'a', title: 'no start', since: null }), on({ name: 'b', title: 'no end', endsAt: null }), on({ name: 'c', title: 'neither one', since: null, endsAt: null }),
    ...['off', 'starting', 'stopping', 'not-known'].map((state) => on({ name: state, title: `it is ${state}`, state })),
  ]));
  const seen = (title) => [bars(title), textsOf(cardOf(title)).filter((text) => text === SINCE_NOT_KNOWN).length];
  for (const title of ['no start', 'no end', 'neither one']) assert.deepEqual(seen(title), [[], 1], title);
  for (const state of ['off', 'starting', 'stopping', 'not-known']) assert.deepEqual(seen(`it is ${state}`), [[], 0], state);
  isWell();
});

test('the facts of each state, in order; what is not known is said in words', async () => {
  const cost = (more) => ({ ...on().cost, ...more });
  const deletesAt = '2026-12-24T02:00:00.000Z';
  const cases = [
    [on({ isEstimate: true }), ['Bot: Ranger', 'Stops by: about 11:34 PM', 'This month: 14 h · about $2.52']],
    // Tomorrow where the person is, today in UTC.
    [on({ endsAt: '2026-12-23T16:30:00.000Z', cost: cost({ onMs: 5.5 * HOUR, dollars: 0.9 }) }), ['Bot: Ranger', 'Stops by: Dec 24, 1:30 AM', 'This month: 5 h 30 min · about $0.90']],
    [on({ bot: null, since: null, endsAt: null, cost: cost({ dollars: null }) }), ['Bot: no bot', 'Stops by: time not known', 'This month: 14 h · price not known']],
    [off({ bot: 'Scout', deletesAt, cost: cost({ onMs: 0, dollars: 0 }) }), ['Bot: Scout', 'Deleted on: Dec 24, 2026, unless started', 'This month: 0 min · about $0.00']],
    [off({ bot: null, deletesAt: null }), ['Bot: no bot', 'Deleted on: date not known', 'This month: 14 h · about $2.52']],
    ...['starting', 'stopping', 'not-known'].map((state) => [on({ state, deletesAt }), ['Bot: Ranger', 'This month: 14 h · about $2.52']]),
  ];
  await show(makeWorker(cases.map(([one], i) => ({ ...one, name: `made-up-${i}`, title: `number ${i}` }))));
  cases.forEach(([, expected], i) => assert.deepEqual(facts(`number ${i}`), expected));
  isWell();
});

test('the date of the deletion has the warning tone when it is less than three days after the time of the answer, and no other fact has a tone', async () => {
  const THREE_DAYS = 72 * HOUR;
  for (const at of [NOW, NOW - HOUR, NOW + HOUR]) { // the clock of the worker's answer counts, not the one of the panel
    const deleted = (title, ms) => off({ name: title, title, deletesAt: new Date(at + ms).toISOString() });
    await show(makeWorker([
      deleted('just under', THREE_DAYS - 1), deleted('exactly', THREE_DAYS), deleted('just over', THREE_DAYS + 1), deleted('overdue', -HOUR),
      off({ name: 'no date', title: 'no date', bot: null, deletesAt: null, cost: { ...on().cost, dollars: null } }),
      on({ name: 'nearly over', title: 'nearly over', endsAt: new Date(at + MINUTE).toISOString() }),
    ], { at: new Date(at).toISOString() }));
    const tones = (title) => factItems(title).filter(({ tone }) => tone !== undefined).map(({ label, tone }) => [label, tone]);
    for (const title of ['just under', 'overdue']) assert.deepEqual(tones(title), [['Deleted on', 'warning']], title);
    for (const title of ['exactly', 'just over', 'no date', 'nearly over']) assert.deepEqual(tones(title), [], title);
    await panel.unmount();
  }
});

test('the time that nobody watched stands muted under the facts, from one minute on, also for one that is off', async () => {
  const unwatched = (title, unseenMs) => on({ name: title, title, cost: { ...on().cost, unseenMs } });
  await show(makeWorker([unwatched('one second less', MINUTE - 1_000), unwatched('a minute', MINUTE), unwatched('more than a day', 26 * HOUR), off({ cost: { ...on().cost, unseenMs: 5 * HOUR } })]));
  hasNot(cardOf('one second less').text, /not watched/i, /not counted/i);
  for (const [title, long] of [['a minute', '1 min'], ['more than a day', '26 h'], ['docs site', '5 h']]) {
    const words = `Not watched for ${long} (for example while this computer was off): not counted.`;
    isMuted(cardOf(title), words);
    const parts = every().filter((one) => inside(cardOf(title), one) && (one.type === 'KeyValue' || (one.type === 'Text' && one.text === words)));
    assert.deepEqual(parts.map(({ type }) => type), ['KeyValue', 'Text']);
  }
});

test('one button at most stands out: "Start", or "Open project"; "Stop" and "Open in the browser" have a frame, the others are quiet', async () => {
  const looks = (title) => panel.findAll({ role: 'button' }).filter((one) => inside(cardOf(title), one))
    .map((one) => [nameOf(one), one.props.variant === 'solid' && one.props.tone === 'accent' ? 'stands out' : one.props.variant]);
  const cases = [
    [off(), [['Start', 'stands out']]],
    [on(), [['Open project', 'stands out'], ['Stop', 'outline'], ['Open desktop', 'ghost'], ['Show password', 'ghost']]],
    [on({ desktop: { address: ADDRESS } }), [['Open project', 'stands out'], ['Stop', 'outline'], ['Open in the browser', 'outline'], ['Show password', 'ghost']]],
    [on({ hasDesktop: false }), [['Open project', 'stands out'], ['Stop', 'outline']]],
  ];
  const asked = { name: 'asked', title: 'the asked one' };
  const outcomes = { asked: { at: new Date(NOW).toISOString(), notices: [], agents: [{ key: 'one', name: 'Mend the login' }] } };
  await show(makeWorker([...cases.map(([one], i) => ({ ...one, name: `made-up-${i}`, title: `number ${i}` })), on(asked)], { outcomes }));
  cases.forEach(([, expected], i) => assert.deepEqual(looks(`number ${i}`), expected));
  assert.ok(buttons('the asked one').includes('Stop anyway'));
  assert.deepEqual(looks('the asked one').filter(([, look]) => look === 'stands out'), [['Open project', 'stands out']]);
  isWell();
});

test('what is made elsewhere is shown, with its state, while it is on, starts or stops, because then it costs money, and not when it is off or not known', async () => {
  // A person tells such a name to a bot, so it wraps and is not cut.
  const long = 'made-up-codespace-2026-01-01-0x0x0x0x0x0x';
  const others = [{ name: 'is-off', state: 'off' }, { name: long, state: 'on' }, { name: 'is-starting', state: 'starting' }, { name: 'is-stopping', state: 'stopping' }, { name: 'is-not-known', state: 'not-known' }, { name: 'elsewhere-1', state: 'on' }];
  const worker = makeWorker([on(), off()], { others });
  await show(worker);
  const shown = [[long, 'on'], ['is-starting', 'starting'], ['is-stopping', 'stopping'], ['elsewhere-1', 'on']];
  assert.deepEqual(elsewhere(), shown.map(([name, state]) => shownElsewhere(name, state)));
  hasNot(all(), 'is-off', 'is-not-known');
  assert.deepEqual(frames().map(({ text }) => ['hello world', 'docs site', ...shown.map(([name]) => name)].findIndex((name) => text.includes(name))), [0, 1, 2, 3, 4, 5], 'below those of the plugin');
  isMuted(cardOf(long), NOT_OURS);
  assert.deepEqual(shown.map(([name]) => buttons(name)), [[], [], [], []]);
  hasNot(cardOf('hello world').text, NOT_OURS);

  worker.others = others.map((one) => ({ ...one, state: one.name === 'is-off' ? 'on' : 'off' }));
  await pass(MINUTE);
  assert.deepEqual(elsewhere(), [shownElsewhere('is-off')]);
  isWell();
});

test('each state has its word and its tone', async () => {
  const states = [['on', 'On', 'success'], ['off', 'Off', 'neutral'], ['starting', 'Starting', 'accent'], ['stopping', 'Stopping', 'accent'], ['not-known', 'Not known', 'warning']];
  await show(makeWorker(states.map(([state]) => on({ name: state, title: `it is ${state}`, state }))));
  for (const [state, word, tone] of states) {
    const shown = panel.findAll({ type: 'Badge' }).filter((one) => inside(cardOf(`it is ${state}`), one));
    assert.deepEqual(shown.map(({ text, props }) => [text, props.tone]), [[word, tone]]);
  }
  isWell();
});

test('at the end of Settings stands the whole note on the prices, with the date and the price of storage that the worker gives at the top of its answer; also when there is no Codespace yet', async () => {
  const cost = { ...on().cost, storagePerGbMonth: 0.05 }; // what a Codespace says counts not for the note
  for (const [codespaces, pricesReadOn, storagePerGbMonth, others, note] of [
    [[on()], '2026-12-22', 0.07, [], "Estimates at GitHub's prices of Dec 22, 2026, before free hours. Storage: $0.07 a month for each GB, also while off."],
    [[on({ cost })], '2027-02-03', 0.09, [], "Estimates at GitHub's prices of Feb 3, 2027, before free hours. Storage: $0.09 a month for each GB, also while off."],
    [[], '2026-12-22', 0.07, [], "Estimates at GitHub's prices of Dec 22, 2026, before free hours. Storage: $0.07 a month for each GB, also while off."],
    [[], '2027-02-03', 0.11, [{ name: 'elsewhere-1', state: 'on' }], "Estimates at GitHub's prices of Feb 3, 2027, before free hours. Storage: $0.11 a month for each GB, also while off."],
  ]) {
    await show(makeWorker(codespaces, { pricesReadOn, storagePerGbMonth, others }));
    hasNot(textsOf().join(' '), "GitHub's prices", 'Storage', '2026, before', '2027');
    await press('Settings');
    isInSettings();
    assert.deepEqual(panel.findAll({ type: 'Text' }).filter((one) => !frames().some((frame) => inside(frame, one))).map(({ text }) => text), note ? [note] : [], 'all that stands outside the two parts');
    if (note) {
      isMuted(every()[0], note);
      const last = every().filter(({ type, props, text }) => (type === 'Box' && props.border) || (type === 'Text' && text === note)).at(-1);
      assert.equal(last.type, 'Text', 'after the two parts');
    }
    assert.deepEqual(panel.findAll({ type: 'Link' }), []);
    isWell();
    await panel.unmount();
  }
});

// ---- Settings, and back (issue 43)

test('the head: the title, "Look again" and "Settings", and no number', async () => {
  await show(makeWorker([on(), off()], { others: [{ name: 'elsewhere-1', state: 'on' }] }));
  isEveryday();
  assert.deepEqual(panel.findAll({ type: 'IconButton' }).map(({ label, props }) => [label, props.icon]), [['Look again', 'refresh'], ['Settings', 'settings']]);
  const isOutside = (one) => !frames().some((frame) => inside(frame, one));
  assert.deepEqual(buttons().slice(0, 2), ['Look again', 'Settings'], 'before those of the Codespaces');
  assert.deepEqual(panel.findAll({ role: 'button' }).filter(isOutside).map(nameOf), ['Look again', 'Settings']);
  // Outside the frames there is only the line at the end: no "2 on".
  assert.deepEqual(panel.findAll({ type: 'Text' }).concat(panel.findAll({ type: 'Badge' })).filter(isOutside).map(({ text }) => text), ['Estimates, before free hours. Your real bill']);
});

test('"Settings" stands in place of the Codespaces, "Back" brings them back as they were, and a panel that opens anew shows them', async () => {
  for (const [codespaces, others] of [[[on({ desktop: { address: ADDRESS } }), off()], [{ name: 'elsewhere-1', state: 'on' }]], [[], [{ name: 'elsewhere-1', state: 'on' }]]]) {
    const worker = makeWorker(codespaces, { others });
    await show(worker);
    const isUnfolded = () => assert.deepEqual(every().filter(({ type }) => ['Collapsible', 'Separator', 'Card'].includes(type)), []);
    const seen = () => [headings(), frames().map(({ text }) => text), textsOf(), buttons(), fields()];
    const before = seen();
    isEveryday();
    isUnfolded();
    assert.equal(before[1].length, codespaces.length + 1);

    await press('Settings');
    isInSettings();
    isUnfolded();
    assert.deepEqual([part(HOST).path, part(BOTS).path, part(APPROVALS).path], frames().map(({ path }) => path));
    assert.deepEqual([buttons(), panel.findAll({ type: 'Button' }).map(nameOf), fields()], [['Back'], ['Back'], []]);
    assert.deepEqual([panel.findAll({ type: 'EmptyState' }), panel.findAll({ type: 'Badge' })], [[], []]);
    hasNot(all(), 'hello world', 'docs site', 'elsewhere-1', NOT_OURS, 'Your real bill', MAKE_ONE);

    await press('Back');
    assert.deepEqual(seen(), before);
    await press('Settings');
    isInSettings();
    await openLater(worker, () => {});
    assert.deepEqual(seen(), before);
    isWell();
    await panel.unmount();
  }
});

test('the bots, hosts and approvals are asked for each time Settings opens, once each, and at no other time; no bot is asked for its tools, and "Back" asks nothing at all', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const asked = () => ['bots', 'hosts', 'yeses', 'tools'].map(worker.count);
  await pass(MINUTE);
  await press('Look again');
  assert.deepEqual(asked(), [0, 0, 0, 0]);
  for (const times of [1, 2]) {
    const before = worker.asked.length;
    await press('Settings');
    assert.deepEqual(worker.asked.slice(before).map(([name]) => name).sort(), ['bots', 'hosts', 'yeses'], 'and nothing else');
    await pass(MINUTE);
    const atBack = worker.asked.length;
    await press('Back');
    assert.deepEqual(worker.asked.slice(atBack), []);
    await pass(MINUTE);
    assert.deepEqual(asked(), [times, times, times, 0]);
  }
  isWell();
});

test('while Settings is open the panel looks each minute, and "Back" shows what is true then', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Settings');
  const looks = worker.count('overview');
  worker.codespaces = [on({ title: 'another title', problems: [{ code: 'no-bot', text: 'Made up: it has no bot.', next: 'Tell a bot to take it.' }] }), off()];
  worker.others = [{ name: 'elsewhere-1', state: 'on' }];
  await pass(MINUTE);
  assert.equal(worker.count('overview'), looks + 1);
  isInSettings();
  await press('Back');
  has(cardOf('another title').text, 'Made up: it has no bot.', 'Tell a bot to take it.');
  assert.deepEqual([frames().length, buttons('docs site'), elsewhere()], [3, ['Start'], [shownElsewhere('elsewhere-1')]]);

  await press('Settings');
  worker.answers = { overview: () => ({ error: ERROR }) };
  await pass(MINUTE);
  await press('Back');
  has(all(), ...Object.values(ERROR));
  cardOf('another title');
  isWell();
});

test('a panel that is seen again while Settings is open looks at once, and what that brings is there after "Back"', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Settings');
  await panel.setVisible(false);
  const before = worker.count('overview');
  for (let i = 0; i < 2; i += 1) await pass(MINUTE);
  assert.equal(worker.count('overview'), before, 'GitHub is not asked for nobody');
  worker.codespaces = [on({ title: 'another title' })];
  await panel.setVisible(true);
  await pass(2_000); // long before the next minute
  assert.equal(worker.count('overview'), before + 1);
  isInSettings();
  await press('Back');
  cardOf('another title');
  isWell();
});

test('the question about agents is not lost by Settings: it came before, or while it is open, and both its buttons still work', async () => {
  for (const isBefore of [true, false]) {
    const worker = makeWorker([on()]);
    await show(worker);
    const refuse = async () => {
      await press('Stop');
      if (isBefore) await worker.acted({ what: 'stop', agents: AGENTS });
      await press('Settings');
      if (!isBefore) await worker.acted({ what: 'stop', agents: AGENTS });
      isInSettings();
      hasNot(all(), 'Mend the login', 'Stop anyway');
      await press('Back');
      assert.deepEqual(question(), FRESH);
      assert.deepEqual(buttons('hello world'), ['Stop anyway', 'Leave it on', ...USUAL]);
    };
    await refuse();
    await press('Stop anyway');
    assert.deepEqual(sent(worker), { ...STOP, despite: KEYS });
    await worker.acted({ what: 'stop' });

    await refuse();
    await press('Leave it on');
    assert.deepEqual(worker.of('dismiss'), [{ name: NAME }]);
    hasNot(all(), 'Mend the login');
    await press('Settings');
    await press('Back');
    hasNot(all(), 'Mend the login');
    assert.deepEqual(buttons('hello world'), USUAL);
    isWell();
    await panel.unmount();
  }
});

test('a question that grew old while Settings was open says when it was, and sends no keys', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Stop');
  await worker.acted({ what: 'stop', agents: AGENTS });
  await press('Settings');
  for (let i = 0; i < 6; i += 1) await pass(MINUTE);
  await press('Back');
  const [title, ...words] = question();
  assert.match(title, /^At (?:21:00|9:00\sPM) these agents were at work there$/);
  assert.deepEqual(words, [LOOKS_AGAIN]);
  await press('Stop anyway');
  assert.deepEqual(sent(worker), STOP);
  isWell();
});

test('a failure and notices are not lost by Settings: from the worker or in the panel itself, from before or while it is open', async () => {
  const refused = { act: () => ({ error: ERROR }) };
  for (const [button, answers, payload, parts] of [
    ['Open project', undefined, { what: 'open', error: ERROR }, Object.values(ERROR)],
    ['Open project', undefined, { what: 'open', notices: ['Made up: one.', 'Made up: two.'] }, ['Made up: one.', 'Made up: two.']],
    ['Stop', refused, undefined, Object.values(ERROR)],
    ['Show password', { password: () => ({ error: ERROR }) }, undefined, Object.values(ERROR)],
  ]) {
    for (const isBefore of [true, false]) {
      const worker = makeWorker([on(), off()]);
      await show(worker);
      const asks = button === 'Show password' ? 'password' : 'act';
      const held = answers && hold(worker, asks);
      const clicked = await soon(() => press(button));
      const end = async () => {
        if (payload) return worker.acted(payload);
        await soon(() => held[0].resolve(answers[asks]()));
        await clicked.done;
      };
      if (isBefore) await end();
      const opened = await soon(() => press('Settings'));
      if (!isBefore) await end();
      await opened.done;
      isInSettings();
      hasNot(all(), ...parts);
      await press('Back');
      has(cardOf('hello world').text, ...parts);
      hasNot(cardOf('docs site').text, ...parts);
      assert.deepEqual(buttons('hello world'), USUAL);
      await pass(MINUTE);
      has(cardOf('hello world').text, ...parts);
      isWell();
      await panel.unmount();
    }
  }
});

test('what is under way before Settings is still under way after it, and what ended meanwhile has ended', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Stop');
  const underWay = textsOf(cardOf('hello world')).at(-1);
  await press('Settings');
  await pass(MINUTE);
  await press('Back');
  assert.deepEqual([buttons('hello world'), textsOf(cardOf('hello world')).at(-1)], [[], underWay]);
  assert.match(underWay, /^Stopping it\./);

  await press('Settings');
  worker.codespaces = [on({ state: 'off', since: null, endsAt: null, deletesAt: '2027-01-21T20:00:00.000Z' })];
  await worker.acted({ what: 'stop' });
  await press('Back');
  assert.deepEqual([badges('hello world'), buttons('hello world')], [['Off'], ['Start']]);
  hasNot(all(), underWay);
  isWell();
});

test('a way to the desktop that opened while Settings was open is offered after it, and one that ended is not', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Open desktop');
  await press('Settings');
  worker.codespaces = [on({ desktop: { address: ADDRESS } })];
  await worker.acted({ what: 'desktop', address: ADDRESS });
  isInSettings();
  hasNot(all(), ADDRESS);
  await press('Back');
  assert.deepEqual([fields(), buttons('hello world')], [[ADDRESS], ['Open project', 'Stop', 'Open in the browser', 'Show password']]);

  await press('Settings');
  worker.codespaces = [on()];
  await panel.post('desktop-ended', { name: NAME });
  await press('Back');
  assert.deepEqual([fields(), buttons('hello world')], [[], USUAL]);
  isWell();
});

test('the password and Settings: never seen there, still there after it within its minute, and gone after its minute wherever the person is', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const isHidden = () => { isInSettings(); hasNot(all(), PASSWORD); };
  await press('Show password');
  await pass(20_000);
  await press('Settings');
  isHidden();
  await pass(39_000);
  isHidden();
  await press('Back');
  assert.deepEqual(fields('hello world'), [PASSWORD], 'after 59 seconds');
  assert.ok(buttons('hello world').includes('Hide'));
  await pass(1_000);
  isEveryday();
  hasNot(all(), PASSWORD);

  await press('Show password');
  assert.deepEqual(fields('hello world'), [PASSWORD]);
  await press('Settings');
  await pass(MINUTE);
  await press('Back');
  assert.deepEqual([fields(), buttons('hello world')], [[], USUAL], 'its minute ended in Settings');
  hasNot(all(), PASSWORD);
  isWell();
});

test('a password whose answer comes while Settings is open is not seen there, and its minute begins with the answer', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const held = hold(worker, 'password');
  const clicked = await soon(() => press('Show password'));
  const opened = await soon(() => press('Settings'));
  await soon(null, 30_000);
  await soon(() => held[0].resolve({ password: PASSWORD }));
  await Promise.all([clicked.done, opened.done]);
  isInSettings();
  hasNot(all(), PASSWORD);
  await pass(59_000);
  await press('Back');
  assert.deepEqual(fields('hello world'), [PASSWORD]);
  await pass(1_000);
  assert.deepEqual([fields(), buttons('hello world')], [[], USUAL]);
  isWell();
});

test('a password that is still on its way at "Back" is there when it comes, for its minute', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const held = hold(worker, 'password');
  const waiting = [await soon(() => press('Show password')), await soon(() => press('Settings')), await soon(() => press('Back'))];
  isEveryday();
  assert.deepEqual(fields(), []);
  await soon(() => held[0].resolve({ password: PASSWORD }));
  await Promise.all(waiting.map(({ done }) => done));
  assert.deepEqual([held.length, fields('hello world')], [1, [PASSWORD]]);
  await pass(59_000);
  assert.deepEqual(fields('hello world'), [PASSWORD]);
  await pass(1_000);
  assert.deepEqual([fields(), buttons('hello world')], [[], USUAL]);
  isWell();
});

test('an answer for Settings that comes after "Back" changes nothing in the everyday view', async () => {
  const good = {
    bots: { bots: [{ id: 'bot-1', name: 'Ranger' }] },
    hosts: { githubHost: 'github.com', hosts: [{ host: 'github.com', signedIn: true, state: 'success' }] },
    yeses: { yeses: [] },
    tools: { hasTools: true, isOwn: true },
  };
  const failed = { bots: { error: ERROR }, hosts: { error: ERROR }, yeses: { error: ERROR }, tools: { error: ERROR } };
  for (const answers of [good, failed]) {
    const worker = makeWorker([on()]);
    await show(worker);
    const before = JSON.stringify([headings(), textsOf(), buttons(), frames().map(({ text }) => text)]);
    const isSame = () => {
      isEveryday();
      assert.equal(JSON.stringify([headings(), textsOf(), buttons(), frames().map(({ text }) => text)]), before);
    };
    await press('Settings');
    const tools = hold(worker, 'tools');
    const chosen = await soon(() => panel.select(choice(), 'bot-2'));
    const left = await soon(() => press('Back'));
    const [bots, hosts, yeses] = [hold(worker, 'bots'), hold(worker, 'hosts'), hold(worker, 'yeses')];
    const opened = await soon(() => press('Settings'));
    const leftAgain = await soon(() => press('Back'));
    assert.deepEqual([tools.length, bots.length, hosts.length, yeses.length], [1, 1, 1, 1], 'all four are on their way');
    isSame();
    for (const [held, name] of [[tools, 'tools'], [bots, 'bots'], [hosts, 'hosts'], [yeses, 'yeses']]) {
      await soon(() => held[0].resolve(answers[name]));
      isSame();
    }
    await Promise.all([chosen, left, opened, leftAgain].map(({ done }) => done));
    isSame();
    isWell();
    await panel.unmount();
  }
});

// ---- When it asks

test('it asks when it opens, each minute while it can be seen, after an act, and at "Look again"', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  assert.equal(worker.count('overview'), 1);
  await pass(MINUTE - 1_000);
  assert.equal(worker.count('overview'), 1);
  worker.codespaces = [on({ title: 'another title' })];
  await pass(1_000);
  assert.equal(worker.count('overview'), 2);
  cardOf('another title');
  await press('Look again');
  assert.equal(worker.count('overview'), 3);
  await worker.acted({ what: 'open' });
  assert.equal(worker.count('overview'), 4);
  await panel.setVisible(false);
  const before = worker.count('overview');
  for (let i = 0; i < 5; i += 1) await pass(MINUTE);
  assert.equal(worker.count('overview'), before, 'GitHub is not asked for nobody');
  await panel.setVisible(true);
  await pass(2_000);
  assert.ok(worker.count('overview') > before, 'seen again: not only at the next minute');
});

test('an error shows its three parts, and the last list stays; the next good answer takes it away', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  for (const overview of [() => ({ error: ERROR }), () => { throw hostError('timeout', 'made up: no answer'); }]) {
    worker.answers = { overview };
    await press('Look again');
    cardOf('hello world');
    if (overview.toString().includes('ERROR')) has(all(), ...Object.values(ERROR));
    worker.answers = {};
    await press('Look again');
    hasNot(all(), ERROR.what);
  }
  assert.deepEqual(panel.errors, []);

  await panel.unmount();
  await show(makeWorker([], { answers: { overview: () => ({ error: ERROR }) } }));
  has(all(), ...Object.values(ERROR));
  assert.ok(!fields().includes('Make a Codespace for <owner/repository>.'), 'not known is not none');
  assert.ok(buttons().includes('Look again'));
});

// Issue 15 reported a stuck "On for 0 min". These tests simulate answers that overlap the next look.
/** An answer as the worker gives it at this moment, with these Codespaces. */
const answerNow = (codespaces, githubHost = 'github.com') => ({ at: new Date().toISOString(), githubHost, pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, others: [], busy: {}, codespaces });
/** One that was started at NOW. */
const started = (more = {}) => on({ since: new Date(NOW).toISOString(), endsAt: new Date(NOW + 12 * HOUR).toISOString(), ...more });
const labelOf = (title) => bars(title).map(([label]) => label).join(' | ');

test('each answer takes longer than a minute: the bar goes on all the same, because each answer that is newer than the one shown is shown', async () => {
  const worker = makeWorker([started()]);
  await show(worker);
  assert.equal(labelOf('hello world'), 'On for 0 min of 12 h at most');
  const looks = [];
  worker.answers = { overview: () => { looks.push({ ...Promise.withResolvers(), asked: Date.now(), isOpen: true }); return looks.at(-1).promise; } };
  await soon(null, 10_000); // so that a minute of the panel and a minute of the test do not end at the same moment
  const seen = [];
  for (let minute = 1; minute <= 8; minute += 1) {
    await soon(null, MINUTE); // meanwhile the minute of the panel began the next look
    // Each look that has waited longer than a minute gets its answer now, the oldest first.
    for (const look of looks.filter(({ isOpen, asked }) => isOpen && asked <= Date.now() - MINUTE)) {
      look.isOpen = false;
      await soon(() => look.resolve(answerNow([started()])));
    }
    seen.push(labelOf('hello world'));
  }
  // At the first minute no answer has waited a minute yet; from the second on, each one has, and comes after the next look began.
  assert.deepEqual(seen, ['On for 0 min of 12 h at most', ...[2, 3, 4, 5, 6, 7, 8].map((minute) => `On for ${minute} min of 12 h at most`)]);
  for (const look of looks.filter(({ isOpen }) => isOpen)) look.resolve(answerNow([started()]));
  await pass(0);
  isWell();
});

test('an answer that comes after a later look has begun is shown, when it is newer than the one shown; the later one is shown after it', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const held = hold(worker, 'overview');
  const looking = await soon(() => press('Look again'));
  await soon(null, MINUTE); // the minute of the panel begins the next look
  assert.equal(held.length, 2, 'the minute began a look while the first one was on its way');
  await soon(() => held[0].resolve(answerNow([on({ title: 'the first answer' })])));
  cardOf('the first answer');
  hasNot(all(), 'hello world');
  await soon(null, 5_000);
  await soon(() => held[1].resolve(answerNow([on({ title: 'the second answer' })])));
  await looking.done;
  await pass(0);
  cardOf('the second answer');
  hasNot(all(), 'the first answer');
  isWell();
});

test('an older answer that comes after a newer one does not take its place, and neither does an older error', async () => {
  for (const older of [
    (look, first) => look.resolve(first),
    (look) => look.resolve({ error: ERROR }),
    (look) => look.reject(hostError('timeout', 'made up: no answer')),
  ]) {
    const since = new Date().toISOString(); // the clock goes on from one round to the next
    const worker = makeWorker([started({ since })]);
    await show(worker);
    const held = hold(worker, 'overview');
    await soon(null, MINUTE); // look 1, by the minute
    const first = answerNow([started({ since, title: 'the older answer' })]); // as it would have been, a minute after the start
    await soon(null, MINUTE); // look 2, by the next minute
    await soon(() => held[1].resolve(answerNow([started({ since, title: 'the newer answer' })])));
    assert.equal(labelOf('the newer answer'), 'On for 2 min of 12 h at most');
    const shown = all();
    await soon(() => older(held[0], first));
    assert.equal(all(), shown, 'the older one changed nothing');
    hasNot(all(), 'the older answer', ERROR.what);
    for (const look of held.slice(2)) look.resolve(answerNow([started({ since, title: 'the newer answer' })]));
    await pass(0);
    assert.equal(labelOf('the newer answer'), 'On for 2 min of 12 h at most');
    isWell();
    await panel.unmount();
  }
});

// The worker takes the time of its answer after GitHub's list came, and reads more before it answers: a look that
// began later can bring an older moment than one that began before it.
const SINCE = NOW - 56_000; // on for 56 seconds at the first answer, which the worker gives at NOW
/** An answer of the worker for the moment `ms` after the start of the one Codespace, with these more facts. */
const answerAt = (ms, more = {}) => ({ ...answerNow([started({ since: new Date(SINCE).toISOString(), ...more })]), at: new Date(SINCE + ms).toISOString() });
const ON_SINCE = { since: new Date(SINCE).toISOString() };

test('two looks at once: the one that began later but brings an older moment does not take the place of the newer one shown', async () => {
  const worker = makeWorker([started(ON_SINCE)]);
  await show(worker);
  const labels = [labelOf('hello world')];
  const held = hold(worker, 'overview');
  const first = await soon(() => press('Look again'));
  const second = await soon(() => press('Look again'));
  assert.equal(held.length, 2, 'two looks on their way');
  await soon(() => held[0].resolve(answerAt(MINUTE + 1)));
  labels.push(labelOf('hello world'));
  await soon(() => held[1].resolve(answerAt(MINUTE - 1)));
  labels.push(labelOf('hello world'));
  assert.deepEqual(labels, ['On for 0 min of 12 h at most', 'On for 1 min of 12 h at most', 'On for 1 min of 12 h at most']);
  await first.done;
  await second.done;
  await pass(0);
  isWell();
});

test('a look that began after the shown answer came is shown, also when its moment is earlier because the clock was put back', async () => {
  // Once by "Look again" when nothing else is on its way, once by the minute while the older look is still on its way.
  for (const begin of [() => press('Look again'), null]) {
    const worker = makeWorker([started(ON_SINCE)]);
    await show(worker);
    const held = hold(worker, 'overview');
    const first = await soon(() => press('Look again'));
    const second = await soon(() => press('Look again'));
    await soon(() => held[0].resolve(answerAt(MINUTE + 1)));
    assert.equal(labelOf('hello world'), 'On for 1 min of 12 h at most');
    if (begin) await soon(() => held[1].resolve(answerAt(MINUTE - 1)));
    const later = await soon(begin, begin ? 0 : MINUTE); // begins after the answer of a minute and a bit is shown
    assert.equal(held.length, 3, 'the third look is on its way');
    if (!begin) await soon(() => held[1].resolve(answerAt(MINUTE - 1)));
    await soon(() => held[2].resolve(answerAt(30_000, { title: 'after the clock was put back' })));
    assert.equal(labelOf('after the clock was put back'), 'On for 0 min of 12 h at most');
    hasNot(all(), 'hello world');
    for (const look of held.slice(3)) look.resolve(answerAt(30_000, { title: 'after the clock was put back' }));
    await first.done;
    await second.done;
    await later.done;
    await pass(0);
    isWell();
    await panel.unmount();
  }
});

test('two looks at once that bring the same moment: the one that comes last is shown', async () => {
  const worker = makeWorker([started(ON_SINCE)]);
  await show(worker);
  const held = hold(worker, 'overview');
  const first = await soon(() => press('Look again'));
  const second = await soon(() => press('Look again'));
  await soon(() => held[0].resolve(answerAt(MINUTE + 1, { title: 'the first answer' })));
  cardOf('the first answer');
  await soon(() => held[1].resolve(answerAt(MINUTE + 1, { title: 'the second answer' })));
  assert.equal(labelOf('the second answer'), 'On for 1 min of 12 h at most');
  hasNot(all(), 'the first answer');
  await first.done;
  await second.done;
  await pass(0);
  isWell();
});

// ---- Start, stop, open the project

test('start, stop and open: a click goes to the worker once, and until its end there is a line instead of the buttons', async () => {
  for (const [name, what, codespace] of [['Start', 'start', off()], ['Stop', 'stop', on()], ['Open project', 'open', on()]]) {
    const worker = makeWorker([codespace]);
    await show(worker);
    const before = cardOf(codespace.title).text;
    const usual = buttons(codespace.title);
    await press(name);
    const [{ despite = [], ...input }, ...more] = worker.of('act');
    assert.deepEqual([input, despite, more], [{ name: codespace.name, what }, [], []]);
    assert.deepEqual(buttons(codespace.title), []);
    assert.notEqual(cardOf(codespace.title).text.replace(usual.join(' '), '').trim(), before.replace(usual.join(' '), '').trim(), 'a line says what is under way');
    await pass(MINUTE);
    assert.deepEqual(buttons(codespace.title), [], 'also after the next look');

    await worker.acted({ what, error: ERROR, notices: ['Made up: a notice.'] });
    has(all(), ...Object.values(ERROR), 'Made up: a notice.');
    assert.deepEqual(buttons(codespace.title), usual);
    isWell();
    await panel.unmount();
  }
});

test('an answer that was on its way before the click does not bring the buttons back', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const late = Promise.withResolvers();
  const before = { at: new Date().toISOString(), pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, others: [], codespaces: worker.codespaces, busy: {} };
  worker.answers = { overview: () => late.promise };
  const looking = press('Look again'); // the kit waits for each answer, so these two are not awaited yet
  const clicked = press('Stop');
  await new Promise((resolve) => setImmediate(resolve));
  worker.answers = {};
  late.resolve(before);
  await Promise.all([looking, clicked]);
  assert.deepEqual([worker.count('act'), buttons('hello world')], [1, []]);
});

test('an answer that was on its way before the end of the click does not take back what its end showed', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Stop');
  const held = hold(worker, 'overview');
  const before = answerNow([on()]);
  before.busy = { 'hello-x5v7wq9r': 'stop' }; // what was true when it was asked: the stop was under way
  const looking = await soon(() => press('Look again'));
  await soon(null, 5_000);
  const ended = await soon(() => worker.acted({ what: 'stop', error: ERROR }));
  const isShown = () => {
    has(cardOf('hello world').text, ...Object.values(ERROR));
    assert.deepEqual(buttons('hello world'), ['Open project', 'Stop', 'Open desktop', 'Show password']);
  };
  isShown();
  await soon(() => held[0].resolve(before));
  isShown();
  worker.answers = {};
  for (const look of held.slice(1)) look.resolve(answerNow(worker.codespaces.map((one) => ({ ...one, outcome: worker.outcomes[one.name] ?? null }))));
  await Promise.all([looking.done, ended.done]);
  isShown();
  isWell();
});

test('a click that the worker does not take leaves no card without its buttons', async () => {
  for (const act of [() => ({ begun: false }), () => { throw hostError('timeout', 'made up: no answer'); }, () => ({ error: ERROR })]) {
    await show(makeWorker([on()], { answers: { act } }));
    await press('Stop');
    await pass(MINUTE);
    assert.ok(buttons('hello world').includes('Stop'));
    assert.deepEqual(panel.errors, []);
    await panel.unmount();
  }
});

test('a stop while agents are at work names them and asks once more: "Leave it on" does nothing, "Stop anyway" sends all their keys', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const agents = [{ key: 'orca_session_id:1', name: 'Mend the login' }, { key: 'codex two', name: 'codex' }];
  const refuse = async () => {
    await press('Stop');
    await worker.acted({ what: 'stop', agents });
    has(cardOf('hello world').text, 'Mend the login', 'codex');
    assert.ok(['Stop anyway', 'Leave it on'].every((name) => buttons('hello world').includes(name)), `${buttons('hello world')}`);
  };
  await refuse();
  await press('Leave it on');
  assert.equal(worker.count('act'), 1);
  hasNot(all(), 'Mend the login');
  assert.deepEqual(buttons('hello world'), ['Open project', 'Stop', 'Open desktop', 'Show password']);

  await refuse();
  await press('Stop anyway');
  assert.deepEqual(worker.of('act').at(-1), { name: 'hello-x5v7wq9r', what: 'stop', despite: agents.map(({ key }) => key) });
  hasNot(buttons().join(), 'Stop anyway');
  await worker.acted({ what: 'stop' });
  hasNot(all(), 'Mend the login');
  isWell();
});

test('a refused stop names every agent in its text, however many there are, and shows no key', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const agents = Array.from({ length: 40 }, (_, i) => ({ key: `the-key-${i}`, name: `number ${i} `.padEnd(60, 'x') }));
  await press('Stop');
  await worker.acted({ what: 'stop', agents });
  isWell();
  const callout = panel.findAll({ type: 'Callout' }).find((one) => panel.findAll({ role: 'button' }).some((button) => nameOf(button) === 'Stop anyway' && inside(one, button)));
  has(textsOf(callout).join('\n'), ...agents.map(({ name }) => name));
  hasNot(all(), 'the-key-');
  await press('Stop anyway');
  assert.deepEqual(worker.of('act').at(-1).despite, agents.map(({ key }) => key));
});

test('notices that are equal or long are each shown', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const long = '\u00fc'.repeat(1_000);
  await press('Open project');
  await worker.acted({ what: 'open', notices: ['Made up: the same.', 'Made up: the same.', long, long] });
  const texts = textsOf(cardOf('hello world'));
  assert.deepEqual(['Made up: the same.', long].map((notice) => texts.filter((text) => text === notice).length), [2, 2]);
  isWell();
});

// ---- What became of a click, when the panel was closed at that moment (issue 34)

const AGENTS = [{ key: 'orca_session_id:1', name: 'Mend the login' }, { key: 'codex two', name: 'codex' }];
const USUAL = ['Open project', 'Stop', 'Open desktop', 'Show password'];
/** The panel is closed, as when another part of the sidebar is shown, and `work` happens. Then it is opened again. */
const openLater = async (worker, work) => {
  await panel.unmount();
  await work();
  await show(worker);
};

/** The words of a card without its time, which goes on. That there is a bar stays in them. */
const wordsOf = (title) => said(title).replace(/\d+ (?:h|min)(?: \d+ min)? of 12 h/, 'some of 12 h');

test('a panel that opens after the end of a click shows what one shows that was open', async () => {
  for (const [button, payload, parts] of [
    ['Open project', { what: 'open', error: ERROR }, Object.values(ERROR)],
    ['Open project', { what: 'open', notices: ['Made up: one.', 'Made up: two.'] }, ['Made up: one.', 'Made up: two.']],
    ['Stop', { what: 'stop', agents: AGENTS }, ['Agents are at work there', 'Mend the login', 'codex']],
  ]) {
    const worker = makeWorker([on(), on({ name: 'two', title: 'the other one' })]);
    await show(worker);
    await press(button);
    await worker.acted(payload);
    const seen = () => [wordsOf('hello world'), buttons('hello world'), wordsOf('the other one')];
    const expected = seen();
    has(expected[0], ...parts);
    hasNot(expected[2], ...parts);
    await panel.unmount();

    worker.outcomes = {};
    await show(worker);
    await press(button);
    await openLater(worker, () => worker.ends(payload));
    assert.deepEqual(seen(), expected);
    await pass(MINUTE);
    assert.deepEqual(seen(), expected, 'also after the next look');
    isWell();
    await panel.unmount();
  }
});

test('the question about agents in a panel that opened later: "Stop anyway" sends their keys, "Leave it on" is told to the worker', async () => {
  const worker = makeWorker([on()]);
  worker.ends({ what: 'stop', agents: AGENTS });
  await show(worker);
  await press('Stop anyway');
  assert.deepEqual(worker.of('act'), [{ name: 'hello-x5v7wq9r', what: 'stop', despite: AGENTS.map(({ key }) => key) }]);
  hasNot(all(), 'Mend the login');

  await openLater(worker, () => worker.ends({ what: 'stop', agents: AGENTS }));
  const looks = worker.count('overview');
  await press('Leave it on');
  assert.deepEqual([worker.of('dismiss'), worker.count('act')], [[{ name: 'hello-x5v7wq9r' }], 1]);
  assert.ok(worker.count('overview') > looks, 'and it looks again');
  await openLater(worker, () => {});
  hasNot(all(), 'Mend the login');
  assert.deepEqual(buttons('hello world'), USUAL);
  isWell();
});

// The person lives at UTC+9, and it is 21:00 there.
const FIVE = 5 * MINUTE;
const NAME = 'hello-x5v7wq9r';
const endedAt = (at, payload) => ({ [NAME]: { at: new Date(at).toISOString(), notices: [], ...payload } });
const FRESH = ['Agents are at work there', 'A stop ends that work. Files stay.'];
const LOOKS_AGAIN = 'The plugin looks again before it stops it. Files stay.';
/** The question of the one card: its title, and its words below the names. */
const question = () => {
  const [callout, ...more] = panel.findAll({ type: 'Callout' });
  const [names, ...words] = textsOf(callout ?? assert.fail(`a question in: ${all()}`));
  assert.deepEqual([more, names], [[], 'Mend the login, codex']);
  return [callout.props.title, ...words];
};
/** What the last click sent, as it comes to the worker. */
const sent = (worker) => JSON.parse(JSON.stringify(worker.of('act').at(-1)));
const STOP = { name: NAME, what: 'stop' };
const KEYS = AGENTS.map(({ key }) => key);

test('a question of more than five minutes ago says when it was, and its "Stop anyway" lets the plugin look anew', async () => {
  for (const [ago, title, words, despite] of [
    [FIVE, /^Agents are at work there$/, FRESH[1], { despite: KEYS }],
    [FIVE + 1_000, /^At (?:20:54|8:54\sPM) these agents were at work there$/, LOOKS_AGAIN, {}],
  ]) {
    const worker = makeWorker([on()], { outcomes: endedAt(NOW - ago, { what: 'stop', agents: AGENTS }) });
    await show(worker);
    const [shown, ...below] = question();
    assert.match(shown, title);
    assert.deepEqual(below, [words]);
    assert.deepEqual(buttons('hello world'), ['Stop anyway', 'Leave it on', ...USUAL]);
    await press('Stop anyway');
    assert.deepEqual(sent(worker), { ...STOP, ...despite });
    isWell();
    await panel.unmount();
  }
});

test('the time of something old has its date when it was another day where the person is; an old question can be left too', async () => {
  for (const [at, time] of [
    ['2026-12-22T16:00:00.000Z', String.raw`(?:01:00|1:00\sAM)`], // today there, yesterday in UTC
    ['2026-12-22T14:30:00.000Z', String.raw`(?=[^:]*Dec)(?=[^:]*\b22\b)[^:]*\b(?:23:30|11:30\sPM)`],
  ]) {
    const worker = makeWorker([on()], { outcomes: endedAt(at, { what: 'open', error: ERROR }) });
    await show(worker);
    assert.ok(textsOf(cardOf('hello world')).some((text) => new RegExp(`^At ${time}: ${ERROR.what}$`).test(text)), cardOf('hello world').text);
    await openLater(worker, () => { worker.outcomes = endedAt(at, { what: 'stop', agents: AGENTS }); });
    assert.match(question()[0], new RegExp(`^At ${time} these agents were at work there$`));
    await press('Leave it on');
    assert.deepEqual([worker.of('dismiss'), worker.count('act'), buttons('hello world')], [[{ name: NAME }], 0, USUAL]);
    isWell();
    await panel.unmount();
  }
});

test('a question grows old in an open panel, by the moment of the press; after "Stop anyway" a new one is fresh again', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Stop');
  await worker.acted({ what: 'stop', agents: AGENTS });
  for (let i = 0; i < 5; i += 1) await pass(MINUTE);
  assert.deepEqual(question(), FRESH);
  const looks = worker.count('overview');
  await pass(1_000);
  assert.equal(worker.count('overview'), looks, 'no look since it grew old');
  await press('Stop anyway');
  assert.deepEqual(sent(worker), STOP);

  await worker.acted({ what: 'stop', agents: AGENTS }); // the plugin looked, and somebody is at work
  assert.deepEqual(question(), FRESH);
  await press('Stop anyway');
  assert.deepEqual(sent(worker), { ...STOP, despite: KEYS });

  await worker.acted({ what: 'stop', agents: AGENTS });
  for (let i = 0; i < 6; i += 1) await pass(MINUTE);
  assert.equal(question()[1], LOOKS_AGAIN);
  isWell();
});

test('a failure or notices of more than five minutes ago are one muted line with the time, without a box', async () => {
  for (const [payload, parts, line] of [
    [{ what: 'open', error: ERROR }, Object.values(ERROR), ERROR.what],
    [{ what: 'open', notices: ['Made up: one.', 'Made up: two.'] }, ['Made up: one.', 'Made up: two.'], 'Made up: one. Made up: two.'],
  ]) {
    const isBox = () => panel.findAll({ type: 'Callout' }).length > 0;
    const worker = makeWorker([on()], { outcomes: endedAt(NOW - FIVE, payload) });
    await show(worker);
    has(cardOf('hello world').text, ...parts);
    assert.deepEqual([isBox(), textsOf(cardOf('hello world')).filter((text) => text.startsWith('At '))], [Boolean(payload.error), []], 'after just five minutes');

    await openLater(worker, () => { worker.outcomes = endedAt(NOW - FIVE - 1_000, payload); });
    const card = cardOf('hello world');
    const [old, ...more] = textsOf(card).filter((text) => text.includes('Made up'));
    assert.match(old, /^At (?:20:54|8:54\sPM): /);
    assert.deepEqual([old.replace(/^At \S+(?:\sPM)?: /, ''), more, isBox(), buttons('hello world')], [line, [], false, USUAL]);
    isMuted(card, old);
    if (payload.error) hasNot(card.text, ERROR.state, ERROR.next);
    isWell();
    await panel.unmount();
  }
});

test('"Leave it on" takes the question away at once, and an older answer that still has it does not bring it back', async () => {
  const worker = makeWorker([on()]);
  worker.ends({ what: 'stop', agents: AGENTS });
  await show(worker);
  const [looks, dismissals] = [hold(worker, 'overview'), hold(worker, 'dismiss')];
  const older = { at: new Date().toISOString(), pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, others: [], busy: {}, codespaces: [on({ outcome: worker.outcomes['hello-x5v7wq9r'] })] };
  const looking = await soon(() => press('Look again'));
  const left = await soon(() => press('Leave it on'));
  const isGone = () => {
    hasNot(all(), 'Mend the login');
    assert.deepEqual(buttons('hello world'), USUAL);
  };
  isGone();
  assert.equal(dismissals.length, 1);
  await soon(() => looks[0].resolve(older));
  isGone();
  worker.answers = {};
  worker.outcomes = {};
  await soon(() => dismissals[0].resolve({ dismissed: true }));
  for (const look of looks.slice(1)) look.resolve({ ...older, codespaces: [on()] });
  await Promise.all([looking.done, left.done]);
  isGone();
  isWell();
});

test('what the worker no longer gives goes away, whether it came with a look or with the end of the click', async () => {
  for (const isOpen of [true, false]) {
    for (const payload of [{ what: 'open', error: ERROR }, { what: 'open', notices: ['Made up: a notice.'] }, { what: 'stop', agents: AGENTS }]) {
      const worker = makeWorker([on()]);
      await show(worker);
      const before = wordsOf('hello world');
      if (isOpen) await worker.acted(payload);
      else await openLater(worker, () => worker.ends(payload));
      assert.notEqual(wordsOf('hello world'), before);
      worker.outcomes = {};
      await pass(MINUTE);
      assert.equal(wordsOf('hello world'), before);
      await panel.unmount();
    }
  }
});

test('the next click takes it away at once; it is there again when the worker did not take that click', async () => {
  const worker = makeWorker([on()]);
  worker.ends({ what: 'open', error: ERROR });
  await show(worker);
  worker.answers = { act: () => ({ begun: false }) };
  await press('Stop');
  has(cardOf('hello world').text, ...Object.values(ERROR));
  worker.answers = {};
  await press('Stop');
  hasNot(all(), ...Object.values(ERROR));
  await pass(MINUTE);
  hasNot(all(), ...Object.values(ERROR));
  isWell();
});

test('what failed in the panel itself stays over the next looks, until the next click at that Codespace', async () => {
  const silent = () => { throw hostError('timeout', 'made up: no answer'); };
  for (const [button, answers, words] of [['Show password', { password: () => ({ error: ERROR }) }, ERROR.what], ['Stop', { act: silent }, 'The plugin did not answer.']]) {
    const worker = makeWorker([on(), off()]);
    worker.answers = answers;
    await show(worker);
    await press(button);
    has(cardOf('hello world').text, words);
    const callouts = () => panel.findAll({ type: 'Callout' }).map(({ text }) => text);
    const fresh = callouts();
    for (let i = 0; i < 6; i += 1) await pass(MINUTE); // it has no time, so it does not grow old
    has(cardOf('hello world').text, words);
    assert.deepEqual(callouts(), fresh);
    worker.answers = {};
    await press('Start'); // at the other one
    has(cardOf('hello world').text, words);
    await press('Open project');
    hasNot(all(), words);
    await panel.unmount();
  }
});

// ---- The desktop and its password

test('"Open desktop": the first click asks for the way, the second opens the page in the browser in the same press', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Open desktop');
  assert.deepEqual(worker.of('act'), [{ name: 'hello-x5v7wq9r', what: 'desktop' }]);
  worker.codespaces = [on({ desktop: { address: ADDRESS } })];
  await worker.acted({ what: 'desktop', address: ADDRESS });
  assert.deepEqual(worker.host.callsOf('shell.openExternal'), [], 'not by itself: Orca would refuse it');
  assert.ok(fields().includes(ADDRESS), 'the address can be selected');
  hasNot(buttons('hello world').join(), 'Open desktop');

  const before = worker.host.calls.length;
  await press('Open in the browser');
  // Orca takes it only within a second after the press, so nothing may be asked before it.
  assert.deepEqual(worker.host.calls[before], { method: 'shell.openExternal', params: { url: ADDRESS } });
  assert.equal(worker.host.callsOf('shell.openExternal').length, 1);
  isWell();
});

test('a way that is open when the panel opens is offered at once, and one that ended is not offered any more', async () => {
  const worker = makeWorker([on({ desktop: { address: ADDRESS } })]);
  await show(worker);
  await press('Open in the browser');
  assert.deepEqual([worker.host.callsOf('shell.openExternal'), worker.count('act')], [[{ url: ADDRESS }], 0]);
  worker.codespaces = [on()];
  await pass(MINUTE);
  assert.ok(!all().includes(ADDRESS));
  assert.ok(buttons('hello world').includes('Open desktop'));
});

test('a way that came with the end of the click is not offered any more either, once it ended', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Open desktop');
  worker.codespaces = [on({ desktop: { address: ADDRESS } })];
  await worker.acted({ what: 'desktop', address: ADDRESS });
  worker.codespaces = [on()]; // nobody came for 5 minutes
  await pass(MINUTE);
  assert.ok(!all().includes(ADDRESS));
  assert.ok(buttons('hello world').includes('Open desktop'));
});

test('a way that ended goes from its card at once, also when an older answer that still has it comes later', async () => {
  const other = 'http://127.0.0.1:46081/vnc.html';
  const [before, after] = [{ address: ADDRESS }, null].map((desktop) => [on({ desktop }), on({ name: 'two', title: 'the other one', desktop: { address: other } })]);
  const worker = makeWorker(before);
  await show(worker);
  const answer = (codespaces) => ({ at: new Date().toISOString(), pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, others: [], codespaces, busy: {} });
  const held = hold(worker, 'overview');
  const looking = await soon(() => press('Look again'));
  const ended = await soon(() => panel.post('desktop-ended', { name: 'hello-x5v7wq9r' }));
  const isGone = () => {
    assert.ok(!all().includes(ADDRESS));
    assert.deepEqual(buttons('hello world'), ['Open project', 'Stop', 'Open desktop', 'Show password']);
    assert.ok(fields().includes(other) && buttons('the other one').includes('Open in the browser'), 'the other one keeps its way');
  };
  isGone();
  assert.equal(held.length, 2, 'it asks anew');
  await soon(() => held[0].resolve(answer(before)));
  isGone();
  held[1].resolve(answer(after));
  await Promise.all([looking.done, ended.done]);
  isGone();
  isWell();
});

test('"Show password": for one minute, in a field, or until "Hide"; it is kept nowhere', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  assert.equal(worker.count('password'), 0, 'only when the person asks');
  await press('Show password');
  assert.deepEqual(worker.of('password'), [{ name: 'hello-x5v7wq9r' }]);
  assert.ok(fields().includes(PASSWORD));
  await pass(59_000);
  assert.ok(fields().includes(PASSWORD));
  await pass(1_000);
  assert.ok(!all().includes(PASSWORD), 'gone after its minute');

  await press('Show password');
  await pass(10_000);
  await press('Hide');
  assert.ok(!all().includes(PASSWORD), 'gone by the click');
  await pass(20_000);
  await press('Show password');
  await pass(45_000); // more than a minute after the one that was hidden
  assert.ok(fields().includes(PASSWORD), 'each one has its own minute');

  const { host, persisted } = panel;
  const others = host.calls.filter(({ method }) => /^(?:storage|settings|secrets|files|notifications)\./.test(method));
  assert.deepEqual([others, persisted], [[], { plugin: {}, workspace: {}, storage: {} }]);
  assert.ok(!JSON.stringify(host.calls).includes(PASSWORD));
  isWell();
  await panel.unmount();
  await show(worker);
  assert.ok(!all().includes(PASSWORD), 'gone when the panel opens again');
});

test('a password that comes after "Hide", or after a newer "Show password", is not shown', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Show password');
  const held = hold(worker, 'password');
  const first = await soon(() => press('Show password'));
  const hidden = await soon(() => press('Hide'));
  held[0].resolve({ password: 'made-up-1' });
  await Promise.all([first.done, hidden.done]);
  hasNot(all(), PASSWORD, 'made-up-1');

  for (const order of [[1, 2], [2, 1]]) {
    held.length = 1;
    const presses = [await soon(() => press('Show password')), await soon(() => press('Show password'))];
    assert.equal(held.length, 3);
    for (const [i, which] of order.entries()) {
      await soon(() => held[which].resolve({ password: `made-up-${which + 1}` }));
      hasNot(all(), 'made-up-2');
      assert.equal(fields().includes('made-up-3'), which === 2 || i === 1, 'only the answer to the last click');
    }
    await Promise.all(presses.map(({ done }) => done));
    await press('Hide');
  }
  isWell();
});

test('a second "Show password" on its way while the first minute ends: the first one goes, the new one has its own minute', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Show password');
  await pass(50_000);
  const held = hold(worker, 'password');
  const second = await soon(() => press('Show password'));
  await soon(null, 10_000);
  assert.ok(!all().includes(PASSWORD), 'the first one after its minute');
  await soon(null, 10_000);
  held[0].resolve({ password: 'made-up-2' });
  await second.done;
  assert.ok(fields().includes('made-up-2'));
  await pass(59_000);
  assert.ok(fields().includes('made-up-2'));
  await pass(1_000);
  hasNot(all(), 'made-up-2');
  isWell();
});

test('a password that cannot be read: the three parts, and no empty field', async () => {
  await show(makeWorker([on()], { answers: { password: () => ({ error: ERROR }) } }));
  await press('Show password');
  has(all(), ...Object.values(ERROR));
  assert.ok(!buttons().includes('Hide'));
  isWell();
});

// ---- What stands in Settings

test('the approvals: the words, what for, and the day and time where the person is; asked for anew each time, and two that are equal are both there', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Settings');
  const heading = 'Your yes to the last 20 Codespaces that were made, resized or deleted.';
  // 19:02 on Dec 20 in UTC is 04:02 on the next day where the person is.
  const approvals = () => textsOf(part(APPROVALS)).map((text) => text.replace(/\s/g, ' '));
  assert.deepEqual(approvals(), [heading, '"yes, throw it away"', 'deleted old-x5v7wq9r, Dec 21, 4:02 AM']);
  hasNot(partText(BOTS), 'yes, throw it away');
  const yes = { what: 'made', name: 'hello-x5v7wq9r', words: 'yes, twice', at: '2026-12-21T19:02:00.000Z' };
  worker.answers = { yeses: () => ({ yeses: [yes, yes] }) };
  await press('Back');
  await press('Settings');
  const shown = ['"yes, twice"', 'made hello-x5v7wq9r, Dec 22, 4:02 AM'];
  assert.deepEqual(approvals(), [heading, ...shown, ...shown]);

  worker.answers = { yeses: () => ({ yeses: [] }) };
  await press('Back');
  await press('Settings');
  assert.deepEqual(approvals(), [heading, 'Nothing yet.']);
  isWell();
});

test('foreign words in Settings stand there as they are: long ones, signs, and the names of the bots', async () => {
  const words = `yes <b>&amp; **all** \u202a${'\u00fc'.repeat(500)}`;
  const bots = [{ id: 'bot-1', name: '<i>Ranger</i> & Co' }, { id: 'bot-2', name: 'Scout' }];
  await show(makeWorker([on()], { answers: { bots: () => ({ bots }), yeses: () => ({ yeses: [{ what: 'made', name: 'hello-x5v7wq9r', words, at: '2026-12-21T19:02:00.000Z' }] }) } }));
  await press('Settings');
  assert.ok(textsOf(part(APPROVALS)).includes(`"${words}"`), partText(APPROVALS));
  assert.deepEqual(choice().props.options.map(({ value, label }) => [value, label]), [['bot-1', '<i>Ranger</i> & Co'], ['bot-2', 'Scout']]);
  isWell();
});

test('until its answer comes each part of Settings shows that it waits; a failure stands in its own part, with its three parts, until the next good answer', async () => {
  for (const [failing, title, other] of [['bots', BOTS, APPROVALS], ['yeses', APPROVALS, BOTS]]) {
    const worker = makeWorker([on()]);
    await show(worker);
    const held = { bots: hold(worker, 'bots'), yeses: hold(worker, 'yeses') };
    const good = { bots: { bots: [{ id: 'bot-1', name: 'Ranger' }] }, yeses: { yeses: [] } };
    const opened = await soon(() => press('Settings'));
    assert.deepEqual([spinnersIn(title), spinnersIn(other)], [1, 1]);
    await soon(() => held[failing][0].resolve({ error: ERROR }));
    assert.deepEqual([spinnersIn(title), spinnersIn(other)], [0, 1]);
    has(partText(title), ...Object.values(ERROR));
    const second = failing === 'bots' ? 'yeses' : 'bots';
    await soon(() => held[second][0].resolve(good[second]));
    await opened.done;
    assert.deepEqual([spinnersIn(title), spinnersIn(other)], [0, 0]);
    has(partText(title), ...Object.values(ERROR));
    hasNot(partText(other), ...Object.values(ERROR));

    worker.answers = {};
    await press('Back');
    hasNot(all(), ERROR.what);
    await press('Settings');
    isInSettings();
    hasNot(all(), ERROR.what);
    assert.ok(choice());
    has(partText(APPROVALS), 'yes, throw it away');
    isWell();
    await panel.unmount();
  }
});

test('the tools: only the chosen bot is asked, and a click gives them to it or takes them back', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  await press('Settings');
  assert.deepEqual([worker.count('bots'), worker.count('tools')], [1, 0]);
  await panel.select(choice(), 'bot-2');
  assert.deepEqual(worker.of('tools'), [{ bot: 'bot-2', what: 'look' }]);
  has(partText(BOTS), /next turn/, 'This bot does not have the tools.');
  hasNot(buttons().join(), 'Take them back');
  await press('Give the tools');
  assert.deepEqual(worker.of('tools').at(-1), { bot: 'bot-2', what: 'give' });
  has(partText(BOTS), /next turn/, 'This bot has the tools.');
  hasNot(buttons().join(), 'Give the tools');
  await press('Take them back');
  assert.deepEqual(worker.of('tools').at(-1), { bot: 'bot-2', what: 'take' });
  has(partText(BOTS), 'This bot does not have the tools.');
  assert.ok(buttons().includes('Give the tools'));
  worker.answers = { tools: () => ({ error: ERROR }) };
  await press('Give the tools');
  has(partText(BOTS), ...Object.values(ERROR));
  hasNot(partText(APPROVALS), ERROR.what);
  isWell();
});

test('the tools cannot be started on this computer: the look says so with what helps, giving that is refused for the same reason shows it once, and it is gone when giving works', async () => {
  const trouble = { what: 'Made up: nothing here can run the tools.', state: 'No bot was given a path.', next: 'Install Node on this computer.' };
  const worker = makeWorker([on()], { answers: { tools: () => ({ hasTools: false, isOwn: false, trouble }) } });
  await show(worker);
  await press('Settings');
  await panel.select(choice(), 'bot-2');
  const timesSaid = () => Object.values(trouble).map((words) => partText(BOTS).split(words).length - 1);
  assert.deepEqual(timesSaid(), [1, 1, 1], 'after the look');
  hasNot(partText(APPROVALS), trouble.what);

  worker.answers = { tools: () => ({ error: trouble }) };
  await press('Give the tools');
  assert.equal(worker.of('tools').at(-1).what, 'give');
  assert.deepEqual(timesSaid(), [1, 1, 1], 'after the refusal');

  worker.answers = { tools: () => ({ hasTools: true, isOwn: true }) };
  await press('Give the tools');
  assert.deepEqual(timesSaid(), [0, 0, 0], 'after it worked');
  has(partText(BOTS), 'This bot has the tools.');
  isWell();
});

test('each opening of Settings is fresh, by the gear and by the button: no bot is chosen, nothing of before is there, and each part waits', async () => {
  const ways = ['Settings', CHOOSE];
  for (const [way, answers, ...before] of ways.flatMap((name) => [
    [name, { tools: () => ({ hasTools: true, isOwn: true }) }, 'This bot has the tools.', 'yes, throw it away'],
    [name, { bots: () => ({ error: ERROR }), yeses: () => ({ error: ERROR }) }, ERROR.what, ERROR.what],
    [name, { tools: () => ({ error: ERROR }) }, ERROR.what, 'yes, throw it away'],
  ])) {
    const worker = makeWorker([], { answers });
    await show(worker);
    /** Opens it with all answers held, and gives all that stands there. */
    const open = async () => {
      const held = { bots: hold(worker, 'bots'), hosts: hold(worker, 'hosts'), yeses: hold(worker, 'yeses') };
      const opened = await soon(() => press(way));
      isInSettings();
      assert.deepEqual([spinnersIn(HOST), spinnersIn(BOTS), spinnersIn(APPROVALS), buttons(), panel.find({ role: 'combobox' })], [1, 1, 1, ['Back'], null]);
      return { held, opened, seen: [partText(HOST), partText(BOTS), partText(APPROVALS)] };
    };
    const first = await open();
    first.held.bots[0].resolve((answers.bots ?? (() => ({ bots: [{ id: 'bot-1', name: 'Ranger' }, { id: 'bot-2', name: 'Scout' }] })))());
    first.held.hosts[0].resolve({ githubHost: 'github.com', hosts: [{ host: 'github.com', signedIn: true, state: 'success' }] });
    first.held.yeses[0].resolve((answers.yeses ?? (() => ({ yeses: [{ what: 'deleted', name: 'old-x5v7wq9r', words: 'yes, throw it away', at: '2026-12-20T19:02:00.000Z' }] })))());
    await first.opened.done;
    if (answers.tools) await panel.select(choice(), 'bot-2');
    has(partText(BOTS), before[0]);
    has(partText(APPROVALS), before[1]);
    await press('Back');

    const second = await open();
    assert.deepEqual(second.seen, first.seen, 'as at the very first opening');
    second.held.bots[0].resolve({ bots: [{ id: 'bot-2', name: 'Scout' }] });
    second.held.hosts[0].resolve({ githubHost: 'github.com', hosts: [{ host: 'github.com', signedIn: true, state: 'success' }] });
    second.held.yeses[0].resolve({ yeses: [] });
    await second.opened.done;
    assert.deepEqual([panel.valueOf(choice()), choice().props.options.map(({ label }) => label), buttons()], ['', ['Scout'], ['Back']]);
    assert.deepEqual([spinnersIn(HOST), spinnersIn(BOTS), spinnersIn(APPROVALS)], [0, 0, 0]);
    has(partText(APPROVALS), 'Nothing yet.');
    hasNot(all(), 'This bot', 'yes, throw it away', ERROR.what);
    assert.equal(worker.count('tools'), answers.tools ? 1 : 0, 'no bot is asked by itself');
    isWell();
    await panel.unmount();
  }
});

test('an answer to an earlier opening of Settings changes nothing in a later one, whenever it comes, good or failed', async () => {
  const bots = (name) => ({ bots: [{ id: name, name }] });
  const yeses = (words) => ({ yeses: [{ what: 'made', name: 'hello-x5v7wq9r', words, at: '2026-12-21T19:02:00.000Z' }] });
  const failed = { error: ERROR };
  for (const [name, title, make] of [['bots', BOTS, bots], ['yeses', APPROVALS, yeses]]) {
    for (const [old, now] of [[make('of before'), make('of now')], [failed, make('of now')], [make('of before'), failed]]) {
      for (const when of ['before it opens again', 'before the answer of now', 'after the answer of now']) {
        const where = `${name}: ${old.error ? 'a failure' : 'a list'} ${when}`;
        const worker = makeWorker([on()]);
        await show(worker);
        const held = hold(worker, name);
        const waiting = [await soon(() => press('Settings')), await soon(() => press('Back'))];
        const comes = (moment) => when === moment && soon(() => held[0].resolve(old));
        await comes('before it opens again');
        waiting.push(await soon(() => press('Settings')));
        await comes('before the answer of now');
        assert.equal(spinnersIn(title), 1, `${where}: it still waits`);
        hasNot(partText(title), 'of before', ERROR.what);
        assert.equal(name === 'bots' && panel.find({ role: 'combobox' }) !== null, false, `${where}: no list yet`);

        await soon(() => held[1].resolve(now));
        await comes('after the answer of now');
        await Promise.all(waiting.map(({ done }) => done));
        assert.equal(spinnersIn(title), 0, where);
        // What stands there: the names to choose from, or the words of the yes.
        const list = panel.find({ role: 'combobox' })?.props.options.map(({ label }) => label) ?? [];
        const shown = name === 'bots' ? list : textsOf(part(title)).filter((text) => text.startsWith('"'));
        assert.deepEqual(shown, now.error ? [] : [name === 'bots' ? 'of now' : '"of now"'], where);
        if (now.error) has(partText(title), ...Object.values(ERROR));
        else hasNot(all(), ERROR.what);
        assert.equal(held.length, 2);
        isWell();
        await panel.unmount();
      }
    }
  }
});

test('what is on its way for the tools of a bot at "Back" was asked once and its answer is never shown; the bot chosen again is asked anew', async () => {
  const [HAS, HAS_NOT, FAILED] = [{ hasTools: true, isOwn: true }, { hasTools: false, isOwn: false }, { error: ERROR }];
  const look = { bot: 'bot-2', what: 'look' };
  const stands = (answer) => {
    has(partText(BOTS), ...(answer.error ? Object.values(ERROR) : [answer.hasTools ? 'This bot has the tools.' : 'This bot does not have the tools.']));
    hasNot(partText(BOTS), ...[HAS, HAS_NOT].filter((one) => one !== answer).map((one) => (one.hasTools ? 'This bot has the tools.' : 'This bot does not have the tools.')), ...(answer.error ? [] : [ERROR.what]));
    assert.deepEqual([buttons(), spinnersIn(BOTS)], [['Back', ...(answer.error ? [] : [answer.hasTools ? 'Take them back' : 'Give the tools'])], 0]);
  };
  for (const [what, button, atFirst, good, other] of [['look', undefined, undefined, HAS, HAS_NOT], ['give', 'Give the tools', HAS_NOT, HAS, HAS_NOT], ['take', 'Take them back', HAS, HAS_NOT, HAS]]) {
    for (const [old, now] of [[good, other], [FAILED, other], [good, FAILED]]) {
      for (const when of ['before it opens again', 'before a bot is chosen', 'before the answer of now', 'after the answer of now']) {
        const worker = makeWorker([on()], { answers: { tools: () => atFirst } });
        await show(worker);
        await press('Settings');
        if (button) await panel.select(choice(), 'bot-2');
        const held = hold(worker, 'tools');
        const waiting = [await soon(() => (button ? press(button) : panel.select(choice(), 'bot-2'))), await soon(() => press('Back'))];
        const comes = (moment) => when === moment && soon(() => held[0].resolve(old));
        await comes('before it opens again');
        isEveryday();
        waiting.push(await soon(() => press('Settings')));
        await comes('before a bot is chosen');
        assert.deepEqual([panel.valueOf(choice()), buttons(), spinnersIn(BOTS)], ['', ['Back'], 0], `${what}, ${when}`);
        hasNot(partText(BOTS), 'This bot', ERROR.what);

        waiting.push(await soon(() => panel.select(choice(), 'bot-2')));
        await comes('before the answer of now');
        assert.deepEqual([panel.valueOf(choice()), buttons(), spinnersIn(BOTS)], ['bot-2', ['Back'], 1], `${what}, ${when}: it still waits`);
        hasNot(partText(BOTS), 'This bot', ERROR.what);
        await soon(() => held[1].resolve(now));
        stands(now);
        await comes('after the answer of now');
        await Promise.all(waiting.map(({ done }) => done));
        stands(now);
        assert.deepEqual(worker.of('tools'), [...(button ? [look] : []), { bot: 'bot-2', what }, look], 'each question once');
        isWell();
        await panel.unmount();
      }
    }
  }
});

test('the tools of one bot, another, and the first again: only the answer to the last question counts', async () => {
  const theirs = { hasTools: true, isOwn: true };
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
    const worker = makeWorker([on()]);
    await show(worker);
    await press('Settings');
    const held = hold(worker, 'tools');
    const chosen = [];
    for (const bot of ['bot-1', 'bot-2', 'bot-1']) chosen.push(await soon(() => panel.select(choice(), bot)));
    assert.deepEqual(worker.of('tools').map(({ bot }) => bot), ['bot-1', 'bot-2', 'bot-1']);
    const answers = [order[0] === 0 ? { error: ERROR } : theirs, order[0] === 0 ? theirs : { error: ERROR }, { hasTools: false, isOwn: false }];
    let isAnswered = false;
    for (const which of order) {
      await soon(() => held[which].resolve(answers[which]));
      isAnswered ||= which === 2;
      const where = `after the answer ${which} of ${order}`;
      hasNot(all(), ERROR.what);
      hasNot(buttons().join(), 'Take them back');
      assert.equal(buttons().includes('Give the tools'), isAnswered, where);
      assert.equal(spinnersIn(BOTS) > 0, !isAnswered, where);
    }
    await Promise.all(chosen.map(({ done }) => done));
    isWell();
    await panel.unmount();
  }
});

// ---- With the real worker

test('the panel and the real worker understand each other: what gh refuses stands in the panel', async () => {
  useRealTime();
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'codespaces-for-orca-home-'));
  const { HOME, PATH } = process.env;
  let worker;
  try {
    mkdirSync(join(home, 'bin'));
    for (const name of ['gh', 'orca', 'ssh']) {
      writeFileSync(join(home, 'bin', name), '#!/bin/sh\necho "made up: no network" >&2\nexit 1\n');
      chmodSync(join(home, 'bin', name), 0o755);
    }
    Object.assign(process.env, { HOME: home, PATH: join(home, 'bin') });
    const host = mockHost();
    worker = await mountWorker(await import('../worker.mjs'), { host });
    const { error } = await worker.request('overview', {});
    assert.ok(error?.what, 'the worker answers with an error');
    panel = await mount(await import('../panel.tsx'), { host });
    has(panel.findAll({ type: 'Text' }).concat(panel.findAll({ type: 'Callout' })).map(({ text }) => text).join(' '), error.what, error.state, error.next);
    await press('Settings');
    has(partText(APPROVALS), 'Nothing yet.');
    const { error: refused } = await worker.request('bots', {});
    has(partText(BOTS), refused.what, refused.state, refused.next);
    isWell();
  } finally {
    await worker?.deactivate();
    Object.assign(process.env, { HOME, PATH });
    rmSync(home, { recursive: true, force: true });
  }
});

// ---- Group 5: GitHub Enterprise Cloud (GHE.com) host label, billing wording, and Settings host switcher

test('Everyday view on GHE.com shows a muted host label under Codespaces and enterprise billing footer without personal billing link; github.com stays unchanged', async () => {
  await show(makeWorker([on(), off()], { githubHost: 'example.ghe.com' }));
  isWell();
  isEveryday();
  const isOutside = (one) => !frames().some((frame) => inside(frame, one));
  const outsideTexts = panel.findAll({ type: 'Text' }).filter(isOutside).map(({ text }) => text);
  assert.ok(outsideTexts.some((text) => text === 'example.ghe.com'), `host label outside cards: ${outsideTexts}`);
  isMuted(every()[0], 'example.ghe.com');
  const footer = "Estimates at GitHub's list prices. Billed to your organization or enterprise.";
  assert.equal(outsideTexts.at(-1), footer);
  isMuted(every()[0], footer);
  hasNot(all(), 'before free hours', 'https://github.com/settings/billing', 'Your real bill');
  assert.deepEqual(panel.findAll({ type: 'Link' }), []);

  // Empty state on GHE.com still shows the muted host label and no billing footer.
  await panel.unmount();
  await show(makeWorker([], { githubHost: 'example.ghe.com' }));
  isMuted(every()[0], 'example.ghe.com');
  hasNot(all(), 'Estimates', 'before free hours', 'Your real bill');
  assert.deepEqual(panel.findAll({ type: 'Link' }), []);

  // Contrast: github.com shows no host label and keeps personal billing footer + link.
  await panel.unmount();
  await show(makeWorker([on()], { githubHost: 'github.com' }));
  hasNot(panel.findAll({ type: 'Text' }).filter(isOutside).map(({ text }) => text).join(' '), 'github.com');
  assert.deepEqual(panel.findAll({ type: 'Link' }).map(({ text, props }) => [text, props.href]), [['Your real bill', 'https://github.com/settings/billing']]);
  isWell();
});

test('Settings price note on GHE.com omits "before free hours" and states organizations and enterprises have no free hours', async () => {
  for (const [codespaces, pricesReadOn, storagePerGbMonth] of [
    [[on()], '2026-12-22', 0.07],
    [[], '2027-02-03', 0.09],
  ]) {
    await show(makeWorker(codespaces, { githubHost: 'example.ghe.com', pricesReadOn, storagePerGbMonth }));
    await press('Settings');
    isInSettings();
    const outside = panel.findAll({ type: 'Text' }).filter((one) => !frames().some((frame) => inside(frame, one)));
    assert.equal(outside.length, 1, `one price note outside the three sections: ${outside.map(({ text }) => text)}`);
    const note = outside[0].text;
    isMuted(every()[0], note);
    has(note, 'Organizations and enterprises have no free hours.', `$${storagePerGbMonth}`);
    hasNot(note, 'before free hours');
    assert.deepEqual(panel.findAll({ type: 'Link' }), []);
    isWell();
    await panel.unmount();
  }
});

test('Settings draws Bots, Approvals, and price note at once while only GitHub host waits for hosts; a hosts error stays inside GitHub host', async () => {
  const worker = makeWorker([on()]);
  await show(worker);
  const heldHosts = hold(worker, 'hosts');
  const opened = await soon(() => press('Settings'));
  isInSettings();
  assert.deepEqual([spinnersIn(HOST), spinnersIn(BOTS), spinnersIn(APPROVALS)], [1, 0, 0]);
  assert.ok(choice(), 'bot Select is already rendered while hosts is pending');
  has(partText(APPROVALS), 'yes, throw it away');
  has(all(), "Estimates at GitHub's prices of Dec 22, 2026");
  hasNoTextInput();

  await soon(() => heldHosts[0].resolve({ error: ERROR }));
  await opened.done;
  assert.deepEqual([spinnersIn(HOST), spinnersIn(BOTS), spinnersIn(APPROVALS)], [0, 0, 0]);
  has(partText(HOST), ...Object.values(ERROR));
  hasNot(partText(BOTS), ERROR.what);
  hasNot(partText(APPROVALS), ERROR.what);
  assert.ok(choice());
  has(partText(APPROVALS), 'yes, throw it away');
  hasNoTextInput();
  isWell();
});

test('Settings GitHub host with 2+ signed-in hosts shows Select with only signed-in options, placeholder command without example.ghe.com, and no text input', async () => {
  const worker = makeWorker([on()], {
    answers: {
      hosts: () => ({
        githubHost: 'github.com',
        hosts: [
          { host: 'github.com', signedIn: true, state: 'success' },
          { host: 'alpha.ghe.com', signedIn: true, state: 'success' },
          { host: 'beta.ghe.com', signedIn: true, state: 'error' },
          { host: 'offline.ghe.com', signedIn: false, state: 'error' },
        ],
      }),
    },
  });
  await show(worker);
  await press('Settings');
  isInSettings();
  hasNoTextInput();

  const select = hostChoice();
  assert.ok(select, `host Select in ${partText(HOST)}`);
  assert.equal(select.label, 'GitHub host');
  assert.equal(panel.valueOf(select), 'github.com');
  assert.deepEqual(select.props.options.map(({ value }) => value), ['github.com', 'alpha.ghe.com', 'beta.ghe.com']);
  has(partText(HOST), 'gh auth login -h <name>.ghe.com -s codespace', 'gh auth login -h offline.ghe.com -s codespace');
  hasNot(partText(HOST), 'example.ghe.com');
  isWell();
});

test('Settings GitHub host with 1 matching signed-in host shows compact current host, no Select or switch button, no text input, and placeholder command', async () => {
  for (const activeHost of ['github.com', 'acme.ghe.com']) {
    const worker = makeWorker([on()], { githubHost: activeHost });
    await show(worker);
    await press('Settings');
    isInSettings();
    hasNoTextInput();
    assert.equal(hostChoice(), null, `no Select for single matching host ${activeHost}`);
    assert.deepEqual(hostButtons(), [], `no switch button for single matching host ${activeHost}`);
    has(partText(HOST), `Current host: ${activeHost}`, 'gh auth login -h <name>.ghe.com -s codespace');
    hasNot(partText(HOST), 'example.ghe.com');
    isWell();
    await panel.unmount();
  }
});

test('Settings GitHub host with 1 signed-in host differing from active host shows not-signed-in notice, direct Switch button, and deduplicated sign-in command', async () => {
  for (const [label, hostList] of [
    ['active host absent from list', [{ host: 'example.ghe.com', signedIn: true, state: 'success' }]],
    ['active host listed as not signed in', [{ host: 'github.com', signedIn: false, state: 'error' }, { host: 'example.ghe.com', signedIn: true, state: 'success' }]],
  ]) {
    const worker = makeWorker([on()], {
      githubHost: 'github.com',
      answers: {
        hosts: () => ({ githubHost: worker.githubHost, hosts: hostList }),
      },
    });
    await show(worker);
    await press('Settings');
    isInSettings();
    hasNoTextInput();
    assert.equal(hostChoice(), null, label);
    assert.ok(hostButtons().includes('Switch to example.ghe.com'), `${label}: ${hostButtons()}`);
    has(partText(HOST), 'github.com', /not signed in/i);
    const loginCmd = 'gh auth login -h github.com -s codespace';
    assert.equal(partText(HOST).split(loginCmd).length - 1, 1, `${label}: sign-in command shown once in ${partText(HOST)}`);
    hasNot(partText(HOST), '<name>.ghe.com');

    worker.codespaces = [on({ name: 'ghe-1', title: 'enterprise app' })];
    await press('Switch to example.ghe.com');
    assert.deepEqual(worker.of('switch-host'), [{ githubHost: 'example.ghe.com' }], label);
    await press('Back');
    isMuted(every()[0], 'example.ghe.com');
    cardOf('enterprise app');
    isWell();
    await panel.unmount();
  }
});

test('Settings GitHub host with 0 signed-in hosts shows current host not signed in, no switcher, active-host sign-in command, and no text input', async () => {
  for (const activeHost of ['github.com', 'acme.ghe.com']) {
    const worker = makeWorker([on()], {
      githubHost: activeHost,
      answers: { hosts: () => ({ githubHost: activeHost, hosts: [] }) },
    });
    await show(worker);
    await press('Settings');
    isInSettings();
    hasNoTextInput();
    assert.equal(hostChoice(), null, activeHost);
    assert.deepEqual(hostButtons(), [], activeHost);
    has(partText(HOST), activeHost, /not signed in/i, `gh auth login -h ${activeHost} -s codespace`);
    hasNot(partText(HOST), '<name>.ghe.com', 'example.ghe.com');
    isWell();
    await panel.unmount();
  }
});

test('Settings GitHub host shows per-host sign-in command for each not-signed-in host and "not reachable now" only for timeout', async () => {
  const withTimeout = makeWorker([on()], {
    answers: {
      hosts: () => ({
        githubHost: 'github.com',
        hosts: [
          { host: 'github.com', signedIn: true, state: 'success' },
          { host: 'alpha.ghe.com', signedIn: false, state: 'error' },
          { host: 'beta.ghe.com', signedIn: false, state: 'refresh_expired' },
          { host: 'gamma.ghe.com', signedIn: false, state: 'timeout' },
        ],
      }),
    },
  });
  await show(withTimeout);
  await press('Settings');
  hasNoTextInput();
  const textWithTimeout = partText(HOST);
  has(
    textWithTimeout,
    'gh auth login -h alpha.ghe.com -s codespace',
    'gh auth login -h beta.ghe.com -s codespace',
    'gh auth login -h gamma.ghe.com -s codespace',
    /not reachable now/i,
    'gh auth login -h <name>.ghe.com -s codespace',
  );
  hasNot(textWithTimeout, 'example.ghe.com');
  isWell();
  await panel.unmount();

  // Contrast: without any timeout host, "not reachable now" is absent.
  const withoutTimeout = makeWorker([on()], {
    answers: {
      hosts: () => ({
        githubHost: 'github.com',
        hosts: [
          { host: 'github.com', signedIn: true, state: 'success' },
          { host: 'alpha.ghe.com', signedIn: false, state: 'error' },
          { host: 'beta.ghe.com', signedIn: false, state: 'refresh_expired' },
        ],
      }),
    },
  });
  await show(withoutTimeout);
  await press('Settings');
  has(partText(HOST), 'gh auth login -h alpha.ghe.com -s codespace', 'gh auth login -h beta.ghe.com -s codespace');
  hasNot(partText(HOST), /not reachable now/i);
  isWell();
});

test('successful switch clears old overview, errors, and password, fences in-flight overview from old host, and reloads overview and yeses', async () => {
  const twoHosts = () => ({
    githubHost: worker.githubHost,
    hosts: [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'alpha.ghe.com', signedIn: true, state: 'success' },
    ],
  });
  const worker = makeWorker([on(), off()], {
    answers: {
      hosts: twoHosts,
      yeses: () => ({
        yeses: worker.githubHost === 'alpha.ghe.com'
          ? [{ what: 'made', name: 'ghe-1', words: 'yes on enterprise', at: '2026-12-22T10:00:00.000Z' }]
          : [{ what: 'deleted', name: 'old-x5v7wq9r', words: 'yes, throw it away', at: '2026-12-20T19:02:00.000Z' }],
      }),
    },
  });
  await show(worker);
  // Populate password and a panel-local error on github.com.
  await press('Show password');
  assert.deepEqual(fields('hello world'), [PASSWORD]);
  worker.answers = { ...worker.answers, act: () => ({ error: ERROR }) };
  await press('Start');
  has(cardOf('docs site').text, ERROR.what);
  worker.answers = { hosts: twoHosts, yeses: worker.answers.yeses };

  await press('Settings');
  has(partText(APPROVALS), 'yes, throw it away');

  // Start an in-flight overview for the old host before switching.
  const heldOverviews = hold(worker, 'overview');
  await soon(null, MINUTE);
  assert.equal(heldOverviews.length, 1, 'old-host overview is in flight');

  const switching = await soon(() => panel.select(hostChoice(), 'alpha.ghe.com'));
  assert.deepEqual(worker.of('switch-host'), [{ githubHost: 'alpha.ghe.com' }]);
  assert.equal(heldOverviews.length, 2, 'new-host overview requested after switch');

  // Resolve the stale old-host overview first: it must be fenced and dropped.
  await soon(() => heldOverviews[0].resolve(answerNow([on({ title: 'stale github.com app' })], 'github.com')));
  // Resolve the new-host overview.
  await soon(() => heldOverviews[1].resolve(answerNow([on({ name: 'ghe-1', title: 'enterprise app', repository: 'acme/app' })], 'alpha.ghe.com')));
  await switching.done;

  has(partText(APPROVALS), 'yes on enterprise');
  hasNot(partText(APPROVALS), 'yes, throw it away');
  has(all(), 'Organizations and enterprises have no free hours.');
  hasNot(all(), 'before free hours');

  await press('Back');
  isEveryday();
  isMuted(every()[0], 'alpha.ghe.com');
  cardOf('enterprise app');
  has(all(), "Estimates at GitHub's list prices. Billed to your organization or enterprise.");
  hasNot(all(), 'hello world', 'docs site', 'stale github.com app', PASSWORD, ERROR.what, 'Your real bill');
  assert.deepEqual(fields(), []);
  isWell();
});

test('refused switch shows the three-part error in GitHub host and keeps old host and overview intact', async () => {
  const refusal = {
    what: 'Stop hello-x5v7wq9r before switching GitHub hosts.',
    state: 'The GitHub host is still github.com.',
    next: 'Stop it in the panel first, then try again.',
  };
  const worker = makeWorker([on()], {
    answers: {
      hosts: () => ({
        githubHost: 'github.com',
        hosts: [
          { host: 'github.com', signedIn: true, state: 'success' },
          { host: 'alpha.ghe.com', signedIn: true, state: 'success' },
        ],
      }),
      'switch-host': () => ({ error: refusal }),
    },
  });
  await show(worker);
  await press('Settings');
  await panel.select(hostChoice(), 'alpha.ghe.com');

  has(partText(HOST), refusal.what, refusal.state, refusal.next);
  hasNot(partText(BOTS), refusal.what);
  hasNot(partText(APPROVALS), refusal.what);
  assert.equal(panel.valueOf(hostChoice()), 'github.com');
  hasNoTextInput();

  await press('Back');
  isEveryday();
  cardOf('hello world');
  hasNot(all(), 'alpha.ghe.com');
  assert.deepEqual(panel.findAll({ type: 'Link' }).map(({ props }) => props.href), ['https://github.com/settings/billing']);
  isWell();
});

test('a stale hosts answer from an earlier opening of Settings is ignored', async () => {
  const staleGood = {
    githubHost: 'github.com',
    hosts: [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'stale.ghe.com', signedIn: true, state: 'success' },
    ],
  };
  const freshGood = {
    githubHost: 'github.com',
    hosts: [
      { host: 'github.com', signedIn: true, state: 'success' },
      { host: 'fresh.ghe.com', signedIn: true, state: 'success' },
    ],
  };
  for (const [old, now] of [[staleGood, freshGood], [{ error: ERROR }, freshGood], [staleGood, { error: ERROR }]]) {
    for (const when of ['before it opens again', 'before the answer of now', 'after the answer of now']) {
      const where = `hosts: ${old.error ? 'error' : 'list'} ${when}`;
      const worker = makeWorker([on()]);
      await show(worker);
      const held = hold(worker, 'hosts');
      const waiting = [await soon(() => press('Settings')), await soon(() => press('Back'))];
      assert.equal(held.length, 1, `${where}: hosts asked on first opening of Settings`);
      const comes = (moment) => when === moment && soon(() => held[0].resolve(old));
      await comes('before it opens again');
      waiting.push(await soon(() => press('Settings')));
      await comes('before the answer of now');
      assert.equal(spinnersIn(HOST), 1, `${where}: still waiting`);
      hasNot(partText(HOST), 'stale.ghe.com', ERROR.what);
      assert.equal(hostChoice(), null, `${where}: no stale host Select`);

      await soon(() => held[1].resolve(now));
      await comes('after the answer of now');
      await Promise.all(waiting.map(({ done }) => done));
      assert.equal(spinnersIn(HOST), 0, where);
      hasNot(partText(HOST), 'stale.ghe.com');
      if (now.error) {
        has(partText(HOST), ...Object.values(ERROR));
      } else {
        assert.deepEqual(hostChoice().props.options.map(({ value }) => value), ['github.com', 'fresh.ghe.com'], where);
        hasNot(partText(HOST), ERROR.what);
      }
      assert.equal(held.length, 2);
      isWell();
      await panel.unmount();
    }
  }
});
