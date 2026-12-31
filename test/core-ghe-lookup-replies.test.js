import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { openHost } from '../core/host.js';
import { createCore } from '../core/index.js';
import { openTools } from '../core/tools.js';
import { assertNothingOf, madeUpToken, temporaryFolder } from './helpers/world.js';

const PUBLIC = 'github.com';
const ENTERPRISE = 'sample-one.ghe.com';
const OTHER_ENTERPRISE = 'sample-two.ghe.com';
const NAME = 'no-such-space';
const NAMED = { codespace: NAME };
const ACCOUNT = 'user';
const LIST = 'user/codespaces?per_page=100';
const ONE = `user/codespaces/${NAME}`;
const ACCOUNT_REPLY = {
  stdout: 'HTTP/2.0 200 OK\nContent-Type: application/json; charset=utf-8\r\nX-Oauth-Scopes: repo, codespace\r\n\r\n' +
    '{"login":"octo-lookup","id":1001,"type":"User"}',
};
const EMPTY_LIST = { stdout: '[{"total_count":0,"codespaces":[]}]' };
const EMPTY_TEXT = 'There is no Codespace. codespace_template and codespace_new make one.';
const PROGRESS_TEXT = 'Under way for 45 seconds: the look. It goes on by itself.\n' +
  'Next: call codespaces_look again with the same arguments.';

function refused(status, message) {
  return {
    exitCode: 1,
    stdout: JSON.stringify({ message, status: String(status) }),
    stderr: `gh: ${message} (HTTP ${status})\n`,
  };
}

function namedError(message) {
  return {
    isError: true,
    text: `The Codespace ${NAME} could not be read from GitHub. gh said: gh: ${message} (HTTP 404).\n` +
      'Nothing was changed by this.\nCheck the name, and that the signed-in account may see it.',
  };
}

const LIST_ADVICE = 'Nothing was changed by this.\nCheck the network and https://www.githubstatus.com, then try again.';
const LIST_ERROR = 'The list of Codespaces could not be read from GitHub. gh said: gh: Gateway error';

function heldReply() {
  const reached = Promise.withResolvers();
  const answered = Promise.withResolvers();
  return {
    waitFor: (call) => Promise.race([
      reached.promise,
      call.then(({ text }) => assert.fail(`Lookup answered before reaching the blocked request: ${text}`)),
    ]),
    receive() {
      reached.resolve();
      return answered.promise;
    },
    release: answered.resolve,
  };
}

function commandReply(reply) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  let finished = false;
  function finish(exitCode, signal, stdout, stderr) {
    if (finished) return;
    finished = true;
    child.stdout.end(stdout);
    child.stderr.end(stderr);
    child.emit('close', exitCode, signal);
  }
  child.kill = (signal) => finish(null, signal);
  void Promise.resolve(reply).then(({ exitCode = 0, stdout, stderr }) => finish(exitCode, null, stdout, stderr));
  return child;
}

async function setup(t, selectedHost, reply, holdList) {
  const root = await temporaryFolder(t);
  const recordsDir = path.join(root, 'records');
  const host = openHost(recordsDir);
  await host.write(selectedHost);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-22T17:00:00Z') });

  // The CLI runs nowhere. The real core still builds the API call and processes both streams and the exit code.
  const gh = path.join(root, 'fake-gh');
  const spawn = t.mock.method(childProcess, 'spawn', (program, args, { env }) => {
    assert.equal(program, gh);
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', env.GH_HOST]);
    const endpoint = args.at(-1);
    const response = reply(env.GH_HOST, endpoint) ?? (endpoint === ACCOUNT ? ACCOUNT_REPLY : null);
    assert.ok(response, `Unexpected GitHub API request on ${env.GH_HOST}: ${endpoint}`);
    return commandReply(response);
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });

  const core = createCore({ recordsDir, gh, orca: path.join(root, 'fake-orca'), sshConfig: path.join(root, 'ssh') });
  if (holdList) {
    const withHost = core.withHost;
    core.withHost = (work) => withHost((scope) => work({
      ...scope,
      async list(...args) {
        // Block at the lookup boundary so advancing tool time cannot time out the CLI command.
        if (scope.githubHost === selectedHost) await holdList.receive();
        return scope.list(...args);
      },
    }));
  }
  const { call } = openTools(core).find(({ name }) => name === 'codespaces_look');
  return { look: (args = {}) => call(args), switchTo: host.write };
}

