// The worker's part of the panel and of the status bar item. What the panel asks for goes to the core, with
// the click of the person as their yes.
import { errorOf } from './errors.js';
import { clean, cut, shortName } from './foreign-text.js';

const ITEM = 'codespaces';

// ---- What goes to the panel

// All of it goes through here, because names and errors hold words of others. Orca leaves a title of more than
// 1024 characters out, and with it the reason of a failure.
const TEXT_LIMIT = 1_000;
const AS_IT_IS = ['key', 'id', 'address', 'password'];
const OUR_LINKS = /(https:\/\/(?:github\.com\/codespaces|www\.githubstatus\.com|cli\.github\.com)(?=[.,;:)]*(?:\s|$)))/;
const cleaned = (text) => text.split(OUR_LINKS).map((part, i) => (i % 2 ? part : clean(part))).join('');
function forPanel(value) {
  if (typeof value === 'string') return cut(cleaned(value), TEXT_LIMIT);
  if (Array.isArray(value)) return value.map(forPanel);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([field, inner]) => [field, AS_IT_IS.includes(field) ? inner : forPanel(inner)]));
}
// The first of these names of which something is left.
const nameFor = (...names) => names.map((name) => shortName(name ?? '').trim()).find(Boolean);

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
  let shown = 0; // as in orca-plugin.json
  let trouble;

  async function count() {
    try {
      const on = await core.countOn();
      if (on !== shown) await orca.host.call('statusBar.update', { id: ITEM, ...wordsOf(on) });
      shown = on;
      trouble = undefined;
    } catch (error) {
      // The same trouble each minute is one line.
      const text = `The number of Codespaces could not be shown: ${error?.message ?? error}`;
      if (text !== trouble) log(text);
      trouble = text;
    }
  }

  const post = (event, payload) => orca.panels?.post(event, forPanel(payload));

  // It can take minutes, and Orca lets a panel wait for two at most.
  function begin({ name, what, despite }) {
    if (!Object.hasOwn(ACTS, what) || busy.has(name)) return { begun: false };
    busy.set(name, what);
    outcomes.delete(name);
    const done = ({ address, ...said }) => {
      busy.delete(name);
      const outcome = { what, notices: [], ...said };
      if (outcome.notices.length || said.error || said.agents) outcomes.set(name, { ...outcome, at: new Date().toISOString() });
      post('acted', { name, ...outcome, ...(address && { address }) });
      return count();
    };
    (async () => ACTS[what](core, { name, despite }))()
      .then(({ notices, address }) => ({ notices: textsOf(notices), address }), (error) => ({ ...failed(error), notices: textsOf(error.notices) }))
      .then(done)
      .catch((error) => log(`The panel did not hear what became of a click: ${error?.message ?? error}`));
    return { begun: true };
  }

  const handle = (name, work) =>
    orca.panels?.handle(name, async (input) => {
      try {
        return forPanel(await work(input ?? {}));
      } catch (error) {
        return forPanel({ error: forPerson(error) });
      }
    });
  handle('overview', async () => {
    const asked = Object.fromEntries(outcomes);
    const answer = await core.overview(asked);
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

function wordsOf(on) {
  const what = on === 0 ? 'No Codespace' : `${on} Codespace${on === 1 ? '' : 's'}`;
  return { text: `${what} on`, tooltip: `Codespaces for Orca: ${on === 0 ? 'no Codespace is' : `${what} ${on === 1 ? 'is' : 'are'}`} on` };
}
