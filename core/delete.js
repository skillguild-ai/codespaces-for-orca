// Deletes a Codespace, after a yes to a plan that says what would be lost.
//
// The plan's file carries the state across processes:
//   shown   the person can still say yes
//   sent    the yes is given, and GitHub may have the order. Whoever finds it goes on
//   gone    GitHub says that the Codespace is gone; something here may be left to clear up
//   done    nothing is left
//   used    refused, or replaced by a new plan
import { randomBytes } from 'node:crypto';
import { checkCodespace } from './check.js';
import { WAY_ERRORS } from './connection.js';
import { PluginError } from './errors.js';
import { short } from './foreign-text.js';
import { hostLine, webUrl } from './host.js';
import { losses, lossText, nameOf, onlyThere } from './losses.js';
import { clock } from './on-time.js';
import { holdsUntil, planHost } from './plan.js';
import { codespaceOf, DELETED, holds, mustHold, PLAN_WAIT_MS, replace, sameAccount, withPlan } from './two-steps.js';

const LOOKS = 12;
const PAUSE_MS = 5_000;
const NOT_CLEAR = 'orca-host-not-clear';
const CHECK_FAILED = ['check-failed', 'check-timed-out', 'check-bad-answer', 'record-unreadable', ...WAY_ERRORS];

// ---- The first step: the plan

export async function planDelete(core, name, options) {
  const account = await core.gh.account();
  const { codespace, error } = await core.gh.codespace(name).then((codespace) => ({ codespace }), (error) => ({ error }));
  if (error && error.code !== 'not-found') throw error;

  const begun = await begunPlan(core, name, account, codespace);
  // While GitHub still has it, the old yes does not count without a new look: a new plan comes below.
  if (begun && (!codespace || codespace.state === DELETED)) {
    const { id, expiresAt, looked, look, lost, yes } = begun;
    return {
      id,
      expiresAt,
      account,
      codespace: begun.codespace,
      looked,
      look,
      lost,
      begun: true,
      text: [
        hostLine(core.githubHost),
        `The person said yes to the deletion of the Codespace ${name} at ${clock(yes.at)}, and it is not finished. ` +
          'It needs no new question: call codespace_yes again with this plan, and it goes on.',
      ].filter(Boolean).join('\n'),
    };
  }
  if (error) {
    const record = await core.records.named(name);
    if (!record) throw error;
    return core.show(await draftClearing(core, account, record));
  }
  if (codespace.state === DELETED) {
    const { status, record } = await core.records.read(codespace.id);
    if (status === 'missing') {
      throw new PluginError('not-found', {
        what: `GitHub already shows the Codespace ${name} as Deleted, and this plugin has no record of it.`,
        state: 'Nothing was deleted.',
        next: 'There is nothing left to clear up here.',
      });
    }
    if (status === 'ok') return core.show(await draftClearing(core, account, record, { confirmedOnAccount: true }));
  }
  const plan = await core.show(await draftDeletion(core, account, codespace, options));
  // A yes does not hold for ever: the person may have gone on working there.
  if (begun) {
    await core.plans.hold(begun.id, PLAN_WAIT_MS, async (file) => {
      const { value } = await file.read();
      if (value?.status === 'sent') await file.write({ ...value, status: 'used' });
    });
  }
  return plan;
}

async function begunPlan({ plans, githubHost }, name, account, codespace) {
  for (const id of await plans.keys()) {
    const { value } = await plans.read(id);
    if (value?.kind !== 'delete' || planHost(value) !== githubHost || !['sent', 'gone'].includes(value.status)) continue;
    if (value.account === account && value.codespace.name === name && (!codespace || codespace.id === value.codespace.id)) return value;
  }
  return null;
}

