// Issue 14: in the real panel mounted against the real worker, choosing a bot again while
// "Give the tools" is still running for it must not settle on the bot's stale pre-change state.
// Self-contained so `scripts/check-orca.js` can run it without `test/`.
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const RANGER = { id: '50000000-0000-4000-8000-000000000001', name: 'Ranger', agent: 'claude', paused: false, specialty: 'Looks after hello.', linked: [] };
const SCOUT = { id: '0a000000-0000-4000-8000-0000000000b2', name: 'Scout', agent: 'claude', paused: false, specialty: 'Looks after docs.', linked: [] };
const BOTS = 'Which bots may use the plugin';

function findNodeOnPath(pathValue) {
  for (const folder of (pathValue ?? '').split(delimiter).filter(isAbsolute)) {
    const candidate = join(folder, 'node');
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  return process.execPath;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function until(condition, what) {
  const giveUpAt = Date.now() + 20_000;
  for (;;) {
    const value = await condition();
    if (value) return value;
    assert.ok(Date.now() < giveUpAt, `waited too long for: ${what}`);
    await pause(5);
  }
}

/**
 * Self-contained stand-in script for `orca`: answers `bot list` and `bot tools` (`look`, `add`, `rm`),
 * keeps per-bot tool state in `state.json`, logs calls to `calls.jsonl`, and can deterministically
 * hold at `bot tools add` using marker files (no timers decide the test outcome).
 */
const ORCA_STAND_IN_SOURCE = `
import fs from 'node:fs';
import path from 'node:path';

const [dir, ...argv] = process.argv.slice(2);
const stateFile = path.join(dir, 'state.json');
const callsFile = path.join(dir, 'calls.jsonl');
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms) => Atomics.wait(sleeper, 0, 0, ms);
const at = (name) => path.join(dir, name);
const mark = (name) => fs.writeFileSync(at(name), '');
const marked = (name) => fs.existsSync(at(name));

function locked(work) {
  const lock = at('lock');
  const giveUpAt = Date.now() + 20_000;
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() > giveUpAt) throw new Error('orca stand-in lock never came free');
      sleepSync(2);
    }
  }
  try {
    return work();
  } finally {
    fs.rmdirSync(lock);
  }
}

const load = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const update = (change) => locked(() => {
  const state = load();
  const result = change(state);
  fs.writeFileSync(stateFile, JSON.stringify(state));
  return result;
});

function finish(code, answer) {
  fs.writeSync(1, JSON.stringify(answer) + '\\n');
  if (code !== 0) fs.writeSync(2, answer.error.message + '\\n');
  fs.appendFileSync(callsFile, JSON.stringify({ event: 'end', pid: process.pid }) + '\\n');
  process.exit(code);
}
const good = (result) => finish(0, { id: 'made-up', ok: true, result });
const bad = (message, code = 'made_up') => finish(1, { id: 'made-up', ok: false, error: { code, message } });

const withoutQuotes = (text) => (text.match(/(?:"(?:\\\\.|[^"\\\\])*"|'[^']*'|\\\\.|[^\\s"'\\\\])+/g) ?? [])
  .map((word) => word.replace(/"((?:\\\\.|[^"\\\\])*)"|'([^']*)'|\\\\(.)/g, (_, d, s, o) => d?.replace(/\\\\(["\\\\$\`])/g, '$1') ?? s ?? o))
  .join(' ');

function flag(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

function holdAt(point) {
  const isHere = update((state) => {
    if (state.holdAt !== point) return false;
    state.holdAt = null;
    return true;
  });
  if (!isHere) return;
  mark('reached-' + point);
  const giveUpAt = Date.now() + 60_000;
  while (!marked('release-' + point) && !marked('over')) {
    if (Date.now() > giveUpAt) bad('held and never let go');
    sleepSync(5);
  }
}

const command = argv.slice(0, 2).filter((w) => !w.startsWith('-')).join(' ');
fs.appendFileSync(callsFile, JSON.stringify({ event: 'orca', pid: process.pid, command, argv }) + '\\n');

if (command === 'bot list') {
  const { bots } = locked(load);
  good({ bots, unreachable: [], clients: [] });
} else if (command === 'bot tools') {
  const what = ['add', 'rm'].includes(argv[2]) ? argv[2] : null;
  const word = argv[3];
  const id = flag('--bot');
  const name = what === 'add' ? flag('--name') : word;
  if (what) holdAt('bot tools ' + what);
  const state = locked(load);
  if (!state.bots.some((b) => b.id === id)) bad('there is no bot ' + id);
  const entry = state.tools[id] ?? { own: [], inherited: [] };
  const own = entry.own ?? [];
  const inherited = entry.inherited ?? [];
  if (!what) good({ own, inherited, problems: [] });
  const isThere = own.some((one) => one.name === name);
  if (isThere === (what === 'add')) bad(name + ' is ' + (isThere ? 'there already' : 'not there'));
  const after = what === 'add'
    ? [...own, { name, detail: withoutQuotes(word), remote: false }]
    : own.filter((one) => one.name !== name);
  update((s) => { s.tools[id] = { ...entry, own: after, inherited }; });
  good({ name });
} else {
  bad('orca stand-in: unexpected command ' + argv.join(' '));
}
`;

/** Helpers to inspect the rendered panel tree, matching `test-orca/panel.test.js`. */
function panelHelpers(panel) {
  const inside = (parent, element) => !parent || element.path.startsWith(`${parent.path}/`);
  const textIn = (node) => (typeof node === 'string'
    ? node
    : [node.props.title, node.props.description, ...(node.props.items ?? []).flatMap(({ label, value }) => [label, value]), ...node.children.map(textIn)].join(' ').replace(/\s+/g, ' ').trim());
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
  const headings = () => panel.findAll({ type: 'Heading' }).map(({ text }) => text);
  const nameOf = ({ text, label }) => text || label;
  const buttons = () => panel.findAll({ role: 'button' }).map(nameOf);
  const press = (name) => panel.press(panel.findAll({ role: 'button' }).find((one) => nameOf(one) === name) ?? assert.fail(`no button "${name}" among ${buttons()}`));
  const part = (title) => frames().find((frame) => panel.findAll({ type: 'Heading' }).some((one) => inside(frame, one) && one.text === title && one.props.level === 2)) ?? assert.fail(`no part "${title}"`);
  const partText = (title) => part(title).text.replace(/\s/g, ' ');
  const spinnersIn = (title) => panel.findAll({ type: 'Spinner' }).filter((one) => inside(part(title), one)).length;
  const choice = () => panel.find({ role: 'combobox' }) ?? panel.find({ role: 'radiogroup' }) ?? assert.fail('no choice of a bot');
  const isWell = () => assert.deepEqual([panel.errors, panel.warnings, panel.refusals], [[], [], []]);
  const soon = async (act) => {
    const done = act();
    for (let i = 0; i < 10; i += 1) {
      void panel.settled();
      await new Promise((resolve) => setImmediate(resolve));
    }
    return { done };
  };
  const waitFor = (condition, what) => until(() => {
    void panel.settled();
    return condition();
  }, what);
  return { buttons, choice, headings, isWell, partText, press, soon, spinnersIn, waitFor };
}

async function withRealPanelAndWorker(run) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'codespaces-for-orca-bot-tools-'));
  const { HOME, PATH } = process.env;
  const binDir = join(home, 'bin');
  const stateDir = join(home, 'orca-state');
  const stateFile = join(stateDir, 'state.json');
  const callsFile = join(stateDir, 'calls.jsonl');
  const orcaScript = join(home, 'orca-stand-in.mjs');
  const nodeBin = findNodeOnPath(PATH);
  let worker;
  let panel;

  const mark = (name) => writeFileSync(join(stateDir, name), '');
  const marked = (name) => existsSync(join(stateDir, name));
  const lines = () => (existsSync(callsFile) ? readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const runningOrcaPids = () => new Set(lines().filter(({ event, pid }) => event === 'orca' && isAlive(pid)).map(({ pid }) => pid));

  try {
    mkdirSync(binDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(stateFile, JSON.stringify({
      holdAt: null,
      bots: [RANGER, SCOUT],
      tools: {
        [RANGER.id]: { own: [], inherited: [] },
        // Scout inherits the tools so its panel text is unmistakable and does not depend on launcher path.
        [SCOUT.id]: { own: [], inherited: [{ name: 'codespaces' }] },
      },
    }));
    writeFileSync(callsFile, '');
    writeFileSync(orcaScript, ORCA_STAND_IN_SOURCE);

    for (const name of ['gh', 'ssh']) {
      writeFileSync(join(binDir, name), '#!/bin/sh\necho "made up: no network" >&2\nexit 1\n', { mode: 0o755 });
    }
    writeFileSync(
      join(binDir, 'orca'),
      `#!/bin/sh\nexec '${nodeBin.replaceAll("'", "'\\''")}' '${orcaScript.replaceAll("'", "'\\''")}' '${stateDir.replaceAll("'", "'\\''")}' "$@"\n`,
      { mode: 0o755 },
    );
    chmodSync(join(binDir, 'orca'), 0o755);

    Object.assign(process.env, { HOME: home, PATH: [binDir, PATH].filter(Boolean).join(delimiter) });
    const host = mockHost();
    worker = await mountWorker(await import('../worker.mjs'), { host });
    panel = await mount(await import('../panel.tsx'), { host });

    const setHold = (point) => {
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      state.holdAt = point;
      writeFileSync(stateFile, JSON.stringify(state));
    };
    const reached = (point) => until(() => marked(`reached-${point}`), `orca to reach ${point}`);
    const release = (point) => mark(`release-${point}`);
    const endedScoutToolLooks = () => {
      const all = lines();
      const ended = new Set(all.filter(({ event }) => event === 'end').map(({ pid }) => pid));
      return all.filter(({ event, command, argv, pid }) =>
        event === 'orca' && command === 'bot tools' && !['add', 'rm'].includes(argv[2]) && argv.includes(SCOUT.id) && ended.has(pid)).length;
    };
    const letUnheldRun = async (heldPids, pending, rounds = 2) => {
      const runningUnheld = () => lines().filter(({ event, pid }) => event === 'orca' && !heldPids.has(pid) && isAlive(pid));
      for (let i = 0; i < rounds; i += 1) {
        const before = endedScoutToolLooks();
        // `worker.request` waits for all in-flight worker work to settle before resolving its own promise,
        // so start it now, wait for Scout's `orca bot tools` call to complete, and await its promise after release.
        pending.push(worker.request('tools', { bot: SCOUT.id, what: 'look' }));
        await until(() => endedScoutToolLooks() > before, 'Scout look to finish in orca stand-in');
        await until(() => runningUnheld().length === 0, 'unheld orca calls to finish');
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    await run({ panel, worker, ui: panelHelpers(panel), setHold, reached, release, runningOrcaPids, letUnheldRun });
  } finally {
    mark('over');
    await until(() => runningOrcaPids().size === 0, 'all stand-in orca processes to exit');
    await panel?.unmount();
    await worker?.deactivate();
    Object.assign(process.env, { HOME, PATH });
    rmSync(home, { recursive: true, force: true });
  }
}

test('switching to another bot and back while Give the tools is running does not show the old state', async () => {
  await withRealPanelAndWorker(async ({ panel, ui, setHold, reached, release, runningOrcaPids, letUnheldRun }) => {
    const { buttons, choice, isWell, partText, press, soon, spinnersIn, waitFor } = ui;
    await press('Settings');
    await panel.select(choice(), RANGER.id);
    assert.ok(partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));
    assert.ok(buttons().includes('Give the tools'));

    setHold('bot tools add');
    const giving = await soon(() => press('Give the tools'));
    const pending = [giving.done];
    let textWhileRunning = '';
    try {
      await reached('bot tools add');
      const heldPids = runningOrcaPids();

      // Switching to another bot answers immediately without waiting for Ranger's Give the tools.
      pending.push((await soon(() => panel.select(choice(), SCOUT.id))).done);
      await waitFor(
        () => partText(BOTS).includes('This bot has the tools from the settings of your agent tool, so take them out there.'),
        'Scout to show its inherited tools while Ranger is still held',
      );

      // Choosing Ranger again while Give the tools is still running must not settle on the old state.
      pending.push((await soon(() => panel.select(choice(), RANGER.id))).done);
      await waitFor(() => panel.valueOf(choice()) === RANGER.id, 'Ranger to be selected again');
      await letUnheldRun(heldPids, pending, 2);
      void panel.settled();
      textWhileRunning = partText(BOTS);
    } finally {
      release('bot tools add');
    }

    await Promise.all(pending);
    await panel.settled();
    assert.ok(partText(BOTS).includes('This bot has the tools.'), partText(BOTS));
    assert.ok(!partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));
    assert.ok(
      !textWhileRunning.includes('This bot does not have the tools.'),
      `panel settled on stale state while Give the tools was still running: ${textWhileRunning}`,
    );
    assert.ok(buttons().includes('Take them back'), `buttons: ${buttons()}`);
    assert.ok(!buttons().includes('Give the tools'), `buttons: ${buttons()}`);
    assert.equal(spinnersIn(BOTS), 0);
    isWell();
  });
});

test('leaving Settings with Back and choosing the same bot again while Give the tools is running does not show the old state', async () => {
  await withRealPanelAndWorker(async ({ panel, ui, setHold, reached, release, runningOrcaPids, letUnheldRun }) => {
    const { buttons, choice, headings, isWell, partText, press, soon, spinnersIn, waitFor } = ui;
    await press('Settings');
    await panel.select(choice(), RANGER.id);
    assert.ok(partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));

    setHold('bot tools add');
    const giving = await soon(() => press('Give the tools'));
    const pending = [giving.done];
    let textWhileRunning = '';
    try {
      await reached('bot tools add');
      const heldPids = runningOrcaPids();

      pending.push((await soon(() => press('Back'))).done);
      await waitFor(() => headings().includes('Codespaces'), 'Back to leave Settings');

      pending.push((await soon(() => press('Settings'))).done);
      await waitFor(() => panel.find({ role: 'combobox' }) !== null, 'Settings to load the bot list while Give the tools is still running');

      pending.push((await soon(() => panel.select(choice(), RANGER.id))).done);
      await waitFor(() => panel.valueOf(choice()) === RANGER.id, 'Ranger to be chosen again');
      await letUnheldRun(heldPids, pending, 2);
      void panel.settled();
      textWhileRunning = partText(BOTS);
    } finally {
      release('bot tools add');
    }

    await Promise.all(pending);
    await panel.settled();
    assert.ok(partText(BOTS).includes('This bot has the tools.'), partText(BOTS));
    assert.ok(!partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));
    assert.ok(
      !textWhileRunning.includes('This bot does not have the tools.'),
      `panel settled on stale state after Back -> Settings while Give the tools was still running: ${textWhileRunning}`,
    );
    assert.ok(buttons().includes('Take them back'), `buttons: ${buttons()}`);
    assert.ok(!buttons().includes('Give the tools'), `buttons: ${buttons()}`);
    assert.equal(spinnersIn(BOTS), 0);
    isWell();
  });
});
