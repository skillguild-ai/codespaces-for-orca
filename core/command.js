// Runs another program and waits for its end: `gh`, `git`, `orca`, `ssh`, `ssh-keygen`, `cksum`, and the runtime
// that tool-launcher.js tries for the tool server. Only forward.js starts one of its own, an `ssh` that keeps a
// port open.
import { spawn } from 'node:child_process';
import { PluginError } from './errors.js';
import { redact } from './secrets.js';

// Characters of both outputs together. Much more would end this process: Node makes no text of 512 MB, and the
// expression in foreign-text.js throws from about 5 million characters.
const OUTPUT_LIMIT = 4_000_000;

// `args` reach the program as they are, never through a shell. No cause is attached to an error:
// Node puts the raw arguments into its own errors. `input` is the text for its standard input, which
// is closed otherwise.
export function runCommand(program, args, { timeoutMs = 30_000, env = process.env, input } = {}) {
  const clean = (text) => redact(text, env);
  const command = clean([program, ...args].join(' '));
  const state = 'What it had done before that is not known from here.';

  return new Promise((resolve, reject) => {
    const cannotStart = (error) =>
      reject(
        ['ENOENT', 'EACCES'].includes(error.code)
          ? new PluginError('command-missing', {
              what: `The command "${clean(program)}" could not be started (${error.code}).`,
              state: 'Nothing was done.',
              next: 'Install it, or put it on the PATH that Orca sees.',
            })
          : new PluginError('command-failed', {
              what: `The command "${command}" could not be started (${error.code}).`,
              state: 'Nothing was done.',
              next: 'Check its arguments.',
              exitCode: null,
              spawnCode: error.code,
              stdout: '',
              stderr: '',
            }),
      );

    let child;
    try {
      // A process group of its own, so that the time limit also ends what the program started.
      child = spawn(program, args, { env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true });
    } catch (error) {
      cannotStart(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let failure = null;
    // Ends the program and what it started. Nothing is read any more, so that one which left the process group
    // and still holds an output does not hold up the call.
    const end = (code, what, next) => {
      failure ??= new PluginError(code, { what: `The command "${command}" ${what}`, state, next });
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const fits = (text) => {
      if (stdout.length + stderr.length + text.length <= OUTPUT_LIMIT) return true;
      end('command-too-much-output', 'printed too much and was ended.', 'Look at what it prints, and why, before you try again.');
      return false;
    };
    child.stdout.setEncoding('utf8').on('data', (text) => fits(text) && (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text) => fits(text) && (stderr += text));

    // A program may end without reading all of it: its exit code then says what happened.
    child.stdin?.on('error', () => {}).end(input);

    const timer = setTimeout(
      () => end('command-timed-out', `did not end within ${timeoutMs / 1000} seconds and was ended.`, 'Check the network, then look at the present state before you try again.'),
      timeoutMs,
    );

    child.on('error', (error) => {
      clearTimeout(timer);
      cannotStart(error);
    });
    child.on('close', (exitCode, signal) => {
      clearTimeout(timer);
      if (failure) return void reject(failure);
      if (exitCode === 0) {
        resolve({ stdout, stderr });
        return;
      }
      const said = clean(stderr.trim());
      reject(
        new PluginError('command-failed', {
          what: `The command "${command}" ${signal ? `was ended by ${signal}` : `failed with exit code ${exitCode}`}${said ? `: ${said}` : '.'}`,
          state,
          next: 'Read its message above.',
          exitCode,
          ...(signal && { signal }),
          stdout: clean(stdout),
          stderr: clean(stderr),
        }),
      );
    });
  });
}
