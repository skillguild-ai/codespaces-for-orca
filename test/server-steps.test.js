// Issue 7, task 7.1: the two steps with the tools (specs agent-tools, "Two steps for what costs or destroys",
// "A plan holds once and not for long"; connection, "The person's SSH configuration stays theirs"). Seam: the
// real program bin/server.js over its standard input and output, with stand-ins for `gh`, `orca` and `ssh`.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  branch, codeIn, lookAnswer, makeServerPlace, PERSONS_CONFIG, planIn, refuses, REPOSITORY, tells, test, turnedAway, WORDS,
} from './helpers/server-place.js';
import { HOUR, ORGANIZATION, SECOND } from './helpers/world.js';

const WHERE = '.devcontainer/devcontainer.json';
/**
 * The four kinds of plan. `ask` is the first call; its answer has these facts. `order` is what the yes sends
 * to GitHub, once, and `done` what is there afterwards.
 */
const KINDS = {
  'a creation': {
    ask: () => ['codespace_new', { repository: REPOSITORY, kind: 'attached', devcontainerPath: WHERE }],
    facts: [/0\.18/, 'octo-person', REPOSITORY, 'Ranger'],
    order: 'create',
    async done(place) {
      assert.equal(place.made().length, 1);
      const { id } = place.onGitHub(place.made()[0]);
      assert.equal((await place.record(id))?.yes?.words, WORDS, 'the words are in the record');
    },
  },
  'another size': {
    ask: ({ ours }) => ['codespace_change', { codespace: ours.name, cores: 4 }],
    facts: [/0\.36/, /\b4 cores/],
    order: 'PATCH',
    done: (place) => assert.equal(place.onGitHub().machine.cpus, 4),
  },
  'a deletion': {
    prepare: ({ world }) => world.lookSays(lookAnswer({}, { branches: [branch('topic/half')] })),
    ask: ({ ours }) => ['codespace_delete', { codespace: ours.name }],
    facts: ['hello-x5v7wq9r', 'topic/half'],
    order: 'DELETE',
    async done(place) {
      assert.equal(place.onGitHub(), null);
      assert.equal(await place.record(), null, 'its record');
      assert.equal(place.config(), PERSONS_CONFIG, 'the SSH configuration is what the person wrote');
      assert.ok(place.onGitHub(place.other.name), 'the other Codespace stays');
    },
  },
  'the template': {
    ask: () => ['codespace_template', { repository: REPOSITORY, branch: 'topic/one', agentTools: ['claude'] }],
    facts: [REPOSITORY, 'topic/one', /\bclaude\b/, 'devcontainer.json'],
    order: 'PATCH', // of the branch
    done(place) {
      const { files, parents } = place.git.branch('topic/one');
      assert.match(files['.devcontainer/orca/agent-tools']?.[1] ?? '', /^claude$/m, 'the copy is on the branch');
      assert.deepEqual(parents, [place.git.heads().main], 'one commit');
    },
  },
};

describe('two steps', { concurrency: 4 }, () => {
  for (const [name, { prepare = () => {}, ask, facts, order, done }] of Object.entries(KINDS)) {
    test(`${name}: the first call changes nothing; without words or with another plan nothing happens; the yes acts once, and its words are kept with the time`, async (t) => {
      const place = await makeServerPlace(t);
      prepare(place);
      const before = await place.all();
      const plan = planIn(tells(await place.ranger(...ask(place)), ...facts));
      assert.deepEqual(await place.all(), before);

      turnedAway(await place.ranger('codespace_yes', { plan }));
      assert.deepEqual(await place.all(), before);
      for (const args of [{ plan, words: '' }, { plan, words: ' \n ' }, { plan: 'f'.repeat(16), words: WORDS }, { plan: plan.slice(1), words: WORDS }]) {
        refuses(await place.ranger('codespace_yes', args));
        assert.deepEqual(await place.all(), before);
      }
      assert.deepEqual(place.yeses(WORDS), []);

      const from = new Date(place.world.now()).toISOString();
      const first = await place.ranger('codespace_yes', { plan, words: WORDS });
      tells(first);
      assert.deepEqual(place.orders(), [order]);
      await done(place);
      const [yes] = place.yeses(WORDS);
      assert.ok(yes?.at >= from && yes.at <= new Date(place.world.now()).toISOString(), `the time of the yes: ${yes?.at}`);

      const again = await place.ranger('codespace_yes', { plan, words: 'and once more' });
      assert.deepEqual(place.orders(), [order], 'a used plan does nothing more');
      assert.deepEqual(again, first, 'and the second yes gets the answer of the first');
    });

    test(`${name}: the plan says that it holds for 24 hours and once; after them it holds no more, and a new one does`, async (t) => {
      const place = await makeServerPlace(t);
      prepare(place);
      const before = await place.all();
      const old = planIn(tells(await place.ranger(...ask(place)), 'It holds for 24 hours and once.'));
      place.world.pass(24 * HOUR + SECOND);
      refuses(await place.ranger('codespace_yes', { plan: old, words: WORDS }), /\bolder than 24 hours\b/);
      assert.deepEqual(await place.all(), before);

      // From here only the test moves the clock, so that no real time decides the second inside.
      place.world.stopClock();
      const plan = planIn(tells(await place.ranger(...ask(place))));
      place.world.pass(24 * HOUR - SECOND);
      tells(await place.ranger('codespace_yes', { plan, words: WORDS }));
      assert.deepEqual(place.orders(), [order]);
      await done(place);
    });
  }
});

