// Issue 3, task 3.2: a plan and a yes before anything is made, and at most one Codespace for
// one yes. Seam: `createCore(...).plan` and `.create`, and the record they leave. Only `gh` is
// a stand-in: a real program with a small GitHub of its own (helpers/gh-stand-in.js). After
// each test the world checks that nothing was called that connects to a Codespace, and that
// `--default-permissions` was never used.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  acts, allBytesIn, assertNothingOf, assertNoToken, elsewhere, everythingIn, failsWith, FOUR_CORES, HOUR, machine,
  madeUpToken, makeWorld, MINUTE, mixed, ORGANIZATION, SECOND, startChild, textWithTokens, TOKEN_KINDS, until, WISH,
} from './helpers/world.js';

const test = it;
const HTTP_502 = 'error creating codespace: HTTP 502: Server Error (https://api.github.com/user/codespaces)';

function assertNothingMade(world) {
  assert.equal(world.creations().length, 0, 'no creation was sent to GitHub');
  assert.equal(world.onGitHub().length, 0, 'no Codespace exists');
}

function assertOneMade(world, codespace) {
  const found = world.onGitHub().filter((one) => !one.name.startsWith('elsewhere-'));
  assert.equal(found.length, 1, 'one Codespace exists');
  assert.equal(world.creations().length, 1, 'one creation was sent');
  assert.equal(codespace?.name, found[0].name);
  assert.equal(codespace.id, found[0].id);
}

const OTHER_ORGANIZATION = { ...ORGANIZATION, login: 'octo-club', id: 3004 };
const codesOf = (notices) => notices?.map((notice) => notice.code).sort();

