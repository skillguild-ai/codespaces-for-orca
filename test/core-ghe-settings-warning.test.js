// Issue 40 follow-up (PR #53): GHE.com cost warnings and host identification for direct settings changes.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { createCore } from '../core/index.js';
import { openRecords } from '../core/records.js';
import { openTools } from '../core/tools.js';
import { planIn } from './helpers/server-place.js';
import {
  elsewhere,
  FOUR_CORES,
  gitHubTime,
  HOUR,
  machine,
  MINUTE,
  RANGER,
  START,
  temporaryFolder,
  TWO_CORES,
} from './helpers/world.js';

const PUBLIC = 'github.com';
const ENTERPRISE = 'example.ghe.com';
const SAMPLE_ONE = 'sample-one.ghe.com';
const SAMPLE_TWO = 'sample-two.ghe.com';
const ENTERPRISE_PAYER = { login: 'octo-enterprise', id: 4001, type: 'Enterprise' };
const ENTERPRISE_LIST_PRICES =
  "These are GitHub's list prices, read on 2026-12-22. Organizations and enterprises have no free hours.";
const PUBLIC_LIST_PRICES =
  "These are GitHub's list prices, read on 2026-12-22, before any free hours.";

const ACCOUNT_REPLY = {
  stdout:
    'HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\nX-Oauth-Scopes: repo, codespace\r\n\r\n' +
    '{"login":"octo-person","id":1001,"type":"User"}',
};
const ORCA_CHATS_REPLY = {
  stdout: `${JSON.stringify({
    id: 'made-up',
    ok: true,
    result: {
      bot: RANGER.name,
      chats: [
        {
          id: 'chat-of-settings-test',
          title: 'Settings test',
          self: true,
          closed: false,
          home: true,
          agent: 'claude',
          state: 'working',
          updatedAt: 1797967822000,
        },
      ],
    },
  })}\n`,
};
const ORCA_BOTS_REPLY = {
  stdout: `${JSON.stringify({
    id: 'made-up',
    ok: true,
    result: { bots: [RANGER], unreachable: [], clients: [] },
  })}\n`,
};

const after = (ms) => `${new Date(Date.parse(START) + ms).toISOString().slice(0, 19)}Z`;
const restarted = (size, ms = MINUTE) => ({
  machine: size,
  last_used_at: gitHubTime(Date.parse(START) + ms),
});
const amount = (dollars) => new RegExp(`can cost about ${dollars.replace('.', '\\.')} US dollars`);
const codesOf = (notices) => notices.map(({ code }) => code).sort();

function success(answer) {
  assert.ok(!answer.isError, answer.text);
  assert.match(answer.text, /\w/);
  return answer.text;
}

function assertHost(text, host) {
  assert.deepEqual(
    text.split('\n').filter((line) => line.startsWith('Host: ')),
    [`Host: ${host}.`],
    text,
  );
}

function assertNoHost(text) {
  assert.deepEqual(
    text.split('\n').filter((line) => /^Host:/i.test(line)),
    [],
    text,
  );
}

function assertEnterpriseBilling(text) {
  assert.ok(
    text.includes(ENTERPRISE_LIST_PRICES),
    `expected enterprise list-price note:\n  ${ENTERPRISE_LIST_PRICES}\nin:\n${text}`,
  );
  assert.doesNotMatch(text, /before (?:any )?free hours|personal (?:free |codespaces )?quota/i);
}

function assertPublicBilling(text) {
  assert.ok(
    text.includes(PUBLIC_LIST_PRICES),
    `expected github.com list-price note:\n  ${PUBLIC_LIST_PRICES}\nin:\n${text}`,
  );
  assert.doesNotMatch(text, /Organizations and enterprises have no free hours/i);
}

function assertUnknownPrice(text) {
  assert.match(text, /not know the price|price.*not known|unknown/i);
  assert.doesNotMatch(text, /list prices/i);
  assert.doesNotMatch(text, /read on 2026-12-22/i);
  assert.doesNotMatch(text, /Organizations and enterprises have no free hours/i);
  assert.doesNotMatch(text, /before (?:any )?free hours/i);
  assert.doesNotMatch(text, /NaN|undefined|null/);
}