async function draftDeletion(core, account, codespace, options) {
  const { name } = codespace;
  const { reason, state = codespace.state, ...seen } = await lookAt(core, codespace, options);
  const plan = {
    kind: 'delete',
    id: randomBytes(8).toString('hex'),
    status: 'shown',
    githubHost: core.githubHost,
    expiresAt: holdsUntil(core.now()),
    account,
    codespace: {
      id: codespace.id,
      name,
      displayName: codespace.display_name ?? null,
      repository: codespace.repository?.full_name ?? null,
      branch: codespace.git_status?.ref ?? null,
      state,
    },
    ...seen,
    lost: seen.look && losses(seen.look.answer),
  };
  return { ...plan, text: [hostLine(core.githubHost), lossText(plan, reason)].filter(Boolean).join('\n') };
}

// Somebody deleted it elsewhere. Only what this computer has of it is left to clear up.
async function draftClearing(core, account, record, { confirmedOnAccount = false } = {}) {
  const { id, name, displayName = null, repository = null, branch = null, planId = 'none' } = record;
  // For another account, GitHub's "not found" says nothing about it.
  if (!confirmedOnAccount) {
    const { value: made } = await core.plans.read(planId);
    if (!made?.account) {
      throw new PluginError('account-not-known', {
        what: `GitHub does not find the Codespace ${name}, and with which account it was made is not known. So "not found" proves nothing: it may still be there, for another account.`,
        state: 'Nothing was deleted.',
        next: `Look at ${webUrl(core.githubHost, '/codespaces')} with the account that made it.`,
      });
    }
    await sameAccount(core, { account: made.account, codespace: { name } });
  }
  return {
    kind: 'delete',
    id: randomBytes(8).toString('hex'),
    status: 'shown',
    githubHost: core.githubHost,
    expiresAt: holdsUntil(core.now()),
    account,
    codespace: { id, name, displayName, repository, branch, state: null },
    looked: 'gone',
    look: null,
    lost: null,
    text: [
      hostLine(core.githubHost),
      `GitHub has the Codespace ${name}${displayName ? ` ("${short(displayName)}")` : ''} no longer. Somebody deleted it elsewhere, so nothing is deleted there any more, and it costs nothing.`,
      `This clears up what is left of it on this computer: the plugin's record of it, its entry in the SSH configuration, and its host in Orca.`,
      `Shall what is left of the Codespace ${name} be cleared up? That needs the person's yes.`,
    ].filter(Boolean).join('\n'),
  };
}

async function lookAt(core, { id, name }, options) {
  if ((await core.records.read(id)).status === 'missing') return { looked: 'elsewhere', look: null };
  try {
    const { state, lookedNow, look, upToDate } = await checkCodespace(core, name, options);
    const looked = (lookedNow && 'now') || (upToDate === 'yes' && 'before') || 'not-known';
    return { state, looked, look: look && { at: look.at, answer: look.answer } };
  } catch (error) {
    if (!CHECK_FAILED.includes(error.code)) throw error;
    // The plan is kept in a file.
    const said = error.code === 'settings-differ' ? 'The SSH configuration of this computer changes the way there: ' : '';
    return { looked: 'failed', look: null, reason: `${said}${error.brief ?? error.what}` };
  }
}

// Whether somebody said yes to its deletion not long ago, and it is not finished.
export async function isBeingDeleted(core, id) {
  for (const key of await core.plans.keys()) {
    const { value } = await core.plans.read(key);
    if (value?.kind === 'delete' && planHost(value) === core.githubHost && value.status === 'sent' &&
        String(value.codespace.id) === String(id) && holds(core, value)) return true;
  }
  return false;
}

const isKnown = ({ looked, lost }) => ['now', 'before'].includes(looked) && Boolean(lost);
// Current, and everything there looked at: what the plan's warning that not everything could be looked at goes by.
const isComplete = (plan) => isKnown(plan) && Boolean(plan.look) && onlyThere(plan.look.answer, plan.lost).isWhole;

