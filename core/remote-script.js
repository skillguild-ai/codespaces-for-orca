// Runs one of the plugin's own scripts on a Codespace, sent over a connection on standard input.
// What comes back is text by others: it is read as data, and never run or put into a shell.
import { readFile } from 'node:fs/promises';
import { runCommand } from './command.js';
import { PluginError } from './errors.js';

// The script ends before the connection does, so that it can still tell what it has.
const FOR_THE_CONNECTION_S = 20;
const SHORTEST_S = 5;

// `limit` is the name of the variable in which the script gets its seconds. `before` is shell that goes before
// the script: the caller answers for each sign in it. `fits` looks at the shape of the answer. The codes of
// the errors begin with `code`; `what`, `state` and `next` are their words.
export async function runScript(name, connection, { script, limit, before = '', timeoutMs, fits, code, what, state, next }) {
  const [program, ...args] = connection;
  const seconds = Math.max(SHORTEST_S, Math.floor(timeoutMs / 1000) - FOR_THE_CONNECTION_S);
  const input = `${limit}=${seconds}\n${before}${await readFile(new URL(script, import.meta.url), 'utf8')}`;
  let stdout;
  try {
    ({ stdout } = await runCommand(program, args, { timeoutMs, input }));
  } catch (error) {
    if (error.code === 'command-timed-out') {
      throw new PluginError(`${code}-timed-out`, {
        what: `The Codespace ${name} did not answer in time. ${error.what}`,
        state,
        next: 'Try again. If it stays so, look whether the Codespace is on and can be reached.',
      });
    }
    throw new PluginError(`${code}-failed`, {
      what: `${what} ${name} failed. ${error.what ?? error.message}`,
      state,
      next: 'Look whether the Codespace is on and can be reached, then try again.',
    });
  }
  const answer = parse(stdout.trimEnd().split('\n').at(-1));
  if (fits(answer)) return answer;
  throw new PluginError(`${code}-bad-answer`, { what: `${what} ${name} gave no answer in the expected form.`, state, next });
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

export function mustConnect(connection) {
  if (Array.isArray(connection) && connection.length > 0 && connection.every((part) => typeof part === 'string')) return;
  throw new PluginError('bad-connection', {
    what: 'The command that connects to the Codespace must be a list of texts, such as ["ssh", "<host>", "bash", "-ls"]. Without the l, git there has no sign-in.',
    state: 'Nothing was connected to.',
    next: 'This is a fault in the plugin: report it.',
  });
}