function heldReply() {
  const reached = Promise.withResolvers();
  const answered = Promise.withResolvers();
  return {
    waitFor: (pending) =>
      Promise.race([
        reached.promise,
        pending.then(({ text }) =>
          assert.fail(`Operation answered before reaching the barrier: ${text}`),
        ),
      ]),
    receive() {
      reached.resolve();
      return answered.promise;
    },
    release: answered.resolve,
  };
}

function commandReply(reply) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let finished = false;
  function finish(exitCode, signal, stdout, stderr) {
    if (finished) return;
    finished = true;
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    child.emit('close', exitCode, signal);
  }
  child.kill = (signal) => finish(null, signal);
  void Promise.resolve(reply).then(({ exitCode = 0, stdout = '', stderr = '' }) =>
    finish(exitCode, null, stdout, stderr),
  );
  return child;
}

const TEST_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMadeUpTestKeyOnly test@example.invalid';

function runKeeperScript(workspaces, home) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  let finished = false;
  function finish(exitCode, signal, stdout, stderr) {
    if (finished) return;
    finished = true;
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    child.emit('close', exitCode, signal);
  }
  child.kill = (signal) => finish(null, signal, '', '');
  const chunks = [];
  child.stdin.on('data', (chunk) => chunks.push(chunk));
  child.stdin.on('end', () => {
    const script = Buffer.concat(chunks).toString('utf8').replaceAll('/workspaces', workspaces);
    const { status, stdout, stderr } = childProcess.spawnSync('/bin/bash', ['-s'], {
      input: script,
      cwd: home,
      env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: home },
      encoding: 'utf8',
    });
    finish(status ?? 255, null, stdout ?? '', stderr ?? '');
  });
  return child;
}

