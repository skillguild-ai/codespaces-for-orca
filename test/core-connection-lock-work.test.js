import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { openConnection } from '../core/connection.js';
import { PluginError } from '../core/errors.js';

const originalPath = process.env.PATH ?? '';
const tempDirs = new Set();
let signalHandlersInstalled = false;
let handlingSignal = false;

function removeDirSync(dir) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      if (error?.code !== 'ENOTEMPTY' && error?.code !== 'EBUSY' && error?.code !== 'EPERM') {
        return false;
      }
    }
  }
  return !fs.existsSync(dir);
}

function cleanupTempDirsSync() {
  for (const dir of [...tempDirs]) {
    if (removeDirSync(dir)) {
      tempDirs.delete(dir);
    }
  }
}

function installSignalHandlers() {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  process.prependListener('exit', cleanupTempDirsSync);
  for (const signal of ['SIGTERM', 'SIGINT']) {
    const exitCode = signal === 'SIGINT' ? 130 : 143;
    // Stay registered (not `once`) so a forwarded second signal from `node --test`
    // cannot restore SIG_DFL and terminate the worker mid-cleanup.
    process.prependListener(signal, () => {
      if (handlingSignal) return;
      handlingSignal = true;
      process.env.PATH = originalPath;
      cleanupTempDirsSync();
      if (process.listenerCount(signal) === 1) {
        process.exit(exitCode);
      }
    });
  }
}

function resolveOnPath(command, searchPath) {
  for (const entry of searchPath.split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) continue;
    const candidate = path.join(entry, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep searching PATH entries.
    }
  }
  throw new Error(`Could not locate executable "${command}" on PATH: ${searchPath}`);
}

const realCksum = resolveOnPath('cksum', originalPath);
const realSsh = resolveOnPath('ssh', originalPath);
const realSed = resolveOnPath('sed', originalPath);
const realMktemp = resolveOnPath('mktemp', originalPath);

const shQuote = (word) => `'${word.replaceAll("'", "'\\''")}'`;
const sshConfigQuote = (value) => `"${value.replaceAll('%', '%%').replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

function writeLoggingWrapper(binDir, tool, realBin, logDir, { eventLog = null } = {}) {
  const template = path.join(logDir, 'call.XXXXXX');
  const eventSnippet =
    eventLog && tool === 'ssh'
      ? `skip_event=0
prev=''
last=''
for arg in "$@"; do
  if [ "$prev" = "-F" ] && [ "$arg" = "none" ]; then
    skip_event=1
  fi
  prev="$arg"
  last="$arg"
done
if [ "$skip_event" -eq 0 ] && [ -n "$last" ]; then
  printf 'ssh-start:%s\\n' "$last" >> ${shQuote(eventLog)}
fi
`
      : '';
  const script = `#!/bin/sh
${eventSnippet}entry=$(${shQuote(realMktemp)} ${shQuote(template)})
{
  printf '{"tool":%s,"args":[' ${shQuote(JSON.stringify(tool))}
  sep=''
  for arg in "$@"; do
    esc=$(printf '%s' "$arg" | ${shQuote(realSed)} 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g')
    printf '%s"%s"' "$sep" "$esc"
    sep=','
  done
  printf ']}\\n'
} > "$entry"
exec ${shQuote(realBin)} "$@"
`;
  fs.writeFileSync(path.join(binDir, tool), script, { mode: 0o755 });
}

function cksumOf(file) {
  const out = execFileSync(realCksum, [file], { encoding: 'utf8' });
  const match = /^\d+ \d+/.exec(out);
  assert.ok(match, `expected cksum output for ${file}, got ${JSON.stringify(out)}`);
  return match[0];
}

const expectedMark = (sshConfig, sum) => `${path.resolve(sshConfig)}\n${sum}\n`;

function readLog(logDir) {
  if (!fs.existsSync(logDir)) return [];
  return fs
    .readdirSync(logDir)
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(logDir, name), 'utf8')));
}

function makeFixture(t, { initialConfig = '# Personal SSH config\n', trackEvents = false } = {}) {
  installSignalHandlers();
  const base = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'cs-lock-'));
  tempDirs.add(root);

  const dir = path.join(root, 'records');
  const binDir = path.join(root, 'bin');
  const logDir = path.join(root, 'command-logs');
  const gh = path.join(root, 'gh');
  const sshConfig = path.join(root, 'ssh-config');
  const eventLog = trackEvents ? path.join(root, 'events.log') : null;

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(gh, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(sshConfig, initialConfig, { mode: 0o600 });

  writeLoggingWrapper(binDir, 'cksum', realCksum, logDir);
  writeLoggingWrapper(binDir, 'ssh', realSsh, logDir, { eventLog });

  const priorPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${originalPath}`;

  t.after(() => {
    process.env.PATH = priorPath;
    if (tempDirs.has(root) && removeDirSync(root)) {
      tempDirs.delete(root);
    }
  });

  const conn = (githubHost) => openConnection({ dir, gh, sshConfig, ...(githubHost ? { githubHost } : {}) });
  const clearLog = () => {
    for (const name of fs.readdirSync(logDir)) {
      fs.rmSync(path.join(logDir, name), { force: true });
    }
    if (eventLog) fs.rmSync(eventLog, { force: true });
  };
  const calls = () => readLog(logDir);
  const callsOf = (tool) => calls().filter((entry) => entry.tool === tool);
  const events = () =>
    eventLog && fs.existsSync(eventLog)
      ? fs.readFileSync(eventLog, 'utf8').split('\n').filter(Boolean)
      : [];
  const markPath = (id, githubHost = 'github.com') =>
    githubHost === 'github.com' ? path.join(dir, `${id}.checked`) : path.join(dir, 'hosts', githubHost, `${id}.checked`);

  return { root, dir, gh, sshConfig, logDir, eventLog, conn, clearLog, calls, callsOf, events, markPath };
}

