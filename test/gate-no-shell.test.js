// Tests for issue #78 (CodeQL js/shell-command-injection-from-environment alerts on
// test/fixtures/run/runs.js start() and test/helpers/template-place.js startOwned()).
// Written before the implementation from the requirement and public interfaces only.
//
// Seams:
// - start() of test/fixtures/run/runs.js, including the existing FIXTURE_GUARD_HOLD seam
//   (test/fixtures/run-helpers/holds-guard.js) used in test/run-helpers.test.js.
// - makeTemplatePlace(t).startOwned() of test/helpers/template-place.js (no extra hooks).
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { start } from './fixtures/run/runs.js';
import { makeTemplatePlace } from './helpers/template-place.js';
import { groupEnds, noted, onStop } from './helpers/waiting.js';
import { atEnd, temporaryFolder, until } from './helpers/world.js';

const execFileAsync = promisify(execFile);
const RUNS_URL = pathToFileURL(fileURLToPath(new URL('./fixtures/run/runs.js', import.meta.url))).href;
const HOLDS_GUARD = pathToFileURL(fileURLToPath(new URL('./fixtures/run-helpers/holds-guard.js', import.meta.url))).href;
const SHELL_NAMES = new Set(['sh', 'bash', 'dash', 'zsh', 'ash', 'ksh', 'csh', 'tcsh']);
const SHELL_CMD_RE = /^(?:\/(?:usr\/)?(?:local\/)?bin\/)?(?:sh|bash|dash|zsh|ash|ksh|csh|tcsh)(?:\s|$)/;

const shQuote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`;

// Track per-test temporary roots and writer fds so SIGTERM/SIGINT leaves nothing behind.
const activeRoots = new Set();
const activeFds = new Set();

function closeFdQuietly(fd) {
  try {
    fs.closeSync(fd);
  } catch {} // already closed (EBADF)
}

function removeOwnedRoot(root) {
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  } catch {} // best-effort synchronous cleanup
}

function installInterruptCleanup() {
  // Ensure waiting.js registers its SIGTERM/SIGINT handler first so all child/group kills
  // in atStop run BEFORE we close pipe writers and remove owned temporary roots.
  onStop(() => {})();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const cleanup = () => {
      for (const fd of [...activeFds]) {
        activeFds.delete(fd);
        closeFdQuietly(fd);
      }
      for (const root of [...activeRoots]) {
        activeRoots.delete(root);
        removeOwnedRoot(root);
      }
      process.removeListener(signal, cleanup);
      process.kill(process.pid, signal);
    };
    process.on(signal, cleanup);
  }
}

installInterruptCleanup();

/**
 * Creates a short-named owned temporary root and directs process.env.TMPDIR into it for the
 * lifetime of the test so folders created by helpers live inside one root removed on normal
 * teardown (atEnd, LIFO so last) and on SIGTERM/SIGINT.
 */
function makeOwnedRoot(t) {
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'g-'));
  activeRoots.add(root);
  const hadTmpdir = Object.prototype.hasOwnProperty.call(process.env, 'TMPDIR');
  const prevTmpdir = process.env.TMPDIR;
  process.env.TMPDIR = root;
  atEnd(t, () => {
    if (hadTmpdir) process.env.TMPDIR = prevTmpdir;
    else delete process.env.TMPDIR;
    activeRoots.delete(root);
    removeOwnedRoot(root);
  });
  return root;
}

function isThere(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH' || error.code === 'EPERM') return false;
    throw error;
  }
}

function killPid(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {} // already gone
}

function endsAnyway(t, group) {
  const end = () => {
    try {
      process.kill(-group, 'SIGKILL');
    } catch {} // already gone
  };
  const disarm = onStop(end);
  atEnd(t, () => {
    disarm();
    end();
  });
}

async function psField(field, pid) {
  const { stdout } = await execFileAsync('ps', ['-ww', '-o', `${field}=`, '-p', String(pid)]);
  return stdout.trim();
}

async function psCommAndCommand(pid) {
  const [comm, command] = await Promise.all([psField('comm', pid), psField('command', pid)]);
  return { comm, command };
}

async function ownPipe(t, folder, name) {
  const pipe = path.join(folder, name);
  await execFileAsync('mkfifo', [pipe]);
  const both = fs.openSync(pipe, 'r+');
  const fd = fs.openSync(pipe, fs.constants.O_WRONLY);
  fs.closeSync(both);
  activeFds.add(fd);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    activeFds.delete(fd);
    closeFdQuietly(fd);
  };
  const disarm = onStop(close);
  atEnd(t, () => {
    disarm();
    close();
  });
  return { pipe, fd, close };
}

/**
 * Spawns a tiny node --test child that calls start(t, options) with FIXTURE_GUARD_HOLD active,
 * mirroring the existing test/run-helpers.test.js seam without adding any new fixture file.
 */
function startRunOwner(t, marks, holdPipe, startOptions) {
  const script = `
    import { test } from 'node:test';
    import fs from 'node:fs';
    import path from 'node:path';
    import { start } from ${JSON.stringify(RUNS_URL)};

    // Exit promptly if the parent test process vanishes, then release stdin so the owner exits naturally.
    const onParentEnd = () => process.exit(1);
    process.stdin.on('end', onParentEnd);
    process.stdin.resume();

    test('holds start() guard', async (t) => {
      try {
        const it = await start(t, ${JSON.stringify(startOptions)});
        const ended = await it.end();
        const target = path.join(${JSON.stringify(marks)}, 'owner-done.json');
        fs.writeFileSync(target + '.part', JSON.stringify({ runPid: it.run.pid, code: ended.code, signal: ended.signal }));
        fs.renameSync(target + '.part', target);
      } finally {
        process.stdin.off('end', onParentEnd);
        process.stdin.pause();
        process.stdin.unref();
      }
    });
  `;
  const env = {
    ...process.env,
    TMPDIR: marks,
    FIXTURE_MARKS: marks,
    NODE_OPTIONS: `--import=${HOLDS_GUARD}`,
    FIXTURE_GUARD_HOLD: holdPipe,
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.CODESPACES_FOR_ORCA_NOTES;

  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let said = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', (chunk) => (said += chunk));
  }
  let exit = null;
  const closed = new Promise((resolve) => child.once('close', (code, signal) => resolve((exit = { code, signal }))));
  const kill = () => killPid(child.pid);
  const disarm = onStop(kill);
  atEnd(t, () => {
    disarm();
    child.stdin.destroy();
    kill();
  });

  const marked = (name) => path.join(marks, `${name}.json`);
  const waitFor = async (name) => {
    await until(() => fs.existsSync(marked(name)) || exit !== null, `mark ${name} or owner exit`);
    assert.ok(fs.existsSync(marked(name)), `owner marked ${name} before ending (${JSON.stringify(exit)}):\n${said}`);
    return JSON.parse(fs.readFileSync(marked(name), 'utf8'));
  };
  return { child, marked, waitFor, closed, getSaid: () => said };
}

function writeRecorderScript(file) {
  fs.writeFileSync(
    file,
    `import fs from 'node:fs';