async function setup(t, { host = ENTERPRISE, reply } = {}) {
  const root = await temporaryFolder(t);
  const recordsDir = path.join(root, 'records');
  const keeperWorkspaces = path.join(root, 'workspaces');
  const keeperHome = path.join(root, 'keeper-home');
  for (const dir of [recordsDir, keeperWorkspaces, keeperHome]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(recordsDir, 'ssh-key'), 'fake-test-private-key\n', { mode: 0o600 });
  fs.writeFileSync(path.join(recordsDir, 'ssh-key.pub'), `${TEST_PUBLIC_KEY}\n`, { mode: 0o644 });
  const hostStore = openHost(recordsDir);
  if (host !== PUBLIC) await hostStore.write(host);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(START) });

  const gh = path.join(root, 'fake-gh');
  const orca = path.join(root, 'fake-orca');
  const ssh = path.join(root, 'fake-ssh');
  const spaces = new Map();
  const orders = [];

  const spawn = t.mock.method(childProcess, 'spawn', (program, args, { env } = {}) => {
    if (program === orca) {
      if (args[0] === 'bot' && args[1] === 'chats') return commandReply(ORCA_CHATS_REPLY);
      if (args[0] === 'bot' && args[1] === 'list') return commandReply(ORCA_BOTS_REPLY);
      assert.fail(`Unexpected orca command: ${args.join(' ')}`);
    }
    if (program === ssh) {
      return commandReply({ exitCode: 0, stdout: '' });
    }
    if (program === 'ssh-keygen') {
      const fileIndex = args.indexOf('-f');
      if (fileIndex >= 0) {
        const keyPath = args[fileIndex + 1];
        fs.writeFileSync(keyPath, 'fake-test-private-key\n', { mode: 0o600 });
        fs.writeFileSync(`${keyPath}.pub`, `${TEST_PUBLIC_KEY}\n`, { mode: 0o644 });
      }
      return commandReply({ exitCode: 0, stdout: `${TEST_PUBLIC_KEY}\n` });
    }
    assert.equal(program, gh, `Unexpected command spawned: ${program}`);
    if (args[0] === 'codespace' && args[1] === 'ssh') {
      return runKeeperScript(keeperWorkspaces, keeperHome);
    }
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', env.GH_HOST]);
    const methodIndex = args.indexOf('-X');
    const method = methodIndex >= 0 ? args[methodIndex + 1] : 'GET';
    const endpoint = args.at(-1);
    if (method === 'PATCH' || method === 'DELETE') {
      orders.push({ host: env.GH_HOST, method, endpoint });
    }

    const custom = reply?.(env.GH_HOST, endpoint, args);
    if (custom !== undefined) return commandReply(custom);
    if (endpoint === 'user') return commandReply(ACCOUNT_REPLY);
    if (endpoint === 'user/keys' || endpoint.startsWith('user/keys?')) {
      return commandReply({
        stdout: JSON.stringify([[{ id: 1, key: TEST_PUBLIC_KEY }]]),
      });
    }

    const machinesMatch = /^user\/codespaces\/([^/]+)\/machines$/.exec(endpoint);
    if (machinesMatch) {
      return commandReply({
        stdout: JSON.stringify({ total_count: 2, machines: [TWO_CORES, FOUR_CORES] }),
      });
    }
    const spaceMatch = /^user\/codespaces\/([^/]+)$/.exec(endpoint);
    if (spaceMatch) {
      const found = spaces.get(`${env.GH_HOST}:${spaceMatch[1]}`);
      assert.ok(found, `Unexpected Codespace read on ${env.GH_HOST}: ${spaceMatch[1]}`);
      return commandReply({ stdout: JSON.stringify(found) });
    }
    assert.fail(`Unexpected GitHub API request on ${env.GH_HOST}: ${endpoint}`);
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });

  const core = createCore({
    recordsDir,
    gh,
    orca,
    ssh,
    sshConfig: path.join(root, 'ssh'),
    now: () => new Date(Date.now()),
  });
  const tools = openTools(core);
  const call = (tool, input = {}) => tools.find(({ name }) => name === tool).call(input);

  async function addSpace(spaceHost, space, { power = 'on', recordMore = {} } = {}) {
    const entry = { ...space };
    spaces.set(`${spaceHost}:${entry.name}`, entry);
    const records = openRecords(recordsDir, undefined, undefined, spaceHost);
    await records.change(entry.id, () => ({
      id: entry.id,
      name: entry.name,
      displayName: entry.display_name,
      repository: 'octo-person/hello',
      branch: 'main',
      kind: 'attached',
      bot: { id: RANGER.id, name: RANGER.name },
      payer: spaceHost === PUBLIC ? 'octo-person' : ENTERPRISE_PAYER.login,
      machine: entry.machine?.name ?? null,
      ...(spaceHost !== PUBLIC && { githubHost: spaceHost }),
      power,
      ...(power === 'on'
        ? {
            lastSeen: { state: 'Available', at: START },
            lastSeenOnAt: START,
            on: { since: START, certainty: 'seen' },
          }
        : {}),
      ...recordMore,
    }));
    return entry;
  }

  function updateSpace(spaceHost, name, changes) {
    const entry = spaces.get(`${spaceHost}:${name}`);
    assert.ok(entry, `No seeded Codespace ${name} on ${spaceHost}`);
    Object.assign(entry, changes);
  }

  return {
    core,
    call,
    recordsDir,
    switchTo: hostStore.write,
    addSpace,
    updateSpace,
    orders: () => [...orders],
  };
}

function holdDefaultsChange(core, initialHost, held) {
  let holding = false;
  let used = false;
  const withHost = core.withHost;
  core.withHost = (work) =>
    withHost((scope) =>
      work({
        ...scope,
        settings: {
          ...scope.settings,
          async changeDefaults(...args) {
            if (!used && scope.githubHost === initialHost) {
              used = true;
              holding = true;
              try {
                await held.receive();
                return await scope.settings.changeDefaults(...args);
              } finally {
                holding = false;
              }
            }
            return scope.settings.changeDefaults(...args);
          },
        },
      }),
    );

  const direct = core.settings.changeDefaults;
  core.settings.changeDefaults = async (...args) => {
    if (!used && !holding) {
      used = true;
      await held.receive();
    }
    return direct(...args);
  };
}

