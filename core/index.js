// The core: what the plugin does with Codespaces, as plain functions. The worker, the tool server
// and the panel all call these.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { checkAccess } from './access.js';
import { waysToAccess } from './access-ways.js';
import { botTools, giveTools, takeTools } from './bot-tools.js';
import { nameBot } from './bots.js';
import { openCaller } from './caller.js';
import { checkCodespace } from './check.js';
import { openConnection, WAY_ERRORS } from './connection.js';
import { lookAtCopy, openCopies, showCopy, writeCopy } from './copy.js';
import { createCodespace } from './create.js';
import { deleteCodespace, planDelete } from './delete.js';
import { desktopPassword, openDesktop, showPassword } from './desktop.js';
import { PluginError } from './errors.js';
import { openForwards } from './forward.js';
import { openGh, signedInHosts } from './gh.js';
import { DEFAULT_HOST, openHost } from './host.js';
import { openNews, openUnreadable } from './news.js';
import { newConnections } from './notice.js';
import { isStopped, noteState, onTime, sizesOf } from './on-time.js';
import { openProject } from './open-project.js';
import { openOrca } from './orca.js';
import { countOn, hostRecords, overview, yeses } from './overview.js';
import { draftPlan, planHost } from './plan.js';
import { checkPorts, closePorts } from './ports.js';
import { goOn, keepUp, startCodespace, stopCodespace } from './power.js';
import { priceOf } from './prices.js';
import { openRecords, recordHosts, recordsDirectory } from './records.js';
import { openRounds } from './rounds.js';
import { openSettings } from './settings.js';
import { openSignIn, signIns, tryAgent } from './sign-ins.js';
import { changeSize, draftSize } from './size.js';
import { openStore } from './store.js';
import { keepLauncher } from './tool-launcher.js';
import { mustUsePlanHost } from './two-steps.js';

export function createCore({
  recordsDir = join(homedir(), '.codespaces-for-orca'),
  gh: command = 'gh',
  orca: orcaCommand = 'orca',
  ssh = 'ssh',
  sshConfig,
  now = () => new Date(),
  wait = sleep,
  // The clock by which the locks of the records give up: see takeLock. Only a test gives one.
  lockClock,
  // The times and the clock of the ways to the desktop: see openForwards. Only a test gives them.
  forwardTimes,
  forwardClock,
} = {}) {
  const orca = openOrca(orcaCommand);
  const plans = openStore(join(recordsDir, 'plans'), (plan, id) => plan?.id === id && typeof plan.status === 'string');
  const copies = openCopies(recordsDir);
  const connectionTo = (host) => [ssh, host, 'bash', '-ls'];
  const hostSetting = openHost(recordsDir);
  const scopes = new Map();
  let desktopEnded;

  function forHost(githubHost) {
    if (!scopes.has(githubHost)) {
      const scope = openScopedCore({ recordsDir, command, orca, ssh, sshConfig, now, wait, lockClock, forwardTimes, forwardClock, plans, copies, connectionTo }, githubHost);
      scope.forwards.onEnd((event) => desktopEnded?.(event));
      scopes.set(githubHost, scope);
    }
    return scopes.get(githubHost);
  }

  const shared = {
    now,
    connectionTo,
    caller: openCaller(orca),
    bots: () => orca.bots(),
    showPanel: () => orca.openPanel('codespaces-for-orca', 'codespaces'),
    onDesktopEnd: (listener) => (desktopEnded = listener),
    async closeDesktops() {
      await Promise.all([...scopes.values()].map(({ forwards }) => forwards.close()));
    },
    keepLauncher: (options) => keepLauncher(recordsDir, options),
    // Every host shares the installed copy of the script.
    renewConnectionScript: () => forHost(DEFAULT_HOST).connection.renew(),
    githubHost: () => hostSetting.read(),
    setHost: (githubHost) => hostSetting.write(githubHost),
    hosts: () => withHost(async (scope) => ({
      githubHost: scope.githubHost,
      hosts: await signedInHosts(command, { now, githubHost: scope.githubHost }),
    })),
  };

  // The tool server and the watch loop can make several calls as one operation.
  async function withHost(work) {
    const githubHost = await hostSetting.read();
    const { actions, connection, settings } = forHost(githubHost);
    return work({ ...shared, ...actions, connection, settings, githubHost });
  }

  const { actions, connection, settings } = forHost(DEFAULT_HOST);
  const bind = (methods, select) => Object.fromEntries(
    Object.keys(methods).map((method) => [method, (...args) => withHost((scope) => select(scope)[method](...args))]),
  );
  return {
    ...shared,
    ...bind(actions, (scope) => scope),
    connection: bind(connection, (scope) => scope.connection),
    settings: bind(settings, (scope) => scope.settings),
    withHost,
  };
}

