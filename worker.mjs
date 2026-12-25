// The plugin's worker. Orca runs it as long as the plugin is on, because the plugin has a
// status bar item. With nothing known yet, that item shows the text from orca-plugin.json.
//
// An unhandled rejection ends the worker, so every failed call to Orca is caught here.

import { setTimeout as sleep } from 'node:timers/promises';
import { createCore } from './core/index.js';
import { startNews } from './core/news.js';
import { startPanel } from './core/panel.js';
import { startRounds } from './core/rounds.js';
import { watch } from './core/watch.js';

const NOTICE_KEY = 'testedOnMacOSOnlyNotice';
// Orca ends a worker that takes 10 seconds to begin.
const BEGIN_MS = 5_000;
let ends = [];

export default async function activate(orca) {
  const core = createCore();
  const log = (text) => orca.log(text);
  let trouble;
  // The newest start serves all bots, so this copy writes the script once in any case, and tries until it did.
  let isWritten = false;
  const keepLauncher = async () => {
    try {
      await core.keepLauncher({ anew: !isWritten });
      isWritten = true;
      trouble = undefined;
    } catch (error) {
      // The same trouble each minute is one line.
      const text = `The start script of the tools for bots: ${error?.message ?? error}`;
      if (text !== trouble) log(text);
      trouble = text;
    }
  };
  ends = [watch({ core, host: orca.host, log }), startRounds({ core, log, alongside: keepLauncher }), startNews({ core, host: orca.host, log }), startPanel({ core, orca, log })];
  // What takes longer, such as the search for a program or a lock that another process holds, goes on without this.
  // The copy of the connection script is renewed here once, because with every Codespace off no check does it.
  await Promise.race([Promise.all([keepLauncher(), core.renewConnectionScript()]), sleep(BEGIN_MS, undefined, { ref: false })]);
  try {
    await sayOnceWhereItWasTested(orca);
  } catch (error) {
    orca.log(`The notice about the system failed, the next start tries again: ${error?.message ?? error}`);
  }
}

export async function deactivate() {
  await Promise.all(ends.map((end) => end()));
}

// Kept as said only when Orca delivered it. When the record cannot be read, nothing is said now.
async function sayOnceWhereItWasTested({ host }) {
  if (process.platform === 'darwin') return;
  const { value: said } = await host.call('storage.get', { key: NOTICE_KEY });
  if (said) return;
  const { delivered } = await host.call('notifications.show', {
    title: 'Tested on macOS only',
    body: 'This plugin was made and tested on macOS. On this system it may not work.',
  });
  if (delivered) await host.call('storage.set', { key: NOTICE_KEY, value: true });
}