// Requirement 1: Existing Codespace direct settings changes on GHE.com via codespace_change.
test('existing Codespace on GHE.com: cost-increasing direct settings changes name the host and use the enterprise billing note', async (t) => {
  const { call, addSpace } = await setup(t, { host: ENTERPRISE });
  const space = await addSpace(
    ENTERPRISE,
    elsewhere(1, { state: 'Available', machine: TWO_CORES, billable_owner: ENTERPRISE_PAYER }),
  );

  await t.test('increasing stopAfterMinutes', async () => {
    const text = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stopAfterMinutes: 120 },
      }),
    );
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('4.32'));
    assert.match(text, /0\.18 US dollars/);
    assert.match(text, /\b120\b/);
    assert.match(text, /idleMinutes:\s*30\b/);
    assert.match(text, /idle/i);
  });

  await t.test("setting stopAfterMinutes to 'never'", async () => {
    const text = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stopAfterMinutes: 'never' },
      }),
    );
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('4.32'));
    assert.match(text, /0\.18 US dollars/);
    assert.match(text, /\b12 hours/);
    assert.match(text, /2026-12-23[T ]05:00/);
  });

  await t.test('enabling programsCount', async () => {
    const text = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { programsCount: true },
      }),
    );
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('2.16'));
    assert.match(text, /\b12 hours/);
  });

  await t.test('setting a later stayOnUntil', async () => {
    const text = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stayOnUntil: after(3 * HOUR) },
      }),
    );
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('0.54'));
    assert.match(text, /0\.18 US dollars/);
    assert.match(text, /2026-12-22 20:00 UTC/);
  });

  await t.test('multiple cost-increasing settings at once keep one Host line and enterprise billing on every warning', async () => {
    success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stopAfterMinutes: 30, programsCount: false, stayOnUntil: null },
      }),
    );
    const text = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stopAfterMinutes: 120, programsCount: true, stayOnUntil: after(4 * HOUR) },
      }),
    );
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('4.32'));
    assert.match(text, amount('2.16'));
    assert.match(text, amount('0.72'));
  });
});

// Requirement 1: core.settings.change across known machine sizes (4, 8, 16, 32 cores) and stopped/next-start notices.
test('existing Codespace on GHE.com: core.settings.change uses enterprise billing across machine sizes and preserves stopped notices', async (t) => {
  const { core, call, addSpace, updateSpace } = await setup(t, { host: ENTERPRISE });
  const space = await addSpace(
    ENTERPRISE,
    elsewhere(2, { state: 'Available', machine: TWO_CORES, billable_owner: ENTERPRISE_PAYER }),
  );

  let step = 0;
  for (const [cores, change, expectedDollars, hourlyDollars] of [
    [4, { stopAfterMinutes: 120 }, '8.64', '0.36'],
    [8, { programsCount: true }, '8.64', '0.72'],
    [16, { programsCount: true }, '17.28', '1.44'],
    [32, { programsCount: true }, '34.56', '2.88'],
  ]) {
    updateSpace(ENTERPRISE, space.name, restarted(machine(`size${cores}`, cores), (step += 1) * MINUTE));
    await core.settings.change(space.name, { stopAfterMinutes: 30, programsCount: false });
    const { notices } = await core.settings.change(space.name, change);
    assert.deepEqual(codesOf(notices), ['costs-more'], `${cores} cores`);
    assert.match(notices[0].text, amount(expectedDollars), `${cores} cores`);
    assertEnterpriseBilling(notices[0].text);

    if (cores === 8) {
      await core.settings.change(space.name, { stopAfterMinutes: 30, programsCount: false });
      const text = success(await call('codespace_change', { codespace: space.name, settings: change }));
      assertHost(text, ENTERPRISE);
      assertEnterpriseBilling(text);
      assert.match(text, amount(expectedDollars));
      assert.match(text, new RegExp(`${hourlyDollars.replace('.', '\\.')} US dollars`));
    }
  }

  // Stopped Codespace keeps both enterprise cost warning and next-start notice without a running 12-hour end time.
  const stoppedSpace = await addSpace(
    ENTERPRISE,
    elsewhere(3, { state: 'Shutdown', machine: TWO_CORES, billable_owner: ENTERPRISE_PAYER }),
    { power: 'off' },
  );

  const stopped = await core.settings.change(stoppedSpace.name, { stopAfterMinutes: 'never' });
  assert.equal(stopped.endsAt, null);
  assert.deepEqual(codesOf(stopped.notices), ['costs-more', 'from-next-start']);
  const costNotice = stopped.notices.find(({ code }) => code === 'costs-more');
  assert.match(costNotice.text, amount('4.32'));
  assertEnterpriseBilling(costNotice.text);

  const reply = success(
    await call('codespace_change', {
      codespace: stoppedSpace.name,
      settings: { programsCount: true },
    }),
  );
  assertHost(reply, ENTERPRISE);
  assertEnterpriseBilling(reply);
  assert.match(reply, amount('2.16'));
  assert.match(reply, /0\.18 US dollars/);
  assert.match(reply, /\b12 hours/);
  assert.match(reply, /next start|stopped/i);
  assert.doesNotMatch(reply, /2026-12-23/);
});

