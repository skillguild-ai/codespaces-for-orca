// Issue 7, task 7.1: the tool server speaks MCP over its standard input and output.
// Seam: the real program `node bin/server.js`, with an empty home folder. `gh` and `orca` are
// stand-ins that write down that they were called, and fail.
// What the tools do is in the other files test/server-*.test.js.
import { test as nodeTest } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeLauncher } from '../core/tool-launcher.js';
import { makeServerPlace, patiently, planIn, REPOSITORY, tells, WORDS } from './helpers/server-place.js';
import { assertNothingOf, atEnd, madeUpToken, RANGER, temporaryFolder, TOKEN_KINDS, until } from './helpers/world.js';

const SERVER = fileURLToPath(new URL('../bin/server.js', import.meta.url));
const test = nodeTest;

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
// Each tool with its arguments: the ones that it cannot do without, then the others.
const TOOLS = {
  codespaces_look: [[], ['codespace', 'inside']],
  codespace_template: [['repository'], ['branch', 'agentTools', 'options', 'files']],
  codespace_new: [['repository', 'kind'], ['branch', 'bot', 'settings', 'devcontainerPath']],
  codespace_yes: [['plan', 'words'], ['agreedTo']],
  codespace_start: [['codespace'], ['agreedTo']],
  codespace_stop: [['codespace'], ['despite']],
  codespace_sign_in: [['codespace'], ['tool', 'tryAgent']],
  codespace_change: [[], ['codespace', 'settings', 'cores', 'bot', 'kind']],
  codespace_delete: [['codespace'], []],
  codespace_access: [['repository'], ['codespace', 'push', 'pullRequests']],
};
const SECRET = 'made-up-Zq81KxW7';

const request = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const call = (id, name, args) => request(id, 'tools/call', { name, arguments: args });
const initialize = (id, protocolVersion) =>
  request(id, 'initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'a test', version: '1' } });

/** The server as an agent's program starts it, with `env` beside its HOME and PATH, after `prepare(home)`. Whatever a test does, it is gone at its end. */
async function startServer(t, env = {}, prepare = () => {}) {
  const folder = await temporaryFolder(t);
  const [home, bin, journal, modes] = ['home', 'bin', 'called', 'modes'].map((name) => path.join(folder, name));
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  await prepare(home);
  for (const name of ['gh', 'orca']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${journal}'\necho "${name} \${ELECTRON_RUN_AS_NODE-without it}" >> '${modes}'\necho 'no answer from here' >&2\nexit 1\n`, { mode: 0o755 });
  }

  const child = spawn(process.execPath, [SERVER], { cwd: home, env: { ...env, HOME: home, PATH: bin } });
  let [out, errors, end] = ['', '', null];
  child.stdout.setEncoding('utf8').on('data', (text) => (out += text));
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  child.stdin.on('error', () => {}); // it may be gone already
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve((end = { code, signal }))));
  atEnd(t, async () => {
    child.kill('SIGKILL');
    await closed;
  });

  const server = {
    home,
    write: (text) => child.stdin.write(text),
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    errors: () => errors,
    /** What `gh` and `orca` were called with. */
    called: () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trimEnd().split('\n') : []),
    /** What each of them found as ELECTRON_RUN_AS_NODE, each answer once. */
    modes: () => [...new Set(fs.existsSync(modes) ? fs.readFileSync(modes, 'utf8').trimEnd().split('\n') : [])].sort(),
    /** All answers up to now. Each line has to be one of JSON-RPC, with a result or an error. */
    answers: () =>
      out.split('\n').slice(0, -1).map((line) => {
        let answer;
        try {
          answer = JSON.parse(line);
        } catch {
          assert.fail(`no JSON on standard output: ${line}`);
        }
        assert.equal(answer.jsonrpc, '2.0', line);
        assert.ok('id' in answer && 'result' in answer !== 'error' in answer, `an id, and a result or an error: ${line}`);
        return answer;
      }),
    /** Waits until there are so many answers. */
    async untilAnswers(count) {
      await until(() => {
        if (server.answers().length >= count) return true;
        assert.equal(end, null, `it ended after ${server.answers().length} of ${count} answers: ${errors}`);
        return false;
      }, `answer number ${count}`);
      return server.answers();
    },
    /** Sends one request, with no other under way, and gives its answer. */
    async ask(message) {
      const before = server.answers().length;
      server.send(message);
      const [answer, ...more] = (await server.untilAnswers(before + 1)).slice(before);
      assert.deepEqual([answer.id, more], [message.id, []], 'one answer, with the id of the request');
      return answer;
    },
    /** It still answers, and nothing else came in between. */
    async isWell() {
      assert.deepEqual((await server.ask(request('well?', 'ping'))).result, {}, 'it answers a ping');
    },
    /** Ends its input and gives how the program ended. */
    async ends() {
      child.stdin.end();
      await until(() => end, 'the end of the server after the end of its input');
      assert.ok(out === '' || out.endsWith('\n'), `no half a line: ${out.slice(-80)}`);
      return end;
    },
  };
  return server;
}