// What the person said yes to. That it is the same Codespace of the same account is clear before. An agent
// at work now that was not in the plan counts too; one that stopped does not. Agents are told apart by their
// address where they have one, else by their name, and each of the plan stands for one at most.
function samePromise(plan, fresh) {
  if (planHost(plan) !== planHost(fresh)) return false;
  const promise = (one) => JSON.stringify([isKnown(one) ? 'known' : one.looked, one.lost]);
  const atWork = ({ look }) => (look?.answer?.agents ?? []).filter(({ state }) => state === 'working').map((agent) => agent.address ?? nameOf(agent));
  const before = atWork(plan);
  const isOld = (agent) => {
    const at = before.indexOf(agent);
    if (at >= 0) before.splice(at, 1);
    return at >= 0;
  };
  return promise(plan) === promise(fresh) && atWork(fresh).every(isOld);
}

const CHANGED = 'What is on the Codespace, the agents at work there, or whether that is known, is no longer what the plan said.';

// ---- The second step

export const deleteCodespace = (core, order = {}) =>
  withPlan(core, order, 'delete', async (file, plan) => {
    if (plan.status === 'done') return deleted(plan, []);
    if (plan.status === 'gone') return cleanUp(core, file, plan, order);
    if (plan.status === 'sent') return goOn(core, file, plan, order);
    mustHold(core, plan);
    await sameAccount(core, plan);

    const yes = { words: order.yes, at: core.now().toISOString() };
    const codespace = await codespaceOf(core, plan);
    if (!codespace) return gone(core, file, { ...plan, yes }, order);
    const fresh = await draftDeletion(core, plan.account, codespace, order);
    if (!samePromise(plan, fresh)) {
      const why = plan.looked === 'gone' ? 'GitHub has the Codespace after all.' : CHANGED;
      await replace(core, file, plan, fresh, why);
    }
    const { record } = await core.records.read(codespace.id);
    return remove(core, file, await file.write({ ...plan, status: 'sent', yes, power: record?.power }), order, { isFirst: true });
  });

// An earlier call was cut off, or GitHub did not confirm it. The order may be with GitHub or not. While GitHub
// still has it, work may have come there since: it goes on only when a new look sees what the plan said.
async function goOn(core, file, plan, order) {
  await sameAccount(core, plan).catch((error) => {
    throw error.code === 'other-account' ? error : notConfirmed(plan, error.what);
  });
  const seen = await look(core, plan);
  if (seen.error) throw notConfirmed(plan, seen.error.what);
  if (!seen.codespace) return gone(core, file, plan, order);
  const fresh = await draftDeletion(core, plan.account, seen.codespace, order);
  if (!holds(core, plan)) {
    return replace(core, file, plan, fresh, 'The deletion plan is older than 24 hours. GitHub still has the Codespace, and it may have been used since.');
  }
  // The yes was to what the plan said. A look that is not complete is never enough for it.
  if (!isComplete(fresh) || !samePromise(plan, fresh)) return replace(core, file, plan, fresh, CHANGED);
  return remove(core, file, plan, order, { isFirst: false });
}

async function remove(core, file, plan, order, { isFirst }) {
  const { id, name } = plan.codespace;
  // Before the order, so that no connection of Orca comes in between.
  // Nor may a start or a stop that was asked for before go on.
  const reason = { at: core.now().toISOString(), code: 'deleting', text: 'Its deletion was asked for, and ended what was asked for before.' };
  await setPower(core, id, ({ order: before }) => ({ power: 'off', order: undefined, ...(before && { reason }) }));
  let seen = await look(core, plan);
  if (seen.error) throw notConfirmed(plan, seen.error.what);
  if (!seen.codespace) return gone(core, file, plan, order);

  const { outcome, error } = await core.gh.remove(name);
  const refused = outcome === 'refused' && error.code !== 'not-found';
  if (refused && isFirst) {
    await setPower(core, id, ({ power, order }) => power === 'off' && !order && plan.power && { power: plan.power });
    await file.write({ ...plan, status: 'used' });
    throw new PluginError('delete-refused', {
      what: error.what,
      state: `The Codespace ${name} is still there, with all that is on it.`,
      next: 'Solve what it says, then ask for a new plan with codespace_delete.',
    });
  }

  // GitHub can refuse a second order because the first one is at work. Then one look is enough.
  for (let left = refused ? 1 : LOOKS; left > 0; left -= 1) {
    seen = await look(core, plan);
    if (!seen.error && !seen.codespace) return gone(core, file, plan, order);
    if (left > 1) await core.wait(PAUSE_MS);
  }
  throw notConfirmed(plan, refused ? error.what : (seen.error?.what ?? `GitHub still names it, as ${seen.codespace.state}.`));
}