// Requirement 2: Shared defaults direct settings changes on GHE.com via codespace_change and core.settings.changeDefaults.
test('shared defaults on GHE.com: cost-increasing changes name the host and use the enterprise billing note', async (t) => {
  const { core, call } = await setup(t, { host: ENTERPRISE });

  await t.test('increasing cores', async () => {
    const text = success(await call('codespace_change', { settings: { cores: 4 } }));
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('0.36'));
  });

  await t.test('increasing idleMinutes', async () => {
    const text = success(await call('codespace_change', { settings: { idleMinutes: 60 } }));
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('0.36'));
  });

  await t.test('increasing retentionDays', async () => {
    const lowered = await core.settings.changeDefaults({ retentionDays: 7 });
    assert.deepEqual(lowered.notices, []);
    const text = success(await call('codespace_change', { settings: { retentionDays: 8 } }));
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('0.07'));
  });

  await t.test('increasing stopAfterMinutes', async () => {
    const text = success(await call('codespace_change', { settings: { stopAfterMinutes: 120 } }));
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('8.64'));
    assert.match(text, /\b120\b/);
  });

  await t.test('enabling programsCount', async () => {
    const text = success(await call('codespace_change', { settings: { programsCount: true } }));
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, amount('4.32'));
    assert.match(text, /\b12 hours/);
  });

  await t.test('core.settings.changeDefaults directly returns enterprise billing wording', async () => {
    const { notices } = await core.settings.changeDefaults({ cores: 8 });
    assert.deepEqual(codesOf(notices), ['costs-more']);
    assert.match(notices[0].text, amount('0.72'));
    assertEnterpriseBilling(notices[0].text);
  });
});

// Requirement 3: Shared defaults persist across host switches on the same open core / openTools instance.
test('shared defaults across host switches: defaults stay shared while Host line and billing wording follow the active host', async (t) => {
  const { core, call, switchTo } = await setup(t, { host: PUBLIC });

  // 1. github.com: raise cores 2 -> 4.
  const firstPublic = success(await call('codespace_change', { settings: { cores: 4 } }));
  assertNoHost(firstPublic);
  assertPublicBilling(firstPublic);
  assert.match(firstPublic, amount('0.36'));

  // 2. Switch to example.ghe.com: shared default cores=4 is visible, non-increasing change does not warn, raising 4 -> 8 warns for example.ghe.com.
  await switchTo(ENTERPRISE);
  assert.equal((await core.settings.defaults()).settings.cores, 4);

  const unchangedOnEnterprise = await core.settings.changeDefaults({ cores: 4 });
  assert.deepEqual(unchangedOnEnterprise.notices, []);
  const unchangedReply = success(await call('codespace_change', { settings: { cores: 4 } }));
  assert.doesNotMatch(unchangedReply, /can cost about|list prices/i);

  const raisedOnEnterprise = success(await call('codespace_change', { settings: { cores: 8 } }));
  assertHost(raisedOnEnterprise, ENTERPRISE);
  assertEnterpriseBilling(raisedOnEnterprise);
  assert.match(raisedOnEnterprise, amount('0.72'));

  // 3. Switch to sample-two.ghe.com: shared default cores=8 is visible, raising idleMinutes warns for sample-two.ghe.com.
  await switchTo(SAMPLE_TWO);
  assert.equal((await core.settings.defaults()).settings.cores, 8);

  const raisedOnSecondEnterprise = success(
    await call('codespace_change', { settings: { idleMinutes: 60 } }),
  );
  assertHost(raisedOnSecondEnterprise, SAMPLE_TWO);
  assertEnterpriseBilling(raisedOnSecondEnterprise);
  assert.match(raisedOnSecondEnterprise, amount('0.72'));

  // 4. Switch back to github.com: shared defaults persist, non-exceeding idleMinutes does not warn, raising cores 8 -> 16 uses github.com wording.
  await switchTo(PUBLIC);
  const current = (await core.settings.defaults()).settings;
  assert.equal(current.cores, 8);
  assert.equal(current.idleMinutes, 60);

  const loweredIdle = await core.settings.changeDefaults({ idleMinutes: 45 });
  assert.deepEqual(loweredIdle.notices, []);

  const raisedBackOnPublic = success(await call('codespace_change', { settings: { cores: 16 } }));
  assertNoHost(raisedBackOnPublic);
  assertPublicBilling(raisedBackOnPublic);
  assert.match(raisedBackOnPublic, amount('1.44'));
});

