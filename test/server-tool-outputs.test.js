// Tool outputs, failed setup reporting, monthly cost estimates, creation questions and order,
// rebuild advice, token revocation on malformed calls, no-bot and deleted-Codespace clearing,
// and end-to-end desktop password reading through startPanel and createCore.
// Seams: bin/server.js over stdio (MCP), createCore(...), and startPanel({ core, orca, log }).
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startPanel } from '../core/panel.js';
import { MARK, markFor, templateFiles } from '../core/template.js';
import { makeNoticePlace } from './helpers/notice-place.js';
import {
  HOST, lineWith, lookAnswer, makeServerPlace, PERSONS_CONFIG, planIn, refuses, REPOSITORY,
  tells, test, THE_BOT_ITSELF, WORDS,
} from './helpers/server-place.js';
import {
  allBytesIn, assertNothingOf, assertNoToken, atEnd, elsewhere, failsWith, HOUR, madeUpToken,
  makeWorld, MINUTE, START, temporaryFolder, TOKEN_KINDS, until,
} from './helpers/world.js';

const SERVER = fileURLToPath(new URL('../bin/server.js', import.meta.url));
const TOKENS_THERE = 'https://github.com/settings/personal-access-tokens';
const CLASSIC_THERE = 'https://github.com/settings/tokens';
/** The links in a text, whole, without a stop or a comma after them. */
const linksIn = (text) => (text.match(/https:\/\/[^\s<>"'`()[\]]+/g) ?? []).map((link) => link.replace(/[.,;:]+$/, ''));
const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/** Raw MCP server over stdio, with stand-in gh/orca that record calls and fail. */
async function startRawServer(t) {
  const folder = await temporaryFolder(t);
  const [home, bin, journal] = ['home', 'bin', 'called'].map((name) => path.join(folder, name));
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  for (const name of ['gh', 'orca']) {
    fs.writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> '${journal}'\necho 'no answer from here' >&2\nexit 1\n`,
      { mode: 0o755 },
    );
  }
  const child = spawn(process.execPath, [SERVER], {
    cwd: home,
    env: { HOME: home, PATH: bin },
  });
  let [out, errors, end] = ['', '', null];
  child.stdout.setEncoding('utf8').on('data', (text) => (out += text));
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve((end = { code, signal }))));
  atEnd(t, async () => {
    child.kill('SIGKILL');
    await closed;
  });

  const answers = () =>
    out.split('\n').slice(0, -1).map((line) => JSON.parse(line));
  let nextId = 0;
  return {
    home,
    errors: () => errors,
    called: () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trimEnd().split('\n') : []),
    async ask(method, params) {
      const id = (nextId += 1);
      const before = answers().length;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      await until(() => {
        if (answers().length > before) return true;
        assert.equal(end, null, `server exited before answering ${method}: ${errors}`);
        return false;
      }, `answer to ${method}`);
      const answer = answers()[before];
      assert.equal(answer.id, id, `the answer to ${method} has the id of its request`);
      return answer;
    },
    /** Ends its input and gives how the program ended. */
    async ends() {
      child.stdin.end();
      await until(() => end, 'the end of the server after the end of its input');
      return end;
    },
  };
}

/** Fake Orca host for startPanel, recording logs, posts, status bar updates, and notifications. */
function makeOrca() {
  const [handlers, commands] = [new Map(), new Map()];
  const seen = { handlers, commands, posts: [], bar: [], shown: [], log: [] };
  const asJson = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  seen.write = (text) => void seen.log.push(String(text));
  seen.orca = {
    log: seen.write,
    panels: {
      handle: (name, handler) => { handlers.set(name, handler); return { dispose: () => handlers.delete(name) }; },
      post: (event, payload) => void seen.posts.push([event, asJson(payload)]),
    },
    commands: { register: (id, handler) => { commands.set(id, handler); return { dispose: () => commands.delete(id) }; } },
    host: {
      async call(method, params) {
        await new Promise((resolve) => setImmediate(resolve));
        if (method === 'statusBar.update') seen.bar.push(asJson(params));
        if (method === 'notifications.show') seen.shown.push(`${params.title}\n${params.body ?? ''}`);
        return { 'notifications.show': { delivered: true }, 'storage.get': { value: null } }[method] ?? { ok: true };
      },
    },
  };
  seen.request = async (name, input) => {
    assert.ok(handlers.has(name), `the panel worker handles "${name}"`);
    return asJson(await handlers.get(name)(asJson(input), { panel: { contributionId: 'codespaces' }, signal: new AbortController().signal }));
  };
  return seen;
}

/** Pushes an older template copy to `branch` so lookAtCopy sees template: 'newer'. */
async function pushOlderTemplateCopy(git, branch = 'main') {
  const files = await templateFiles(['claude'], []);
  const older = { ...files, 'start.sh': `${files['start.sh']}# older template line\n` };
  older[MARK] = await markFor(older, ['claude'], []);
  const copied = Object.fromEntries(
    Object.entries(older).map(([name, content]) => [
      `.devcontainer/orca/${name}`,
      name.endsWith('.sh') ? { mode: '100755', content } : content,
    ]),
  );
  git.push(branch, copied, 'older copy');
}

/** Assertions for the full rebuild advice, including ~/orca check and ~/.local clarity. */
function assertRebuildAdvice(text, { codespace } = {}) {
  if (codespace) {
    assert.ok(text.includes(`gh codespace rebuild -c ${codespace}`), `rebuild command with codespace name in:\n${text}`);
  } else {
    assert.ok(text.includes('gh codespace rebuild'), `rebuild command in:\n${text}`);
  }
  for (const [label, check] of [
    ['running programs', /\brunning programs?\b/i],
    ['programs installed by hand', /\binstalled by hand\b|\bby hand\b[^.\n]*\binstall/i],
    ['desktop password', /\bdesktop password\b|\bpassword\b[^.\n]*\bdesktop\b/i],
    ['~/.claude.json', '~/.claude.json'],
    ['~/.local', '~/.local'],
    ['own.sh', /\bown\.sh\b/],
    ['/workspaces', '/workspaces'],
    ['home folder', /\bhome folder\b/i],
    ['/workspaces/.orca-home', '/workspaces/.orca-home'],
    ['~/orca', /~\/orca(?![\w-])/],
    ['test -L ~/orca', 'test -L ~/orca'],
    ['terminal', /\bterminal\b/i],
    ['link', /\blink\b/i],
    ['commit', /\bcommit\b/i],
    ['push', /\bpush/i],
    ['codespaces_look', 'codespaces_look'],
    ['inside', /\binside\b/i],
  ]) {
    const ok = typeof check === 'string' ? text.includes(check) : check.test(text);
    assert.ok(ok, `rebuild advice mentions ${label} in:\n${text}`);
  }
  assert.doesNotMatch(
    text,
    /\bcodespaces_look\b[^.\n]*(?<!\b(?:not|never)\s)(?:\bto see\b|\bshows?\b|\btells?\b|\bchecks?\b|\bsays?\b)[^.\n]*(?:whether|if)[^.\n]*(?:~\/orca|\blink\b)/i,
    `rebuild advice must not promise codespaces_look alone shows whether ~/orca is a link:\n${text}`,
  );
  assert.doesNotMatch(
    text,
    /\bboth run again\b/i,
    `rebuild advice must not use ambiguous "both run again" wording:\n${text}`,
  );
  assert.match(
    text,
    /~\/\.local[^.\n]*(?:\binstall(?:s|ed)?\b[^.\n]*\bagain\b|\breinstall(?:s|ed)?\b)|(?:\binstall(?:s|ed)?\b[^.\n]*\bagain\b|\breinstall(?:s|ed)?\b)[^.\n]*~\/\.local/i,
    `rebuild advice clearly says tools in ~/.local are installed again:\n${text}`,
  );
  assert.match(
    text,
    /~\/\.local[^.\n]*\bsetup\b|\bsetup\b[^.\n]*~\/\.local/i,
    `rebuild advice says setup installs tools in ~/.local again:\n${text}`,
  );
}

// =============================================================================
// Failed setup in codespaces_look and desktop password error text
// =============================================================================
describe('failed setup in codespaces_look and desktop password error text', { concurrency: 4 }, () => {
  const SINCE = '2026-12-22T16:58:00Z';

  test('failed setup notes: each item on its own line with log file only where one exists; running notes are not listed as failed', async (t) => {
    const notesWithLogs = [
      ['claude', 'Claude install failed marker'],
      ['codex', 'Codex install failed marker'],
      ['antigravity', 'Antigravity install failed marker'],
      ['copilot', 'Copilot install failed marker'],
      ['own', 'Own script failed marker'],
      ['chrome', 'Chrome runtime start failed marker'],
      ['desktop', 'Desktop runtime start failed marker'],
    ];
    const notesWithoutLogs = [
      ['home', 'Home link failed marker'],
      ['keeper', 'Keeper start failed marker'],
      ['agent-tools', 'Agent tools list failed marker'],
    ];
    const unknownNote = ['future-setup', 'Unknown setup failed marker'];
    const runningNote = { what: 'codex', state: 'running', since: SINCE, text: 'Still running marker' };

    const allNotes = [
      ...notesWithLogs.map(([what, text]) => ({ what, state: 'failed', since: SINCE, text })),
      ...notesWithoutLogs.map(([what, text]) => ({ what, state: 'failed', since: SINCE, text })),
      { what: unknownNote[0], state: 'failed', since: SINCE, text: unknownNote[1] },
      runningNote,
    ];
    const answer = lookAnswer({ template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes: allNotes } });
    const lastLook = { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer };

    const place = await makeServerPlace(t, { record: { lastLook } });
    place.world.lookSays(answer);

    for (const [mode, args] of [
      ['inside: true', { codespace: place.ours.name, inside: true }],
      ['without inside (from lastLook)', { codespace: place.ours.name }],
    ]) {
      const text = tells(await place.ranger('codespaces_look', args));
      const lines = new Set();

      for (const [what, marker] of notesWithLogs) {
        const line = lineWith(text, marker);
        assert.ok(!lines.has(line), `${mode}: ${what} has its own line`);
        lines.add(line);
        assert.ok(line.includes(`/workspaces/.orca-keeper/${what}.log`), `${mode}: ${what} names its log file in: ${line}`);
      }
      for (const [what, marker] of notesWithoutLogs) {
        const line = lineWith(text, marker);
        assert.ok(!lines.has(line), `${mode}: ${what} has its own line`);
        lines.add(line);
        assert.doesNotMatch(line, /\.log\b/, `${mode}: ${what} does not name a nonexistent log file in: ${line}`);
      }
      const unknownLine = lineWith(text, unknownNote[1]);
      assert.ok(!lines.has(unknownLine), `${mode}: unknown note has its own line`);
      assert.ok(unknownLine.includes(unknownNote[0]), `${mode}: unknown note names itself in: ${unknownLine}`);
      assert.ok(!text.includes(runningNote.text), `${mode}: running note is not listed as failed`);
    }
  });

  test('image-build failures of chrome and desktop do not name a nonexistent .log file', async (t) => {
    const notes = [
      { what: 'chrome', state: 'failed', since: SINCE, text: 'It could not be installed when the image was built (chrome build marker).' },
      { what: 'desktop', state: 'failed', since: SINCE, text: 'It could not be installed when the image was built (desktop build marker).' },
    ];
    const answer = lookAnswer({ template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes } });
    const place = await makeServerPlace(t, { record: { lastLook: { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer } } });
    place.world.lookSays(answer);

    for (const args of [{ codespace: place.ours.name, inside: true }, { codespace: place.ours.name }]) {
      const text = tells(await place.ranger('codespaces_look', args));
      for (const marker of ['chrome build marker', 'desktop build marker']) {
        const line = lineWith(text, marker);
        assert.doesNotMatch(line, /\.log\b/, `image-build failure must not name a .log file: ${line}`);
      }
    }
  });

  test('multi-line failed setup note keeps the first line and the trailing cause within the 200-character detail limit', async (t) => {
    const firstLine = 'exit code 1';
    const cause = 'REAL CAUSE: no space left on device';
    const longNote = `${firstLine}\n${'noisy progress line with padding '.repeat(15)}\n${cause}`;
    const answer = lookAnswer({
      template: {
        stayOnUntil: null,
        noProgramSince: null,
        keeperLog: [],
        notes: [{ what: 'own', state: 'failed', since: SINCE, text: longNote }],
      },
    });
    const place = await makeServerPlace(t, {
      record: { lastLook: { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer } },
    });
    place.world.lookSays(answer);

    for (const [mode, args] of [
      ['inside: true', { codespace: place.ours.name, inside: true }],
      ['without inside (from lastLook)', { codespace: place.ours.name }],
    ]) {
      const text = tells(await place.ranger('codespaces_look', args));
      const line = lineWith(text, firstLine);
      assert.ok(line.includes(cause), `${mode}: keeps trailing cause on the same line: ${line}`);
      assert.ok(line.includes('/workspaces/.orca-keeper/own.log'), `${mode}: keeps log file path: ${line}`);
      const detail = line.slice(line.indexOf(firstLine), line.indexOf(cause) + cause.length);
      assert.ok(detail.length <= 200, `${mode}: detail length ${detail.length} exceeds 200 chars in: ${detail}`);
      assert.ok((detail.match(/noisy/g)?.length ?? 0) < 15, `${mode}: middle noise was shortened in: ${detail}`);
    }
  });

  test('image-build failure of chrome or desktop appends rebuild advice once below the setup list; non-image-build failures do not', async (t) => {
    const chromeBuild = {
      what: 'chrome',
      state: 'failed',
      since: SINCE,
      text: 'It could not be installed when the image was built. A rebuild tries it again.\nchrome package install error',
    };
    const desktopBuild = {
      what: 'desktop',
      state: 'failed',
      since: SINCE,
      text: 'It could not be installed when the image was built. A rebuild tries it again.\ndesktop package install error',
    };

    for (const [label, notes, markers] of [
      ['chrome alone', [chromeBuild], ['chrome package install error']],
      ['both chrome and desktop', [chromeBuild, desktopBuild], ['chrome package install error', 'desktop package install error']],
    ]) {
      const answer = lookAnswer({ template: { stayOnUntil: null, noProgramSince: null, keeperLog: [], notes } });
      const place = await makeServerPlace(t, {
        record: { lastLook: { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer } },
      });
      place.world.lookSays(answer);
      const rebuildCmd = `gh codespace rebuild -c ${place.ours.name}`;

      for (const [mode, args] of [
        ['inside: true', { codespace: place.ours.name, inside: true }],
        ['without inside (from lastLook)', { codespace: place.ours.name }],
      ]) {
        const text = tells(await place.ranger('codespaces_look', args));
        assertRebuildAdvice(text, { codespace: place.ours.name });
        assert.equal(
          text.split(rebuildCmd).length - 1,
          1,
          `${label} (${mode}): rebuild command appears exactly once in:\n${text}`,
        );
        const cmdPos = text.indexOf(rebuildCmd);
        for (const marker of markers) {
          const line = lineWith(text, marker);
          assert.doesNotMatch(line, /\.log\b/, `${label} (${mode}): no .log path in: ${line}`);
          assert.ok(cmdPos > text.indexOf(line), `${label} (${mode}): rebuild advice appears below setup line:\n${text}`);
        }
      }
    }

    // Contrast: non-image-build failures do not append a rebuild command.
    const ordinary = lookAnswer({
      template: {
        stayOnUntil: null,
        noProgramSince: null,
        keeperLog: [],
        notes: [
          { what: 'own', state: 'failed', since: SINCE, text: 'exit code 1' },
          { what: 'claude', state: 'failed', since: SINCE, text: 'installer exited with 1' },
        ],
      },
    });
    const plainPlace = await makeServerPlace(t, {
      record: { lastLook: { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer: ordinary } },
    });
    plainPlace.world.lookSays(ordinary);

    for (const [mode, args] of [
      ['inside: true', { codespace: plainPlace.ours.name, inside: true }],
      ['without inside (from lastLook)', { codespace: plainPlace.ours.name }],
    ]) {
      const text = tells(await plainPlace.ranger('codespaces_look', args));
      assert.ok(!text.includes('gh codespace rebuild'), `non-image-build failure (${mode}): no rebuild command in:\n${text}`);
    }
  });

  test('unreadable or missing template notes report that failed setup could not be read, with the reason in plain words', async (t) => {
    const linesByReason = {};
    for (const reason of ['not-readable', 'template-not-there']) {
      const answer = lookAnswer({
        template: null,
        notSeen: [{ what: 'template', where: null, reason }],
      });
      const place = await makeServerPlace(t, {
        record: { lastLook: { at: '2026-12-22T16:59:00.000Z', lastUsedAt: null, answer } },
      });
      place.world.lookSays(answer);

      for (const [mode, args] of [
        ['inside: true', { codespace: place.ours.name, inside: true }],
        ['without inside (from lastLook)', { codespace: place.ours.name }],
      ]) {
        const text = tells(await place.ranger('codespaces_look', args));
        const setupLine = text
          .split('\n')
          .find((line) => /\bsetup\b/i.test(line) && /\b(?:could not|cannot|can't)\b/i.test(line));
        assert.ok(setupLine, `${reason} (${mode}): reports that failed setup could not be read in:\n${text}`);
        assert.match(setupLine, /\bfailed\b|\bfailures?\b|\bnotes?\b/i, `${reason} (${mode}): says what could not be read in: ${setupLine}`);
        assert.doesNotMatch(
          setupLine,
          new RegExp(`(?<![\\w-])${reason}(?![\\w-])`),
          `${reason} (${mode}): expresses reason in plain words, not raw code: ${setupLine}`,
        );
        if (mode === 'inside: true') linesByReason[reason] = setupLine;
      }
    }
    assert.notEqual(
      linesByReason['not-readable'],
      linesByReason['template-not-there'],
      'different reasons produce distinct plain-word lines',
    );
  });

  test('keeperLog: reports damaged settings when last non-"keeper starts" line ends with "; settings damaged", and clears once fixed', async (t) => {
    const damaged = lookAnswer({
      template: {
        stayOnUntil: null,
        noProgramSince: null,
        keeperLog: [
          '2026-12-22T16:50:00Z keeper starts',
          '2026-12-22T16:55:00Z stay on until 2026-12-22T18:00:00Z; settings damaged',
          '2026-12-22T16:59:00Z keeper starts',
        ],
        notes: [],
      },
    });
    const fixed = lookAnswer({
      template: {
        stayOnUntil: null,
        noProgramSince: null,
        keeperLog: [
          '2026-12-22T16:55:00Z stay on until 2026-12-22T18:00:00Z; settings damaged',
          '2026-12-22T16:58:00Z stay on until 2026-12-22T19:00:00Z',
          '2026-12-22T16:59:00Z keeper starts',
        ],
        notes: [],
      },
    });

    const place = await makeServerPlace(t, { record: { lastLook: { at: '2026-12-22T16:59:30.000Z', lastUsedAt: null, answer: damaged } } });
    place.world.lookSays(damaged);

    for (const args of [{ codespace: place.ours.name }, { codespace: place.ours.name, inside: true }]) {
      const text = tells(await place.ranger('codespaces_look', args));
      assert.match(text, /\bsettings?\b[^.\n]*\bdamaged\b|\bdamaged\b[^.\n]*\bsettings?\b/i);
      assert.ok(text.includes('/workspaces/.orca-keeper/keeper.log'), `keeper.log path in:\n${text}`);
    }

    place.world.lookSays(fixed);
    const afterFix = tells(await place.ranger('codespaces_look', { codespace: place.ours.name, inside: true }));
    assert.doesNotMatch(afterFix, /\bsettings?\b[^.\n]*\bdamaged\b|\bdamaged\b[^.\n]*\bsettings?\b/i);
    assert.ok(!afterFix.includes('/workspaces/.orca-keeper/keeper.log'), `no keeper.log once fixed:\n${afterFix}`);
  });

  test('foreign text in multi-line failed notes is cleaned: first line and trailing marker on one line within 200 chars, no tokens, links, or emails', async (t) => {
    const token = madeUpToken('ghp_');
    const trailing = 'trailing-cause-marker';
    const nastyWhat = `custom\nwhat\u202e\u001b[31mred\u001b[0m ${token} https://evil.example/w somebody@private.example`;
    const nastyText = `start-note\nline-two\r\u2028\u202e\u0007 ${token} https://evil.example/a?b=1 somebody@private.example ${'zebra '.repeat(60)}\n${token} https://evil.example/end somebody@private.example ${trailing}`;
    const answer = lookAnswer({
      template: {
        stayOnUntil: null,
        noProgramSince: null,
        keeperLog: [],
        notes: [{ what: nastyWhat, state: 'failed', since: SINCE, text: nastyText }],
      },
    });
    const place = await makeServerPlace(t);
    place.world.lookSays(answer);

    const text = tells(await place.ranger('codespaces_look', { codespace: place.ours.name, inside: true }));
    const line = lineWith(text, 'start-note');
    assert.ok(line.includes('custom'), `what stays on the same line: ${line}`);
    assert.ok(line.includes(trailing), `trailing marker kept on the same line: ${line}`);
    assertNothingOf(token, text, 'codespaces_look output');
    assert.doesNotMatch(text, /evil\.example|private\.example/i);
    const detail = line.slice(line.indexOf('start-note'), line.indexOf(trailing) + trailing.length);
    assert.ok(detail.length <= 200, `detail length ${detail.length} exceeds 200 chars in: ${detail}`);
    const zebras = line.match(/zebra/g)?.length ?? 0;
    assert.ok(zebras < 60 && zebras <= 34, `long note text cut within 200 chars, got ${zebras} occurrences in: ${line}`);
  });

  test('desktopPassword missing file error does not mention "check" and tells the person to ask their bot to look on the Codespace', async (t) => {
    const { name, id, ...codespace } = elsewhere(7, { displayName: 'made by the plugin' });
    const world = await makeWorld(t, { codespaces: [{ id, name, ...codespace }] });
    await world.records.change(id, () => ({ id, name, power: 'on' }));
    const prog = path.join(world.root, 'ssh-desktop');
    fs.writeFileSync(prog, `#!/bin/sh\nHOME=${quoted(world.homeThere)} exec /bin/bash -s\n`, { mode: 0o755 });

    const error = await failsWith(world.core().desktopPassword(name, { connection: [prog] }), 'desktop-not-there');
    assert.doesNotMatch(error.next, /\bcheck\b/i, `error.next must not mention a nonexistent check tool: ${error.next}`);
    assert.match(error.next, /\bbot\b/i, `error.next mentions the bot: ${error.next}`);
    assert.match(error.next, /\blook\b/i, `error.next mentions looking: ${error.next}`);
    assert.match(error.next, /\bCodespace\b/i, `error.next mentions the Codespace: ${error.next}`);
  });
});

// =============================================================================
// Monthly hours, cost estimate, unseen time, and stopped hourly price
// =============================================================================
describe('monthly hours, cost estimate, unseen time, and stopped hourly price', { concurrency: 4 }, () => {
  function assertEstimateWording(text, where) {
    assert.match(text, /\bestimate\b/i, `${where}: calls it an estimate`);
    assert.ok(text.includes('2026-12-22'), `${where}: names the price date 2026-12-22`);
    assert.match(text, /\bbefore\b[^.\n]*\bfree\b|\bfree\b[^.\n]*\bhours?\b/i, `${where}: says before free hours`);
    assert.match(text, /0\.07\b[^.\n]*\bGB\b[^.\n]*\bmonth\b/i, `${where}: names storage price 0.07 per GB and month`);
    assert.match(text, /\bstopped\b/i, `${where}: notes storage also while stopped`);
    assert.match(text, /\bstorage\b[^.\n]*\bnot\b|\bnot\b[^.\n]*\bstorage\b/i, `${where}: says storage is not in the estimate`);
    assert.match(text, /\bGitHub\b[^.\n]*(?:does not|doesn't) (?:say|tell|report|show|give)/i, `${where}: says GitHub does not say how much storage is used`);
  }

  test('list and details show non-zero hours, cost in US dollars, unseen time (>= 60s), and estimate wording; elsewhere has no monthly usage', async (t) => {
    const place = await makeServerPlace(t, {
      record: { use: { month: '2026-12', onMs: 14 * HOUR, unseenMs: 2 * HOUR, dollars: 2.52 } },
    });

    const list = tells(await place.ranger('codespaces_look'));
    const one = tells(await place.ranger('codespaces_look', { codespace: place.ours.name }));
    const otherOne = tells(await place.ranger('codespaces_look', { codespace: place.other.name }));

    for (const [where, text] of [['list', list], ['details', one]]) {
      assert.match(text, /\b14\s*h(?:ours?)?\b/i, `${where}: 14 h`);
      assert.match(text, /\b2\.52\s*US dollars?\b/i, `${where}: 2.52 US dollars`);
      assert.match(text, /\b2\s*h(?:ours?)?\b[^.\n]*(?:not watched|not counted|not seen|unseen)|(?:not watched|not counted|not seen|unseen)[^.\n]*\b2\s*h(?:ours?)?\b/i, `${where}: 2 h not watched`);
      assertEstimateWording(text, where);
    }

    const otherLine = lineWith(list, place.other.name);
    assert.doesNotMatch(otherLine, /\bthis month\b|\b0 min\b|\b0\.00\b/i, `list line for elsewhere has no monthly usage: ${otherLine}`);
    assert.doesNotMatch(otherOne, /\bthis month\b|\b0 min\b|\b0\.00\b/i, `details for elsewhere has no monthly usage:\n${otherOne}`);
  });

  test('hours and minutes formatting (1 h 30 min / 0.27 US dollars) and unseen time boundary (< 60s hidden, >= 60s shown)', async (t) => {
    for (const [label, unseenMs, expectUnseen] of [
      ['0 ms unseen', 0, false],
      ['59,999 ms unseen (below 60s)', 59_999, false],
      ['60,000 ms unseen (at 60s)', 60_000, true],
    ]) {
      const place = await makeServerPlace(t, {
        record: {
          power: 'off',
          lastSeen: { state: 'Shutdown', at: START },
          on: undefined,
          use: { month: '2026-12', onMs: 90 * MINUTE, unseenMs, dollars: 0.27 },
        },
      });
      place.world.turnOff(place.ours.name);

      for (const [where, args] of [['list', {}], ['details', { codespace: place.ours.name }]]) {
        const text = tells(await place.ranger('codespaces_look', args));
        assert.match(text, /\b1\s*h(?:our)?\s+30\s*min(?:utes?)?\b/i, `${label} (${where}): 1 h 30 min`);
        assert.match(text, /\b0\.27\s*US dollars?\b/i, `${label} (${where}): 0.27 US dollars`);
        if (expectUnseen) {
          assert.match(text, /\b1\s*min(?:ute)?\b[^.\n]*(?:not watched|not counted|not seen|unseen)|(?:not watched|not counted|not seen|unseen)[^.\n]*\b1\s*min(?:ute)?\b/i, `${label} (${where}): shows 1 min unseen`);
        } else {
          assert.doesNotMatch(text, /\b(?:not watched|not counted|not seen|unseen)\b/i, `${label} (${where}): hides unseen < 60s`);
        }
      }
    }
  });

  test('old month in UTC resets displayed monthly usage to 0 min / 0.00 US dollars; dollars === null shows price not known', async (t) => {
    const oldMonth = await makeServerPlace(t, {
      record: {
        power: 'off',
        lastSeen: { state: 'Shutdown', at: START },
        on: undefined,
        use: { month: '2026-11', onMs: 14 * HOUR, unseenMs: 2 * HOUR, dollars: 2.52 },
      },
    });
    oldMonth.world.turnOff(oldMonth.ours.name);

    for (const [where, args] of [['list', {}], ['details', { codespace: oldMonth.ours.name }]]) {
      const text = tells(await oldMonth.ranger('codespaces_look', args));
      assert.match(text, /\b0\s*min\b/, `old month (${where}): 0 min`);
      assert.match(text, /\b0\.00\s*US dollars?\b/i, `old month (${where}): 0.00 US dollars`);
      assert.doesNotMatch(text, /\b14\s*h\b|\b2\.52\b/, `old month (${where}): does not show previous month`);
      assert.doesNotMatch(text, /\b(?:not watched|not counted|not seen|unseen)\b/i, `old month (${where}): does not show previous unseen`);
    }

    const unknownPrice = await makeServerPlace(t, {
      record: {
        power: 'off',
        lastSeen: { state: 'Shutdown', at: START },
        on: undefined,
        use: { month: '2026-12', onMs: 2 * HOUR, unseenMs: 0, dollars: null },
      },
    });
    unknownPrice.world.turnOff(unknownPrice.ours.name);

    for (const [where, args] of [['list', {}], ['details', { codespace: unknownPrice.ours.name }]]) {
      const text = tells(await unknownPrice.ranger('codespaces_look', args));
      assert.match(text, /\b2\s*h\b/, `unknown price (${where}): 2 h`);
      assert.match(text, /\bprice not known\b/i, `unknown price (${where}): price not known`);
      assert.doesNotMatch(text, /\b0\.00\s*US dollars?\b/i, `unknown price (${where}): does not pretend 0.00`);
    }
  });

  test('hourly price is shown for stopped Codespaces (both plugin-made and made elsewhere) in list and details', async (t) => {
    const place = await makeServerPlace(t, {
      record: { power: 'off', lastSeen: { state: 'Shutdown', at: START }, on: undefined },
    });
    place.world.turnOff(place.ours.name);
    place.world.turnOff(place.other.name);

    const list = tells(await place.ranger('codespaces_look'));
    for (const name of [place.ours.name, place.other.name]) {
      const line = lineWith(list, name);
      assert.match(line, /\bstopped\b/i, `list shows stopped for ${name}`);
      assert.match(line, /0\.18\s*US dollars per hour/i, `list shows hourly price for stopped ${name}: ${line}`);

      const one = tells(await place.ranger('codespaces_look', { codespace: name }));
      assert.match(one, /\bstopped\b/i, `details show stopped for ${name}`);
      assert.match(one, /0\.18\s*US dollars per hour/i, `details show hourly price for stopped ${name}:\n${one}`);
    }
  });
});

// =============================================================================
// Creation questions and tool order
// =============================================================================
describe('creation questions and tool order', { concurrency: 2 }, () => {
  test('codespace_new description names all 8 creation questions and tells the agent to recommend an answer for each', async (t) => {
    const server = await startRawServer(t);
    const { result } = await server.ask('tools/list');
    const { description } = result.tools.find(({ name }) => name === 'codespace_new');

    for (const [topic, checks] of [
      ['how many Codespaces and bot for each', [/\bhow many\b/i, /\bbot\b/i]],
      ['repository and branch', [/\brepositor/i, /\bbranch/i]],
      ['whether an existing one will do', [/\bexisting\b/i]],
      ['attached or standalone', [/\battached\b/i, /\bstandalone\b/i]],
      ['machine size', [/\b(?:size|cores?|machine)\b/i]],
      ['access to other repositories', [/\bother repositor/i]],
      ['agent tools', [/\bagent tools?\b/i]],
      ['desktop and Chrome', [/\bdesktop\b/i, /\bChrome\b/i]],
      ['recommend an answer for each', [/\brecommend/i]],
    ]) {
      for (const check of checks) {
        assert.match(description, check, `codespace_new.description covers ${topic}:\n${description}`);
      }
    }
  });

  test('initialize instructions say that a plan holds for 24 hours and once', async (t) => {
    const server = await startRawServer(t);
    const { result } = await server.ask('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'a test', version: '1' },
    });
    assert.ok(result.instructions.includes('A plan holds for 24 hours and once.'), result.instructions);
  });

  test('initialize instructions list codespace_yes after codespace_template in the creation order', async (t) => {
    const server = await startRawServer(t);
    const { result } = await server.ask('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'a test', version: '1' },
    });
    assert.match(
      result.instructions,
      /codespace_template\b[\s\S]{0,120}\bcodespace_yes\b[\s\S]{0,120}\bcodespace_new\b[\s\S]{0,120}\bcodespace_yes\b/,
      `creation order in instructions:\n${result.instructions}`,
    );
  });
});

// =============================================================================
// Rebuild command, full losses, ~/orca check, and advice to look with inside
// =============================================================================
describe('rebuild command, full losses, and ~/orca advice', { concurrency: 4 }, () => {
  test('checkAccess (no-helper) and MCP codespace_access give gh codespace rebuild -c <name>, all losses, ~/orca check, and codespaces_look with inside', async (t) => {
    const noHelper = { access: 1, read: false, push: false, reason: 'no-helper', said: null };
    const place = await makeServerPlace(t);
    place.world.lookSays(noHelper);

    const direct = await place.core().checkAccess(place.ours.name, 'octo-person/other', {
      connection: [path.join(place.world.root, 'ssh')],
    });
    assertRebuildAdvice(direct.text, { codespace: place.ours.name });

    const viaTool = tells(await place.ranger('codespace_access', {
      codespace: place.ours.name,
      repository: 'octo-person/other',
    }));
    assertRebuildAdvice(viaTool, { codespace: place.ours.name });
  });

  test('lookAtCopy (newer template) and MCP codespace_template give gh codespace rebuild, all losses, ~/orca check, and codespaces_look with inside', async (t) => {
    const place = await makeServerPlace(t);
    await pushOlderTemplateCopy(place.git, 'main');

    const direct = await place.core().lookAtCopy({ repository: REPOSITORY, branch: 'main' });
    assert.equal(direct.template, 'newer');
    assertRebuildAdvice(direct.text);
    assert.ok(!direct.text.includes(place.ours.name), 'does not hardcode an unrelated Codespace name');

    const viaTool = tells(await place.ranger('codespace_template', { repository: REPOSITORY }));
    assertRebuildAdvice(viaTool);
    assert.ok(!viaTool.includes(place.ours.name), 'does not hardcode an unrelated Codespace name');
  });
});

// =============================================================================
// A GitHub token in a malformed or wrong call
// =============================================================================
describe('a GitHub token in a malformed or wrong call', { concurrency: 2 }, () => {
  test('refused with -32602, nothing runs, no token leaked, and error includes full revocation advice', async (t) => {
    const server = await startRawServer(t);
    const kinds = ['ghp_', 'github_pat_', 'gho_', 'ghs_'];
    for (const kind of kinds) {
      assert.ok(TOKEN_KINDS.includes(kind), `known token kind ${kind}`);
      const token = madeUpToken(kind);
      const cases = [
        ['missing required argument', 'codespace_yes', { words: `yes ${token}` }],
        ['wrong argument type', 'codespaces_look', { codespace: [token] }],
        ['unknown argument', 'codespace_delete', { codespace: 'fluffy-space-1a2b', extra: token }],
        ['token as argument name', 'codespaces_look', { [token]: 'x' }],
        ['non-object arguments (string)', 'codespaces_look', token],
        ['non-object arguments (array)', 'codespaces_look', [token]],
        ['unknown tool name (token in args)', 'codespace_burn', { value: token }],
        ['unknown tool name (token in name)', `codespace_${token}`, {}],
      ];
      for (const [label, tool, args] of cases) {
        const answer = await server.ask('tools/call', { name: tool, arguments: args });
        assert.equal(answer.error?.code, -32602, `${kind} / ${label}: expected -32602, got ${JSON.stringify(answer)}`);
        assertNothingOf(token, JSON.stringify(answer), `answer for ${kind} / ${label}`);
        assertNothingOf(token, server.errors(), `stderr for ${kind} / ${label}`);
        const msg = answer.error.message;
        for (const [what, check] of [
          ['chat', /\bchat\b/i],
          ['take back / revoke', /\b(?:taken?|taking) (?:it )?back\b|\brevoke/i],
          ['fine-grained tokens link', TOKENS_THERE],
          ['classic tokens link', CLASSIC_THERE],
          ['gh secret set', 'gh secret set'],
          ['codespace_access', 'codespace_access'],
        ]) {
          const ok = typeof check === 'string' ? msg.includes(check) : check.test(msg);
          assert.ok(ok, `${kind} / ${label}: error message mentions ${what}, got:\n${msg}`);
        }
      }
    }

    // Contrast: a malformed call without a token gets -32602 without token-revocation advice.
    const plainBad = await server.ask('tools/call', { name: 'codespace_delete', arguments: {} });
    assert.equal(plainBad.error?.code, -32602);
    assert.deepEqual(linksIn(plainBad.error.message), [], 'no revocation advice when no token was sent: no link at all');

    // The server ends only once all that it began has ended: a program that it started has written itself down by then.
    assert.deepEqual(await server.ends(), { code: 0, signal: null });
    assert.deepEqual(server.called(), [], 'neither gh nor orca ran');
  });
});

// =============================================================================
// Errors, labels, no-bot status, deleted clearing, and desktop password end to end
// =============================================================================
describe('errors, labels, no-bot status, deleted clearing, and desktop password end to end', { concurrency: 4 }, () => {
  test('scope-missing explains what the codespace right allows before the refresh command and has no trailing period after the command', async (t) => {
    const world = await makeWorld(t, { scopes: ['gist', 'read:org', 'repo'] });
    const cmd = 'gh auth refresh -h github.com -s codespace';
    for (const [label, run] of [
      ['list()', () => world.core().list()],
      ['plan()', () => world.core().plan({ repository: REPOSITORY, kind: 'attached', bot: '50000000-0000-4000-8000-000000000001', machine: 'basicLinux32gb' })],
    ]) {
      const error = await failsWith(run(), 'scope-missing');
      const cmdAt = error.message.indexOf(cmd);
      assert.ok(cmdAt >= 0, `${label}: refresh command in:\n${error.message}`);
      const before = error.message.slice(0, cmdAt);
      const after = error.message.slice(cmdAt + cmd.length);
      assert.ok(!after.startsWith('.'), `${label}: command must not be followed by a trailing period:\n${error.message}`);
      for (const act of [/\bcreat/i, /\bstart/i, /\bstop/i, /\bconnect/i, /\bdelet/i]) {
        assert.match(before, act, `${label}: explains codespace right allows ${act} before the refresh command:\n${error.message}`);
      }
    }
  });

  test('codespaces_look for an active Codespace with no bot: says no bot can start/stop/delete, never "nobody can", and notes the panel', async (t) => {
    for (const [label, record] of [
      ['never had a bot', { bot: undefined }],
      ['bot is gone', { noBot: { at: '2026-12-22T16:00:00.000Z' } }],
    ]) {
      const place = await makeServerPlace(t, { record });
      const text = tells(await place.scout('codespaces_look', { codespace: place.ours.name }));
      assert.doesNotMatch(text, /\bnobody can\b/i, `${label}: must not say "nobody can"`);
      assert.match(text, /\bno bot\b[^.\n]*\bstart\b[^.\n]*\bstop\b[^.\n]*\bdelete\b/i, `${label}: says no bot can start, stop or delete it:\n${text}`);
      assert.match(text, /\bpanel\b/i, `${label}: mentions the panel:\n${text}`);
      assert.match(text, /\bstart\b[^.\n]*\bstop\b[^.\n]*\bpanel\b|\bpanel\b[^.\n]*\bstart\b[^.\n]*\bstop\b/i, `${label}: person can still start and stop in the panel:\n${text}`);
    }
  });

  test('codespaces_look for a Deleted or gone Codespace with no bot adapts its guidance in list and details', async (t) => {
    for (const [label, record] of [
      ['never had a bot', { bot: undefined }],
      ['bot is gone', { noBot: { at: '2026-12-22T16:00:00.000Z' } }],
    ]) {
      const deletedPlace = await makeServerPlace(t, { record });
      deletedPlace.world.setCodespace(deletedPlace.ours.name, { state: 'Deleted' });
      for (const [where, args] of [['list', {}], ['details', { codespace: deletedPlace.ours.name }]]) {
        const text = tells(await deletedPlace.scout('codespaces_look', args));
        assert.match(text, /\bany bot\b/i, `Deleted / ${label} (${where}): says any bot can clear it up:\n${text}`);
        assert.match(text, /\bclear\b/i, `Deleted / ${label} (${where}): mentions clearing it up:\n${text}`);
        assert.ok(text.includes('codespace_delete'), `Deleted / ${label} (${where}): names codespace_delete:\n${text}`);
        assert.doesNotMatch(text, /\bno bot\b[^.\n]*\bdelete\b/i, `Deleted / ${label} (${where}): must not say no bot can delete:\n${text}`);
        assert.doesNotMatch(
          text,
          /\bstart\b[^.\n]*\bstop\b[^.\n]*\bpanel\b|\bpanel\b[^.\n]*\bstart\b[^.\n]*\bstop\b/i,
          `Deleted / ${label} (${where}): must not suggest starting and stopping in the panel:\n${text}`,
        );
      }

      for (const goneState of ['Moved', 'Failed']) {
        const gonePlace = await makeServerPlace(t, { record });
        gonePlace.world.setCodespace(gonePlace.ours.name, { state: goneState });
        for (const [where, args] of [['list', {}], ['details', { codespace: gonePlace.ours.name }]]) {
          const text = tells(await gonePlace.scout('codespaces_look', args));
          assert.doesNotMatch(
            text,
            /\bstart\b[^.\n]*\bstop\b[^.\n]*\bpanel\b|\bpanel\b[^.\n]*\bstart\b[^.\n]*\bstop\b/i,
            `${goneState} / ${label} (${where}): must not suggest starting and stopping in the panel:\n${text}`,
          );
        }
      }
    }
  });

  test('invalid cores in planSize and codespace_change: refused without offering "the name of a machine"', async (t) => {
    const place = await makeServerPlace(t);
    for (const cores of [0, -1, -4]) {
      const error = await failsWith(place.core().planSize(place.ours.name, { cores }), 'bad-wish');
      assert.doesNotMatch(error.message, /\bname of a machine\b/i, `planSize({ cores: ${cores} }): ${error.message}`);

      const answer = refuses(await place.ranger('codespace_change', { codespace: place.ours.name, cores }));
      assert.doesNotMatch(answer, /\bname of a machine\b/i, `codespace_change({ cores: ${cores} }): ${answer}`);
    }
    // Contrast: a valid cores change still gives a plan.
    planIn(tells(await place.ranger('codespace_change', { codespace: place.ours.name, cores: 4 })));
  });

  test('codespaces_look list and details show displayName once when different from name, and do not repeat name when equal or empty', async (t) => {
    const different = await makeServerPlace(t, {
      ours: { name: 'hello-x5v7wq9r', displayName: 'hello one' },
    });
    const listDiff = tells(await different.ranger('codespaces_look'));
    const oursDiff = lineWith(listDiff, 'hello-x5v7wq9r');
    assert.ok(oursDiff.includes('hello one'), `list shows displayName beside name: ${oursDiff}`);
    const otherDiff = lineWith(listDiff, different.other.name);
    assert.ok(otherDiff.includes(different.other.display_name), `list shows elsewhere displayName beside name: ${otherDiff}`);

    for (const [label, name, displayName] of [
      ['ours', 'hello-x5v7wq9r', 'hello one'],
      ['elsewhere', different.other.name, different.other.display_name],
    ]) {
      const details = tells(await different.ranger('codespaces_look', { codespace: name }));
      assert.equal(details.split(displayName).length - 1, 1, `details (${label}): displayName appears once, not repeated:\n${details}`);
      assert.doesNotMatch(details, /Shown on GitHub as/i, `details (${label}): no duplicate "Shown on GitHub as" line:\n${details}`);
    }

    for (const [label, displayName] of [
      ['same as name', 'hello-x5v7wq9r'],
      ['null', null],
      ['empty', ''],
    ]) {
      const same = await makeServerPlace(t, {
        ours: { name: 'hello-x5v7wq9r', displayName },
        record: { displayName },
      });
      const listLine = lineWith(tells(await same.ranger('codespaces_look')), 'hello-x5v7wq9r');
      assert.equal(listLine.split('hello-x5v7wq9r').length - 1, 1, `list (${label}): name appears once, not twice: ${listLine}`);

      const details = tells(await same.ranger('codespaces_look', { codespace: 'hello-x5v7wq9r' }));
      const heading = lineWith(details, 'hello-x5v7wq9r');
      assert.equal(heading.split('hello-x5v7wq9r').length - 1, 1, `details (${label}): name appears once on heading: ${heading}`);
      assert.doesNotMatch(details, /Shown on GitHub as/i, `details (${label}): no "Shown on GitHub as" line:\n${details}`);
    }
  });

  test('codespace_delete and codespace_yes clear up a Deleted plugin-made Codespace with no bot', async (t) => {
    for (const [label, record] of [
      ['never had a bot', { bot: undefined }],
      ['bot is gone', { noBot: { at: '2026-12-22T16:00:00.000Z' } }],
    ]) {
      const place = await makeServerPlace(t, { record });
      const { world, ours } = place;
      const { id: planId } = await world.plan();
      await world.records.change(ours.id, (current) => ({ ...current, planId }));
      world.setCodespace(ours.name, { state: 'Deleted' });

      const ask = ['codespace_delete', { codespace: ours.name }];
      const hosts = () => world.change(({ orca }) => orca.hosts.map(({ name }) => name));
      const before = { ...(await place.all()), hosts: hosts() };

      for (const who of ['worker', 'scoutWorker', 'stranger', 'nobody']) {
        refuses(await place.call(who, ...ask), ...(/worker/i.test(who) ? [THE_BOT_ITSELF] : []));
      }
      assert.deepEqual({ ...(await place.all()), hosts: hosts() }, before, `${label}: refused callers changed nothing`);

      const plan = planIn(tells(await place.scout(...ask), ours.name, 'codespace_yes'));
      for (const who of ['worker', 'scoutWorker', 'stranger', 'nobody']) {
        refuses(await place.call(who, 'codespace_yes', { plan, words: WORDS }), ...(/worker/i.test(who) ? [THE_BOT_ITSELF] : []));
      }
      assert.deepEqual({ ...(await place.all()), hosts: hosts() }, before, `${label}: refused yes changed nothing`);

      tells(await place.ranger('codespace_yes', { plan, words: WORDS }), ours.name);
      assert.equal(await place.record(), null, `${label}: record removed`);
      assert.equal(place.config(), PERSONS_CONFIG, `${label}: SSH entry removed`);
      assert.deepEqual(hosts(), [], `${label}: Orca host removed`);
      assert.deepEqual(place.orders(), [], `${label}: no DELETE sent to GitHub`);
      assert.deepEqual(world.looks(), [], `${label}: nothing connected`);
      assert.equal(place.yeses(WORDS).length, 1, `${label}: yes words recorded`);
    }
  });

  test('codespace_delete and codespace_yes clear up a Deleted Codespace with a damaged record, while a Deleted Codespace with no record is refused as not-found', async (t) => {
    const place = await makeServerPlace(t);
    const { world, ours, other } = place;
    const recordFile = path.join(world.recordsDir, `${ours.id}.json`);
    fs.writeFileSync(recordFile, '{"id":');
    world.setCodespace(ours.name, { state: 'Deleted' });
    world.setCodespace(other.name, { state: 'Deleted' });

    const hosts = () => world.change(({ orca }) => orca.hosts.map(({ name }) => name));

    // Contrast: a Codespace with no record (made elsewhere) and state Deleted is refused with not-found.
    const missingErr = await failsWith(place.core().planDelete(other.name), 'not-found');
    assert.match(missingErr.message, /\bnothing\b[^.\n]*(?:left|clear)/i, `missing record says nothing left to clear up:\n${missingErr.message}`);
    refuses(await place.scout('codespace_delete', { codespace: other.name }), /\bnothing\b[^.\n]*(?:left|clear)/i);
    assert.deepEqual(place.orders(), [], 'no GitHub orders for missing-record refusal');

    // Damaged record + state Deleted: workers/nobody refused, bot gets clearing plan and clears up locally.
    for (const who of ['worker', 'nobody']) {
      refuses(await place.call(who, 'codespace_delete', { codespace: ours.name }), ...(who === 'worker' ? [THE_BOT_ITSELF] : []));
    }
    const plan = planIn(tells(await place.scout('codespace_delete', { codespace: ours.name }), ours.name, 'codespace_yes'));
    tells(await place.ranger('codespace_yes', { plan, words: WORDS }), ours.name);

    assert.equal(fs.existsSync(recordFile), false, 'damaged record file removed');
    assert.equal(await place.record(), null, 'no record remains');
    assert.equal(place.config(), PERSONS_CONFIG, 'SSH entry removed');
    assert.deepEqual(hosts(), [], 'Orca host removed');
    assert.deepEqual(place.orders(), [], 'no DELETE sent to GitHub');
    assert.deepEqual(world.looks(), [], 'nothing connected');
    assert.equal(place.yeses(WORDS).length, 1, 'yes words recorded');
  });

  // Regression guard: Deleted clearing with an unknown creation account already works on 8f0b9ed (no pre-fix red baseline).
  test('codespace_delete and codespace_yes clear up a Deleted plugin-made Codespace when its creation account is unknown, while 404 still refuses with account-not-known', async (t) => {
    const cases = [
      ['record has no planId', {}, 'ranger', async ({ world, ours }) => {
        await world.records.change(ours.id, (current) => {
          const { planId, ...rest } = current;
          return rest;
        });
      }],
      ['record has no planId and no bot', { bot: undefined }, 'scout', async ({ world, ours }) => {
        await world.records.change(ours.id, (current) => {
          const { planId, ...rest } = current;
          return rest;
        });
      }],
      ['creation plan file is missing', {}, 'ranger', async ({ world, ours }) => {
        const { id: planId } = await world.plan();
        await world.records.change(ours.id, (current) => ({ ...current, planId }));
        fs.rmSync(path.join(world.recordsDir, 'plans', `${planId}.json`));
      }],
      ['creation plan file is damaged', {}, 'ranger', async ({ world, ours }) => {
        const { id: planId } = await world.plan();
        await world.records.change(ours.id, (current) => ({ ...current, planId }));
        fs.writeFileSync(path.join(world.recordsDir, 'plans', `${planId}.json`), '{"account":"octo-per');
      }],
    ];

    for (const [label, record, caller, loseAccount] of cases) {
      const place = await makeServerPlace(t, { record });
      const { world, ours } = place;
      await loseAccount(place);
      const hosts = () => world.change(({ orca }) => orca.hosts.map(({ name }) => name));

      // Contrast: 404 with unknown creation account still refuses with account-not-known.
      world.setCodespace(ours.name, { _looksLeft: 0 });
      await failsWith(place.core().planDelete(ours.name), 'account-not-known');
      refuses(await place.call(caller, 'codespace_delete', { codespace: ours.name }));
      assert.ok(await place.record(), `${label}: 404 refusal kept record`);
      assert.deepEqual(hosts(), [HOST], `${label}: 404 refusal kept Orca host`);
      assert.deepEqual(place.orders(), [], `${label}: 404 refusal sent no orders`);

      // State Deleted with unknown creation account: returns a clearing plan and clears up locally.
      world.change((state) => {
        state.codespaces = [...state.codespaces.filter((one) => one.id !== ours.id), { ...ours, state: 'Deleted' }];
      });
      const plan = planIn(tells(await place.call(caller, 'codespace_delete', { codespace: ours.name }), ours.name, 'codespace_yes'));
      tells(await place.ranger('codespace_yes', { plan, words: WORDS }), ours.name);

      assert.equal(await place.record(), null, `${label}: record removed`);
      assert.equal(place.config(), PERSONS_CONFIG, `${label}: SSH entry removed`);
      assert.deepEqual(hosts(), [], `${label}: Orca host removed`);
      assert.deepEqual(place.orders(), [], `${label}: no DELETE sent to GitHub`);
      assert.deepEqual(world.looks(), [], `${label}: nothing connected`);
      assert.equal(place.kept('plans', `${plan}.json`).yes?.words, WORDS, `${label}: yes words recorded`);
    }
  });

  // Regression guard for existing behaviour in bin/server.js.
  test('initialize instructions state that ports stay private, no tool opens ports, and how to forward in Orca', async (t) => {
    const server = await startRawServer(t);
    const { result } = await server.ask('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'a test', version: '1' },
    });
    const text = result.instructions;
    assert.match(text, /\bports?\b[^.\n]*\bprivate\b/i, text);
    assert.match(text, /\bports?\b[^.\n]*\bno tool\b[^.\n]*\bopens?\b[^.\n]*\bothers\b|\bno tool\b[^.\n]*\bopens?\b[^.\n]*\bports?\b/i, text);
    assert.ok(text.includes('Ports'), `mentions Ports in:\n${text}`);
    assert.ok(text.includes('Forward a Port'), `mentions Forward a Port in:\n${text}`);
    assert.match(text, /\bOrca\b/, text);
    assert.match(text, /\bown computer\b/i, text);
  });

  // Happy-path password read and missing-password advice through startPanel wired to createCore.
  test('startPanel wired to real createCore reads real desktop password file via real bash and preserves missing-password advice', async (t) => {
    const { world, all: [one] } = await makeNoticePlace(t);
    const PASSWORD = 'q7RtZ2mK';
    const passwordFile = path.join(world.homeThere, '.local/state/orca-template/desktop/password');
    fs.mkdirSync(path.dirname(passwordFile), { recursive: true });
    fs.writeFileSync(passwordFile, `${PASSWORD}\n`);

    const sshArgsFile = path.join(world.root, 'real-ssh-args');
    const ssh = path.join(world.root, 'real-ssh');
    fs.writeFileSync(
      ssh,
      `#!/bin/sh
for word; do if [ "$word" = -G ]; then exec /usr/bin/ssh "$@"; fi; done
printf '%s\\n' "$*" >> ${quoted(sshArgsFile)}
HOME=${quoted(world.homeThere)} exec /bin/bash -s
`,
      { mode: 0o755 },
    );
    const sshCalls = () => (fs.existsSync(sshArgsFile) ? fs.readFileSync(sshArgsFile, 'utf8').trimEnd().split('\n') : []);

    const seen = makeOrca();
    const core = world.core({ ssh });
    const end = startPanel({ core, orca: seen.orca, log: seen.write, everyMs: 3_600_000 });
    atEnd(t, end);

    const ok = await seen.request('password', { name: one.name });
    assert.deepEqual(ok, { password: PASSWORD });
    assert.deepEqual(sshCalls(), [`${one.host} bash -ls`]);
    assert.ok(!allBytesIn(world.recordsDir).includes(PASSWORD), 'password is not in records');
    assert.ok(!JSON.stringify([seen.log, seen.posts, seen.bar, seen.shown]).includes(PASSWORD), 'password is not in logs, posts, status bar, or notifications');

    fs.rmSync(passwordFile);
    const missing = await seen.request('password', { name: one.name });
    assert.equal(sshCalls().length, 2, 'ran real script again against missing file');
    assert.deepEqual(Object.keys(missing?.error ?? {}).sort(), ['next', 'state', 'what'], `expected three-part error, got ${JSON.stringify(missing)}`);
    assertNoToken(JSON.stringify(missing.error), 'missing desktop password error');
    assert.doesNotMatch(missing.error.next, /\bcheck\b/i, `panel next must not mention check: ${missing.error.next}`);
    assert.doesNotMatch(missing.error.next, /codespaces?_[a-z]/, `panel next must not expose tool names: ${missing.error.next}`);
    assert.match(missing.error.next, /\bbot\b/i, `panel next mentions bot: ${missing.error.next}`);
    assert.match(missing.error.next, /\blook\b/i, `panel next mentions looking: ${missing.error.next}`);
    assert.match(missing.error.next, /\bCodespace\b/i, `panel next mentions Codespace: ${missing.error.next}`);
  });
});
