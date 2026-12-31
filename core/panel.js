// The worker's part of the panel and of the status bar item. What the panel asks for goes to the core, with
// the click of the person as their yes.
import { errorOf } from './errors.js';
import { clean, cut, shortName } from './foreign-text.js';
import { DEFAULT_HOST, isValidHost } from './host.js';

const ITEM = 'codespaces';

// ---- What goes to the panel

// All of it goes through here, because names and errors hold words of others. Orca leaves a title of more than
// 1024 characters out, and with it the reason of a failure.
const TEXT_LIMIT = 1_000;
const AS_IT_IS = ['key', 'id', 'address', 'password'];
const ourLinks = (githubHost = DEFAULT_HOST) =>
  new RegExp(`(https:\\/\\/(?:${RegExp.escape(githubHost)}\\/codespaces|www\\.githubstatus\\.com|cli\\.github\\.com)(?=[.,;:)]*(?:\\s|$)))`);
const cleaned = (text, githubHost) => text.split(ourLinks(githubHost)).map((part, i) => (i % 2 ? part : clean(part))).join('');
function forPanel(value, githubHost = DEFAULT_HOST) {
  if (typeof value === 'string') return cut(cleaned(value, githubHost), TEXT_LIMIT);
  if (Array.isArray(value)) return value.map((item) => forPanel(item, githubHost));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([field, inner]) => [field, AS_IT_IS.includes(field) ? inner : forPanel(inner, githubHost)]));
}
// The first of these names of which something is left.
const nameFor = (...names) => names.map((name) => shortName(name ?? '').trim()).find(Boolean);
const displayOf = (...names) => names.map((name) => (typeof name === 'string' ? clean(name).trim() : '')).find(Boolean);

// The core names the tools of the bots in its texts. A person in the panel has buttons.
const TOOL = /codespaces?_[a-z_]+/;
const WITH_TOOL = new RegExp(`,?(?::| with) ${TOOL.source}`, 'g');
const withoutTools = (text) =>
  text.replace(WITH_TOOL, '').split(/(?<=[.!?]) /).filter((sentence) => !TOOL.test(sentence)).join(' ');
function forPerson(error) {
  const [what, state, next] = ['what', 'state', 'next'].map((part) => withoutTools(errorOf(error)[part]));
  return { what: what || 'It did not work.', state, next: next || 'Try again in a moment, or ask your bot about it.' };
}

const textsOf = (notices = []) => notices.map(({ text }) => withoutTools(text));

// ---- What the panel asks for

const ACTS = {
  start: (core, { name }) => core.startWithEntry(name),
  stop: (core, { name, despite = [] }) => core.stop(name, { by: 'person', despite }),
  open: (core, { name }) => core.openProject(name),
  desktop: (core, { name }) => core.openDesktop(name),
};
const TOOLS = {
  look: (core, bot) => core.botTools(bot),
  give: (core, bot) => core.giveTools(bot),
  take: (core, bot) => core.takeTools(bot),
};