/** The start script in a home folder, as the worker writes it. */
const writeScript = (names = {}) => (home) => writeLauncher({ dir: path.join(home, '.codespaces-for-orca'), program: process.execPath, server: SERVER, ...names });

test('initialize: the name, that there are tools, and instructions with the path of the launcher of this person and the tool for other repositories', async (t) => {
  const server = await startServer(t, {}, writeScript());
  const { result } = await server.ask(initialize(1, VERSIONS[0]));

  assert.equal(result?.serverInfo?.name, 'codespaces');
  assert.equal(typeof result.serverInfo.version, 'string');
  assert.equal(typeof result.capabilities?.tools, 'object');
  const launcher = path.join(server.home, '.codespaces-for-orca', 'bin', 'tools.sh');
  for (const words of [launcher, 'codespace_access']) assert.ok(result.instructions?.includes(words), `"${words}" in: ${result.instructions}`);
});

test('initialize: with no launcher, or one that names what is gone, the instructions name no path of it and send the person to the panel', async (t) => {
  for (const [what, prepare] of [
    ['no launcher', undefined],
    ['its server is gone', writeScript({ server: '/nowhere/server.js' })],
    ['its program is gone', writeScript({ program: '/nowhere/node' })],
  ]) {
    const server = await startServer(t, {}, prepare);
    const { instructions } = (await server.ask(initialize(1, VERSIONS[0]))).result;
    assert.ok(!instructions.includes('tools.sh'), `${what}: no path in: ${instructions}`);
    for (const words of [/\bpanel\b/, /Give the tools/]) assert.match(instructions, words, what);
  }
});

test('initialize: a protocol version that it knows comes back, any other gives one that it knows', async (t) => {
  for (const asked of VERSIONS) {
    const server = await startServer(t);
    assert.equal((await server.ask(initialize(1, asked))).result?.protocolVersion, asked);
  }
  const server = await startServer(t);
  const { result } = await server.ask(initialize(1, '1999-12-31'));
  assert.ok(VERSIONS.includes(result?.protocolVersion), `it offered ${result?.protocolVersion}`);
});

test('tools/list: exactly the ten tools with their arguments, and none takes an unknown one', async (t) => {
  const server = await startServer(t);
  const { result } = await server.ask(request(1, 'tools/list'));

  const sorted = (names) => [...names].sort();
  assert.deepEqual(sorted((result?.tools ?? []).map(({ name }) => name)), sorted(Object.keys(TOOLS)));
  for (const { name, description, inputSchema } of result.tools) {
    const [needed, others] = TOOLS[name];
    assert.match(description, /\w+ \w+ \w+/, `the description of ${name}`);
    assert.deepEqual([inputSchema.type, inputSchema.additionalProperties], ['object', false], name);
    assert.deepEqual(sorted(Object.keys(inputSchema.properties ?? {})), sorted([...needed, ...others]), `the arguments of ${name}`);
    assert.deepEqual(sorted(inputSchema.required ?? []), sorted(needed), `what ${name} cannot do without`);
  }
});

test('tools/list: codespace_access tells the agent that the person stores the token on their own, and never to ask for it', async (t) => {
  const server = await startServer(t);
  const { result } = await server.ask(request(1, 'tools/list'));
  const { description } = result.tools.find(({ name }) => name === 'codespace_access');
  for (const words of [/\btoken\b/i, /\b(?:on their own|by themsel(?:f|ves)|themsel(?:f|ves))\b/i, /\bnever\b[^.]*\bask/i]) assert.match(description, words);
});

