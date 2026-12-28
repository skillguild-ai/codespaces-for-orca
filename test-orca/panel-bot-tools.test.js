// Issue 14: in the real panel mounted against the real worker, choosing a bot again while
// "Give the tools" is still running for it must not settle on the bot's stale pre-change state.
// Self-contained so `scripts/check-orca.js` can run it without `test/`.
import { assert, mockHost, mount, mountWorker, test } from 'orca/testing';
import { ChildProcess } from 'node:child_process';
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

function kindOf(argv) {
  const words = argv.slice(0, 3).filter((word) => !word.startsWith('-'));
  if (words[0] === 'bot' && words[1] === 'tools' && ['add', 'rm'].includes(words[2])) return `bot tools ${words[2]}`;
  return words.slice(0, 2).join(' ');
}

function botOfArgv(argv) {
  const i = argv.indexOf('--bot');
  return i >= 0 ? argv[i + 1] : null;
}

function describeCalls(calls) {
  return calls.map((c, i) => `#${i} ${c.kind}${c.bot ? `(${c.bot === RANGER.id ? 'Ranger' : c.bot === SCOUT.id ? 'Scout' : c.bot})` : ''} [${c.startSeq}..${c.endSeq}]`).join(', ');
}

function assertStrictOrder(calls, expectedKinds, label) {
  assert.deepEqual(
    calls.map((c) => c.kind),
    expectedKinds,
    `${label}: orca call order was [${describeCalls(calls)}]`,
  );
  for (let i = 0; i < calls.length; i += 1) {
    assert.ok(calls[i].endSeq !== null, `${label}: call #${i} (${calls[i].kind}) did not close: [${describeCalls(calls)}]`);
    if (i > 0) {
      assert.ok(
        calls[i - 1].endSeq < calls[i].startSeq,
        `${label}: call #${i} (${calls[i].kind}, start=${calls[i].startSeq}) started before call #${i - 1} (${calls[i - 1].kind}, end=${calls[i - 1].endSeq}) finished: [${describeCalls(calls)}]`,
      );
    }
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
  const originalSpawn = ChildProcess.prototype.spawn;
  let seq = 0;
  const orcaCalls = [];
  const toolRequests = [];
  const requestWaiters = [];
  let worker;
  let panel;

  const mark = (name) => writeFileSync(join(stateDir, name), '');
  const marked = (name) => existsSync(join(stateDir, name));
  const notifyToolRequest = (entry) => {
    toolRequests.push(entry);
    for (let i = requestWaiters.length - 1; i >= 0; i -= 1) {
      if (requestWaiters[i].matches(entry)) {
        const [{ resolve }] = requestWaiters.splice(i, 1);
        resolve(entry);
      }
    }
  };
  const nextToolRequest = (matches) => {
    const { promise, resolve } = Promise.withResolvers();
    requestWaiters.push({ matches, resolve });
    return promise;
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));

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

    // Observe every `orca` child process started and closed by the parent process so ordering is
    // recorded at spawn time, even if a child delays before writing to its own journal.
    ChildProcess.prototype.spawn = function spawn(options) {
      const file = options?.file;
      const isOurs = (file === 'orca' || file === join(binDir, 'orca'))
        && Array.isArray(options?.envPairs)
        && options.envPairs.includes(`HOME=${home}`);
      if (!isOurs) return originalSpawn.call(this, options);
      const argv = Array.isArray(options?.args) ? options.args.slice(1) : [];
      const call = { id: orcaCalls.length + 1, argv, kind: kindOf(argv), bot: botOfArgv(argv), startSeq: ++seq, endSeq: null };
      orcaCalls.push(call);
      const result = originalSpawn.call(this, options);
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        call.endSeq = ++seq;
      };
      this.once('close', finish);
      this.once('error', finish);
      return result;
    };

    Object.assign(process.env, { HOME: home, PATH: [binDir, PATH].filter(Boolean).join(delimiter) });
    const host = mockHost();
    const workerModule = await import('../worker.mjs');
    worker = await mountWorker({
      ...workerModule,
      default(orca) {
        const wrappedOrca = {
          ...orca,
          log: orca.log.bind(orca),
          panels: orca.panels && {
            ...orca.panels,
            post: orca.panels.post.bind(orca.panels),
            handle(name, handler) {
              if (name !== 'tools') return orca.panels.handle(name, handler);
              return orca.panels.handle(name, (input, ...rest) => {
                const entry = {
                  bot: input?.bot ?? null,
                  what: input?.what ?? null,
                  enteredSeq: ++seq,
                  settledSeq: null,
                };
                // Invoke the real worker handler synchronously before notifying waiters so any
                // unserialized `orca` spawn is already recorded before the test releases the hold.
                const promise = Promise.resolve(handler(input, ...rest));
                notifyToolRequest(entry);
                return promise.finally(() => {
                  entry.settledSeq = ++seq;
                });
              });
            },
          },
        };
        return workerModule.default(wrappedOrca);
      },
    }, { host });
    panel = await mount(await import('../panel.tsx'), { host });

    /** Controlled promise gate for holding an `orca` operation in the stand-in until released. */
    const holdOperation = (point) => {
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      state.holdAt = point;
      writeFileSync(stateFile, JSON.stringify(state));
      const gate = Promise.withResolvers();
      let released = false;
      let releasedSeq = null;
      const done = gate.promise.then(() => {
        releasedSeq = ++seq;
        mark(`release-${point}`);
      });
      return {
        reached: () => until(() => marked(`reached-${point}`), `orca to reach ${point}`),
        release: async () => {
          if (!released) {
            released = true;
            gate.resolve();
          }
          await done;
        },
        releasedSeq: () => releasedSeq,
      };
    };

    await run({
      panel,
      worker,
      ui: panelHelpers(panel),
      holdOperation,
      nextToolRequest,
      orcaCalls,
      toolRequests,
      seq: () => seq,
      flush,
    });
  } finally {
    mark('over');
    try {
      await until(() => orcaCalls.every((c) => c.endSeq !== null), 'all stand-in orca processes to exit');
    } finally {
      ChildProcess.prototype.spawn = originalSpawn;
      await panel?.unmount();
      await worker?.deactivate();
      Object.assign(process.env, { HOME, PATH });
      rmSync(home, { recursive: true, force: true });
    }
  }
}

