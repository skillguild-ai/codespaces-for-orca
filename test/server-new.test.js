// Issue 7, task 7.1: a new Codespace with the tools (specs codespaces, "A plan and a yes before anything is
// made", "One yes makes one Codespace"; bots, "Attached or standalone"; connection, "Orca's own SSH connection",
// "The person's SSH configuration stays theirs"). Seam: the real program bin/server.js over its standard input
// and output, with stand-ins for `gh` and `orca`; the SSH configuration is read by the real ssh.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sshSays } from './helpers/connection-place.js';
import { COPY_PATH, makeServerPlace, PERSONS_CONFIG, planIn, refuses, REPOSITORY, SCOUT, tells, test, turnedAway, WORDS } from './helpers/server-place.js';
import { botOf, RANGER } from './helpers/world.js';

const wish = (more = {}) => ['codespace_new', { repository: REPOSITORY, kind: 'attached', ...more }];
const yes = (plan) => ['codespace_yes', { plan, words: WORDS }];
/** What the one creation asked GitHub for. */
const asked = ({ world }) => {
  assert.equal(world.creations().length, 1, 'one creation');
  return world.creations()[0].wish;
};
/** How to connect: the clicks in Orca 1.4.319, in their order, and none of an older one. */
const toConnect = (host) =>
  new RegExp(`^(?![^]*Add Target)[^]*Settings, Remote hosts\\b(?=[^]*SSH Hosts)[^]*\\b${host}(?![\\w-])[^]*\\bConnect\\b[^]*Sync ~/\\.ssh/config[^]*Restore removed hosts`);
const newRecord = (place) => place.record(place.onGitHub(place.made()[0]).id);

describe('codespace_new and its yes', { concurrency: 4 }, () => {
  test('with the copy of the template in the repository: the plan says all, and the yes makes it, writes the entry for SSH and gives the clicks', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    const before = await place.all();
    const plan = planIn(tells(await place.ranger(...wish()), /0\.18/, /octo-person/, /\.ssh\/config/, /\bmain\b/, 'Ranger', /12 hours/));
    assert.deepEqual(await place.all(), before);

    const answer = await place.ranger(...yes(plan));
    const [name] = place.made();
    assert.equal(place.made().length, 1, `one Codespace was made. The answer: ${answer.text}`);
    assert.deepEqual([asked(place).devcontainerPath, asked(place).branch], [COPY_PATH, 'main']);
    const [host] = place.hosts().filter((each) => each !== 'cs-one');
    assert.ok(host, 'its entry is in the SSH configuration');
    assert.equal(sshSays(place.world.sshConfig, host).get('user')[0], 'vscode', 'the real ssh finds it');
    assert.ok(place.config().endsWith(PERSONS_CONFIG), 'what the person wrote is as it was');
    tells(answer, name, toConnect(host), 'codespace_sign_in');
    assert.deepEqual((await newRecord(place)).bot, { id: RANGER.id, name: 'Ranger' });
  });

  test('on a computer without any SSH configuration', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'], config: null, connected: false });
    const plan = planIn(tells(await place.ranger(...wish())));
    assert.equal(place.config(), null);
    const answer = await place.ranger(...yes(plan));
    assert.equal(place.hosts().length, 1);
    tells(answer, place.hosts()[0]);
    assert.equal(fs.statSync(place.world.sshConfig).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(place.world.sshConfig)).mode & 0o777, 0o700);
  });

  test('attached without `bot` is for the bot that calls, and with one for that one; the settings of the wish hold', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    const plan = planIn(tells(await place.scout(...wish({ settings: { stopAfterMinutes: 90, cores: 4 } })), 'Scout', /0\.36/, /\b90 minutes/));
    tells(await place.scout(...yes(plan)));
    const record = await newRecord(place);
    assert.deepEqual([record.kind, record.bot, record.settings.stopAfterMinutes], ['attached', { id: SCOUT.id, name: 'Scout' }, 90]);
    tells(await place.scout(...wish({ bot: 'Ranger' })), 'Ranger');
  });

  test('standalone without `bot` is refused with what to ask, and with one that bot manages it', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    refuses(await place.ranger(...wish({ kind: 'standalone' })), /\bmanag(?:es?|ing)\b/i);
    turnedAway(await place.ranger('codespace_new', { repository: REPOSITORY, bot: 'Ranger' })); // no kind
    const plan = planIn(tells(await place.ranger(...wish({ kind: 'standalone', bot: 'Scout' })), /\bstandalone\b/i, /managing bot/i, 'Scout'));
    tells(await place.ranger(...yes(plan)));
    const { kind, bot } = await newRecord(place);
    assert.deepEqual([kind, bot.id], ['standalone', SCOUT.id]);
  });

  test('without `bot`, when two bots have the name of the caller: refused, for it is not known which one calls', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    place.orca({ bots: [RANGER, SCOUT, botOf('77777777-0000-4000-8000-000000000007', 'Ranger')] });
    refuses(await place.ranger(...wish()));
    tells(await place.scout(...wish()), 'Scout');
  });

  test('no copy of the template on that branch and no devcontainerPath: refused, and codespace_template is named', async (t) => {
    const place = await makeServerPlace(t, { copy: ['topic/one'] });
    refuses(await place.ranger(...wish()), 'codespace_template');
    refuses(await place.ranger(...wish({ branch: 'main' })), 'codespace_template');
    const plan = planIn(tells(await place.ranger(...wish({ branch: 'topic/one' })), 'topic/one'));
    tells(await place.ranger(...yes(plan)));
    assert.deepEqual([asked(place).devcontainerPath, asked(place).branch], [COPY_PATH, 'topic/one']);
  });

  test('with a devcontainerPath of the person that one is used, also beside our copy', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    const plan = planIn(tells(await place.ranger(...wish({ devcontainerPath: '.devcontainer/mine/devcontainer.json' }))));
    tells(await place.ranger(...yes(plan)));
    assert.equal(asked(place).devcontainerPath, '.devcontainer/mine/devcontainer.json');
  });

  test('GitHub wants an approval first: the link, nothing is made and nothing written; then the same plan goes on', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    const url = 'https://github.com/octo-person/hello/codespaces/allow_permissions?ref=main';
    place.world.changeRepository({ approvalUrl: url });
    const plan = planIn(tells(await place.ranger(...wish())));
    const answer = await place.ranger(...yes(plan));
    (answer.isError ? refuses : tells)(answer, url, /nothing (?:is|was) made/i);
    assert.deepEqual([place.made(), place.hosts()], [[], ['cs-one']]);

    place.world.changeRepository({ approvalUrl: null });
    const made = await place.ranger(...yes(plan));
    assert.equal(place.made().length, 1);
    assert.equal(place.hosts().length, 2);
    tells(made, toConnect(place.hosts().find((each) => each !== 'cs-one')));
  });
});