// Gives the function that ends it. An older Orca has no panels for a worker, and then there is only the item.
export function startPanel({ core, orca, log, everyMs = 60_000 }) {
  const busy = new Map();
  // What became of the last click at each Codespace. Orca closes a panel when another part of the sidebar is
  // shown, so the panel cannot keep it.
  const outcomes = new Map();
  // Display titles seen in overview for the active host, so busy-switch refusals match panel cards.
  const titles = new Map();
  let shown = { on: 0, githubHost: DEFAULT_HOST }; // as in orca-plugin.json
  let activeHost = DEFAULT_HOST;
  let hostGeneration = 0;
  let switching = false;
  let trouble;

  function rememberTitles(codespaces = []) {
    for (const { name, title } of codespaces) {
      const label = displayOf(title);
      if (label) titles.set(name, label);
      else titles.delete(name);
    }
  }

  async function readBar() {
    if (typeof core.withHost === 'function') {
      return core.withHost(async (scope) => ({ on: await scope.countOn(), githubHost: scope.githubHost }));
    }
    const [on, githubHost] = await Promise.all([
      core.countOn(),
      typeof core.githubHost === 'function' ? core.githubHost() : DEFAULT_HOST,
    ]);
    return { on, githubHost };
  }

  async function readHost() {
    if (typeof core.githubHost === 'function') {
      return core.githubHost().catch(() => activeHost);
    }
    return activeHost;
  }

  async function count() {
    try {
      const { on, githubHost } = await readBar();
      activeHost = githubHost;
      if (on !== shown.on || githubHost !== shown.githubHost) {
        await orca.host.call('statusBar.update', { id: ITEM, ...wordsOf(on, githubHost) });
      }
      shown = { on, githubHost };
      trouble = undefined;
    } catch (error) {
      // The same trouble each minute is one line.
      const text = `The number of Codespaces could not be shown: ${error?.message ?? error}`;
      if (text !== trouble) log(text);
      trouble = text;
    }
  }

  const post = (event, payload, githubHost = activeHost) => orca.panels?.post(event, forPanel(payload, githubHost));

  // It can take minutes, and Orca lets a panel wait for two at most.
  function begin({ name, what, despite }) {
    if (switching || !Object.hasOwn(ACTS, what) || busy.has(name)) return { begun: false };
    busy.set(name, what);
    outcomes.delete(name);
    const done = async ({ address, ...said }) => {
      busy.delete(name);
      const outcome = { what, notices: [], ...said };
      if (outcome.notices.length || said.error || said.agents) outcomes.set(name, { ...outcome, at: new Date().toISOString() });
      const host = await readHost();
      post('acted', { name, ...outcome, ...(address && { address }) }, host);
      return count();
    };
    (async () => ACTS[what](core, { name, despite }))()
      .then(({ notices, address }) => ({ notices: textsOf(notices), address }), (error) => ({ ...failed(error), notices: textsOf(error.notices) }))
      .then(done)
      .catch((error) => log(`The panel did not hear what became of a click: ${error?.message ?? error}`));
    return { begun: true };
  }

  async function switchHost({ githubHost: rawTarget }) {
    const target = typeof rawTarget === 'string' ? rawTarget.toLowerCase() : '';
    if (!isValidHost(target)) {
      return {
        error: {
          what: 'The GitHub host is invalid.',
          state: 'The GitHub host was not changed.',
          next: 'Choose github.com or a host of the form <name>.ghe.com.',
        },
      };
    }
    if (switching) {
      return {
        error: {
          what: 'A GitHub host switch is already under way.',
          state: 'The GitHub host was not changed.',
          next: 'Wait a moment and try again.',
        },
      };
    }
    switching = true;
    try {
      const readCurrent = async (scope) => {
        const currentHost = typeof scope.githubHost === 'string'
          ? scope.githubHost
          : ((await scope.githubHost?.()) ?? activeHost);
        if (target === currentHost) return { currentHost, same: true };
        const busyNames = [...busy.keys()];
        if (busyNames.length > 0) {
          const records = scope.hostRecords ? await scope.hostRecords().catch(() => []) : [];
          const recordTitles = new Map(records.map((rec) => [rec.name, rec.displayName]));
          const names = [...new Set(busyNames.map((name) => displayOf(titles.get(name), recordTitles.get(name), name)))];
          return {
            currentHost,
            error: {
              what: `Cannot switch GitHub host while work is under way for ${names.join(', ')}.`,
              state: `The GitHub host stayed ${currentHost}.`,
              next: 'Wait for the action to finish in the panel, then try switching again.',
            },
          };
        }
        const [list, records] = await Promise.all([
          scope.overview().catch(() => null),
          scope.hostRecords ? scope.hostRecords() : [],
        ]);
        return { currentHost, same: false, list, records };
      };
      const check = typeof core.withHost === 'function'
        ? await core.withHost(readCurrent)
        : await readCurrent(core);
      if (check.error) return { error: check.error };
      if (check.same) return { githubHost: check.currentHost };

      const liveTitles = new Map((check.list?.codespaces ?? []).map((cs) => [cs.name, cs.title]));
      const blocking = new Map();
      for (const cs of check.list?.codespaces ?? []) {
        if (cs.state !== 'off') blocking.set(cs.name, displayOf(cs.title, cs.name));
      }
      for (const rec of check.records ?? []) {
        if (rec.status !== 'ok' || rec.power !== 'off' || Boolean(rec.order)) {
          const key = rec.name || String(rec.id);
          if (!blocking.has(key)) {
            blocking.set(key, displayOf(liveTitles.get(key), rec.displayName, rec.name, String(rec.id)));
          }
        }
      }
      if (blocking.size > 0) {
        const names = [...new Set(blocking.values())];
        const verb = names.length === 1 ? 'is' : 'are';
        return {
          error: {
            what: `Cannot switch GitHub host while ${names.join(', ')} ${verb} on, starting, stopping, or not known on ${check.currentHost}.`,
            state: `The GitHub host stayed ${check.currentHost}.`,
            next: 'Stop them first in the panel (or wait for any start or stop to finish), then try switching again.',
          },
        };
      }
      await core.closeDesktops();
      const switched = await core.setHost(target);
      outcomes.clear();
      titles.clear();
      hostGeneration += 1;
      activeHost = switched;
      await count();
      return { githubHost: switched };
    } finally {
      switching = false;
    }
  }

  const handle = (name, work) =>
    orca.panels?.handle(name, async (input) => {
      try {
        const answer = await work(input ?? {});
        const host = typeof answer?.githubHost === 'string' ? answer.githubHost : await readHost();
        activeHost = host;
        return forPanel(answer, host);
      } catch (error) {
        const host = await readHost();
        return forPanel({ error: forPerson(error) }, host);
      }
    });
  handle('overview', async () => {
    const asked = Object.fromEntries(outcomes);
    const generation = hostGeneration;
    const answer = await core.overview(asked);
    if (generation === hostGeneration) rememberTitles(answer.codespaces);
    for (const { name, outcome } of answer.codespaces) {
      // Not one that came meanwhile.
      if (!outcome && outcomes.get(name) === asked[name]) outcomes.delete(name);
    }
    return { ...answer, busy: Object.fromEntries(busy) };
  });
  handle('act', begin);
  handle('dismiss', ({ name }) => {
    outcomes.delete(name);
    return { dismissed: true };
  });
  handle('password', async ({ name }) => ({ password: (await core.showPassword(name)).password }));
  handle('yeses', async () => ({ yeses: await core.yeses() }));
  handle('bots', async () => ({ bots: (await core.bots()).filter(({ server }) => !server).map(({ id, name }) => ({ id, name: nameFor(name, id) })) }));
  handle('tools', ({ bot, what }) => TOOLS[what](core, bot));
  handle('hosts', () => core.hosts());
  handle('switch-host', switchHost);
  core.onDesktopEnd(({ name }) => {
    try {
      post('desktop-ended', { name });
    } catch (error) {
      log(`The panel did not hear that the way to a desktop ended: ${error?.message ?? error}`);
    }
  });

  orca.commands?.register('show', async () => {
    try {
      await core.showPanel();
    } catch (error) {
      const { what, next } = forPanel(forPerson(error));
      log(`The panel could not be shown: ${what}`);
      await orca.host
        .call('notifications.show', { title: 'The panel could not be shown', body: `Open it in the right sidebar of Orca: the icon with the cloud. ${next}` })
        .catch(() => {});
    }
  });

  count();
  const timer = setInterval(count, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    return core.closeDesktops();
  };
}

// A stop that was refused because of agents at work is a question to the person, and no failure.
const failed = (error) =>
  error.code === 'agents-at-work' ? { agents: error.agents.map(({ key, name, tool }) => ({ key, name: nameFor(name, tool, 'an agent') })) } : { error: forPerson(error) };

function wordsOf(on, githubHost = DEFAULT_HOST) {
  const what = on === 0 ? 'No Codespace' : `${on} Codespace${on === 1 ? '' : 's'}`;
  const verb = on === 0 ? 'no Codespace is' : `${what} ${on === 1 ? 'is' : 'are'}`;
  if (githubHost === DEFAULT_HOST) return { text: `${what} on`, tooltip: `Codespaces for Orca: ${verb} on` };
  return { text: `${what} on · ${githubHost}`, tooltip: `Codespaces for Orca (${githubHost}): ${verb} on` };
}