const [outFile, argv0, ...args] = process.argv.slice(2);
const payload = { pid: process.pid, argv0, args, cwd: process.cwd() };
fs.writeFileSync(outFile + '.part', JSON.stringify(payload));
fs.renameSync(outFile + '.part', outFile);
const code = Number(process.env.FIXTURE_EXIT_CODE ?? '0');
if (process.env.FIXTURE_WAIT_STDIN === '1') {
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(code));
} else {
  process.exit(code);
}
`,
  );
}

function writeShellWrapper(file, recorderFile, outFile) {
  const body = `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(recorderFile)} ${shQuote(outFile)} "$0" "$@"\n`;
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function waitForClose(child, what) {
  return noted(
    new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      child.once('error', onError);
      child.once('close', (code, signal) => {
        child.removeListener('error', onError);
        resolve({ code, signal });
      });
    }),
    what,
  );
}

function waitForJson(file, exitState, what) {
  return until(() => fs.existsSync(file) || exitState() !== null, what).then(() => {
    assert.ok(fs.existsSync(file), `expected ${what} (${file}) before exit ${JSON.stringify(exitState())}`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  });
}

// AC1: start() with shell: null and direct: true must not invoke a shell as its gate process.
test('AC1: start() with shell: null and direct: true does not invoke a shell as its gate process', async (t) => {
  makeOwnedRoot(t);
  const marks = await temporaryFolder(t);
  const hold = await ownPipe(t, await temporaryFolder(t), 'guard-hold');
  const target = path.join(marks, 'pass.test.js');
  fs.writeFileSync(
    target,
    `import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