function openScopedCore({ recordsDir, command, orca, ssh, sshConfig, now, wait, lockClock, forwardTimes, forwardClock, plans, copies, connectionTo }, githubHost) {
  const dir = recordsDirectory(recordsDir, githubHost);
  const gh = openGh(command, githubHost);
  const records = openRecords(recordsDir, now, lockClock, githubHost);
  const { forPlan, ...settings } = openSettings({ recordsDir, gh, records, now, githubHost });
  const draft = async (wish) => draftPlan({ gh, orca, githubHost }, wish, await forPlan(wish?.settings), now());
  const connection = openConnection({ dir: recordsDir, gh: command, sshConfig, githubHost });
  // Only for its locks: see core/power.js.
  const orders = openStore(join(dir, 'orders'), () => false);
  const unreadable = openUnreadable(dir);
  const forwards = openForwards({ dir, ssh, times: forwardTimes, clock: forwardClock });
  const core = { recordsDir, githubHost, gh, orca, records, unreadable, plans, copies, orders, connection, connectionTo, forwards, now, wait, draft, show, entry, list };
  core.closePorts = (name) => closePorts(core, name);
  core.checkWay = checkWay;

  // Keeps a draft, so that a yes can name it, and gives it without the plugin's own notes on it.
  async function show(plan) {
    const { status, given, kind, githubHost, ...rest } = await plans.hold(plan.id, 1_000, (file) => file.write(plan));
    return rest;
  }

  // One Codespace as GitHub reports it, with what the plugin knows of it. Notes in the record what
  // was seen. `made` are the plans that led to a creation.
  async function entry(codespace, made) {
    const { id, name, display_name: displayName, state } = codespace;
    const plan = made.find((one) => one.name === name || one.displayName === displayName);
    const { status, record } = await records.read(id);
    const seen = status === 'ok' ? await note(record, codespace) : null;
    const { machine, nextMachine } = sizesOf(seen, codespace);
    return {
      id,
      name,
      displayName,
      repository: codespace.repository?.full_name ?? null,
      branch: codespace.git_status?.ref ?? null,
      payer: codespace.billable_owner?.login ?? null,
      state,
      stopped: isStopped(state),
      machine,
      nextMachine,
      price: priceOf(machine?.cores),
      deletesAt: isStopped(state) ? utc(codespace.retention_expires_at) : null,
      kind: record?.kind ?? null,
      bot: record?.noBot ? null : (record?.bot ?? null),
      madeByPlugin: status !== 'missing' || plan !== undefined,
      record: status,
      unfinishedPlan: plan && plan.status !== 'made' ? plan.id : null,
      on: status === 'missing' && !plan ? null : onTime(seen?.on, state),
      lastSeenOnAt: seen?.lastSeenOnAt ?? null,
      lastUsedAt: utc(codespace.last_used_at),
    };
  }

  // A look must give its answer also when the note cannot be written now.
  async function note(record, codespace) {
    const at = now();
    try {
      // A record that was deleted meanwhile is null here: this fails, and nothing is written.
      return await records.change(
        record.id,
        (current) => ({ ...current, ...noteState(current, codespace, at) }),
        { waitMs: 1_000 },
      );
    } catch {
      return { ...record, ...noteState(record, codespace, at) };
    }
  }

  async function plansWithCreation() {
    const read = await Promise.all((await plans.keys()).map((id) => plans.read(id)));
    return read
      .filter(({ value: plan }) => plan && planHost(plan) === githubHost && (plan.kind ?? 'create') === 'create' && ['sent', 'made'].includes(plan.status))
      .map(({ value }) => value);
  }

  async function list() {
    const [codespaces, made] = await Promise.all([gh.codespaces(), plansWithCreation()]);
    return Promise.all(codespaces.map((codespace) => entry(codespace, made)));
  }

  // The name of the host in Orca for a new entry. It has the random part of the display name.
  const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const hostName = ({ name, displayName }) => `codespace-${plain(displayName ?? '') || plain(name)}`;

  // Refuses when another entry of the person changes the way to the Codespace, or when nobody can tell, because then
  // no connection would work. What is wrong stands in the record, and the person is told.
  // For a record that cannot be read the way is shut too (spec time-and-cost, "Stopped stays stopped").
  async function checkWay(id, options) {
    if ((await records.read(id)).status === 'unreadable') return connection.shut(id);
    const error = await connection.check(id, options).then(() => null, (error) => error);
    if (!error || error.brief) await noteWay(id, error?.brief).catch(() => {}); // the next look does it
    if (WAY_ERRORS.includes(error?.code)) throw error;
  }

  async function noteWay(id, text) {
    const { record } = await records.read(id);
    if (!record || record.wayChanged?.text === text) return;
    const wayChanged = (before) => text && { at: before?.at ?? now().toISOString(), text };
    await records.mustChange(record, (current) => ({ ...current, wayChanged: wayChanged(current.wayChanged) }), { waitMs: 1_000 });
  }

  // The entry with which Orca connects. One that is there keeps its name, because Orca knows it by that.
  async function connect({ id, name, displayName }, options) {
    const host = (await connection.host(id)) ?? hostName({ name, displayName });
    return connection.add({ ...options, id, name, host });
  }

  async function refuseInactive(name) {
    for (const host of await recordHosts(recordsDir)) {
      if (host === githubHost || !(await openRecords(recordsDir, now, lockClock, host).named(name))) continue;
      // If both hosts have a record with that name, the active host is the one the person selected.
      if (await records.named(name)) return;
      throw new PluginError('other-host', {
        what: `The Codespace ${name} belongs to ${host}.`,
        state: 'This call did nothing.',
        next: 'Ask the person to switch the GitHub host in the Codespaces panel, then try again.',
        githubHost: host,
      });
    }
  }

  const actions = {
    plan: async (wish) => show(await draft(wish)),
    create: (order) => createCodespace(core, order),
    planSize: async (name, wish) => show(await draftSize(core, name, wish)),
    changeSize: (order) => changeSize(core, order),
    planDelete: (name, options) => planDelete(core, name, options),
    delete: (order) => deleteCodespace(core, order),

    list,

    async look(name) {
      const [codespace, made] = await Promise.all([gh.codespace(name), plansWithCreation()]);
      return entry(codespace, made);
    },

    // The same with the whole record, for the tools: whose it is, and more to tell. Never show the words of a yes.
    async facts(name) {
      await refuseInactive(name);
      const codespace = await gh.codespace(name);
      return { entry: await entry(codespace, await plansWithCreation()), ...(await records.read(codespace.id)) };
    },
    recordOf: (id) => records.read(id),
    recordNamed: (name) => records.named(name),

    // What a plan or a shown copy is for. One that is not there or damaged counts as a creation, which refuses it.
    async planKind(id) {
      if (!/^[0-9a-f]{16}$/.test(id)) return { kind: 'create' };
      const { value: plan } = await plans.read(id);
      if (plan) {
        mustUsePlanHost(githubHost, plan);
        return { kind: plan.kind ?? 'create', codespace: plan.codespace, isGone: plan.status === 'gone' || plan.looked === 'gone' };
      }
      const { status, value: copy } = await copies.read(id);
      if (copy) mustUsePlanHost(githubHost, copy);
      return { kind: status === 'missing' ? 'create' : 'template' };
    },

    connect,

    stop: (name, options) => stopCodespace(core, name, options),
    start: (name) => startCodespace(core, name),
    goOn: (nameOrId, options) => goOn(core, nameOrId, options),
    round: openRounds(core),
    nameBot: (name, wish) => nameBot(core, name, wish),
    tellNews: openNews(core),

    newConnections: (options) => newConnections(core, options),
    closePorts: core.closePorts,
    checkPorts: (options) => checkPorts(core, options),
    check: (name, options) => checkCodespace(core, name, options),
    async waysToAccess(repository, options) {
      if (options?.name !== undefined) await refuseInactive(options.name);
      return waysToAccess(core, repository, options);
    },
    checkAccess: (name, repository, options) => checkAccess(core, name, repository, options),
    signIns: (name, options) => signIns(core, name, options),
    openSignIn: (name, options) => openSignIn(core, name, options),
    tryAgent: (name, options) => tryAgent(core, name, options),

    // Only for the panel, when the person clicks. No agent gets the password (spec agent-tools).
    overview: (outcomes) => overview(core, outcomes),
    yeses: () => yeses(core),
    openProject: (name) => openProject(core, name),
    // An entry that is there stays as it is. With one that is not clear the start refuses, and says what to do.
    async startWithEntry(name) {
      const codespace = await gh.codespace(name);
      await records.mustRead(codespace);
      const hasEntry = await connection.host(codespace.id).catch(() => true);
      if (!hasEntry) await connect({ id: codespace.id, name, displayName: codespace.display_name });
      return startCodespace(core, name);
    },
    openDesktop: (name, options) => openDesktop(core, name, options),
    desktopPassword: (name, options) => desktopPassword(core, name, options),
    showPassword: (name) => showPassword(core, name),
    countOn: () => countOn(core),
    hostRecords: () => hostRecords(core),
    botTools: (id) => botTools(core, id),
    giveTools: (id) => giveTools(core, id),
    takeTools: (id) => takeTools(core, id),

    lookAtCopy: (place) => lookAtCopy(gh, place, githubHost),
    showCopy: (wish) => showCopy(core, wish),
    writeCopy: (order) => writeCopy(core, order),
  };
  return {
    actions,
    connection,
    forwards,
    settings: {
      ...settings,
      async of(name) {
        await refuseInactive(name);
        return settings.of(name);
      },
      async change(name, change) {
        const answer = await settings.change(name, change);
        const notice = await keepUp(core, answer.id);
        return notice ? { ...answer, notices: [...answer.notices, notice] } : answer;
      },
    },
  };
}

const utc = (time) => (time ? new Date(time).toISOString() : null);
