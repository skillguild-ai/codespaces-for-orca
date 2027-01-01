// Issue 67: place.stop() must terminate all tracked process groups and PIDs using kill(0) BEFORE calling process
// listing (everyProcess), so a failing process listing (for example sandbox /bin/ps EPERM) cannot skip killing
// detached setsid/sudo sessions or other tracked background processes.
// Seam: place.stop({ listProcesses }) replaces the default process listing for that call.
// Every liveness check uses process.kill(pid, 0) / process.kill(-pgid, 0) directly (never /bin/ps or pgrep), and every
// readiness wait uses explicit PID files and until(...) with no fixed sleeps. Cleanup for every spawned PID and
// process group is registered via onStop and atEnd after makeTemplatePlace(t) so nothing leaks on failure or SIGINT/SIGTERM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTemplatePlace, onSystem } from './helpers/template-place.js';
import { endsWithTheRun, onStop } from './helpers/waiting.js';
import { atEnd, until } from './helpers/world.js';

/** Probes a PID (positive) or process group (negative) strictly via kill(0). */
function probeSignal(target) {
  try {
    process.kill(target, 0);
    return 'alive';
  } catch (error) {
    if (error.code === 'ESRCH') return 'ESRCH';
    return error.code || 'unknown';
  }
}

/** Reads all positive integer PIDs recorded in a tracking file (empty array if the file does not exist yet). */
function readPids(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  return text
    .split(/\s+/)
    .filter((token) => /^\d+$/.test(token))
    .map(Number)
    .filter((pid) => pid > 0);
}

/** Registers synchronous SIGTERM/SIGINT (onStop) and LIFO test teardown (atEnd) cleanup for a PID and its group. */
function trackPid(t, pid) {
  const end = () => {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // Already gone, or not a process group leader.
      }
    }
  };
  const disarm = onStop(end);
  atEnd(t, end);
  return () => {
    disarm();
    end();
  };
}

/** Creates an Error with code EPERM simulating a denied process listing (/bin/ps EPERM). */
function makeEpermError(message) {
  const error = new Error(message);
  error.code = 'EPERM';
  return error;
}

/** Waits until `file` contains a PID not in `seen`, or `exited()` becomes true; returns the new PID or null. */
async function waitForNewPid(file, seen, what, exited = () => false) {
  let found = null;
  await until(() => {
    const fresh = readPids(file).find((pid) => !seen.has(pid));
    if (fresh !== undefined) {
      found = fresh;
      return true;
    }
    return exited();
  }, what);
  return found;
}

/** Formats kill(0) results for every target of every tracked entry. */
function snapshotTargets(entries) {
  return entries.map(({ label, targets }) => ({
    label,
    states: targets.map((target) => ({ target, state: probeSignal(target) })),
  }));
}

/** Returns human-readable descriptions of any target whose kill(0) result was not ESRCH. */
function survivorsIn(snapshot) {
  const alive = [];
  for (const { label, states } of snapshot) {
    for (const { target, state } of states) {
      if (state !== 'ESRCH') {
        const kind = target < 0 ? `pgid ${-target}` : `pid ${target}`;
        alive.push(`${label} (${kind}: ${state})`);
      }
    }
  }
  return alive;
}

/** Starts all five tracked background process kinds, waits until each is recorded and alive, and registers cleanup. */
async function startAllTracked(t, place) {
  const sh = onSystem('sh');
  const sleep = place.SLEEP;
  const pidsFile = place.at('said', 'pids');
  const leftFile = place.at('said', 'left');
  const hangingFile = place.at('said', 'hanging');
  const entries = [];

  // (a) Detached setsid session started through the place's setsid stand-in (tracked in said/pids).
  const beforeSetsid = new Set(readPids(pidsFile));
  await place.ends(sh, ['-c', `setsid -f '${sleep}' 600 </dev/null >/dev/null 2>&1`], { env: place.env });
  const setsidPid = await waitForNewPid(pidsFile, beforeSetsid, 'setsid stand-in to record its PID in said/pids');
  assert.ok(setsidPid, 'setsid stand-in recorded a PID in said/pids');
  trackPid(t, setsidPid);
  await until(() => probeSignal(setsidPid) === 'alive' && probeSignal(-setsidPid) === 'alive', `setsid session ${setsidPid} to be alive`);
  entries.push({ label: 'setsid session (said/pids)', pid: setsidPid, targets: [setsidPid, -setsidPid] });

  // (b) sudo child process group started through the place's sudo stand-in (tracked in said/pids).
  const beforeSudo = new Set(readPids(pidsFile));
  const sudoLauncher = place.launch(sh, ['-c', `exec sudo '${sleep}' 600`], { env: place.env });
  endsWithTheRun(t, sudoLauncher.pid, atEnd);
  let sudoExited = false;
  sudoLauncher.ended.finally(() => {
    sudoExited = true;
  });
  const sudoPid = await waitForNewPid(pidsFile, beforeSudo, 'sudo stand-in to record its PID in said/pids', () => sudoExited);
  assert.ok(sudoPid, 'sudo stand-in recorded a PID in said/pids');
  trackPid(t, sudoPid);
  await until(() => probeSignal(sudoPid) === 'alive' && probeSignal(-sudoPid) === 'alive', `sudo process group ${sudoPid} to be alive`);
  entries.push({ label: 'sudo group (said/pids)', pid: sudoPid, targets: [sudoPid, -sudoPid] });

  // (c) Process group started directly via place.launch(...).
  const direct = place.launch(sleep, ['600']);
  endsWithTheRun(t, direct.pid, atEnd);
  await until(() => probeSignal(direct.pid) === 'alive' && probeSignal(-direct.pid) === 'alive', `launched process group ${direct.pid} to be alive`);
  entries.push({ label: 'place.launch group', pid: direct.pid, targets: [direct.pid, -direct.pid] });

  // (d) Detached single background process left via place.LEAVES (tracked in said/left).
  const beforeLeft = new Set(readPids(leftFile));
  await place.ends(sh, ['-c', place.LEAVES], { env: place.env });
  const leftPid = await waitForNewPid(leftFile, beforeLeft, 'place.LEAVES to record its PID in said/left');
  assert.ok(leftPid, 'place.LEAVES recorded a PID in said/left');
  trackPid(t, leftPid);
  assert.equal(probeSignal(leftPid), 'alive', `left process ${leftPid} (said/left) is alive before stop()`);
  entries.push({ label: 'place.LEAVES process (said/left)', pid: leftPid, targets: [leftPid] });

  // (e) Single background process recorded via place.HANG (tracked in said/hanging), independent of place.launch.
  const beforeHanging = new Set(readPids(hangingFile));
  await place.ends(sh, ['-c', `'${sh}' -c "$1" </dev/null >/dev/null 2>&1 &`, 'sh', place.HANG], { env: place.env });
  const hangPid = await waitForNewPid(hangingFile, beforeHanging, 'place.HANG to record its PID in said/hanging');
  assert.ok(hangPid, 'place.HANG recorded a PID in said/hanging');
  trackPid(t, hangPid);
  assert.equal(probeSignal(hangPid), 'alive', `hanging process ${hangPid} (said/hanging) is alive before stop()`);
  entries.push({ label: 'place.HANG process (said/hanging)', pid: hangPid, targets: [hangPid] });

  // Confirm all five tracked targets are alive right before stop() is invoked.
  const beforeStop = snapshotTargets(entries);
  for (const { label, states } of beforeStop) {
    for (const { target, state } of states) {
      assert.equal(state, 'alive', `${label} (${target < 0 ? `pgid ${-target}` : `pid ${target}`}) must be alive before stop()`);
    }
  }
  return entries;
}