// Several at a time, since most of the time goes into starting programs. Each has its own world.
describe('create', { concurrency: 6 }, () => {
  // --- The plan ---

  test('plan: size, price, storage, payer and the time it holds, and nothing is made', async (t) => {
    const world = await makeWorld(t, {
      repository: { defaultBranch: 'trunk', branches: ['trunk'], devcontainerPath: '.devcontainer/web/devcontainer.json' },
    });

    const plan = await world.plan();

    const { id, expiresAt, displayName, price, text, ...rest } = plan;
    assert.deepEqual(rest, {
      account: 'octo-person',
      payer: { login: 'octo-person', type: 'User' },
      repository: 'octo-person/hello',
      branch: 'trunk',
      devcontainerPath: '.devcontainer/web/devcontainer.json',
      machine: { name: 'basicLinux32gb', cores: 2, label: '2 cores, 8 GB RAM, 32 GB storage' },
      diskGb: 32,
      codespaceKind: 'attached',
      bot: { id: '50000000-0000-4000-8000-000000000001', name: 'Ranger' },
      idleMinutes: 30,
      retentionDays: 30,
      settings: { stopAfterMinutes: 30, programsCount: false, tellBeforeEndMinutes: 30 },
    });
    assert.equal(new Date(expiresAt).toISOString(), '2026-12-23T17:00:00.000Z'); // 24 hours after the showing
    assert.equal(price.currency, 'USD');
    assert.equal(price.perHour, 0.18);
    assert.equal(price.storagePerGbMonth, 0.07);
    assert.equal(price.readOn, '2026-12-22');
    assert.match(price.source, /docs\.github\.com/);
    for (const fact of [/\b2 cores/, /0\.18/, /0\.07/, /octo-person/]) assert.match(text, fact);

    assertNothingMade(world);
    for (const call of world.calls()) assert.equal(call.method, 'GET', 'it only looked');
  });

  test('plan: the price of each size, and none for a size that is not in the table', async (t) => {
    const sizes = [[2, 0.18], [4, 0.36], [8, 0.72], [16, 1.44], [32, 2.88]];
    const world = await makeWorld(t, {
      repository: { machines: [...sizes, [64]].map(([cores]) => machine(`size${cores}`, cores, 64)) },
    });

    for (const [cores, perHour] of sizes) {
      const plan = await world.plan({ machine: `size${cores}` });
      assert.equal(plan.price.perHour, perHour);
      assert.equal(plan.diskGb, 64);
      assert.ok(plan.text.includes(String(perHour)), 'the person sees it');
    }
    await failsWith(world.core().plan({ ...WISH, machine: 'size64' }), 'price-unknown');
  });

  test('plan: when an organization pays, the first line says so', async (t) => {
    const world = await makeWorld(t, { repository: { payer: ORGANIZATION } });
    const plan = await world.plan();
    assert.deepEqual(plan.payer, { login: 'octo-org', type: 'Organization' });
    assert.match(plan.text.split('\n')[0], /octo-org/);
    assertNothingMade(world);
  });

  test('plan: the display name is new each time and never longer than GitHub takes', async (t) => {
    const world = await makeWorld(t);
    const long = `octo-person/${'long-name-'.repeat(10)}`;
    world.change((state) => {
      state.repositories[long] = state.repositories['octo-person/hello'];
    });
    const plans = [await world.plan({ repository: long }), await world.plan({ repository: long }), await world.plan()];
    for (const plan of plans) assert.ok(plan.displayName.length > 0 && plan.displayName.length <= 48, plan.displayName);
    assert.equal(new Set(plans.map((plan) => plan.displayName)).size, 3);
    assert.equal(new Set(plans.map((plan) => plan.id)).size, 3);
  });

  test('plan: a wish that makes no sense is refused', async (t) => {
    const world = await makeWorld(t);
    const bad = [
      undefined, null, {},
      ...['hello', '', '/', 'octo-person/', '/hello', 'octo-person/hello/more', 'octo-person/hello?x=1',
        'octo person/hello', '../hello', 'octo-person/..', 7, null]
        .map((repository) => ({ ...WISH, repository, machine: 'basicLinux32gb' })),
      { ...WISH, machine: '' },
      { ...WISH, machine: 'basicLinux32gb', branch: 7 },
    ];
    for (const wish of bad) await failsWith(world.core().plan(wish), 'bad-wish');
    assertNothingMade(world);
  });

  test('plan: a size that GitHub does not offer for the repository, with those it does', async (t) => {
    const world = await makeWorld(t);
    const error = await failsWith(
      world.core().plan({ ...WISH, machine: 'largePremiumLinux' }),
      'machine-not-offered',
    );
    assert.match(error.message, /basicLinux32gb/);
    assert.match(error.message, /standardLinux32gb/);
  });

  for (const [name, code, prepare] of [
    ['the repository is not there', 'not-found', (world) => world.change((state) => { state.repositories = {}; })],
    ['nobody is signed in', 'signed-out', (world) => world.trouble({ kind: 'signed-out' })],
    ['the sign-in lacks the right for Codespaces', 'scope-missing', (world) => world.change((state) => { state.scopes = ['repo']; })],
    ['there is no network', 'gh-failed', (world) => world.trouble({ kind: 'network' })],
    ['the answers are no JSON', 'bad-answer', (world) => world.trouble({ kind: 'answer', stdout: 'Unicorn!' })],
  ]) {
    test(`plan: an error, and nothing made, when ${name}`, async (t) => {
      const world = await makeWorld(t);
      prepare(world);
      const error = await failsWith(
        world.core().plan({ ...WISH, machine: 'basicLinux32gb' }), code);
      if (code === 'scope-missing') {
        assert.ok(error.message.includes('gh auth refresh -h github.com -s codespace'), 'the way out');
      }
      assertNothingMade(world);
    });
  }

  test('plan: tells about the 12 hours, that programs end then and that files stay', async (t) => {
    const world = await makeWorld(t);
    const { text } = await world.plan();
    assert.match(text, /\b12 hours\b/);
    assert.match(text, /\bstops?\b/i);
    assert.match(text, /\bprograms?\b/i);
    assert.match(text, /\bfiles\b/i);
  });

  for (const [repository, branch] of [
    ['octo-person/gha_workflow_tools', 'gha_workflow_fix'],
    ['octo-person/ghc_compiler_tests', 'main'],
    ['octo-person/highs_and_lows_2026', 'highs_and_lows_2026'],
  ]) {
    test(`names: ${repository} with the branch ${branch} stays as it is, from the plan to the record`, async (t) => {
      const world = await makeWorld(t);
      const devcontainerPath = '.devcontainer/gha_workflow_tools/devcontainer.json';
      world.change((state) => {
        state.repositories[repository] = { ...state.repositories['octo-person/hello'], branches: ['main', branch] };
      });

      const plan = await world.plan({ repository, branch, devcontainerPath });
      assert.deepEqual([plan.repository, plan.branch, plan.devcontainerPath], [repository, branch, devcontainerPath]);
      // Another core, which knows only what is in the files.
      const { codespace } = await world.made(plan);

      const [{ wish }] = world.creations();
      assert.deepEqual(
        [wish.repository, wish.branch, wish.devcontainerPath, wish.displayName, wish.machine],
        [repository, branch, devcontainerPath, plan.displayName, plan.machine.name],
        'what gh got is what the plan said',
      );
      const { record } = await world.records.read(codespace.id);
      for (const place of [codespace, record]) {
        assert.deepEqual([place.repository, place.branch, place.displayName], [repository, branch, plan.displayName]);
      }
    });
  }

  for (const [field, wishWith] of [
    ['repository', (token) => ({ repository: `octo-person/${token}` })],
    ['branch', (token) => ({ branch: `fix/${token}` })],
    ['devcontainerPath', (token) => ({ devcontainerPath: `.devcontainer/${token}/devcontainer.json` })],
    ['machine', (token) => ({ machine: token })],
  ]) {
    test(`no secret: a token as ${field} of the wish is refused, asked of nobody, stored nowhere and not repeated`, async (t) => {
      const world = await makeWorld(t);
      await world.plan(); // so that there is a folder to look into
      const callsBefore = world.calls().length;
      for (const token of TOKEN_KINDS.map(madeUpToken)) {
        const wish = { ...WISH, machine: 'basicLinux32gb', ...wishWith(token) };
        const error = await failsWith(world.core().plan(wish), 'bad-wish');
        assertNothingOf(token, everythingIn(error), 'the error');
        assertNothingOf(token, allBytesIn(world.recordsDir), 'the records folder');
        assertNothingOf(token, JSON.stringify(world.calls().slice(callsBefore)), 'what gh was asked');
      }
      assertNothingMade(world);
    });
  }

  // --- The yes ---

  test('create: makes what the plan says, gives it back, and writes the record with the words of the yes', async (t) => {
    const world = await makeWorld(t, { scopes: null }); // a sign-in that does not name its rights
    const plan = await world.plan({
      machine: 'standardLinux32gb', branch: 'topic/one', devcontainerPath: '.devcontainer/orca/devcontainer.json',
    });
    assertNothingMade(world);
    world.pass(2 * MINUTE);

    const { codespace, notices } = await world.made(plan, 'ja, "make" it $(now)');

    assertOneMade(world, codespace);
    const [{ wish }] = world.creations();
    assert.deepEqual(
      [wish.repository, wish.branch, wish.machine, wish.devcontainerPath, wish.displayName],
      ['octo-person/hello', 'topic/one', 'standardLinux32gb', '.devcontainer/orca/devcontainer.json', plan.displayName],
    );
    assert.equal(wish.idleMinutes, 30);
    assert.equal(wish.retentionMinutes, 43_200, '30 days');
    assert.deepEqual(notices, []);

    assert.equal(codespace.displayName, plan.displayName);
    assert.equal(codespace.repository, 'octo-person/hello');
    assert.equal(codespace.branch, 'topic/one');
    assert.equal(codespace.payer, 'octo-person');
    assert.deepEqual(codespace.machine, { name: 'standardLinux32gb', cores: 4, label: '4 cores, 16 GB RAM, 32 GB storage' });
    assert.equal(codespace.price.perHour, 0.36);
    assert.equal(codespace.stopped, false);
    assert.equal(codespace.madeByPlugin, true);
    assert.equal(codespace.record, 'ok');
    assert.equal(codespace.unfinishedPlan, null);
    assert.equal(codespace.on.certainty, 'seen');
    assert.equal(new Date(codespace.on.since).toISOString(), '2026-12-22T17:02:00.000Z');
    assert.equal(new Date(codespace.on.endsAt).toISOString(), '2026-12-23T05:02:00.000Z');

    const { status, record } = await world.records.read(codespace.id);
    assert.equal(status, 'ok');
    const expected = {
      id: codespace.id, name: codespace.name, displayName: plan.displayName, repository: 'octo-person/hello',
      branch: 'topic/one', payer: 'octo-person', power: 'on', planId: plan.id,
    };
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map((key) => [key, record[key]])), expected);
    assert.equal(record.yes.words, 'ja, "make" it $(now)');
    assert.equal(new Date(record.yes.at).toISOString(), '2026-12-22T17:02:00.000Z');
  });

  test('create: the record has the repository as GitHub writes it, and as the plan says when GitHub leaves it out', async (t) => {
    for (const [event, expected] of [
      [{ set: { repository: 'Octo-Person/Hello' } }, 'Octo-Person/Hello'],
      [{ without: ['repository'] }, 'octo-person/hello'],
    ]) {
      const world = await makeWorld(t);
      const plan = await world.plan({ repository: 'octo-person/hello' });
      world.nextCreation(event);
      const { codespace } = await world.made(plan);
      assert.equal((await world.records.read(codespace.id)).record.repository, expected, JSON.stringify(event));
    }
  });

  test('create: works for a repository that has no devcontainer file', async (t) => {
    const world = await makeWorld(t, { repository: { devcontainerPath: null } });
    const plan = await world.plan();
    assert.equal(plan.devcontainerPath, null);
    await world.made(plan);
    assert.equal(world.creations()[0].wish.devcontainerPath, undefined, 'none was asked for');
  });

  test('yes: without the words of the person nothing is made, and the plan still holds', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    for (const yes of [undefined, null, '', '  \n', true, 1, {}]) {
      await failsWith(world.core().create({ planId: plan.id, yes }), 'yes-missing');
    }
    assertNothingMade(world);

    assertOneMade(world, (await world.made(plan, 'y')).codespace);
  });

  test('yes: to a plan that does not exist, nothing is made', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    for (const planId of [`${plan.id}0`, 'no-such-plan', `../${path.basename(world.recordsDir)}/${plan.id}x`, '', undefined, null, 7]) {
      await failsWith(world.core().create({ planId, yes: 'yes' }), 'plan-not-found');
    }
    assertNothingMade(world);
  });

  test('yes: a plan holds for 24 hours', async (t) => {
    const world = await makeWorld(t);
    const late = await world.plan();
    world.pass(24 * HOUR + SECOND);
    const refused = await failsWith(world.create(late), 'plan-expired');
    assert.match(refused.message, /\bolder than 24 hours\b/);
    assertNothingMade(world);

    const inTime = await world.plan();
    world.pass(24 * HOUR - SECOND);
    assertOneMade(world, (await acts(world.made(inTime), 'a yes a second before the 24 hours end')).codespace);
  });

  test('yes: a second yes to a plan that was made gives the same Codespace, also much later', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    const first = await world.made(plan);
    const second = await world.made(plan, 'yes, again');
    world.pass(25 * HOUR); // after the 24 hours of the plan
    const third = await world.made(plan);

    assert.equal(second.codespace.id, first.codespace.id);
    assert.equal(third.codespace.id, first.codespace.id);
    assertOneMade(world, third.codespace);
  });

  test('no secret: a token in the words of the yes is on no disk afterwards', async (t) => {
    const world = await makeWorld(t);
    const { codespace } = await world.made(await world.plan(), `yes, with ${madeUpToken('ghp_')}`);
    const bytes = allBytesIn(world.recordsDir);
    assert.ok(bytes.includes(codespace.name), 'the record is there');
    assertNoToken(bytes, 'the records folder');
  });

  test('no secret: tokens of each kind in the words of the yes are on no disk, whatever stands before them', async (t) => {
    const world = await makeWorld(t);
    const tokens = TOKEN_KINDS.map(madeUpToken);
    const { codespace } = await world.made(await world.plan(), textWithTokens(tokens));
    assertNothingOf(tokens, allBytesIn(world.recordsDir), 'the records folder');
    const { status, record } = await world.records.read(codespace.id);
    assert.equal(status, 'ok');
    assert.match(record.yes.words, /^start word/);
    assert.match(record.yes.words, /end$/);
  });

  // --- What gh gets from the environment ---

  const HOSTILE = {
    'what changes the answers of gh or its repository': {
      GH_DEBUG: 'api', DEBUG: '1', GH_FORCE_TTY: '120', CLICOLOR_FORCE: '1', GH_REPO: 'octo-org/tools',
    },
    'what sends gh to another place': {
      GITHUB_API_URL: 'https://api.example.invalid', GITHUB_SERVER_URL: 'https://example.invalid',
      VSCS_LOCATION: 'WestUs2', VSCS_TARGET: 'local', VSCS_TARGET_URL: 'https://vscs.example.invalid',
    },
  };

  for (const [name, hostile] of Object.entries(HOSTILE)) {
    test(`environment: gh does not get ${name}`, async (t) => {
      const world = await makeWorld(t);
      const token = `made-up-${mixed(24)}`;
      const child = await startChild(t, 'everything', {
        ...world.childOptions, yes: 'yes', wish: { ...WISH, machine: 'basicLinux32gb' },
      }, { ...hostile, GH_HOST: 'example.invalid', GH_TOKEN: token });
      child.go();
      await child.done();

      const calls = world.calls();
      assert.deepEqual([...new Set(calls.map((call) => call.kind))].sort(), ['api', 'create'], 'both ways to call gh');
      for (const call of calls) {
        const got = call.environment;
        assert.deepEqual(Object.keys(hostile).filter((key) => key in got), [], `gh ${call.argv.join(' ')}`);
        assert.equal(got.GH_HOST, 'github.com');
        assert.equal(got.GH_PROMPT_DISABLED, '1');
        assert.equal(got.NO_COLOR, '1');
        assert.equal(got.GH_TOKEN, token, 'the sign-in of the person goes through');
      }
    });
  }

  // --- The facts changed ---

  for (const [name, change, check, repository] of [
    ['another account pays', (state) => { state.repositories['octo-person/hello'].payer = ORGANIZATION; },
      (plan) => assert.equal(plan.payer.login, 'octo-org')],
    ['another organization pays than the one before', (state) => { state.repositories['octo-person/hello'].payer = OTHER_ORGANIZATION; },
      (plan) => assert.deepEqual(plan.payer, { login: 'octo-club', type: 'Organization' }),
      { payer: ORGANIZATION }],
    ['another account is signed in', (state) => { state.account = { login: 'octo-other', id: 1002, type: 'User' }; },
      (plan) => assert.equal(plan.account, 'octo-other')],
    ['the size and its price are others', (state) => { state.repositories['octo-person/hello'].machines = [machine('basicLinux32gb', 4)]; },
      (plan) => assert.deepEqual([plan.machine.cores, plan.price.perHour], [4, 0.36])],
    ['the disk is bigger', (state) => { state.repositories['octo-person/hello'].machines = [machine('basicLinux32gb', 2, 64)]; },
      (plan) => assert.equal(plan.diskGb, 64)],
  ]) {
    test(`plan changed: ${name}, so nothing is made and there is a new plan for a new yes`, async (t) => {
      const world = await makeWorld(t, { repository });
      const plan = await world.plan();
      world.change(change);

      const { newPlan } = await failsWith(world.create(plan), 'plan-changed');

      assertNothingMade(world);
      assert.ok(newPlan?.id && newPlan.id !== plan.id, 'a new plan');
      check(newPlan);
      await failsWith(world.create(plan), 'plan-used');
      assertNothingMade(world);
      assertOneMade(world, (await world.made(newPlan)).codespace);
    });
  }

  test('plan changed, late: 23 hours after the showing another account pays, so nothing is made and there is a new plan for a new yes', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.pass(23 * HOUR);
    world.change((state) => { state.repositories['octo-person/hello'].payer = ORGANIZATION; });

    const { newPlan } = await failsWith(world.create(plan), 'plan-changed');

    assertNothingMade(world);
    assert.ok(newPlan?.id && newPlan.id !== plan.id, 'a new plan');
    assert.equal(newPlan.payer.login, 'octo-org');
    assert.ok(Date.parse(newPlan.expiresAt) > world.now(), 'the new plan holds from now on');
    await failsWith(world.create(plan), 'plan-used');
    assertNothingMade(world);
  });

  // --- One yes makes one Codespace ---

  test('at once: two calls in one process with the same plan make one Codespace', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ hold: 'request' });

    const first = world.create(plan);
    await world.reached('create', first);
    await failsWith(world.create(plan), 'plan-in-use');
    world.release('create');

    const answer = await first;
    assert.equal(answer?.status, 'made');
    assertOneMade(world, answer.codespace);
  });

  test('at once: calls from three processes with the same plan make one Codespace, and not none', async (t) => {
    const world = await makeWorld(t);
    // Several rounds: a lock that turns all of them away does so only now and then.
    const plans = await Promise.all(Array.from({ length: 8 }, () => world.plan()));
    const planIds = plans.map((plan) => plan.id);
    const children = await Promise.all([1, 2, 3].map(() =>
      startChild(t, 'createEach', { ...world.childOptions, planIds, yes: 'yes' })));

    for (const plan of plans) {
      const key = `answer to ${plan.id}`;
      const moment = Date.now() + 50;
      for (const child of children) child.go(moment);
      const answers = (await Promise.all(children.map((child) => child.said(key)))).map((line) => line[key]);

      const made = answers.filter((answer) => answer.result?.status === 'made');
      assert.ok(made.length >= 1, `one of them makes it: ${JSON.stringify(answers)}`);
      const [codespace, ...more] = world.onGitHub().filter((one) => one.display_name === plan.displayName);
      assert.deepEqual(more, [], 'one Codespace exists for the plan');
      assert.equal(world.creations().filter((call) => call.wish.displayName === plan.displayName).length, 1);
      for (const answer of answers) {
        if (answer.result) assert.equal(answer.result.codespace.id, codespace.id);
        else assert.equal(answer.error?.code, 'plan-in-use', JSON.stringify(answer));
      }
    }
  });

  test('error, but made: after HTTP 502 it goes on with the one that exists, among more than a hundred', async (t) => {
    const others = Array.from({ length: 120 }, (_, i) => elsewhere(i + 1));
    const world = await makeWorld(t, { codespaces: others });
    const plan = await world.plan();
    world.nextCreation({ error: HTTP_502 });

    const { codespace, notices } = await world.made(plan);

    assertOneMade(world, codespace);
    assert.equal(codespace.displayName, plan.displayName);
    assert.equal(codespace.unfinishedPlan, null);
    assert.deepEqual(notices, []);
    assert.equal((await world.records.read(codespace.id)).record?.power, 'on');
  });

  test('error, but made: gh lost it while it was made in the background', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({
      error: 'error creating codespace: failed to get codespace: HTTP 404: Not Found (https://api.github.com/user/codespaces/x)',
    });
    assertOneMade(world, (await world.made(plan)).codespace);
  });

  for (const [name, event] of [
    ['gh gave its name', {}],
    ['gh ended with HTTP 502', { error: HTTP_502 }],
  ]) {
    test(`shows up late: ${name} and GitHub does not show it at the first looks, so it looks again`, async (t) => {
      const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
      const plan = await world.plan();
      world.nextCreation({ ...event, hiddenFor: 2 });
      const { codespace } = await world.made(plan);
      assertOneMade(world, codespace);
      assert.equal(codespace.displayName, plan.displayName);
    });
  }

  test('cannot tell: when the look failed too, the text says why', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({
      error: HTTP_502,
      thenTrouble: [{ on: 'user/codespaces', kind: 'http', status: 503, message: 'Service Unavailable' }],
    });
    const lookFailed = await failsWith(world.create(plan), 'creation-unknown');
    assert.match(lookFailed.message, /503|Service Unavailable/);

    world.trouble();
    assertOneMade(world, (await world.made(plan)).codespace);
  });

  test('cannot tell: after an error with nothing to find it never tries again, and finishes when it appears', async (t) => {
    const world = await makeWorld(t, { codespaces: [elsewhere(1)] });
    const plan = await world.plan();
    world.nextCreation({ error: HTTP_502, hidden: true });

    await failsWith(world.create(plan), 'creation-unknown');
    await failsWith(world.create(plan), 'creation-unknown');
    world.pass(25 * HOUR); // the 24 hours are for the yes, and the yes was given
    await failsWith(world.create(plan), 'creation-unknown');
    assert.equal(world.creations().length, 1, 'it only looked');

    world.change((state) => {
      for (const codespace of state.codespaces) delete codespace._hidden;
    });
    const unfinished = (await world.core().list()).find((entry) => entry.displayName === plan.displayName);
    assert.equal(unfinished.madeByPlugin, true);
    assert.equal(unfinished.unfinishedPlan, plan.id);

    const { codespace } = await world.made(plan);
    assertOneMade(world, codespace);
    const finished = await world.core().look(codespace.name);
    assert.equal(finished.madeByPlugin, true);
    assert.equal(finished.unfinishedPlan, null);
  });

  for (const [name, error] of [
    ['HTTP 502', HTTP_502],
    ['HTTP 500', 'error creating codespace: HTTP 500: Internal Server Error (https://api.github.com/user/codespaces)'],
    ['a cut connection', 'error creating codespace: Post "https://api.github.com/user/codespaces": read tcp 127.0.0.1:1: connection reset by peer'],
    ['words that nobody has seen', 'something else'],
  ]) {
    test(`cannot tell: ${name} and no Codespace is not taken for a refusal`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation({ made: false, error });
      await failsWith(world.create(plan), 'creation-unknown');
      await failsWith(world.create(plan), 'creation-unknown');
      assert.equal(world.creations().length, 1);
    });
  }

  test('network lost during the creation: it says that it does not know, and looks before anything else', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({
      error: 'error creating codespace: Post "https://api.github.com/user/codespaces": dial tcp 127.0.0.1:1: connect: connection refused',
      thenTrouble: [{ kind: 'network' }],
    });
    await failsWith(world.create(plan), 'creation-unknown');

    world.trouble();
    assertOneMade(world, (await world.made(plan)).codespace);
  });

  for (const [name, event, why] of [
    ['answers HTTP 503', { thenTrouble: [{ on: 'user/codespaces', kind: 'http', status: 503, message: 'Service Unavailable' }] },
      /503|Service Unavailable/],
    ['cannot be reached', { thenTrouble: [{ kind: 'network' }] }, /connection refused/],
    ['does not show it', { hidden: true }, /404|Not Found/i],
  ]) {
    test(`made, but GitHub ${name} at the look after it: it says that it exists, and the next call finishes it`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation(event);

      const error = await failsWith(world.create(plan), 'made-not-finished');
      const [{ name: permanentName }] = world.onGitHub();
      assert.ok(error.message.includes(permanentName), 'the text has the name that gh gave');
      assert.match(error.message, /\bon\b/i, 'and says that it may be on');
      assert.match(error.message, /\b(cost|money|pay)/i, 'and cost money');
      assert.match(error.message, why, 'and why it could not be read');

      // Meanwhile the person gives it another name to show. The permanent one stays.
      world.change((state) => {
        state.trouble = [];
        delete state.codespaces[0]._hidden;
        state.codespaces[0].display_name = 'my own words';
      });
      const { codespace } = await world.made(plan);
      assertOneMade(world, codespace);
      assert.equal(codespace.displayName, 'my own words');
      assert.equal(codespace.unfinishedPlan, null);
      const { status, record } = await world.records.read(codespace.id);
      assert.equal(status, 'ok');
      assert.deepEqual([record.name, record.power, record.planId], [permanentName, 'on', plan.id]);
    });
  }

  // Issue 57, point 2: a creation that was sent belongs to the account that sent it.
  for (const [name, event, code] of [
    ['GitHub gave no clear answer', { error: HTTP_502, hidden: true }, 'creation-unknown'],
    ['GitHub made it and did not show it', { hidden: true }, 'made-not-finished'],
  ]) {
    test(`sent, and another account is signed in at the next yes (${name}): refused with the account it belongs to; signed in there again, the same yes finishes it, with one creation`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation(event);
      await failsWith(world.create(plan), code);
      world.change((state) => {
        for (const codespace of state.codespaces) delete codespace._hidden;
        state.account = { login: 'octo-other', id: 1002, type: 'User' };
      });

      const refused = await failsWith(world.create(plan, 'yes, go on'), 'other-account');
      assert.match(refused.message, /\bocto-person\b(?!\/)/, 'it names the account that the creation belongs to');
      assert.match(refused.message, /\bsign(?:ed)?[ -]?in\b/i, 'and says to sign in there again');
      assert.equal(world.creations().length, 1, 'GitHub got no second creation');
      await failsWith(world.create(plan, 'yes, go on'), 'other-account');
      assert.equal(world.creations().length, 1);

      world.change((state) => { state.account = { login: 'octo-person', id: 1001, type: 'User' }; });
      const { codespace } = await world.made(plan, 'yes, go on');
      assertOneMade(world, codespace);
      assert.equal(codespace.unfinishedPlan, null);
    });
  }

  test('made, but its record cannot be written: it says so and names it, and the same plan finishes it later', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    const id = 71_234_567;
    world.change((state) => {
      state.nextId = id;
    });
    const file = path.join(world.recordsDir, `${id}.json`);
    fs.mkdirSync(world.recordsDir, { recursive: true });
    fs.writeFileSync(file, '{"id":712');

    for (let i = 0; i < 2; i += 1) { // the second call, too, finds the damaged file
      const error = await failsWith(world.create(plan), 'made-not-finished');
      const [{ name }] = world.onGitHub();
      assert.ok(error.message.includes(name), 'the text names the Codespace');
      assert.match(error.message, /\b(cost|money|pay)/i, 'and says that it may cost money');
      assert.equal(fs.readFileSync(file, 'utf8'), '{"id":712', 'the damaged file is untouched');
      assert.equal(world.creations().length, 1);
    }

    fs.renameSync(file, path.join(world.root, 'moved away'));
    const { codespace } = await world.made(plan);

    assertOneMade(world, codespace);
    assert.equal(codespace.id, id);
    assert.equal(codespace.unfinishedPlan, null);
    const { status, record } = await world.records.read(id);
    assert.equal(status, 'ok');
    assert.deepEqual(
      [record.id, record.name, record.payer, record.power, record.planId, record.yes.words],
      [id, codespace.name, 'octo-person', 'on', plan.id, 'yes, make it'],
    );
  });

  test('the process dies after GitHub made it and before the answer: the next one finds it and finishes', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ hold: 'answer' });
    const child = await startChild(t, 'create', { ...world.childOptions, planId: plan.id, yes: 'yes, do it' });
    child.go();
    await world.reached('create', child.done());
    await child.kill();

    const [unfinished] = await world.core().list();
    assert.equal(unfinished.displayName, plan.displayName);
    assert.equal(unfinished.madeByPlugin, true);
    assert.equal(unfinished.unfinishedPlan, plan.id);

    const { codespace } = await world.made(plan, 'yes, go on');
    assertOneMade(world, codespace);
    assert.equal((await world.records.read(codespace.id)).record?.power, 'on');
  });

  test('the process dies while GitHub still works on it: the next one only looks until it is there', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ hold: 'request' });
    const child = await startChild(t, 'create', { ...world.childOptions, planId: plan.id, yes: 'yes' });
    child.go();
    await world.reached('create', child.done());
    await child.kill();

    // `gh` lives on without the core, and nothing exists yet.
    await failsWith(world.create(plan), 'creation-unknown');
    assert.equal(world.creations().length, 1);

    world.release('create');
    await until(() => world.onGitHub().length > 0, 'gh to end its work');
    assertOneMade(world, (await world.made(plan)).codespace);
  });

  // --- Refused for sure ---

  for (const [name, error] of [
    ['HTTP 402', 'error creating codespace: HTTP 402: You have reached your spending limit (https://api.github.com/user/codespaces)'],
    ['HTTP 403', 'error creating codespace: HTTP 403: Must have admin rights to Repository. (https://api.github.com/user/codespaces)'],
    ['HTTP 422', 'error creating codespace: HTTP 422: Validation Failed (https://api.github.com/user/codespaces)'],
    ['HTTP 404 before the creation', 'error getting repository: HTTP 404: Not Found (https://api.github.com/repos/octo-person/hello)'],
  ]) {
    test(`refused: ${name} means that nothing was made, and the plan is used up`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation({ made: false, error });

      await failsWith(world.create(plan), 'creation-refused');
      await failsWith(world.create(plan), 'plan-used');

      assert.equal(world.creations().length, 1, 'the second call sent nothing');
      assert.equal((await world.core().list()).length, 0);
    });
  }

  test('refused: gh would ask which devcontainer file to take, so nothing was made, and the text says what to name', async (t) => {
    const files = ['.devcontainer/web/devcontainer.json', '.devcontainer/api/devcontainer.json'];
    const world = await makeWorld(t, { repository: { devcontainerPath: null, devcontainers: files } });
    const plan = await world.plan();

    const error = await failsWith(world.create(plan), 'creation-refused');
    assert.match(error.message, /devcontainer file/i);
    assert.match(error.message, /devcontainerPath/);
    await failsWith(world.create(plan), 'plan-used');
    assert.equal(world.onGitHub().length, 0);

    await world.made(await world.plan({ devcontainerPath: files[1] }));
    assert.equal(world.onGitHub().length, 1);
  });

  for (const [name, code, prepare, repair] of [
    ['signed out', 'signed-out', (world) => world.trouble({ kind: 'signed-out' }), (world) => world.trouble()],
    ['without network', 'gh-failed', (world) => world.trouble({ kind: 'network' }), (world) => world.trouble()],
    ['without the right for Codespaces', 'scope-missing',
      (world) => world.change((state) => { state.scopes = ['repo']; }),
      (world) => world.change((state) => { state.scopes = ['repo', 'codespace']; })],
  ]) {
    test(`error before the creation: ${name}, nothing is made and the plan still holds`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      prepare(world);
      await failsWith(world.create(plan), code);
      assertNothingMade(world);

      repair(world);
      assertOneMade(world, (await world.made(plan)).codespace);
    });
  }

  // --- GitHub wants an approval first ---

  const APPROVAL_URL = 'https://github.com/octo-person/hello/codespaces/allow_permissions?ref=main';

  test('approval: gives the link, says that nothing is made, and goes on with the same plan after it', async (t) => {
    const world = await makeWorld(t, { repository: { approvalUrl: APPROVAL_URL } });
    const plan = await world.plan();
    world.pass(23 * HOUR);

    for (let i = 0; i < 2; i += 1) { // the second time, too, the person has not approved yet
      const answer = await acts(world.create(plan), 'a yes 23 hours after the showing');
      assert.equal(answer?.status, 'approval-needed');
      assert.equal(answer.url, APPROVAL_URL);
      assert.ok(answer.text.includes(APPROVAL_URL), 'the text has the link');
      assert.match(answer.text, /\b(nothing|no codespace|not)\b/i, 'and says that nothing is made');
      assert.ok(answer.text.includes('The plan holds for 24 more hours.'), answer.text);
      assert.equal(world.onGitHub().length, 0);
    }

    world.changeRepository({ approvalUrl: null }); // the person approves on GitHub's page
    world.pass(24 * HOUR - SECOND); // the plan holds for 24 hours from the last answer, past the 24 hours from its showing
    const { codespace } = await acts(world.made(plan), 'a yes a second before the 24 hours after the approval end');

    assert.equal(world.onGitHub().length, 1);
    assert.equal(codespace.displayName, plan.displayName);
    const wishes = world.creations().map((call) => JSON.stringify(call.wish));
    assert.equal(new Set(wishes).size, 1, 'each time the same was asked for, with no fewer rights');
  });

  test('approval: too long after it the plan holds no more', async (t) => {
    const world = await makeWorld(t, { repository: { approvalUrl: APPROVAL_URL } });
    const plan = await world.plan();
    const answer = await world.create(plan);
    assert.equal(answer?.status, 'approval-needed');
    assert.ok(answer.text.includes('The plan holds for 24 more hours.'), answer.text);

    world.changeRepository({ approvalUrl: null });
    world.pass(24 * HOUR + SECOND);
    await failsWith(world.create(plan), 'plan-expired');
    assert.equal(world.onGitHub().length, 0);
    assert.equal(world.creations().length, 1);
  });

  for (const [name, change, check] of [
    ['another organization pays', (state) => { state.repositories['octo-person/hello'].payer = OTHER_ORGANIZATION; },
      (plan) => assert.equal(plan.payer.login, 'octo-club')],
    ['another account is signed in', (state) => { state.account = { login: 'octo-other', id: 1002, type: 'User' }; },
      (plan) => assert.equal(plan.account, 'octo-other')],
    ['the size is another', (state) => { state.repositories['octo-person/hello'].machines = [machine('basicLinux32gb', 4)]; },
      (plan) => assert.deepEqual([plan.machine.cores, plan.price.perHour], [4, 0.36])],
  ]) {
    test(`approval: ${name} when the person comes back from it, so nothing is made without a new yes`, async (t) => {
      const world = await makeWorld(t, { repository: { payer: ORGANIZATION, approvalUrl: APPROVAL_URL } });
      const plan = await world.plan();
      assert.equal((await world.create(plan))?.status, 'approval-needed');

      world.changeRepository({ approvalUrl: null });
      world.change(change);
      const { newPlan } = await failsWith(world.create(plan), 'plan-changed');

      assert.equal(world.onGitHub().length, 0, 'nothing was made');
      assert.equal(world.creations().length, 1, 'and nothing was asked for after the approval');
      check(newPlan);
      await failsWith(world.create(plan), 'plan-used');
      await world.made(newPlan);
      assert.equal(world.onGitHub().length, 1);
    });
  }

  // --- What GitHub really set ---

  for (const [name, event, code, text] of [
    ['a stop would delete it', { set: { retention_period_minutes: 0 } }, 'deletes-at-stop', /delet/i],
    ['the retention is null', { set: { retention_period_minutes: null } }, 'retention-unknown', /\w/],
    ['the retention is not in the answer', { without: ['retention_period_minutes'] }, 'retention-unknown', /\w/],
    ['it is kept for 7 days only', { set: { retention_period_minutes: 10_080 } }, 'retention-differs', /\b(7|168|10,?080)\b/],
    ['it goes idle after 5 minutes', { set: { idle_timeout_minutes: 5 } }, 'idle-differs', /\b5\b/],
    ['it has another size', { set: { machine: FOUR_CORES } }, 'machine-differs', /\b4\b|standardLinux32gb/],
    ['nobody says who pays', { set: { billable_owner: null } }, 'payer-unknown', /pay/i],
    ['the payer has no name', { set: { billable_owner: {} } }, 'payer-unknown', /pay/i],
  ]) {
    test(`read back: ${name}, and the person is told, and nothing is stopped`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation(event);

      const { codespace, notices } = await world.made(plan);

      assert.deepEqual(codesOf(notices), [code]);
      assert.match(notices[0].text, text);
      assert.equal(world.stops().length, 0, 'it does not stop it by itself');
      assert.equal((await world.records.read(codespace.id)).record.power, 'on');
    });
  }

  test('read back: another payer than the plan said, so it is stopped, and called stopped when GitHub says so', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION }, error: HTTP_502 }); // also after an error
    world.change((state) => {
      state.holdStop = true;
    });

    const creating = world.made(plan);
    await world.reached('stop', creating);
    const [{ id, name }] = world.onGitHub();
    assert.equal((await world.records.read(id)).record?.power, 'stopping', 'written before the stop is sent');
    world.release('stop');
    const { codespace, notices } = await creating;

    assert.deepEqual(codesOf(notices), ['other-payer']);
    assert.match(notices[0].text, /octo-org/);
    assert.equal(codespace.name, name);
    assert.equal(codespace.payer, 'octo-org');
    assert.equal(world.onGitHub()[0].state, 'Shutdown');
    const { record } = await world.records.read(id);
    assert.equal(record.power, 'off');
    assert.equal(record.payer, 'octo-org');
    assertOneMade(world, codespace);
  });

  test('read back: another payer, and the stop is never confirmed, so the record does not say off', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION } });
    world.change((state) => {
      state.looksUntilOff = null;
    });

    const { codespace, notices } = await world.made(plan);

    assert.deepEqual(codesOf(notices), ['other-payer']);
    assert.equal(codespace.stopped, false);
    assert.equal((await world.records.read(codespace.id)).record.power, 'stopping');
  });

  test('read back: another payer, and the record says "stopping" from its first moment, never "on"', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    const id = 71_234_567;
    world.change((state) => {
      state.nextId = id;
    });
    world.nextCreation({ set: { billable_owner: ORGANIZATION } });
    const watcher = await startChild(t, 'watch', {
      ...world.childOptions, file: path.join(world.recordsDir, `${id}.json`),
    });
    watcher.go();
    await watcher.said('watching');

    await world.made(plan);

    world.mark('watched-enough');
    assert.deepEqual(await watcher.done(), ['stopping', 'off']);
  });

  test('read back: another payer, and GitHub says that it is stopped already, so no stop is sent', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION, state: 'Shutdown' } });

    const { codespace, notices } = await world.made(plan);

    assert.equal(world.stops().length, 0);
    assert.deepEqual(codesOf(notices), ['other-payer']);
    assert.match(notices[0].text, /octo-org/);
    assert.match(notices[0].text, /\bstopped\b/i);
    assert.equal(codespace.stopped, true);
    assert.equal((await world.records.read(codespace.id)).record.power, 'off');
  });

  test('read back: another payer, and the stop is refused while GitHub sets it up, so it is sent again', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION } });
    world.change((state) => {
      state.stopRefusedIn = ['Provisioning'];
      state.looksUntilOn = 3;
    });

    const { codespace, notices } = await world.made(plan);

    assert.ok(world.stops().length >= 2, 'the first one was refused');
    assert.equal(world.onGitHub()[0].state, 'Shutdown');
    assert.deepEqual(codesOf(notices), ['other-payer']);
    assert.equal(codespace.stopped, true);
    assert.equal((await world.records.read(codespace.id)).record.power, 'off');
  });

  test('read back: another payer, and the stop is refused but it is off all the same, so it is called stopped', async (t) => {
    const world = await makeWorld(t);
    const plan = await world.plan();
    world.nextCreation({ set: { billable_owner: ORGANIZATION } });
    world.change((state) => {
      state.stopRefusedIn = ['Provisioning'];
      state.offAtRefusal = true;
    });

    const { codespace, notices } = await world.made(plan);

    assert.equal(world.stops().length, 1, 'once it is off, no other stop is sent');
    assert.deepEqual(codesOf(notices), ['other-payer']);
    assert.match(notices[0].text, /\bstopped\b/i);
    assert.equal(codespace.stopped, true);
    assert.equal((await world.records.read(codespace.id)).record.power, 'off');
  });

  for (const [name, retention, code] of [
    ['would delete it', 0, 'deletes-at-stop'],
    ['may delete it, since the retention is unknown', null, 'retention-unknown'],
  ]) {
    test(`read back: another payer, but a stop ${name}, so it stays on and the person is told both`, async (t) => {
      const world = await makeWorld(t);
      const plan = await world.plan();
      world.nextCreation({ set: { billable_owner: ORGANIZATION, retention_period_minutes: retention } });

      const { codespace, notices } = await world.made(plan);

      assert.deepEqual(codesOf(notices), [code, 'other-payer'].sort());
      assert.match(notices.find((notice) => notice.code === 'other-payer').text, /octo-org/);
      assert.equal(world.stops().length, 0, 'it was not stopped');
      assert.equal(codespace.stopped, false);
      assert.equal((await world.records.read(codespace.id)).record.power, 'on');
    });
  }
});