// Requirement 4: Operation host snapshot for in-flight existing Codespace settings changes (GHE.com -> github.com and GHE.com -> another GHE.com).
test('operation host snapshot: in-flight existing Codespace settings change keeps the original enterprise host after mid-operation switch', async (t) => {
  await t.test('enterprise host switched to github.com while GitHub read is in flight', async (t) => {
    const enterpriseSpace = elsewhere(11, {
      id: 71_000_011,
      name: 'enterprise-space-one',
      state: 'Available',
      machine: TWO_CORES,
      billable_owner: ENTERPRISE_PAYER,
    });
    const publicSpace = elsewhere(12, {
      id: 71_000_012,
      name: 'public-space-one',
      state: 'Available',
      machine: TWO_CORES,
    });
    const held = heldReply();
    const { call, switchTo, addSpace } = await setup(t, {
      host: SAMPLE_ONE,
      reply: (host, endpoint) => {
        if (host === SAMPLE_ONE && endpoint === `user/codespaces/${enterpriseSpace.name}`) {
          return held.receive();
        }
      },
    });
    await addSpace(SAMPLE_ONE, enterpriseSpace);
    await addSpace(PUBLIC, publicSpace);

    const original = call('codespace_change', {
      codespace: enterpriseSpace.name,
      settings: { stopAfterMinutes: 120 },
    });
    let publicAnswer;
    try {
      await held.waitFor(original);
      await switchTo(PUBLIC);
      publicAnswer = success(
        await call('codespace_change', {
          codespace: publicSpace.name,
          settings: { stopAfterMinutes: 120 },
        }),
      );
    } finally {
      held.release({ stdout: JSON.stringify(enterpriseSpace) });
    }

    assertNoHost(publicAnswer);
    assertPublicBilling(publicAnswer);
    assert.match(publicAnswer, amount('4.32'));

    const enterpriseAnswer = success(await original);
    assertHost(enterpriseAnswer, SAMPLE_ONE);
    assertEnterpriseBilling(enterpriseAnswer);
    assert.match(enterpriseAnswer, amount('4.32'));
  });

  await t.test('enterprise host switched to a second enterprise host while GitHub read is in flight', async (t) => {
    const enterpriseSpace = elsewhere(13, {
      id: 71_000_013,
      name: 'enterprise-space-two',
      state: 'Available',
      machine: TWO_CORES,
      billable_owner: ENTERPRISE_PAYER,
    });
    const held = heldReply();
    const { call, switchTo, addSpace } = await setup(t, {
      host: SAMPLE_ONE,
      reply: (host, endpoint) => {
        if (host === SAMPLE_ONE && endpoint === `user/codespaces/${enterpriseSpace.name}`) {
          return held.receive();
        }
      },
    });
    await addSpace(SAMPLE_ONE, enterpriseSpace);

    const original = call('codespace_change', {
      codespace: enterpriseSpace.name,
      settings: { programsCount: true },
    });
    try {
      await held.waitFor(original);
      await switchTo(SAMPLE_TWO);
    } finally {
      held.release({ stdout: JSON.stringify(enterpriseSpace) });
    }

    const answer = success(await original);
    assertHost(answer, SAMPLE_ONE);
    assertEnterpriseBilling(answer);
    assert.match(answer, amount('2.16'));
  });
});

// Requirement 4: Operation host snapshot for in-flight github.com existing Codespace settings change switched to GHE.com.
test('operation host snapshot: in-flight github.com existing Codespace settings change keeps github.com wording after switching to GHE.com', async (t) => {
  const publicSpace = elsewhere(14, {
    id: 71_000_014,
    name: 'public-space-two',
    state: 'Available',
    machine: TWO_CORES,
  });
  const held = heldReply();
  const { call, switchTo, addSpace } = await setup(t, {
    host: PUBLIC,
    reply: (host, endpoint) => {
      if (host === PUBLIC && endpoint === `user/codespaces/${publicSpace.name}`) {
        return held.receive();
      }
    },
  });
  await addSpace(PUBLIC, publicSpace);

  const original = call('codespace_change', {
    codespace: publicSpace.name,
    settings: { stopAfterMinutes: 120 },
  });
  try {
    await held.waitFor(original);
    await switchTo(SAMPLE_ONE);
  } finally {
    held.release({ stdout: JSON.stringify(publicSpace) });
  }

  const answer = success(await original);
  assertNoHost(answer);
  assertPublicBilling(answer);
  assert.match(answer, amount('4.32'));
});

