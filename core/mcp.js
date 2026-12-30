// The protocol of the tool server: MCP over two streams, JSON-RPC 2.0, one object in a line. Nothing
// else is written to the output. Taken from core/mcp.js of heyfleet (github.com/skillguild-ai/heyfleet,
// MIT) and changed: instructions; unknown arguments, wrong types and values outside a list of choices are
// refused; a token in a call is never repeated in the answer.
import readline from 'node:readline';
import { holdsTokenInside, redact } from './secrets.js';
import { tokenGiven } from './tool-texts.js';

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (id) => typeof id === 'string' || Number.isInteger(id);

const IS = {
  string: (value) => typeof value === 'string',
  boolean: (value) => typeof value === 'boolean',
  integer: Number.isInteger,
  object: isObject,
  array: Array.isArray,
};

// What is wrong with the arguments, or null. It names the argument and never its value, and an argument
// that the tool does not know only when its name is a plain word: a name could hold anything too.
function problemOf({ properties = {}, required = [] }, args) {
  const missing = required.find((name) => !Object.hasOwn(args, name));
  if (missing) return `the argument ${missing} is missing`;
  for (const [name, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, name)) return `this tool has no argument ${/^\w{1,30}$/.test(name) ? name : 'of one of the given names'}`;
    const { type, enum: allowed, items } = properties[name];
    if (!IS[type](value)) return `the argument ${name} must be of the type ${type}`;
    if (allowed && !allowed.includes(value)) return `the argument ${name} must be one of: ${allowed.join(', ')}`;
    if (items && !value.every(IS[items.type])) return `each entry of the argument ${name} must be of the type ${items.type}`;
    if (items?.enum && !value.every((one) => items.enum.includes(one))) return `each entry of the argument ${name} must be one of: ${items.enum.join(', ')}`;
  }
  return null;
}

// Each tool has `call(args)`, which gives { text, isError }. The promise is there when the input has ended and
// all that was asked has its answer.
export async function serveMcp({ input, output, server, instructions, tools, tokenText = tokenGiven }) {
  const send = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const fail = (id, code, message) => send({ id, error: { code, message } });

  async function callTool(id, { name, arguments: args = {} }) {
    const tool = tools.find((one) => one.name === name);
    if (!tool) return fail(id, INVALID_PARAMS, holdsTokenInside([name, args]) ? `There is no such tool.\n${await tokenText()}` : 'There is no such tool.');
    const problem = isObject(args) ? problemOf(tool.inputSchema, args) : 'the arguments must be an object';
    if (problem) return fail(id, INVALID_PARAMS, holdsTokenInside(args) ? `Wrong arguments: ${redact(problem)}.\n${await tokenText()}` : `Wrong arguments: ${problem}.`);
    const { text, isError = false } = await tool.call(args);
    return send({ id, result: { content: [{ type: 'text', text }], isError } });
  }

  function answer(id, method, params) {
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion;
        const protocolVersion = PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0];
        return send({ id, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: server, instructions } });
      }
      case 'ping':
        return send({ id, result: {} });
      case 'tools/list':
        return send({ id, result: { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) } });
      case 'tools/call':
        return callTool(id, params);
      default:
        return fail(id, METHOD_NOT_FOUND, 'There is no such method.');
    }
  }

  async function handle(line) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      return fail(null, PARSE_ERROR, 'This line is no JSON.');
    }
    const hasId = isObject(request) && Object.hasOwn(request, 'id');
    const id = hasId && isId(request.id) ? request.id : null;
    if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' || (hasId && id === null)) {
      return fail(id, INVALID_REQUEST, 'This is no request of JSON-RPC 2.0.');
    }
    if (!hasId) return; // a notification
    const { method, params = {} } = request;
    if (!isObject(params)) return fail(id, INVALID_PARAMS, 'The params must be an object.');
    try {
      await answer(id, method, params);
    } catch {
      fail(id, INTERNAL_ERROR, 'The server failed at this.');
    }
  }

  const open = new Set();
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (line.trim() === '') continue;
    const work = handle(line).finally(() => open.delete(work));
    open.add(work);
  }
  await Promise.all(open);
}