test('place.stop({ listProcesses }) with async EPERM rejection calls listProcesses, kills all tracked processes/groups first, and rejects with EPERM', async (t) => {
  const place = await makeTemplatePlace(t);
  const entries = await startAllTracked(t, place);

  const injected = makeEpermError('EPERM: simulated /bin/ps denied (async)');
  const calls = [];
  const listProcesses = async (mark) => {
    calls.push({ mark, snapshot: snapshotTargets(entries) });
    throw injected;
  };

  await assert.rejects(
    () => place.stop({ listProcesses }),
    (error) => {
      assert.equal(error, injected, 'stop() must reject with the injected EPERM error');
      assert.equal(error.code, 'EPERM', 'rejected error code must be EPERM');
      return true;
    },
  );

  assert.ok(calls.length >= 1, 'stop() must invoke the injected listProcesses at least once');
  for (const call of calls) {
    assert.ok(typeof call.mark === 'string' && call.mark.length > 0, `listProcesses must receive a non-empty string mark, got ${JSON.stringify(call.mark)}`);
  }

  const survivorsAtListing = survivorsIn(calls[0].snapshot);
  assert.deepEqual(
    survivorsAtListing,
    [],
    `tracked processes/groups were still alive when listProcesses was called: ${survivorsAtListing.join(', ')}`,
  );

  const survivorsAfterReject = survivorsIn(snapshotTargets(entries));
  assert.deepEqual(
    survivorsAfterReject,
    [],
    `tracked processes/groups survived after stop() rejected with EPERM: ${survivorsAfterReject.join(', ')}`,
  );
});

test('place.stop({ listProcesses }) with synchronous EPERM throw calls listProcesses, kills all tracked processes/groups first, and rejects with EPERM', async (t) => {
  const place = await makeTemplatePlace(t);
  const entries = await startAllTracked(t, place);

  const injected = makeEpermError('EPERM: simulated /bin/ps denied (sync)');
  const calls = [];
  const listProcesses = (mark) => {
    calls.push({ mark, snapshot: snapshotTargets(entries) });
    throw injected;
  };

  await assert.rejects(
    () => place.stop({ listProcesses }),
    (error) => {
      assert.equal(error, injected, 'stop() must reject with the synchronously thrown EPERM error');
      assert.equal(error.code, 'EPERM', 'rejected error code must be EPERM');
      return true;
    },
  );

  assert.ok(calls.length >= 1, 'stop() must invoke the injected listProcesses at least once');
  for (const call of calls) {
    assert.ok(typeof call.mark === 'string' && call.mark.length > 0, `listProcesses must receive a non-empty string mark, got ${JSON.stringify(call.mark)}`);
  }

  const survivorsAtListing = survivorsIn(calls[0].snapshot);
  assert.deepEqual(
    survivorsAtListing,
    [],
    `tracked processes/groups were still alive when synchronous listProcesses threw: ${survivorsAtListing.join(', ')}`,
  );

  const survivorsAfterReject = survivorsIn(snapshotTargets(entries));
  assert.deepEqual(
    survivorsAfterReject,
    [],
    `tracked processes/groups survived after synchronous listProcesses threw EPERM: ${survivorsAfterReject.join(', ')}`,
  );
});

test('place.stop() without listProcesses resolves cleanly and terminates all tracked processes/groups', async (t) => {
  const place = await makeTemplatePlace(t);
  const entries = await startAllTracked(t, place);

  await place.stop();

  const survivors = survivorsIn(snapshotTargets(entries));
  assert.deepEqual(
    survivors,
    [],
    `tracked processes/groups survived default place.stop(): ${survivors.join(', ')}`,
  );
});