// Requirement 4: Operation host snapshot for in-flight shared defaults changes (both directions + core.withHost).
test('operation host snapshot: in-flight shared defaults change keeps the host captured at operation start', async (t) => {
  await t.test('enterprise host switched to github.com while defaults change is in flight', async (t) => {
    const { core, switchTo } = await setup(t, { host: SAMPLE_ONE });
    const held = heldReply();
    holdDefaultsChange(core, SAMPLE_ONE, held);
    const changeTool = openTools(core).find(({ name }) => name === 'codespace_change').call;

    const original = changeTool({ settings: { cores: 4 } });
    try {
      await held.waitFor(original);
      await switchTo(PUBLIC);
    } finally {
      held.release();
    }

    const answer = success(await original);
    assertHost(answer, SAMPLE_ONE);
    assertEnterpriseBilling(answer);
    assert.match(answer, amount('0.36'));
  });

  await t.test('enterprise host switched to a second enterprise host while defaults change is in flight', async (t) => {
    const { core, switchTo } = await setup(t, { host: SAMPLE_ONE });
    const held = heldReply();
    holdDefaultsChange(core, SAMPLE_ONE, held);
    const changeTool = openTools(core).find(({ name }) => name === 'codespace_change').call;

    const original = changeTool({ settings: { cores: 8 } });
    try {
      await held.waitFor(original);
      await switchTo(SAMPLE_TWO);
    } finally {
      held.release();
    }

    const answer = success(await original);
    assertHost(answer, SAMPLE_ONE);
    assertEnterpriseBilling(answer);
    assert.match(answer, amount('0.72'));
  });

  await t.test('github.com switched to enterprise host while defaults change is in flight', async (t) => {
    const { core, switchTo } = await setup(t, { host: PUBLIC });
    const held = heldReply();
    holdDefaultsChange(core, PUBLIC, held);
    const changeTool = openTools(core).find(({ name }) => name === 'codespace_change').call;

    const original = changeTool({ settings: { cores: 4 } });
    try {
      await held.waitFor(original);
      await switchTo(SAMPLE_ONE);
    } finally {
      held.release();
    }

    const answer = success(await original);
    assertNoHost(answer);
    assertPublicBilling(answer);
    assert.match(answer, amount('0.36'));
  });

  await t.test('core.withHost snapshots host for scope.settings.changeDefaults across a switch', async (t) => {
    const { core, switchTo } = await setup(t, { host: SAMPLE_ONE });
    const result = await core.withHost(async (scope) => {
      assert.equal(scope.githubHost, SAMPLE_ONE);
      await switchTo(PUBLIC);
      return scope.settings.changeDefaults({ programsCount: true });
    });
    assert.deepEqual(codesOf(result.notices), ['costs-more']);
    assert.match(result.notices[0].text, amount('2.16'));
    assertEnterpriseBilling(result.notices[0].text);
  });
});

// Requirement 5: Unknown or missing machine rate on GHE.com does not append list-prices or enterprise billing suffix.
test('unknown or missing machine rate on GHE.com: reports unknown price without list-prices or enterprise billing suffix', async (t) => {
  const { core, call, addSpace, updateSpace } = await setup(t, { host: ENTERPRISE });
  const space = await addSpace(
    ENTERPRISE,
    elsewhere(15, { state: 'Available', machine: TWO_CORES, billable_owner: ENTERPRISE_PAYER }),
  );

  await t.test('unknown 64-core machine', async () => {
    updateSpace(ENTERPRISE, space.name, restarted(machine('hugeLinux', 64), MINUTE));
    const { notices } = await core.settings.change(space.name, { stopAfterMinutes: 'never' });
    assert.deepEqual(codesOf(notices), ['costs-more']);
    assertUnknownPrice(notices[0].text);

    await core.settings.change(space.name, { stopAfterMinutes: 30 });
    const reply = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stopAfterMinutes: 'never' },
      }),
    );
    assertUnknownPrice(reply);
  });

  await t.test('missing machine (null)', async () => {
    updateSpace(ENTERPRISE, space.name, restarted(null, 2 * MINUTE));
    const { notices } = await core.settings.change(space.name, { stayOnUntil: after(3 * HOUR) });
    assert.deepEqual(codesOf(notices), ['costs-more']);
    assertUnknownPrice(notices[0].text);

    await core.settings.change(space.name, { stayOnUntil: null });
    const reply = success(
      await call('codespace_change', {
        codespace: space.name,
        settings: { stayOnUntil: after(4 * HOUR) },
      }),
    );
    assertUnknownPrice(reply);
  });
});

