// Regression tests for issue #55: under helpers/server-clock.js, a child process started by core/command.js
// (including real `ssh -vvv -G` via core/ssh-settings.js) can exit while a descendant still holds a stdout/stderr
// pipe open, so `ProcessWrap` is gone even though `child.on('close')` has not fired yet. The simulated clock must
// not jump forward to the 20-second deadline while that command is still open, and must still skip waits once the
// command has closed and only a timer remains.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { filesIn } from './helpers/github-files.js';
import { onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const test = it;
const START = Date.parse('2026-12-22T17:00:00.000Z');
const SSH_DEADLINE_MS = 20_000;
const CONTROL_TIMER_MS = 45_000;
// server-clock.js looks every LOOK_MS = 5 ms and jumps after IDLE_LOOKS = 4 idle looks.
// Require strictly more consecutive otherwise-idle looking ticks via the clock observer hook.
const IDLE_LOOK_TARGET = 8;
const LOOK_OBSERVER_KEY = 'codespaces-for-orca.server-clock.onLook';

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

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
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

function makePipeFixture(t, root) {
  const hold = path.join(root, 'hold');
  const started = path.join(root, 'started');
  const commandPgidFile = path.join(root, 'command.pgid');
  const grandchildPidFile = path.join(root, 'grandchild.pid');
  const clockPids = new Set();

  const killEverything = () => {
    killPid(readPid(grandchildPidFile));
    killGroup(readPid(commandPgidFile));
    for (const pid of clockPids) killGroup(pid);
  };
  const disarmStop = onStop(() => {
    killEverything();
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {}
  });
  atEnd(t, async () => {
    disarmStop();
    killEverything();
    const grandchild = readPid(grandchildPidFile);
    if (grandchild) await until(() => !isAlive(grandchild), 'the grandchild process to exit');
  });

  execFileSync('/usr/bin/mkfifo', [hold]);
  execFileSync('/usr/bin/mkfifo', [started]);
  return {
    hold,
    started,
    commandPgidFile,
    grandchildPidFile,
    trackClockPid: (pid) => {
      if (pid) clockPids.add(pid);
    },
    release: () => fs.writeFileSync(hold, 'go\n'),
  };
}

function writePipeHelper(file, fixture, { printStdout = false } = {}) {
  const lines = [
    '#!/bin/sh',
    ...(printStdout ? ["printf 'parent-output\\n'"] : []),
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
async function startClocked(t, root, fixture, body, { timeFlies = true, observeIdle = false } = {}) {
  const github = path.join(root, 'small github');
  const files = filesIn(github);
  files.create({}, START);
  if (timeFlies) files.mark('time flies');

  const program = path.join(root, 'program.mjs');
  fs.writeFileSync(program, `
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import readline from 'node:readline';

const commandPgidFile = ${JSON.stringify(fixture.commandPgidFile)};
const observeIdle = ${JSON.stringify(observeIdle)};
const IDLE_LOOK_TARGET = ${IDLE_LOOK_TARGET};
const LOOK_OBSERVER = Symbol.for(${JSON.stringify(LOOK_OBSERVER_KEY)});

const say = (event) => process.stdout.write(JSON.stringify({ ...event, at: Date.now() }) + '\\n');
const writeAtomic = (file, value) => {
  const tmp = \`\${file}.tmp\`;
  fs.writeFileSync(tmp, value);
  fs.renameSync(tmp, file);
};

let childExited = false;
let doneObserving = false;
let reportedNoProcessWrap = false;
let streak = 0;

const finishObserving = () => {
  doneObserving = true;
};

// Observe server-clock ticks without performing any I/O while counting consecutive idle ticks,
// so the observer itself cannot trigger async_hooks activity and mask a premature jump.
globalThis[LOOK_OBSERVER] = (info) => {
  if (observeIdle) {
    if (doneObserving) return;
    if (info.jumped) {
      doneObserving = true;
      say({ kind: 'jumped', count: streak, tickAt: info.at });
      return;
    }
    if (!childExited) return;
    if (info.due === 0 && !info.happened && info.onFiles === 0 && !info.hasProcessWrap) {
      streak += 1;
      if (streak >= IDLE_LOOK_TARGET) {
        doneObserving = true;
        say({ kind: 'idle-looks', count: streak, jumped: false, isIdle: info.isIdle, tickAt: info.at });
      }
    } else {
      streak = 0;
    }
    return;
  }
  if (!reportedNoProcessWrap && childExited && !info.hasProcessWrap) {
    reportedNoProcessWrap = true;
    say({ kind: 'no-process-wrap', isIdle: info.isIdle, tickAt: info.at });
  }
};

// Wrap childProcess.spawn after server-clock.js has wrapped it so core/command.js still registers
// children in server-clock.js, while we capture the detached process group ID immediately at spawn
// and report child exit without relying on ps.
const prevSpawn = childProcess.spawn;
childProcess.spawn = function spawn(...given) {
  const child = prevSpawn.apply(this, given);
  if (child?.pid) {
    try {
      writeAtomic(commandPgidFile, \`\${child.pid}\\n\`);
    } catch {}
    child.once('exit', (code, signal) => {
      childExited = true;
      say({ kind: 'child-exit', pid: child.pid, code, signal });
    });
  }
  return child;
};
syncBuiltinESMExports();

const { runCommand } = await import(${JSON.stringify(COMMAND_URL)});
const { readSettings } = await import(${JSON.stringify(SSH_SETTINGS_URL)});

readline.createInterface({ input: process.stdin }).on('line', (line) => {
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
  fixture.trackClockPid(child.pid);

  const events = [];
  let buffered = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffered += chunk;
    for (;;) {
      const nl = buffered.indexOf('\n');
      if (nl === -1) break;
      const line = buffered.slice(0, nl);
      buffered = buffered.slice(nl + 1);
      if (!line) continue;
      events.push(JSON.parse(line));
    }
  });
  child.stdin.on('error', () => {});
  const gone = new Promise((resolve) => child.once('close', resolve));

  atEnd(t, async () => {
    killGroup(child.pid);
    await gone;
  });

  const first = (kind) => events.find((event) => event.kind === kind);
  const waitFor = (kind) => until(() => first(kind), `the program to report "${kind}"`);

  const waitForChildExit = async () => {
    const event = await until(
      () => first('child-exit') ?? first('failed') ?? first('done'),
      'the spawned command process to exit while its pipe is held',
    );
    assert.equal(
      event.kind,
      'child-exit',
      event.kind === 'failed'
        ? `command failed before exit (${event.code}): ${event.message}`
        : 'command finished before reporting child-exit',
    );
    return event;
  };

  const observeIdleLooks = async (armed) => {
    const observed = await until(
      () => first('idle-looks') ?? first('jumped') ?? first('failed') ?? first('done'),
      'the clock to complete consecutive idle looks while the pipe is held',
    );
    assert.equal(
      observed.kind,
      'idle-looks',
      observed.kind === 'jumped'
        ? `simulated clock jumped after ${observed.count} idle looks while pipe was still held`
        : observed.kind === 'failed'
          ? `command failed prematurely while pipe was still held (${observed.code}): ${observed.message}`
          : 'command finished prematurely while pipe was still held',
    );
    assert.ok(observed.count >= IDLE_LOOK_TARGET, `expected at least ${IDLE_LOOK_TARGET} consecutive idle looks, got ${observed.count}`);
    assert.equal(observed.jumped, false, 'simulated clock jumped while pipe was still held');
    assert.equal(observed.isIdle, false, 'server-clock must not treat the process as idle while the child pipe is held');
    assert.equal(first('done'), undefined, 'command must not finish while pipe is still held');
    assert.equal(first('failed'), undefined, 'command must not fail while pipe is still held');
    assert.equal(files.now().getTime(), armed, 'simulated clock jumped while pipe was still held');
  };

  return {
    child,
    files,
    first,
    waitFor,
    waitForChildExit,
    observeIdleLooks,
    armControl: () => child.stdin.write('arm-control\n'),
    clock: () => files.now().getTime(),
  };
}

describe('server-clock with child pipes still open after parent exit (#55)', { concurrency: 1 }, () => {
  test('runCommand does not hit the 20s deadline while a grandchild holds stdout open after parent exit', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(t, root);
    const helper = path.join(root, 'helper.sh');
    writePipeHelper(helper, fixture, { printStdout: true });

    const one = await startClocked(t, root, fixture, `
const armed = Date.now();
say({ kind: 'begun', armed });
try {
  const answer = await runCommand(${JSON.stringify(helper)}, [], { timeoutMs: ${SSH_DEADLINE_MS} });
  finishObserving();
  say({ kind: 'done', stdout: answer.stdout, stderr: answer.stderr });
} catch (error) {
  finishObserving();
  say({ kind: 'failed', code: error.code, message: error.message });
}
`, { observeIdle: true });

    const begun = await one.waitFor('begun');
    await one.waitForChildExit();
    await until(() => readPid(fixture.grandchildPidFile), 'the grandchild to record its pid');

    await one.observeIdleLooks(begun.armed);

    fixture.release();
    const done = await until(() => one.first('done') ?? one.first('failed'), 'runCommand to settle after FIFO release');
    assert.equal(done.kind, 'done', done.kind === 'failed' ? `runCommand failed (${done.code}): ${done.message}` : undefined);
    assert.equal(done.stdout, 'parent-output\n');
    assert.equal(done.at, begun.armed, 'simulated clock stood until runCommand closed');
    assert.equal(one.clock(), begun.armed);
  });

  test('readSettings with real ssh and a Match exec grandchild holding the pipe open does not hit the 20s deadline', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(t, root);
    const matchHelper = path.join(root, 'match-exec.sh');
    writePipeHelper(matchHelper, fixture);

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
  finishObserving();
  say({ kind: 'done', user: settings.values.user });
} catch (error) {
  finishObserving();
  say({ kind: 'failed', code: error.code, message: error.message });
}
`, { observeIdle: true });

    const begun = await one.waitFor('begun');
    await one.waitForChildExit();
    await until(() => readPid(fixture.grandchildPidFile), 'the Match exec grandchild to record its pid');

    await one.observeIdleLooks(begun.armed);

    fixture.release();
    const done = await until(() => one.first('done') ?? one.first('failed'), 'readSettings to settle after FIFO release');
    assert.equal(done.kind, 'done', done.kind === 'failed' ? `readSettings failed (${done.code}): ${done.message}` : undefined);
    assert.deepEqual(done.user, ['vscode']);
    assert.equal(done.at, begun.armed, 'simulated clock stood until ssh closed');
    assert.equal(one.clock(), begun.armed);
  });

  test('control: after a held child closes and only a refd timer remains, time still flies', async (t) => {
    const root = await temporaryFolder(t);
    const fixture = makePipeFixture(t, root);
    const helper = path.join(root, 'helper.sh');
    writePipeHelper(helper, fixture, { printStdout: true });

    const one = await startClocked(t, root, fixture, `
const armed = Date.now();
say({ kind: 'begun', armed });
try {
  const answer = await runCommand(${JSON.stringify(helper)}, [], { timeoutMs: ${SSH_DEADLINE_MS} });
  finishObserving();
  say({ kind: 'done', stdout: answer.stdout });
} catch (error) {
  finishObserving();
  say({ kind: 'failed', code: error.code, message: error.message });
}
`, { timeFlies: false });

    const begun = await one.waitFor('begun');
    await one.waitForChildExit();
    await until(() => readPid(fixture.grandchildPidFile), 'the grandchild to record its pid');
    const noWrap = await until(
      () => one.first('no-process-wrap') ?? one.first('failed') ?? one.first('done'),
      'ProcessWrap to disappear after the helper exited',
    );
    assert.equal(noWrap.kind, 'no-process-wrap', 'helper exited and ProcessWrap cleared before close');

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