describe('connection lock-hold subprocess work and re-check correctness', { concurrency: false }, () => {
  test('removing one of three Codespaces skips the removed block and limits cksum calls', async (t) => {
    const f = makeFixture(t);
    const publicConn = f.conn();

    await publicConn.add({ id: 101, name: 'many-1-x5v7wq9r', host: 'cs-many-1' });
    await publicConn.add({ id: 102, name: 'many-2-x5v7wq9r', host: 'cs-many-2' });
    await publicConn.add({ id: 103, name: 'many-3-x5v7wq9r', host: 'cs-many-3' });

    const preSum = cksumOf(f.sshConfig);
    for (const id of [101, 102, 103]) {
      assert.equal(fs.readFileSync(f.markPath(id), 'utf8'), expectedMark(f.sshConfig, preSum));
    }

    f.clearLog();
    assert.deepEqual(await publicConn.remove(101), { removed: true });

    const cksumCalls = f.callsOf('cksum');
    const sshCalls = f.callsOf('ssh');
    const finalSum = cksumOf(f.sshConfig);

    assert.ok(cksumCalls.length <= 4, `expected at most 4 cksum calls on remove(101), got ${cksumCalls.length}`);
    assert.equal(
      sshCalls.some((entry) => entry.args.includes('cs-many-1')),
      false,
      `expected no ssh call for removed host cs-many-1, got ${JSON.stringify(sshCalls)}`,
    );
    assert.equal(fs.existsSync(f.markPath(101)), false);
    assert.equal(fs.readFileSync(f.markPath(102), 'utf8'), expectedMark(f.sshConfig, finalSum));
    assert.equal(fs.readFileSync(f.markPath(103), 'utf8'), expectedMark(f.sshConfig, finalSum));
  });

  test('removing the last remaining Codespace runs no ssh calls and at most two cksum calls', async (t) => {
    const f = makeFixture(t);
    const publicConn = f.conn();

    await publicConn.add({ id: 101, name: 'many-1-x5v7wq9r', host: 'cs-many-1' });
    await publicConn.add({ id: 102, name: 'many-2-x5v7wq9r', host: 'cs-many-2' });
    await publicConn.add({ id: 103, name: 'many-3-x5v7wq9r', host: 'cs-many-3' });
    await publicConn.remove(101);
    await publicConn.remove(102);

    const preSum = cksumOf(f.sshConfig);
    assert.equal(fs.readFileSync(f.markPath(103), 'utf8'), expectedMark(f.sshConfig, preSum));

    f.clearLog();
    assert.deepEqual(await publicConn.remove(103), { removed: true });

    const cksumCalls = f.callsOf('cksum');
    const sshCalls = f.callsOf('ssh');

    assert.ok(cksumCalls.length <= 2, `expected at most 2 cksum calls removing last block, got ${cksumCalls.length}`);
    assert.equal(sshCalls.length, 0, `expected 0 ssh calls removing last block, got ${JSON.stringify(sshCalls)}`);
    assert.equal(fs.existsSync(f.markPath(103)), false);
  });

  test('adding a third Codespace invokes cksum at most five times and marks all three', async (t) => {
    const f = makeFixture(t);
    const publicConn = f.conn();

    await publicConn.add({ id: 101, name: 'many-1-x5v7wq9r', host: 'cs-many-1' });
    await publicConn.add({ id: 102, name: 'many-2-x5v7wq9r', host: 'cs-many-2' });

    const preSum = cksumOf(f.sshConfig);
    assert.equal(fs.readFileSync(f.markPath(101), 'utf8'), expectedMark(f.sshConfig, preSum));
    assert.equal(fs.readFileSync(f.markPath(102), 'utf8'), expectedMark(f.sshConfig, preSum));

    f.clearLog();
    await publicConn.add({ id: 103, name: 'many-3-x5v7wq9r', host: 'cs-many-3' });

    const cksumCalls = f.callsOf('cksum');
    const finalSum = cksumOf(f.sshConfig);

    assert.ok(cksumCalls.length <= 5, `expected at most 5 cksum calls on add(103), got ${cksumCalls.length}`);
    for (const id of [101, 102, 103]) {
      assert.equal(fs.readFileSync(f.markPath(id), 'utf8'), expectedMark(f.sshConfig, finalSum));
    }
  });

  test('removing enterprise Codespace with same numeric ID only re-checks github.com sibling', async (t) => {
    const gheHost = 'example.ghe.com';
    const f = makeFixture(t);
    const publicConn = f.conn();
    const gheConn = f.conn(gheHost);

    await publicConn.add({ id: 101, name: 'public-x5v7wq9r', host: 'cs-public' });
    await gheConn.add({ id: 101, name: 'ghe-x5v7wq9r', host: 'cs-ghe' });

    const preSum = cksumOf(f.sshConfig);
    assert.equal(fs.readFileSync(f.markPath(101), 'utf8'), expectedMark(f.sshConfig, preSum));
    assert.equal(fs.readFileSync(f.markPath(101, gheHost), 'utf8'), expectedMark(f.sshConfig, preSum));

    f.clearLog();
    assert.deepEqual(await gheConn.remove(101), { removed: true });

    const sshCalls = f.callsOf('ssh');
    const finalSum = cksumOf(f.sshConfig);

    assert.equal(fs.existsSync(f.markPath(101, gheHost)), false);
    assert.equal(fs.readFileSync(f.markPath(101), 'utf8'), expectedMark(f.sshConfig, finalSum));
    assert.equal(
      sshCalls.some((entry) => entry.args.includes('cs-public')),
      true,
      `expected ssh call for surviving host cs-public, got ${JSON.stringify(sshCalls)}`,
    );
    assert.equal(
      sshCalls.some((entry) => entry.args.includes('cs-ghe')),
      false,
      `expected no ssh call for removed host cs-ghe, got ${JSON.stringify(sshCalls)}`,
    );
  });

  test('concurrent modification during Match exec does not leave a stale check mark', async (t) => {
    const f = makeFixture(t);
    const flagFile = path.join(f.root, 'mutated');
    const staleSumFile = path.join(f.root, 'stale-sum');
    const mutateScript = path.join(f.root, 'mutate.sh');

    fs.writeFileSync(
      mutateScript,
      `#!/bin/sh
if [ ! -e ${shQuote(flagFile)} ]; then
  : > ${shQuote(flagFile)}
  ${shQuote(realCksum)} ${shQuote(f.sshConfig)} > ${shQuote(staleSumFile)}
  printf '# from-other\\n' >> ${shQuote(f.sshConfig)}
fi
exit 1
`,
      { mode: 0o755 },
    );

    fs.writeFileSync(
      f.sshConfig,
      `Match exec ${sshConfigQuote(`/bin/sh ${shQuote(mutateScript)}`)}\n# End match\n`,
      { mode: 0o600 },
    );

    await f.conn().add({ id: 101, name: 'match-x5v7wq9r', host: 'cs-match' });

    assert.equal(fs.existsSync(flagFile), true, 'expected Match exec to run during ssh -G');
    assert.ok(fs.readFileSync(f.sshConfig, 'utf8').includes('# from-other\n'));

    const staleSum = /^\d+ \d+/.exec(fs.readFileSync(staleSumFile, 'utf8'))?.[0];
    assert.ok(staleSum, 'expected stale pre-mutation checksum to be captured');
    const finalSum = cksumOf(f.sshConfig);
    assert.notEqual(staleSum, finalSum);

    assert.equal(
      fs.existsSync(f.markPath(101)),
      false,
      'expected no check mark after concurrent modification during Match exec',
    );
  });

  test('surviving host Match exec mutation completes before target host ssh check starts', async (t) => {
    const f = makeFixture(t, { trackEvents: true });
    const publicConn = f.conn();
    const includedConfig = path.join(f.root, 'included.conf');
    const armFile = path.join(f.root, 'armed');
    const flagFile = path.join(f.root, 'mutated');
    const hookScript = path.join(f.root, 'hook.sh');

    fs.writeFileSync(includedConfig, '# harmless\n', { mode: 0o600 });
    fs.writeFileSync(
      hookScript,
      `#!/bin/sh
if [ -e ${shQuote(armFile)} ] && [ ! -e ${shQuote(flagFile)} ]; then
  : > ${shQuote(flagFile)}
  printf 'cs-one-hook-enter\\n' >> ${shQuote(f.eventLog)}
  printf '  RemoteForward 9000 localhost:9000\\n' >> ${shQuote(includedConfig)}
  printf 'cs-one-hook-exit\\n' >> ${shQuote(f.eventLog)}
fi
exit 1
`,
      { mode: 0o755 },
    );

    fs.writeFileSync(
      f.sshConfig,
      `Match host cs-one exec ${sshConfigQuote(`/bin/sh ${shQuote(hookScript)}`)}\nHost cs-two\n  Include ${sshConfigQuote(includedConfig)}\n`,
      { mode: 0o600 },
    );

    await publicConn.add({ id: 101, name: 'one-x5v7wq9r', host: 'cs-one' });
    const preSum = cksumOf(f.sshConfig);
    assert.equal(fs.readFileSync(f.markPath(101), 'utf8'), expectedMark(f.sshConfig, preSum));
    assert.equal(fs.existsSync(flagFile), false);

    fs.writeFileSync(armFile, '');
    f.clearLog();

    await assert.rejects(
      () => publicConn.add({ id: 102, name: 'two-x5v7wq9r', host: 'cs-two' }),
      (error) => {
        assert.ok(error instanceof PluginError);
        assert.equal(error.code, 'settings-differ');
        return true;
      },
    );

    const finalConfig = fs.readFileSync(f.sshConfig, 'utf8');
    assert.doesNotMatch(finalConfig, /^# (?:>>>|<<<) codespaces-for-orca 102(?:\s|$)/m);
    assert.equal(fs.existsSync(f.markPath(102)), false);
    assert.equal(fs.existsSync(flagFile), true, 'expected cs-one Match exec hook to run during add(102)');
    assert.ok(
      fs.readFileSync(includedConfig, 'utf8').includes('RemoteForward 9000 localhost:9000'),
      'expected cs-one Match exec hook to append RemoteForward to included.conf',
    );

    const eventLog = f.events();
    const exitedIdx = eventLog.indexOf('cs-one-hook-exit');
    const csTwoStartIdx = eventLog.indexOf('ssh-start:cs-two');
    assert.ok(
      exitedIdx >= 0 && csTwoStartIdx >= 0 && exitedIdx < csTwoStartIdx,
      `expected cs-one-hook-exit before first ssh-start:cs-two, got events: ${JSON.stringify(eventLog)}`,
    );
  });

  test('settings-differ rolls back added block, keeps user entry, and updates surviving mark', async (t) => {
    const f = makeFixture(t);
    const publicConn = f.conn();
    const userEntry = 'Host cs-bad\n  RemoteForward 9000 localhost:9000\n';

    await publicConn.add({ id: 101, name: 'good-x5v7wq9r', host: 'cs-good' });
    fs.appendFileSync(f.sshConfig, userEntry);
    await publicConn.check(101);

    await assert.rejects(
      () => publicConn.add({ id: 102, name: 'bad-x5v7wq9r', host: 'cs-bad' }),
      (error) => {
        assert.ok(error instanceof PluginError);
        assert.equal(error.code, 'settings-differ');
        return true;
      },
    );

    const finalConfig = fs.readFileSync(f.sshConfig, 'utf8');
    const finalSum = cksumOf(f.sshConfig);

    assert.equal(fs.existsSync(f.markPath(102)), false);
    assert.doesNotMatch(finalConfig, /^# (?:>>>|<<<) codespaces-for-orca 102(?:\s|$)/m);
    assert.ok(finalConfig.includes(userEntry));
    assert.equal(fs.readFileSync(f.markPath(101), 'utf8'), expectedMark(f.sshConfig, finalSum));
  });
});
