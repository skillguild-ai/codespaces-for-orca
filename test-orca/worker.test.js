// Run by `orca plugin test .`, not by `npm test`: it needs the test kit that Orca ships.
// Orca's own mock host refuses what Orca refuses: a capability that the manifest does not ask
// for, an unknown method, wrong params. The behaviour itself is tested in test/worker.test.js.
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as main from '../worker.mjs';

// The worker writes the launcher of the tool server into the home folder when it starts. Here that is an
// empty one, so that nothing reaches the real folder of whoever runs this.
const realHome = process.env.HOME;
let home;
beforeEach(() => {
  home = mkdtempSync(join(realpathSync(tmpdir()), 'codespaces-for-orca-home-'));
  process.env.HOME = home;
});
afterEach(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  rmSync(home, { recursive: true, force: true });
});

async function startOn(platform, host) {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
  try {
    const worker = await mountWorker(main, { host });
    await worker.deactivate(); // resolves when every host call has answered
    return worker;
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
  }
}

test('Orca accepts every call of the worker, and its storage keeps the notice from coming twice', async () => {
  assert.equal(homedir(), home, 'the worker is about to work in the home folder of this test');
  const first = await startOn('linux', mockHost());
  assert.ok(existsSync(join(home, '.codespaces-for-orca', 'bin', 'tools.sh')), 'the launcher was written there');
  assert.deepEqual(first.refusals, []);
  assert.equal(first.host.callsOf('notifications.show').length, 1);

  const second = await startOn('linux', mockHost({ storage: first.host.data().storage }));
  assert.deepEqual(second.refusals, []);
  assert.deepEqual(second.host.callsOf('notifications.show'), []);

  const mac = await startOn('darwin', mockHost());
  assert.deepEqual(mac.refusals, []);
  assert.deepEqual(mac.host.callsOf('notifications.show'), []);
});
