// Regression tests for issue #55: under helpers/server-clock.js, a child process started by core/command.js
// (including real `ssh -vvv -G` via core/ssh-settings.js) can exit while a descendant still holds a stdout/stderr
// pipe open, so `ProcessWrap` is gone even though `child.on('close')` has not fired yet. The simulated clock must
// not jump forward to the 20-second deadline while that command is still open, and must still skip waits once the
// command has closed and only a timer remains.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { filesIn } from './helpers/github-files.js';
import { onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const test = it;
const START = Date.parse('2026-12-22T17:00:00.000Z');
const SSH_DEADLINE_MS = 20_000;
const CONTROL_TIMER_MS = 45_000;
// server-clock.js looks every LOOK_MS = 5 ms and jumps after IDLE_LOOKS = 4 idle looks (20 ms).
// Like server-clock.test.js, let real time pass while the child stands idle with clockRuns: false,
// so only a premature jump can move the clock.
const IDLE_OBSERVE_MS = 1_000;

const COMMAND_URL = new URL('../core/command.js', import.meta.url).href;
const SSH_SETTINGS_URL = new URL('../core/ssh-settings.js', import.meta.url).href;
const SERVER_CLOCK_URL = new URL('./helpers/server-clock.js', import.meta.url).href;

const shQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

function readPid(file) {
  try {
    const pid = Number(fs.readFileSync(file, 'utf8').trim());
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

function isRunning(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return false;
  }
  try {
    const state = process.platform === 'linux'
      ? fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '')[0]
      : spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()[0];
    return state !== undefined && state !== 'Z';
  } catch {
    return true;
  }
}

function killPid(pid) {
  if (!pid || pid === process.pid) return;
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
}

function killGroup(pgid) {
  if (!pgid || pgid <= 1 || pgid === process.pid) return;
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {}
}

function makePipeFixture(root) {
  const hold = path.join(root, 'hold');
  const started = path.join(root, 'started');
  const parentPidFile = path.join(root, 'parent.pid');
  const pgidFile = path.join(root, 'child.pgid');
  const grandchildPidFile = path.join(root, 'grandchild.pid');
  execFileSync('/usr/bin/mkfifo', [hold]);
  execFileSync('/usr/bin/mkfifo', [started]);
  return {
    hold,
    started,
    parentPidFile,
    pgidFile,
    grandchildPidFile,
    release: () => fs.writeFileSync(hold, 'go\n'),
  };
}

function writePipeHelper(file, fixture, { printStdout = false, recordPgid = false } = {}) {
  const lines = [
    '#!/bin/sh',
    ...(printStdout ? ["printf 'parent-output\\n'"] : []),
    `echo "$$" > ${shQuote(`${fixture.parentPidFile}.tmp`)} && mv ${shQuote(`${fixture.parentPidFile}.tmp`)} ${shQuote(fixture.parentPidFile)}`,
    ...(recordPgid
      ? [`ps -o pgid= -p $$ | tr -d ' ' > ${shQuote(`${fixture.pgidFile}.tmp`)} && mv ${shQuote(`${fixture.pgidFile}.tmp`)} ${shQuote(fixture.pgidFile)}`]
      : []),
    // Leave stdout/stderr inherited so the background reader keeps the pipe open after the parent exits.
    '/bin/sh -c \'',
    '  echo "$$" > "$1.tmp" && mv "$1.tmp" "$1"',
    '  printf "ready\\n" > "$2"',
    '  IFS= read -r _ < "$3"',
    `' _ ${shQuote(fixture.grandchildPidFile)} ${shQuote(fixture.started)} ${shQuote(fixture.hold)} </dev/null &`,
    `IFS= read -r _ < ${shQuote(fixture.started)}`,
    'exit 0',
    '',
  ];
  fs.writeFileSync(file, lines.join('\n'), { mode: 0o755 });
}

/**
 * Starts a Node program under helpers/server-clock.js with clockRuns: false.
 * Messages from the program are one JSON object per line on stdout.
 */
async function startClocked(t, root, fixture, body, { timeFlies = true } = {}) {
  const github = path.join(root, 'small github');
  const files = filesIn(github);
  files.create({}, START);
  if (timeFlies) files.mark('time flies');

  const program = path.join(root, 'program.mjs');
  fs.writeFileSync(program, `
import readline from 'node:readline';
import { runCommand } from ${JSON.stringify(COMMAND_URL)};
import { readSettings } from ${JSON.stringify(SSH_SETTINGS_URL)};

const say = (event) => process.stdout.write(JSON.stringify({ ...event, at: Date.now() }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (line === 'check') say({ kind: 'resources', list: process.getActiveResourcesInfo() });
  if (line === 'arm-control') {
    const armed = Date.now();
    say({ kind: 'control-armed', armed });
    setTimeout(() => say({ kind: 'rang', armed }), ${CONTROL_TIMER_MS});
  }
});
${body}
`);

  const clock = new URL(SERVER_CLOCK_URL);
  clock.searchParams.set('folder', github);
  const child = spawn(process.execPath, ['--import', clock.href, program], {
    stdio: ['pipe', 'pipe', 'inherit'],
    detached: true,
  });

  const events = [];
  const waiters = new Set();
  let buffered = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffered += chunk;
    for (;;) {
      const nl = buffered.indexOf('\n');
      if (nl === -1) break;
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      if (!line) continue;
      const event = JSON.parse(line);
      events.push(event);
      for (const notify of [...waiters]) notify(event);
    }
  });
  child.stdin.on('error', () => {});
  const gone = new Promise((resolve) => child.once('close', resolve));

  const killEverything = () => {
    killPid(readPid(fixture.grandchildPidFile));
    killGroup(readPid(fixture.pgidFile));
    killGroup(child.pid);
  };
  const disarmStop = onStop(killEverything);
  atEnd(t, async () => {
    disarmStop();
    killEverything();
    await gone;
    const grandchild = readPid(fixture.grandchildPidFile);
    if (grandchild) await until(() => !isRunning(grandchild), 'the grandchild process to exit');
  });

  const first = (kind) => events.find((event) => event.kind === kind);
  const waitFor = (kind) => until(() => first(kind), `the program to report "${kind}"`);
  const waitFailed = () => new Promise((resolve) => {
    const existing = first('failed');
    if (existing) return resolve(existing);
    const notify = (event) => {
      if (event.kind !== 'failed') return;
      waiters.delete(notify);
      resolve(event);
    };
    waiters.add(notify);
  });
  const checkResources = async () => {
    const before = events.filter((event) => event.kind === 'resources').length;
    child.stdin.write('check\n');
    return until(() => {
      const seen = events.filter((event) => event.kind === 'resources');
      if (seen.length > before) return seen.at(-1).list;
      if (first('failed')) return null;
      return false;
    }, 'the program to report its active resources');
  };
  const waitWithoutProcessWrap = async () => {
    for (;;) {
      if (first('failed')) return first('failed');
      const list = await checkResources();
      if (list === null) return first('failed');
      if (!list.includes('ProcessWrap')) return null;
      await pause(5);
    }
  };
  const observeIdle = async (armed) => {
    const abort = new AbortController();
    const timer = pause(IDLE_OBSERVE_MS, null, { signal: abort.signal }).catch(() => null);
    const failed = await Promise.race([waitFailed(), timer]);
    abort.abort();
    assert.equal(
      failed,
      null,
      failed ? `command failed prematurely while pipe was still held (${failed.code}): ${failed.message}` : undefined,
    );
    assert.equal(first('done'), undefined, 'command must not finish while pipe is still held');
    assert.equal(files.now().getTime(), armed, 'simulated clock jumped while pipe was still held');
  };

  return {
    child,
    files,
    first,
    waitFor,
    waitWithoutProcessWrap,
    observeIdle,
    armControl: () => child.stdin.write('arm-control\n'),
    clock: () => files.now().getTime(),
  };
}