function withoutHost({ text, ...rest }) {
  return { ...rest, text: text.split('\n').filter((line) => !line.startsWith('Host: ')).join('\n') };
}

function assertHost(answer, host) {
  assert.deepEqual(answer.text.split('\n').filter((line) => line.startsWith('Host: ')), [`Host: ${host}.`], answer.text);
}

test('a github.com named lookup keeps the exact HTTP 404 error', async (t) => {
  const { look } = await setup(t, PUBLIC, (host, endpoint) => {
    if (host === PUBLIC && endpoint === ONE) return refused(404, 'Not Found');
  });
  assert.deepEqual(await look(NAMED), namedError('Not Found'));
});

test('a named HTTP 404 identifies the queried enterprise host after a switch', async (t) => {
  const oldLookup = heldReply();
  const { look, switchTo } = await setup(t, ENTERPRISE, (host, endpoint) => {
    if (host === ENTERPRISE && endpoint === ONE) return oldLookup.receive();
    if (host === PUBLIC && endpoint === ONE) return refused(404, 'Public space was not found');
  });

  const original = look(NAMED);
  try {
    await oldLookup.waitFor(original);
    await switchTo(PUBLIC);
    assert.deepEqual(await look(NAMED), namedError('Public space was not found'));
  } finally {
    oldLookup.release(refused(404, 'Not Found'));
  }
  const answer = await original;
  assert.deepEqual(withoutHost(answer), namedError('Not Found'));
  assertHost(answer, ENTERPRISE);
});

test('a github.com failed list keeps the exact diagnostic and advice', async (t) => {
  const { look } = await setup(t, PUBLIC, (host, endpoint) => {
    if (host === PUBLIC && endpoint === LIST) return refused(502, 'Gateway error');
  });
  assert.deepEqual(await look(), { isError: true, text: `${LIST_ERROR} (HTTP 502).\n${LIST_ADVICE}` });
});

test('a failed enterprise list names its host and redacts the CLI diagnostic', async (t) => {
  const token = madeUpToken('gho_');
  const { look } = await setup(t, OTHER_ENTERPRISE, (host, endpoint) => {
    if (host === OTHER_ENTERPRISE && endpoint === LIST) return refused(502, `Gateway error with ${token}`);
  });

  const answer = await look();
  assert.deepEqual(withoutHost(answer), {
    isError: true,
    text: `${LIST_ERROR} with [token removed] (HTTP 502).\n${LIST_ADVICE}`,
  });
  assertNothingOf(token, answer.text, 'the failed list reply');
  assertHost(answer, OTHER_ENTERPRISE);
});

for (const host of [PUBLIC, ENTERPRISE]) {
  test(`an unresolved ${host} list keeps its progress reply and its eventual result`, async (t) => {
    const list = heldReply();
    let reads = 0;
    const { look, switchTo } = await setup(t, host, (routedHost, endpoint) => {
      if (routedHost === host && endpoint === LIST) {
        reads += 1;
        return EMPTY_LIST;
      }
      if (routedHost === PUBLIC && endpoint === LIST) return EMPTY_LIST;
    }, list);

    const original = look();
    let progress;
    let completed;
    try {
      await list.waitFor(original);
      if (host !== PUBLIC) {
        await switchTo(PUBLIC);
        assert.deepEqual(await look(), { text: EMPTY_TEXT });
      }
      t.mock.timers.tick(45_000);
      progress = await original;
      await switchTo(host);
      completed = look();
    } finally {
      list.release();
    }

    const answer = await completed;
    assert.equal(reads, 1, 'repeating the tool call completes the original list with one API request');
    if (host === PUBLIC) {
      assert.deepEqual(progress, { text: PROGRESS_TEXT });
      assert.deepEqual(answer, { text: EMPTY_TEXT });
    } else {
      assert.deepEqual(withoutHost(answer), { text: EMPTY_TEXT });
      assertHost(answer, host);
      assert.deepEqual(withoutHost(progress), { text: PROGRESS_TEXT });
      assertHost(progress, host);
    }
  });
}