test('marks ran', () => {
  const held = JSON.parse(fs.readFileSync(path.join(${JSON.stringify(marks)}, 'guard-held.json'), 'utf8'));
  const armed = fs.existsSync(path.join(${JSON.stringify(marks)}, 'guard-' + held.group + '.json'));
  const out = path.join(${JSON.stringify(marks)}, 'ran.json');
  fs.writeFileSync(out + '.part', JSON.stringify({ group: held.group, guardArmed: armed }));
  fs.renameSync(out + '.part', out);
});
`,
  );

  const owner = startRunOwner(t, marks, hold.pipe, { args: [target], direct: true, marks });
  const { pid: guardPid, group } = await owner.waitFor('guard-held');
  endsAnyway(t, group);
  atEnd(t, () => killPid(guardPid));

  const { comm, command } = await psCommAndCommand(group);
  const commBase = path.basename(comm);
  assert.equal(fs.existsSync(owner.marked('ran')), false, 'target must not run while guard is still held');
  assert.equal(
    SHELL_NAMES.has(commBase) || SHELL_CMD_RE.test(command),
    false,
    `start() with shell: null and direct: true must not use a shell gate process, saw comm=${JSON.stringify(comm)} command=${JSON.stringify(command)}`,
  );

  fs.writeSync(hold.fd, 'g');
  const ran = await owner.waitFor('ran');
  assert.deepEqual(ran, { group, guardArmed: true });
  const done = await owner.waitFor('owner-done');
  assert.deepEqual(done, { runPid: group, code: 0, signal: null });
  await noted(owner.closed, 'owner exit');
  await groupEnds(group, `run group ${group} to end`);
});

// AC1: start() with shell: null and direct: false must not invoke a shell as its gate process.
test('AC1: start() with shell: null and direct: false does not invoke a shell as its gate process', async (t) => {
  makeOwnedRoot(t);
  const marks = await temporaryFolder(t);
  const hold = await ownPipe(t, await temporaryFolder(t), 'guard-hold');
  const target = path.join(marks, 'pass.test.js');
  fs.writeFileSync(
    target,
    `import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