test('switching to another bot and back while Give the tools is running does not show the old state', async () => {
  await withRealPanelAndWorker(async ({ panel, ui, holdOperation, nextToolRequest, orcaCalls, seq, flush }) => {
    const { buttons, choice, isWell, partText, press, soon, spinnersIn, waitFor } = ui;
    await press('Settings');
    await panel.select(choice(), RANGER.id);
    assert.ok(partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));
    assert.ok(buttons().includes('Give the tools'));

    const hold = holdOperation('bot tools add');
    const giving = await soon(() => press('Give the tools'));
    const pending = [giving.done];
    let beforeReselectSeq = 0;
    let reselectReq;
    let textWhileRunning = '';
    try {
      await hold.reached();

      // Switching to another bot answers immediately without waiting for Ranger's Give the tools.
      pending.push((await soon(() => panel.select(choice(), SCOUT.id))).done);
      await waitFor(
        () => partText(BOTS).includes('This bot has the tools from the settings of your agent tool, so take them out there.'),
        'Scout to show its inherited tools while Ranger is still held',
      );

      // Choosing Ranger again while Give the tools is still running must reach the worker handler
      // before release, stay loading, and not start its lookup until Give the tools finishes.
      beforeReselectSeq = seq();
      const reselectEntered = nextToolRequest(({ bot, what }) => bot === RANGER.id && what === 'look');
      pending.push((await soon(() => panel.select(choice(), RANGER.id))).done);
      reselectReq = await reselectEntered;
      await waitFor(() => panel.valueOf(choice()) === RANGER.id, 'Ranger to be selected again');
      await flush();
      void panel.settled();
      textWhileRunning = partText(BOTS);
    } finally {
      await hold.release();
    }

    await Promise.all(pending);
    await panel.settled();

    const addCalls = orcaCalls.filter((c) => c.kind === 'bot tools add' && c.bot === RANGER.id);
    assert.equal(addCalls.length, 1, `expected one add call for Ranger: [${describeCalls(orcaCalls)}]`);
    const [addCall] = addCalls;
    const scoutLook = orcaCalls.find((c) => c.kind === 'bot tools' && c.bot === SCOUT.id);
    assert.ok(scoutLook && scoutLook.endSeq !== null && scoutLook.endSeq < hold.releasedSeq(), 'Scout answered while Ranger was still held');
    assert.ok(reselectReq.enteredSeq < hold.releasedSeq(), 'Ranger reselection reached the worker handler before release');

    const afterReselect = orcaCalls.filter((c) => c.startSeq > beforeReselectSeq);
    assertStrictOrder(afterReselect, ['bot tools', 'bot list', 'bot tools'], 'reselect after Scout');
    assert.equal(afterReselect[0].bot, RANGER.id, 'Give the tools final read is for Ranger');
    assert.ok(addCall.endSeq < afterReselect[0].startSeq, 'Give the tools final read started after add completed');
    assert.ok(afterReselect[0].endSeq < afterReselect[1].startSeq, 'Give the tools final read completed before reselection lookup began');
    assert.ok(afterReselect[1].startSeq > hold.releasedSeq(), 'reselection lookup did not start orca before release');
    assert.equal(afterReselect[2].bot, RANGER.id, 'reselection lookup read Ranger');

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
  await withRealPanelAndWorker(async ({ panel, ui, holdOperation, nextToolRequest, orcaCalls, seq, flush }) => {
    const { buttons, choice, headings, isWell, partText, press, soon, spinnersIn, waitFor } = ui;
    await press('Settings');
    await panel.select(choice(), RANGER.id);
    assert.ok(partText(BOTS).includes('This bot does not have the tools.'), partText(BOTS));

    const hold = holdOperation('bot tools add');
    const giving = await soon(() => press('Give the tools'));
    const pending = [giving.done];
    let beforeReselectSeq = 0;
    let reselectReq;
    let textWhileRunning = '';
    try {
      await hold.reached();

      pending.push((await soon(() => press('Back'))).done);
      await waitFor(() => headings().includes('Codespaces'), 'Back to leave Settings');

      pending.push((await soon(() => press('Settings'))).done);
      await waitFor(() => panel.find({ role: 'combobox' }) !== null, 'Settings to load the bot list while Give the tools is still running');

      beforeReselectSeq = seq();
      const reselectEntered = nextToolRequest(({ bot, what }) => bot === RANGER.id && what === 'look');
      pending.push((await soon(() => panel.select(choice(), RANGER.id))).done);
      reselectReq = await reselectEntered;
      await waitFor(() => panel.valueOf(choice()) === RANGER.id, 'Ranger to be chosen again');
      await flush();
      void panel.settled();
      textWhileRunning = partText(BOTS);
    } finally {
      await hold.release();
    }

    await Promise.all(pending);
    await panel.settled();

    const addCalls = orcaCalls.filter((c) => c.kind === 'bot tools add' && c.bot === RANGER.id);
    assert.equal(addCalls.length, 1, `expected one add call for Ranger: [${describeCalls(orcaCalls)}]`);
    const [addCall] = addCalls;
    assert.ok(reselectReq.enteredSeq < hold.releasedSeq(), 'Ranger reselection reached the worker handler before release');

    const afterReselect = orcaCalls.filter((c) => c.startSeq > beforeReselectSeq);
    assertStrictOrder(afterReselect, ['bot tools', 'bot list', 'bot tools'], 'reselect after Back -> Settings');
    assert.equal(afterReselect[0].bot, RANGER.id, 'Give the tools final read is for Ranger');
    assert.ok(addCall.endSeq < afterReselect[0].startSeq, 'Give the tools final read started after add completed');
    assert.ok(afterReselect[0].endSeq < afterReselect[1].startSeq, 'Give the tools final read completed before reselection lookup began');
    assert.ok(afterReselect[1].startSeq > hold.releasedSeq(), 'reselection lookup did not start orca before release');
    assert.equal(afterReselect[2].bot, RANGER.id, 'reselection lookup read Ranger');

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