test('a notification gets no answer, and up to the first call of a tool neither gh nor orca runs', async (t) => {
  const server = await startServer(t);
  await server.ask(initialize(1, VERSIONS[0]));
  server.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  server.send({ jsonrpc: '2.0', method: 'notifications/of-a-kind-that-nobody-knows', params: { requestId: 1 } });
  await server.isWell();
  await server.ask(request(2, 'tools/list'));
  // The server ends only once all that it began has ended: a program that it started has written itself down by then.
  assert.deepEqual(await server.ends(), { code: 0, signal: null });
  assert.deepEqual(server.answers().map(({ id }) => id), [1, 'well?', 2], 'no answer to a notification');
  assert.deepEqual(server.called(), []);

  // The other side: a look, also with no word about its arguments, does ask `gh`. It fails here.
  const other = await startServer(t);
  await other.ask(initialize(1, VERSIONS[0]));
  const { result } = await other.ask(request(3, 'tools/call', { name: 'codespaces_look' }));
  assert.equal(result?.isError, true);
  assert.ok(other.called().some((line) => line.startsWith('gh ')), `called: ${other.called()}`);
});

test('what is no good request gets its error, and the next one is answered', async (t) => {
  const server = await startServer(t);
  const cases = [
    // [what is sent, the code, the ids that the answer can have]
    ['this is no JSON', -32700, [null]],
    ['{"jsonrpc":"2.0","id":7,"method":"ping"', -32700, [null]],
    ['42', -32600, [null]],
    ['null', -32600, [null]],
    ['[]', -32600, [null]],
    ['{"jsonrpc":"2.0","id":7}', -32600, [null, 7]],
    ['{"jsonrpc":"2.0","id":7,"method":12}', -32600, [null, 7]],
    [JSON.stringify(request(7, 'tools/burn')), -32601, [7]],
    [JSON.stringify(request(7, 'toString')), -32601, [7]],
    [JSON.stringify(call(7, 'codespace_burn', {})), -32602, [7]],
    [JSON.stringify(call(7, 'toString', {})), -32602, [7]],
    [JSON.stringify(request(7, 'tools/call')), -32602, [7]],
  ];
  for (const [line, code, ids] of cases) {
    const before = server.answers().length;
    server.write(`${line}\n`);
    const answer = (await server.untilAnswers(before + 1))[before];
    assert.equal(answer.error?.code, code, `${line} gave ${JSON.stringify(answer)}`);
    assert.equal(typeof answer.error.message, 'string');
    assert.ok(ids.includes(answer.id), `the id ${answer.id} for ${line}`);
    await server.isWell();
  }
});