// Requirement 6: github.com byte-for-byte compatibility for existing Codespaces and shared defaults.
test('github.com compatibility: existing Codespace and shared defaults changes omit Host and keep exact free-hours wording', async (t) => {
  const { core, call, addSpace } = await setup(t, { host: PUBLIC });
  const space = await addSpace(PUBLIC, elsewhere(16, { state: 'Available', machine: TWO_CORES }));

  await t.test('existing Codespace direct settings changes', async () => {
    for (const [settings, expectedAmount] of [
      [{ stopAfterMinutes: 120 }, '4.32'],
      [{ programsCount: true }, '2.16'],
      [{ stayOnUntil: after(3 * HOUR) }, '0.54'],
    ]) {
      const reply = success(await call('codespace_change', { codespace: space.name, settings }));
      assertNoHost(reply);
      assertPublicBilling(reply);
      assert.match(reply, amount(expectedAmount));
    }

    await core.settings.change(space.name, { stopAfterMinutes: 30 });
    const { notices } = await core.settings.change(space.name, { stopAfterMinutes: 'never' });
    assert.deepEqual(codesOf(notices), ['costs-more']);
    assertPublicBilling(notices[0].text);
    assert.match(notices[0].text, amount('4.32'));
  });

  await t.test('shared defaults direct settings changes', async () => {
    const coresReply = success(await call('codespace_change', { settings: { cores: 4 } }));
    assertNoHost(coresReply);
    assertPublicBilling(coresReply);
    assert.match(coresReply, amount('0.36'));

    const idleReply = success(await call('codespace_change', { settings: { idleMinutes: 60 } }));
    assertNoHost(idleReply);
    assertPublicBilling(idleReply);
    assert.match(idleReply, amount('0.36'));

    const { notices } = await core.settings.changeDefaults({ cores: 8 });
    assert.deepEqual(codesOf(notices), ['costs-more']);
    assertPublicBilling(notices[0].text);
    assert.match(notices[0].text, amount('0.72'));
  });
});

// Requirement 7: Resize plans via codespace_change({ codespace, cores }) remain separate with no duplicate Host line or regression.
test('resize plans remain separate from direct settings changes on GHE.com and github.com', async (t) => {
  await t.test('GHE.com resize plan keeps a single Host line and enterprise billing note', async (t) => {
    const { call, addSpace, orders } = await setup(t, { host: ENTERPRISE });
    const space = await addSpace(
      ENTERPRISE,
      elsewhere(21, { state: 'Shutdown', machine: TWO_CORES, billable_owner: ENTERPRISE_PAYER }),
      { power: 'off' },
    );

    const text = success(await call('codespace_change', { codespace: space.name, cores: 4 }));
    planIn(text);
    assert.deepEqual(orders(), []);
    assertHost(text, ENTERPRISE);
    assertEnterpriseBilling(text);
    assert.match(text, /0\.36 US dollars per hour/);
  });

  await t.test('github.com resize plan keeps no Host line and personal free-hours note', async (t) => {
    const { call, addSpace, orders } = await setup(t, { host: PUBLIC });
    const space = await addSpace(
      PUBLIC,
      elsewhere(22, { state: 'Shutdown', machine: TWO_CORES }),
      { power: 'off' },
    );

    const text = success(await call('codespace_change', { codespace: space.name, cores: 4 }));
    planIn(text);
    assert.deepEqual(orders(), []);
    assertNoHost(text);
    assertPublicBilling(text);
    assert.match(text, /0\.36 US dollars per hour/);
  });
});