const look = (core, plan) => codespaceOf(core, plan).then((codespace) => ({ codespace }), (error) => ({ error }));

const notConfirmed = (plan, why) =>
  new PluginError('delete-not-confirmed', {
    what: `The deletion of the Codespace ${plan.codespace.name} is not confirmed: ${why}`,
    state: 'It may still be there and cost money.',
    next: `Call codespace_yes again with the same plan: it looks first, and then goes on. You can also look at ${webUrl(planHost(plan), '/codespaces')}.`,
  });

const gone = async (core, file, plan, order) => cleanUp(core, file, await file.write({ ...plan, status: 'gone' }), order);

// With no record, or a damaged one, nothing can connect anyway.
async function setPower({ records }, id, change) {
  if ((await records.read(id)).status !== 'ok') return;
  await records.change(id, (record) => ({ ...record, ...change(record) }));
}

// The Codespace is gone, whatever fails here. The record goes last, so that a later call finds what is left.
async function cleanUp(core, file, plan, { agreedTo }) {
  const { id } = plan.codespace;
  const notices = [];
  const step = async (code, work, next) => {
    try {
      await work();
    } catch (error) {
      const { what = error.message, difference } = error;
      const own = error.code === NOT_CLEAR && { code: NOT_CLEAR, next: error.next };
      notices.push({ code: own.code ?? code, text: `The Codespace is gone, but something is left on this computer. ${what} ${own.next ?? next}`, ...(difference && { difference }) });
    }
  };

  if (plan.looked !== 'elsewhere') {
    // Kept before anything goes: with its block gone, nothing would name the host in Orca any more.
    if (plan.host === undefined) {
      await step(
        'ssh-not-cleaned',
        async () => {
          plan = await file.write({ ...plan, host: await core.connection.host(id) });
        },
        'Then call codespace_yes again with the same plan.',
      );
      if (notices.length > 0) {
        await file.write({ ...plan, hostUnread: true });
        return deleted(plan, notices);
      }
      // The person may have taken the unreadable block out by hand.
      if (plan.hostUnread && !plan.host) {
        notices.push({
          code: 'orca-not-cleaned',
          text: "The Codespace is gone, but its host may still be in Orca. Its name could not be read before, so the plugin cannot remove it. Look in Orca's settings under Remote hosts, and remove it there. Then call codespace_yes again with the same plan.",
        });
      }
    }
    if (plan.host) {
      await step(
        'orca-not-cleaned',
        async () => {
          try {
            await core.orca.forgetHost(plan.host);
          } catch (error) {
            // When the person has removed one of two, a later call must not take the other for ours.
            if (error.code === NOT_CLEAR) await file.write((plan = { ...plan, host: null }));
            throw error;
          }
        },
        `Start Orca and call codespace_yes again with the same plan, or remove the host ${plan.host} in Orca's settings under Remote hosts.`,
      );
    }
    await step(
      'ssh-not-cleaned',
      () => core.connection.remove(id, { agreedTo }),
      'Then call codespace_yes again with the same plan. When the entry was changed by hand, show the change to the person first, and after a yes pass on its code as agreedTo.',
    );
    if (notices.length === 0) {
      await step('record-not-removed', () => core.records.remove(id), 'Then call codespace_yes again with the same plan.');
    }
  }
  if (notices.length === 0) await file.write({ ...plan, status: 'done' });
  return deleted(plan, notices);
}

const deleted = ({ codespace }, notices) => ({ status: 'deleted', name: codespace.name, notices });