test('arguments: a wrong one gives -32602 with its name and never its value, and nothing is run', async (t) => {
  const server = await startServer(t);
  const [codespace, repository, plan] = ['fluffy-space-1a2b', 'octo-person/hello', '0123456789abcdef'];
  const cases = [
    // One that is missing.
    ['codespace_delete', {}, 'codespace'],
    ['codespace_yes', { plan }, 'words'],
    ['codespace_yes', { words: SECRET }, 'plan'],
    ['codespace_new', { repository }, 'kind'],
    ['codespace_access', { codespace }, 'repository'],
    // One of the wrong type.
    ['codespaces_look', { codespace: [SECRET] }, 'codespace'],
    ['codespaces_look', { codespace, inside: SECRET }, 'inside'],
    ['codespace_start', { codespace: null }, 'codespace'],
    ['codespace_stop', { codespace, despite: SECRET }, 'despite'],
    ['codespace_stop', { codespace, despite: [{ name: SECRET }] }, 'despite'],
    ['codespace_new', { repository, kind: 'attached', settings: SECRET }, 'settings'],
    ['codespace_new', { repository, kind: 'attached', settings: [SECRET] }, 'settings'],
    ['codespace_change', { codespace, cores: SECRET }, 'cores'],
    ['codespace_change', { codespace, cores: 2.5 }, 'cores'],
    ['codespace_access', { repository, push: SECRET }, 'push'],
    ['codespace_access', { repository, pullRequests: SECRET }, 'pullRequests'],
    // One outside its list.
    ['codespace_new', { repository, kind: SECRET }, 'kind'],
    ['codespace_sign_in', { codespace, tool: SECRET }, 'tool'],
    ['codespace_template', { repository, agentTools: ['claude', SECRET] }, 'agentTools'],
    ['codespace_template', { repository, agentTools: [], options: [SECRET] }, 'options'],
    // One that the tool does not know.
    ['codespaces_look', { token: SECRET }, 'token'],
    ['codespace_start', { codespace, despite: [SECRET] }, 'despite'],
    ['codespace_delete', { codespace, constructor: SECRET }, 'constructor'],
  ];
  for (const [index, [tool, args, name]] of cases.entries()) {
    const what = `${tool} with ${JSON.stringify(args)}`;
    const answer = await server.ask(call(index, tool, args));
    assert.equal(answer.error?.code, -32602, `${what} gave ${JSON.stringify(answer)}`);
    assert.match(answer.error.message, new RegExp(`\\b${name}\\b`), what);
    assert.ok(!JSON.stringify(answer).includes(SECRET), `the value is in the answer to ${what}`);
  }
  for (const args of [SECRET, [SECRET]]) {
    const answer = await server.ask(call('no object', 'codespaces_look', args));
    assert.equal(answer.error?.code, -32602, `arguments that are no object gave ${JSON.stringify(answer)}`);
    assert.ok(!JSON.stringify(answer).includes(SECRET), 'the value is in the answer');
  }
  // The server ends only once all that it began has ended: a program that it started has written itself down by then.
  assert.deepEqual(await server.ends(), { code: 0, signal: null });
  assert.deepEqual(server.called(), []);
  assert.ok(!server.errors().includes(SECRET), 'the value is on standard error');
});

test('a GitHub token in a call that is wrong in form: the same error -32602, and it is not repeated, also as the name of an argument', async (t) => {
  const server = await startServer(t);
  for (const [index, kind] of TOKEN_KINDS.entries()) {
    const token = madeUpToken(kind);
    for (const [tool, args] of [
      ['codespaces_look', { [token]: 'x' }],
      ['codespace_delete', { codespace: 'fluffy-space-1a2b', [token]: token }],
      ['codespaces_look', { codespace: [token] }],
      ['codespace_yes', { words: `yes ${token}` }],
      ['codespace_new', { repository: 'octo-person/hello', kind: token }],
    ]) {
      const answer = await server.ask(call(index, tool, args));
      assert.equal(answer.error?.code, -32602, `${tool} with a token (${kind}) and arguments of a wrong form`);
      assertNothingOf(token, JSON.stringify(answer), `the answer of ${tool} (${kind})`);
      assertNothingOf(token, server.errors(), `what the server says on standard error (${kind})`);
    }
  }
  assert.deepEqual(server.called(), []);
});

test('several at once: each request gets one answer with its own id, however its bytes arrive', async (t) => {
  const server = await startServer(t);
  const isPing = ({ result }) => assert.deepEqual(result, {});
  const isList = ({ result }) => assert.equal(result?.tools?.length, 10);
  const isLook = ({ result }) => assert.equal(result?.content?.[0]?.type, 'text');
  const isError = (code) => ({ error }) => assert.equal(error?.code, code);
  const sent = [
    [call('a look', 'codespaces_look', {}), isLook],
    [request(1, 'ping'), isPing],
    [request('1', 'ping'), isPing],
    [request(0, 'tools/list'), isList],
    [call('another look', 'codespaces_look', {}), isLook],
    [request('漢字', 'ping'), isPing],
    [request('no method', 'tools/burn'), isError(-32601)],
    [call('no tool', 'codespace_burn', {}), isError(-32602)],
    [call('no argument', 'codespace_delete', {}), isError(-32602)],
    [request(2, 'tools/list'), isList],
  ];
  const bytes = Buffer.from(sent.map(([message]) => `${JSON.stringify(message)}\n`).join(''));
  const cut = bytes.indexOf('漢') + 1; // in the middle of a line and of a character
  const whole = bytes.subarray(0, cut).toString('latin1').split('\n').length - 1;
  server.write(bytes.subarray(0, cut));
  // The server has read the first part once it has answered each whole request in it. The one that is cut waits for the rest.
  assert.equal((await server.untilAnswers(whole)).length, whole, 'an answer to each whole request before the cut, and none to the one that is cut');
  server.write(bytes.subarray(cut));

  await server.untilAnswers(sent.length);
  assert.deepEqual(await server.ends(), { code: 0, signal: null });
  const answers = server.answers();
  assert.equal(answers.length, sent.length, 'as many answers as requests');
  for (const [{ id }, isRight] of sent) {
    const own = answers.filter((answer) => answer.id === id);
    assert.equal(own.length, 1, `answers with the id ${JSON.stringify(id)}`);
    isRight(own[0]);
  }
});