describe('server-clock with child pipes still open after parent exit (#55)', { concurrency: 1 }, () => {
  test('runCommand does not hit the 20s deadline while a grandchild holds stdout open after parent exit', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(root);
    const helper = path.join(root, 'helper.sh');
    writePipeHelper(helper, fixture, { printStdout: true });

    const one = await startClocked(t, root, fixture, `
const armed = Date.now();
say({ kind: 'begun', armed });
try {
  const answer = await runCommand(${JSON.stringify(helper)}, [], { timeoutMs: ${SSH_DEADLINE_MS} });
  say({ kind: 'done', stdout: answer.stdout, stderr: answer.stderr });
} catch (error) {
  say({ kind: 'failed', code: error.code, message: error.message });
}
`);

    const begun = await one.waitFor('begun');
    const parentPid = await until(() => readPid(fixture.parentPidFile), 'the helper to record its pid');
    await until(() => readPid(fixture.grandchildPidFile), 'the grandchild to record its pid');
    await until(() => !isRunning(parentPid), 'the helper process to exit');

    const earlyFailure = await one.waitWithoutProcessWrap();
    assert.equal(
      earlyFailure,
      null,
      earlyFailure ? `runCommand failed before idle observation (${earlyFailure.code}): ${earlyFailure.message}` : undefined,
    );

    await one.observeIdle(begun.armed);

    fixture.release();
    const done = await until(() => one.first('done') ?? one.first('failed'), 'runCommand to settle after FIFO release');
    assert.equal(done.kind, 'done', done.kind === 'failed' ? `runCommand failed (${done.code}): ${done.message}` : undefined);
    assert.equal(done.stdout, 'parent-output\n');
    assert.equal(done.at, begun.armed, 'simulated clock stood until runCommand closed');
    assert.equal(one.clock(), begun.armed);
  });

  test('readSettings with real ssh and a Match exec grandchild holding the pipe open does not hit the 20s deadline', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(root);
    const matchHelper = path.join(root, 'match-exec.sh');
    writePipeHelper(matchHelper, fixture, { recordPgid: true });

    const sshConfig = path.join(root, 'ssh_config');
    fs.writeFileSync(
      sshConfig,
      `Host cs-one\n  User vscode\nMatch host cs-one exec "/bin/sh ${shQuote(matchHelper)}"\n`,
    );

    const one = await startClocked(t, root, fixture, `
const armed = Date.now();
say({ kind: 'begun', armed });
try {
  const settings = await readSettings(['-F', ${JSON.stringify(sshConfig)}], 'cs-one');
  say({ kind: 'done', user: settings.values.user });
} catch (error) {
  say({ kind: 'failed', code: error.code, message: error.message });
}
`);

    const begun = await one.waitFor('begun');
    const sshPid = await until(() => readPid(fixture.pgidFile), 'Match exec to record the ssh process group id');
    await until(() => readPid(fixture.grandchildPidFile), 'the Match exec grandchild to record its pid');
    await until(() => !isRunning(sshPid), 'ssh to exit while its Match exec grandchild still holds the pipe open');

    const earlyFailure = await one.waitWithoutProcessWrap();
    assert.equal(
      earlyFailure,
      null,
      earlyFailure ? `readSettings failed before idle observation (${earlyFailure.code}): ${earlyFailure.message}` : undefined,
    );

    await one.observeIdle(begun.armed);

    fixture.release();
    const done = await until(() => one.first('done') ?? one.first('failed'), 'readSettings to settle after FIFO release');
    assert.equal(done.kind, 'done', done.kind === 'failed' ? `readSettings failed (${done.code}): ${done.message}` : undefined);
    assert.deepEqual(done.user, ['vscode']);
    assert.equal(done.at, begun.armed, 'simulated clock stood until ssh closed');
    assert.equal(one.clock(), begun.armed);
  });

  test('control: after a held child closes and only a refd timer remains, time still flies', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(root);
    const helper = path.join(root, 'helper.sh');
    writePipeHelper(helper, fixture, { printStdout: true });

    const one = await startClocked(t, root, fixture, `
const armed = Date.now();
say({ kind: 'begun', armed });
try {
  const answer = await runCommand(${JSON.stringify(helper)}, [], { timeoutMs: ${SSH_DEADLINE_MS} });
  say({ kind: 'done', stdout: answer.stdout });
} catch (error) {
  say({ kind: 'failed', code: error.code, message: error.message });
}
`, { timeFlies: false });

    const begun = await one.waitFor('begun');
    const parentPid = await until(() => readPid(fixture.parentPidFile), 'the helper to record its pid');
    await until(() => readPid(fixture.grandchildPidFile), 'the grandchild to record its pid');
    await until(() => !isRunning(parentPid), 'the helper process to exit');
    assert.equal(await one.waitWithoutProcessWrap(), null, 'helper exited before close');

    fixture.release();
    const done = await until(() => one.first('done') ?? one.first('failed'), 'runCommand to close after FIFO release');
    assert.equal(done.kind, 'done', done.kind === 'failed' ? `runCommand failed (${done.code}): ${done.message}` : undefined);
    assert.equal(done.stdout, 'parent-output\n');

    one.armControl();
    const controlArmed = await one.waitFor('control-armed');
    one.files.mark('time flies');
    const rang = await one.waitFor('rang');
    assert.equal(controlArmed.armed, begun.armed);
    assert.equal(rang.at - controlArmed.armed, CONTROL_TIMER_MS, 'server-clock skipped the timer wait once the child closed');
  });
});
