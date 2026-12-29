// Issue 7, task 7.1: the copy of the template with the tools (specs template, "The person's own copy";
// agent-tools). Seam: the real program bin/server.js over its standard input and output; `gh` is a stand-in
// with a small git. The two steps and who may are in server-steps.test.js and server-who.test.js.
import { describe } from 'node:test';
import assert from 'node:assert/strict';
import { makeServerPlace, planIn, refuses, REPOSITORY, tells, test, WORDS } from './helpers/server-place.js';
import { HOUR, SECOND } from './helpers/world.js';

const FILES = ['agent-tools', 'devcontainer.json', 'keeper.sh', 'start.sh'];
const IMAGE = 'mcr.microsoft.com/devcontainers/base:ubuntu-24.04'; // stands in devcontainer.json
const START = '.devcontainer/orca/start.sh';
const ask = (place, more = {}) => place.ranger('codespace_template', { repository: REPOSITORY, ...more });
/** The person adds lines to the end of a file of the copy on main. */
function add(place, lines) {
  const [mode, content] = place.git.branch('main').files[START];
  place.git.push('main', { [START]: { mode, content: Buffer.from(`${content}${lines}`, 'latin1') } });
}

describe('codespace_template', { concurrency: 4 }, () => {
  test('the look: there or not, on the branch that is asked for, and what the person changed', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    tells(await ask(place), REPOSITORY, /\bmain\b/, /\bas the plugin wrote it\b/);
    tells(await ask(place, { branch: 'topic/one' }), 'topic/one', /\bno\b/i);
    add(place, '# my own line\n');
    tells(await ask(place), 'start.sh', /\bchanged\b/);
  });

  test('the plan: the repository, the tools and options, and the names of the files; their content only with `files`', async (t) => {
    const place = await makeServerPlace(t);
    const wish = { agentTools: ['claude', 'codex'], options: ['desktop'] };
    const short = tells(await ask(place, wish), REPOSITORY, /\bclaude\b/, /\bcodex\b/, /\bdesktop\b/i, ...FILES, /^Plan: [0-9a-f]{16}\b/m);
    assert.ok(!short.includes(IMAGE), 'the content is long');
    const long = tells(await ask(place, { ...wish, files: true }), IMAGE, ...FILES);
    planIn(short);

    tells(await place.ranger('codespace_yes', { plan: /^Plan: ([0-9a-f]{16})/m.exec(long)?.[1], words: WORDS }));
    const { files } = place.git.branch('main');
    assert.match(files['.devcontainer/orca/agent-tools'][1], /^claude\n(?:[^]*\n)?codex$/m);
    assert.match(files['.devcontainer/orca/devcontainer.json'][1], /"desktop": true, "chrome": false/);
    assert.ok('README.md' in files, 'the rest of the repository stays');
  });

  test('no tool at all is a wish too; options without agentTools are refused', async (t) => {
    const place = await makeServerPlace(t);
    planIn(tells(await ask(place, { agentTools: [] }), /\bno agent tool/i));
    refuses(await ask(place, { options: ['desktop'] }), 'agentTools');
  });

  test('a copy that is there is not written again; with `files` comes the difference, with its lines and without what steers a terminal', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    add(place, '# my own line\n# \u001b[31mred\u0007 one\n');
    const before = await place.all();
    const short = await ask(place, { agentTools: ['claude'] });
    assert.ok(!short.error, JSON.stringify(short.error));
    assert.ok(!short.text.includes('my own line'), 'the difference is long');
    tells(await ask(place, { agentTools: ['claude'], files: true }), /^-# my own line$/m, /^-# .*red.* one$/m);
    assert.deepEqual(await place.all(), before);
  });

  test('GitHub refused the yes: the same yes writes it within 24 hours, and after them it does nothing more', async (t) => {
    for (const [later, isWritten] of [[24 * HOUR - SECOND, true], [24 * HOUR + SECOND, false]]) {
      const place = await makeServerPlace(t);
      place.world.stopClock(); // only the test moves the clock, so that no real time decides the second inside
      const plan = planIn(tells(await ask(place, { agentTools: ['claude'] })));
      const yes = ['codespace_yes', { plan, words: WORDS }];
      const { main: before } = place.git.heads();
      place.git.nextMove({ refused: [422, 'Repository rule violations found'] });
      refuses(await place.ranger(...yes), 'Repository rule violations found');
      const sent = place.orders().length;
      place.world.pass(later);
      const answer = await place.ranger(...yes);
      if (isWritten) tells(answer, 'codespace_new');
      else refuses(answer, /\bolder than 24 hours\b/);
      assert.equal(place.git.heads().main !== before, isWritten);
      assert.equal(place.orders().length > sent, isWritten);
    }
  });

  test('a very long difference is cut at 20,000 characters', async (t) => {
    const place = await makeServerPlace(t, { copy: ['main'] });
    add(place, '# one more line of mine\n'.repeat(2_000));
    const text = tells(await ask(place, { agentTools: ['claude'], files: true }), 'one more line of mine');
    assert.ok(text.length > 15_000 && text.length < 23_000, `${text.length} characters with the words around it`);
  });
});