test('the end of the input: what was asked is still answered, then the program ends by itself with code 0', async (t) => {
  const server = await startServer(t);
  server.send(initialize(1, VERSIONS[0]));
  server.send(call(2, 'codespaces_look', {}));
  assert.deepEqual(await server.ends(), { code: 0, signal: null });
  assert.deepEqual(server.answers().map(({ id }) => id).sort(), [1, 2], 'both requests have their answer before the end');
  assert.ok(server.answers().every(({ result }) => result), `results, not errors: ${JSON.stringify(server.answers())}`);

  const unused = await startServer(t);
  assert.deepEqual([await unused.ends(), unused.answers()], [{ code: 0, signal: null }, []], 'also when nothing was asked');
});

test('what the server starts does not get ELECTRON_RUN_AS_NODE, with which the launcher started the server itself', async (t) => {
  // Orca's own command would else run as a plain Node, and not as Orca.
  const server = await startServer(t, { ELECTRON_RUN_AS_NODE: '1' });
  await server.ask(call(1, 'codespaces_look', {})); // asks gh
  await server.ask(call(2, 'codespace_change', { settings: { stopAfterMinutes: 60 } })); // asks orca who calls
  assert.deepEqual(server.modes(), ['gh without it', 'orca without it']);
});

test('nobody reads the answers any more during a creation: the work goes to its end, and the program ends with code 0', async (t) => {
  const place = await makeServerPlace(t, { copy: ['main'] });
  const { world } = place;
  const plan = planIn(tells(await place.ranger('codespace_new', { repository: REPOSITORY, kind: 'attached' })));
  world.nextCreation({ hold: 'request' });

  // A server of its own, because this test needs the pipe of its answers. The clock is the one of that place.
  const session = 'a-chat-that-goes-away';
  place.orca({ chats: { [session]: { bot: RANGER.id, title: 'a talk' } } });
  const clock = new URL('./helpers/server-clock.js', import.meta.url);
  clock.searchParams.set('folder', path.join(world.root, 'small github'));
  const child = spawn(process.execPath, ['--import', clock.href, SERVER], {
    cwd: world.root, env: { HOME: place.home, PATH: place.PATH, ORCA_AGENT_SESSION_ID: session },
  });
  let [errors, end] = ['', null];
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text));
  child.stdin.on('error', () => {}); // it may be gone already
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve((end = { code, signal }))));
  atEnd(t, async () => {
    child.kill('SIGKILL');
    await closed;
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send(call(1, 'codespace_yes', { plan, words: WORDS }));
  await world.reached('create', closed);

  child.stdout.destroy();
  await once(child.stdout, 'close');
  const asked = world.journal().length;
  send(request(2, 'ping')); // its answer finds nobody, while the creation is still held
  // The server reads its lines in order: once the look after the ping has asked gh, the ping was taken in. Its answer finds nobody too.
  send(call(3, 'codespaces_look', {}));
  await patiently(() => end || world.journal().slice(asked).some(({ path: where }) => where === 'user/codespaces'), 'the look after the ping to ask gh for the list');
  child.stdin.end();
  world.release('create');
  await place.flyUntil(() => end, 'the end of the server');

  assert.deepEqual(end, { code: 0, signal: null }, errors);
  assert.equal(world.creations().length, 1, 'asked for once');
  const [name, ...more] = place.made();
  assert.deepEqual([typeof name, more], ['string', []], 'one was made');
  assert.equal((await place.record(place.onGitHub(name).id))?.yes.words, WORDS, 'its record is there');
  assert.equal(place.hosts().length, 2, 'and its entry for SSH, beside the one that was there');
});