test('marks ran', () => {
  const held = JSON.parse(fs.readFileSync(path.join(${JSON.stringify(marks)}, 'guard-held.json'), 'utf8'));
  const armed = fs.existsSync(path.join(${JSON.stringify(marks)}, 'guard-' + held.group + '.json'));
  const out = path.join(${JSON.stringify(marks)}, 'ran.json');
  fs.writeFileSync(out + '.part', JSON.stringify({ group: held.group, guardArmed: armed }));
  fs.renameSync(out + '.part', out);
});
`,
  );

  const owner = startRunOwner(t, marks, hold.pipe, { args: [target], direct: false, marks });
  const { pid: guardPid, group } = await owner.waitFor('guard-held');
  endsAnyway(t, group);
  atEnd(t, () => killPid(guardPid));

  const { comm, command } = await psCommAndCommand(group);
  const commBase = path.basename(comm);
  assert.equal(fs.existsSync(owner.marked('ran')), false, 'target must not run while guard is still held');
  assert.equal(
    SHELL_NAMES.has(commBase) || SHELL_CMD_RE.test(command),
    false,
    `start() with shell: null and direct: false must not use a shell gate process, saw comm=${JSON.stringify(comm)} command=${JSON.stringify(command)}`,
  );

  fs.writeSync(hold.fd, 'g');
  const ran = await owner.waitFor('ran');
  assert.deepEqual(ran, { group, guardArmed: true });
  const done = await owner.waitFor('owner-done');
  assert.deepEqual(done, { runPid: group, code: 0, signal: null });
  await noted(owner.closed, 'owner exit');
  await groupEnds(group, `run group ${group} to end`);
});

// AC2: start() with shell: null handles paths and arguments with spaces and shell metacharacters verbatim,
// preserving guard-arming order, PID/PGID identity, and cleanup when the run ends.
test('AC2: start() with shell: null preserves metacharacter paths and args verbatim with guard order, PID/PGID, and cleanup', async (t) => {
  makeOwnedRoot(t);
  const folder = await temporaryFolder(t);
  const marks = await temporaryFolder(t);
  const hold = await ownPipe(t, await temporaryFolder(t), 'run-hold');
  const markerName = 'shell-ran-start';
  const marker = path.join(folder, markerName);
  const weirdDir = path.join(folder, `dir with spaces $FIXTURE_SENTINEL \`echo pwned\` 'sq' "dq" ; $(touch ${markerName})`);
  fs.mkdirSync(weirdDir, { recursive: true });
  const weirdFile = path.join(weirdDir, 'check.test.js');
  const testOut = path.join(marks, 'test-ran.json');
  const argMarkerName = 'shell-ran-arg';
  const argMarker = path.join(folder, argMarkerName);
  const testName = `plain 'sq' "dq" ; \`id\` $FIXTURE_SENTINEL $(touch ${argMarkerName})`;

  fs.writeFileSync(
    weirdFile,
    `import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
test(${JSON.stringify(testName)}, () => {
  const marks = ${JSON.stringify(marks)};
  const guardFile = path.join(marks, 'guard-' + process.ppid + '.json');
  const guardArmed = fs.existsSync(guardFile);
  // Open the reader before publishing readiness; the parent already holds the writer.
  const fd = fs.openSync(${JSON.stringify(hold.pipe)}, fs.constants.O_RDONLY);
  const out = ${JSON.stringify(testOut)};
  fs.writeFileSync(out + '.part', JSON.stringify({
    parentPid: process.ppid,
    filePath: fileURLToPath(import.meta.url),
    guardArmed,
    sentinel: process.env.FIXTURE_SENTINEL,
  }));
  fs.renameSync(out + '.part', out);
  fs.readSync(fd, Buffer.alloc(1));
  fs.closeSync(fd);
});
`,
  );

  // Match the literal test name via regex (escaping only regex metacharacters while keeping shell metacharacters raw).
  const patternArg = `--test-name-pattern=^${testName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
  const started = await start(t, {
    args: [patternArg, weirdFile],
    direct: true,
    cwd: folder,
    marks,
    env: { FIXTURE_SENTINEL: 'EXPANDED' },
  });
  endsAnyway(t, started.run.pid);

  const { 'test-ran': seen } = await started.marked('test-ran');
  const pgid = Number(await psField('pgid', started.run.pid));

  assert.equal(seen.filePath, weirdFile, 'test file path with metacharacters arrived verbatim');
  assert.equal(seen.sentinel, 'EXPANDED', 'env var was forwarded without expanding it inside the path');
  assert.equal(seen.parentPid, started.run.pid, 'test runner parent PID equals run.pid');
  assert.equal(pgid, started.run.pid, 'run PGID equals run.pid');
  assert.equal(seen.guardArmed, true, 'guard was already armed when target started');
  assert.equal(fs.existsSync(marker), false, 'no shell command substitution marker was created from path');
  assert.equal(fs.existsSync(argMarker), false, 'no shell command substitution marker was created from arg');

  fs.writeSync(hold.fd, 'g');
  const ended = await started.end();
  assert.deepEqual({ code: ended.code, signal: ended.signal }, { code: 0, signal: null }, `stderr:\n${ended.stderr}`);
  await groupEnds(started.run.pid, `run group ${started.run.pid} to end`);
});

// AC3: startOwned() handles an executable path containing spaces and shell metacharacters with args = [].
test('AC3: startOwned() executes a metacharacter command path with args = [] without shell interpretation', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const markerName = 'shell-ran-empty-args';
  const marker = place.at(markerName);
  const weirdDir = place.at(`bin $FIXTURE_SENTINEL \`echo pwned\` 'sq' "dq" ; $(touch ${markerName})`);
  fs.mkdirSync(weirdDir, { recursive: true });
  const weirdCmd = path.join(weirdDir, `tool 'a' "b" $FIXTURE_SENTINEL`);
  const recorder = place.at('recorder.js');
  const outFile = place.at('recorded.json');
  writeRecorderScript(recorder);
  writeShellWrapper(weirdCmd, recorder, outFile);

  const { child, done } = place.startOwned(weirdCmd, [], {
    cwd: place.root,
    env: { ...place.env, FIXTURE_SENTINEL: 'EXPANDED' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned metacharacter command with args=[]');
  assert.deepEqual(ended, { code: 0, signal: null });

  const recorded = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(recorded.argv0, weirdCmd, 'executable path arrives verbatim without expansion');
  assert.deepEqual(recorded.args, [], 'args remain empty');
  assert.equal(recorded.pid, child.pid, 'target PID equals child.pid');
  assert.equal(fs.existsSync(marker), false, 'no shell command substitution marker was created');
});

// AC3: startOwned() handles executable path and multiple arguments containing spaces and shell metacharacters verbatim.
test('AC3: startOwned() preserves executable path and multiple metacharacter arguments verbatim', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const markerCmdName = 'shell-ran-cmd';
  const markerArgName = 'shell-ran-arg';
  const markerCmd = place.at(markerCmdName);
  const markerArg = place.at(markerArgName);
  const weirdDir = place.at(`dir $FIXTURE_SENTINEL \`id\` 'sq' "dq" ; $(touch ${markerCmdName})`);
  fs.mkdirSync(weirdDir, { recursive: true });
  const weirdCmd = path.join(weirdDir, 'multi-arg-tool');
  const recorder = place.at('recorder.js');
  const outFile = place.at('recorded.json');
  writeRecorderScript(recorder);
  writeShellWrapper(weirdCmd, recorder, outFile);

  const weirdArgs = [
    'plain arg with spaces',
    '$FIXTURE_SENTINEL',
    '`echo backticks`',
    "single 'quotes' inside",
    'double "quotes" inside',
    `semi; $(touch ${markerArgName})`,
    'glob * ? [a-z] \\slash',
  ];

  const { child, done } = place.startOwned(weirdCmd, weirdArgs, {
    cwd: place.root,
    env: { ...place.env, FIXTURE_SENTINEL: 'EXPANDED' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned metacharacter command and args');
  assert.deepEqual(ended, { code: 0, signal: null });

  const recorded = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(recorded.argv0, weirdCmd, 'command path arrives verbatim');
  assert.deepEqual(recorded.args, weirdArgs, 'every argument arrives verbatim');
  assert.equal(fs.existsSync(markerCmd), false, 'command path metacharacters were not interpreted');
  assert.equal(fs.existsSync(markerArg), false, 'argument metacharacters were not interpreted');
});

// AC4: startOwned() resolves a bare command name via options.env.PATH containing spaces and metacharacters.
test('AC4: startOwned() resolves a bare command via options.env.PATH containing spaces and metacharacters', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const markerName = 'shell-ran-path';
  const marker = place.at(markerName);
  const weirdPathDir = place.at(`path dir $FIXTURE_SENTINEL \`id\` 'sq' "dq" ; $(touch ${markerName})`);
  fs.mkdirSync(weirdPathDir, { recursive: true });
  const bareName = 'issue-78-bare-cmd';
  const fullCmd = path.join(weirdPathDir, bareName);
  const recorder = place.at('recorder.js');
  const outFile = place.at('recorded.json');
  writeRecorderScript(recorder);
  writeShellWrapper(fullCmd, recorder, outFile);

  const arg = 'hello $FIXTURE_SENTINEL world';
  const { child, done } = place.startOwned(bareName, [arg], {
    cwd: place.root,
    env: {
      ...place.env,
      PATH: `${weirdPathDir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      FIXTURE_SENTINEL: 'EXPANDED',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned bare command via PATH');
  assert.deepEqual(ended, { code: 0, signal: null });

  const recorded = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(recorded.argv0, fullCmd, 'bare command resolved through options.env.PATH');
  assert.deepEqual(recorded.args, [arg], 'argument arrived verbatim');
  assert.equal(fs.existsSync(marker), false, 'PATH directory metacharacters were not interpreted');
});

// AC4: startOwned() preserves target PID and PGID equality with child.pid.
test('AC4: startOwned() preserves target PID and PGID equality with child.pid', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const recorder = place.at('recorder.js');
  const outFile = place.at('recorded.json');
  writeRecorderScript(recorder);

  const { child, done } = place.startOwned(process.execPath, [recorder, outFile, 'node'], {
    env: { ...place.env, FIXTURE_WAIT_STDIN: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  let exit = null;
  const closed = waitForClose(child, 'startOwned pid/pgid target').then((result) => (exit = result));

  const recorded = await waitForJson(outFile, () => exit, 'target pid record');
  const pgid = Number(await psField('pgid', recorded.pid));
  assert.equal(recorded.pid, child.pid, 'target PID equals child.pid');
  assert.equal(pgid, child.pid, 'target PGID equals child.pid');

  child.stdin.end();
  assert.deepEqual(await closed, { code: 0, signal: null });
});

// AC4: startOwned() closes fd 3 so the gate pipe is not leaked to the exec'd target.
// Use /bin/sh directly because Node's own runtime opens an internal FIFO on fd 3.
test('AC4: startOwned() closes fd 3 before execing the target', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const checkFd = place.at('check-fd3.sh');
  const outFile = place.at('fd3.txt');
  fs.writeFileSync(
    checkFd,
    `#!/bin/sh
# Subshell keeps a bad-fd redirection error on special built-in ':' from aborting POSIX dash.
if (: <&1) 2>/dev/null; then fd1=open; else fd1=closed; fi
if (: <&3) 2>/dev/null; then fd3=open; else fd3=closed; fi
printf 'fd1=%s\\nfd3=%s\\n' "$fd1" "$fd3" > ${shQuote(outFile)}
`,
    { mode: 0o755 },
  );

  const { child, done } = place.startOwned(checkFd, [], {
    env: place.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned fd 3 check target');
  assert.deepEqual(ended, { code: 0, signal: null });

  const recorded = fs.readFileSync(outFile, 'utf8').trim();
  assert.equal(recorded, 'fd1=open\nfd3=closed', 'contrast: fd 1 is open while gate pipe fd 3 is closed');
});

// AC4: startOwned() exits with code 127 when a bare target command does not exist.
test('AC4: startOwned() exits with code 127 when a bare target command does not exist', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const { child, done } = place.startOwned('definitely-no-such-command-issue-78', [], {
    env: place.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned missing bare command');
  assert.deepEqual(ended, { code: 127, signal: null }, 'expected exit 127 for missing bare command');
});

// AC4: startOwned() exits with code 127 when an absolute target path does not exist.
test('AC4: startOwned() exits with code 127 when an absolute target path does not exist', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const { child, done } = place.startOwned(place.at('does-not-exist-command'), [], {
    env: place.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  atEnd(t, done);
  const ended = await waitForClose(child, 'startOwned missing absolute path');
  assert.deepEqual(ended, { code: 127, signal: null }, 'expected exit 127 for missing absolute path');
});

// AC4: startOwned() forwards exit codes 0 and 42 verbatim.
test('AC4: startOwned() forwards exit codes 0 and 42 verbatim', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const recorder = place.at('recorder.js');
  writeRecorderScript(recorder);

  for (const expected of [0, 42]) {
    const outFile = place.at(`exit-${expected}.json`);
    const { child, done } = place.startOwned(process.execPath, [recorder, outFile, 'node'], {
      env: { ...place.env, FIXTURE_EXIT_CODE: String(expected) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    atEnd(t, done);
    const ended = await waitForClose(child, `startOwned exit code ${expected}`);
    assert.deepEqual(ended, { code: expected, signal: null }, `expected exit code ${expected}`);
  }
});

// AC4: startOwned() done() terminates the whole process group with no lingering processes.
test('AC4: startOwned() done() terminates the process group including grandchild processes', async (t) => {
  makeOwnedRoot(t);
  const place = await makeTemplatePlace(t);
  const readyFile = place.at('group-ready.json');
  const script = place.at('spawns-grandchild.js');
  fs.writeFileSync(
    script,
    `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
const payload = { leaderPid: process.pid, grandchildPid: grandchild.pid };
fs.writeFileSync(${JSON.stringify(readyFile)} + '.part', JSON.stringify(payload));
fs.renameSync(${JSON.stringify(readyFile)} + '.part', ${JSON.stringify(readyFile)});
setInterval(() => {}, 1 << 30);
`,
  );

  const { child, done } = place.startOwned(process.execPath, [script], {
    env: place.env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  endsAnyway(t, child.pid);
  let exit = null;
  const closed = waitForClose(child, 'startOwned group leader').then((result) => (exit = result));

  const { leaderPid, grandchildPid } = await waitForJson(readyFile, () => exit, 'leader and grandchild pids');
  assert.equal(leaderPid, child.pid, 'leader PID equals child.pid');
  assert.equal(isThere(leaderPid), true, 'leader is alive before done()');
  assert.equal(isThere(grandchildPid), true, 'grandchild is alive before done()');

  done();
  await closed;
  await groupEnds(child.pid, `owned process group ${child.pid} to end`);
  await until(() => !isThere(grandchildPid), `grandchild ${grandchildPid} to be gone after done()`);
  assert.equal(isThere(leaderPid), false, 'leader is gone after done()');
  assert.equal(isThere(grandchildPid), false, 'grandchild is gone after done()');
});