describe('two steps: at the same moment, and with other facts', { concurrency: 4 }, () => {
  for (const [name, hold, word] of [['a creation', 'create', /made-70000001/], ['a deletion', 'DELETE', /hello-x5v7wq9r/]]) {
    test(`${name}: the same yes from two chats, and twice from one, acts once`, async (t) => {
      const { prepare = () => {}, ask, order, done } = KINDS[name];
      // The clock of the small GitHub stands: while a call is held at GitHub, no real time spends the limits of the
      // servers. Only the server that waits for the lock is idle, so only its wait is skipped.
      const place = await makeServerPlace(t, { clockRuns: false });
      prepare(place);
      const plan = planIn(tells(await place.ranger(...ask(place))));
      if (hold === 'create') place.world.nextCreation({ hold: 'request' });
      else place.world.change((state) => { state.holdAt = hold; });

      const yes = (who) => place.call(who, 'codespace_yes', { plan, words: WORDS }, { fly: false });
      const first = yes('ranger');
      await place.world.reached(hold, first);
      const [again, other] = [yes('ranger'), yes('second')];
      // A server takes the calls in the order of their lines, and one with the same plan joins the work of the first at
      // once: when it answers a later call, the second yes from the same chat is at that point. The one from the other
      // chat, in a server of its own, waits for the lock of the plan as long as the core lets it, and answers, while the
      // first one still holds the plan.
      turnedAway(await place.call('ranger', 'codespace_none', {}, { fly: false }));
      await place.fly(() => other);
      place.world.release(hold);
      const answers = await place.fly(() => Promise.all([first, again, other]));
      tells(answers[0], word);
      tells(answers[1], word);
      if (answers[2].isError) refuses(answers[2]);
      else tells(answers[2]);
      assert.deepEqual(place.orders(), [order]);
      await done(place);
    });

    test(`${name}: a second yes at the same moment without words, or with blank ones, is refused as any call without words, and does not get the answer of the first`, async (t) => {
      const { prepare = () => {}, ask, order, done } = KINDS[name];
      // The clock of the small GitHub stands: while a call is held at GitHub, no real time spends the limits of the server.
      const place = await makeServerPlace(t, { clockRuns: false });
      prepare(place);
      const plan = planIn(tells(await place.ranger(...ask(place))));
      if (hold === 'create') place.world.nextCreation({ hold: 'request' });
      else place.world.change((state) => { state.holdAt = hold; });

      const first = place.call('ranger', 'codespace_yes', { plan, words: WORDS }, { fly: false });
      await place.world.reached(hold, first);
      const without = [{ plan }, { plan, words: '' }, { plan, words: ' \n ' }].map((args) => place.call('ranger', 'codespace_yes', args, { fly: false }));
      // The server takes the calls in the order of their lines, and each begins its work, or joins one, at once: when it
      // answers a later call, those without words are at that point while the first one is still held.
      turnedAway(await place.call('ranger', 'codespace_none', {}, { fly: false }));
      place.world.release(hold);
      const [answer, ...refused] = await place.fly(() => Promise.all([first, ...without]));
      tells(answer, word);
      turnedAway(refused[0]);
      for (const one of refused) {
        if (!one.error) refuses(one, /\byes is missing\b/i);
        assert.doesNotMatch(one.text ?? one.error.message, word, 'not the answer of the first');
      }
      assert.deepEqual(place.orders(), [order], 'the first acts once');
      await done(place);
    });
  }

  test('a creation that somebody else would pay for: nothing is made, and the new plan says who; its yes makes it', async (t) => {
    const place = await makeServerPlace(t);
    const plan = planIn(tells(await place.ranger(...KINDS['a creation'].ask())));
    place.world.changeRepository({ payer: ORGANIZATION });
    const answer = await place.ranger('codespace_yes', { plan, words: WORDS });
    const text = (answer.isError ? refuses : tells)(answer, 'octo-org', /\.ssh\/config/);
    assert.deepEqual([place.orders(), place.made(), place.hosts()], [[], [], ['cs-one']]);

    tells(await place.ranger('codespace_yes', { plan: planIn(text, plan), words: WORDS }));
    assert.equal(place.made().length, 1);
  });

  test('a deletion when new work appeared: nothing is deleted, and the new plan names the work', async (t) => {
    const place = await makeServerPlace(t);
    const plan = planIn(tells(await place.ranger('codespace_delete', { codespace: place.ours.name })));
    place.world.lookSays(lookAnswer({}, { branches: [branch('topic/since-then')] }));
    const answer = await place.ranger('codespace_yes', { plan, words: WORDS });
    const text = (answer.isError ? refuses : tells)(answer, 'topic/since-then');
    assert.notEqual(planIn(text, plan), plan);
    assert.deepEqual(place.orders(), []);
    assert.ok(place.onGitHub());
  });

  test('a deletion when the person changed the entry in the SSH configuration: it is gone, the entry stays until the person agreed, and nothing is deleted twice', async (t) => {
    const place = await makeServerPlace(t);
    place.writeConfig(place.config().replace('  ForwardAgent no\n', '  ForwardAgent no\n  Compression yes\n'));
    const plan = planIn(tells(await place.ranger('codespace_delete', { codespace: place.ours.name })));
    const { text } = await place.ranger('codespace_yes', { plan, words: WORDS });
    assert.match(text ?? '', /\+ +Compression yes/, 'the difference is shown');
    assert.equal(place.onGitHub(), null);
    assert.deepEqual(place.hosts(), ['cs-one']);

    tells(await place.ranger('codespace_yes', { plan, words: WORDS, agreedTo: codeIn(text) }));
    assert.equal(place.config(), PERSONS_CONFIG);
    assert.deepEqual(place.orders(), ['DELETE']);
  });
});
