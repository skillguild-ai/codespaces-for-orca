// Makes one Codespace for one yes, and never two.
//
// The plan's file carries the state across processes, and its lock is held for the whole call:
//   shown      the person can still say yes
//   approval   GitHub wanted an approval; nothing is made, and the yes stands
//   sent       written before gh is asked. Whoever finds it, after a crash or an unclear answer,
//              only looks for the Codespace and never asks for one again
//   made       finished
//   used       refused, or replaced by a new plan
import { PluginError } from './errors.js';
import { webUrl } from './host.js';
import { isStopped, noteState } from './on-time.js';
import { holdsUntil, samePromise } from './plan.js';
import { compareWithPlan, otherPayerNotice, stopWouldDelete } from './read-back.js';
import { mustHold, replace, withPlan } from './two-steps.js';

const NOTHING_MADE = 'Nothing was made.';
// GitHub can show a new Codespace a little late: pauses before each look, in ms.
const LOOKS = [0, 2_000, 5_000, 10_000, 15_000];
const STOP_LOOKS = 12;
const STOP_PAUSE_MS = 10_000;

export const createCodespace = (core, order = {}) =>
  withPlan(core, order, 'create', (file, plan) => goOn(core, file, plan, order.yes));

async function goOn(core, file, shown, yes) {
  if (shown.status === 'made') return made(core, shown);
  if (shown.status === 'sent') {
    await sameAccount(core, shown);
    return finish(core, file, shown, LOOKS);
  }
  mustHold(core, shown);
  const plan = await checkFacts(core, file, shown);

  const sent = await file.write({ ...plan, status: 'sent', yes: { words: yes, at: core.now().toISOString() } });
  const { outcome, name, url, error, next } = await core.gh.create(sent);
  switch (outcome) {
    case 'sent':
      if (!name) return finish(core, file, sent, LOOKS);
      // Kept at once, for a later call. When the disk refuses it, finish() meets that too, and says it.
      await file.write({ ...sent, name }).catch(() => {});
      return finish(core, file, { ...sent, name }, LOOKS);
    case 'approval':
      await file.write({ ...sent, status: 'approval', expiresAt: holdsUntil(core.now()) });
      return {
        status: 'approval-needed',
        url,
        text:
          `Nothing is made yet. GitHub wants your approval first, because this Codespace asks for access to other repositories: ${url}\n` +
          'After the approval, call codespace_yes with the same plan: it goes on with all the access that it asks for. The plan holds for 24 more hours.',
      };
    case 'not-sent':
      await file.write(plan);
      throw error;
    case 'refused':
      return finish(core, file, sent, [0], { error, next });
    default:
      return finish(core, file, sent, LOOKS, { error });
  }
}

// GitHub shows a Codespace only to the account that made it. Without it, a look would not find it, and a
// new plan could make a second one.
async function sameAccount({ gh, githubHost }, { account, displayName }) {
  const present = await gh.account();
  if (present === account) return;
  throw new PluginError('other-account', {
    what: `The creation of "${displayName}" was sent to GitHub for the account ${account}, but ${present} is signed in now.`,
    state: `Only ${account} can see whether it was made. The plan still holds for it, and nothing more is sent.`,
    next: `Sign in as ${account} again with: gh auth switch -h ${githubHost} -u ${account}. Then call codespace_yes again with the same plan: that looks for it and never makes a second one.`,
  });
}

// The person said yes to an account, a payer, a size, a price and settings: they must still be the same.
// Gives the plan with the name that the bot has now.
async function checkFacts(core, file, plan) {
  const wish = {
    repository: plan.repository,
    branch: plan.branch,
    kind: plan.codespaceKind,
    bot: plan.bot?.id,
    devcontainerPath: plan.devcontainerPath ?? undefined,
    // Only what the person gave for this plan: the defaults that it took over are looked up again.
    ...plan.given,
  };
  const fresh = await core.draft(wish);
  if (samePromise(plan, fresh)) return { ...plan, githubHost: fresh.githubHost, bot: fresh.bot };
  await replace(core, file, plan, fresh, 'The account, the payer, the size, the price or a setting is no longer what the plan said.');
}

// After the creation was sent: finds the Codespace, writes its record and reads back what GitHub
// really set. `error` is what gh said to the creation; with `next`, nothing was made for sure.
async function finish(core, file, plan, looks, { error, next } = {}) {
  const { codespace, lookError } = await find(core, plan, looks);
  if (!codespace && next) {
    await file.write({ ...plan, status: 'used' });
    throw new PluginError('creation-refused', { what: error.what, state: NOTHING_MADE, next });
  }
  if (!codespace && plan.name) throw notFinished(core.githubHost, plan.name, lookError);
  if (!codespace) {
    const look = lookError?.what ?? 'The Codespace that was asked for is not in the list of Codespaces.';
    throw new PluginError('creation-unknown', {
      what: error ? `${error.what} ${look}` : look,
      state: `It is not known whether the Codespace "${plan.displayName}" exists.`,
      next:
        'Nothing is tried again by itself. Call codespace_yes again with the same plan to look once more: that never makes a second one. ' +
        `Or ask the person to look at ${webUrl(core.githubHost, '/codespaces')}. Only when it is not there, ask for a new plan with codespace_new.`,
    });
  }

  try {
    const notices = await adopt(core, plan, codespace);
    return await made(core, await file.write({ ...plan, status: 'made', name: codespace.name, notices }));
  } catch (cause) {
    throw notFinished(core.githubHost, codespace.name, cause);
  }
}

const notFinished = (githubHost, name, cause) =>
  new PluginError(
    'made-not-finished',
    {
      what: `GitHub made the Codespace ${name}, but the plugin could not finish its part: ${cause.what ?? cause.message}`,
      state: 'It may be on, and then it costs money.',
      next:
        'Call codespace_yes again with the same plan: that finishes it and makes no second one. ' +
        `You can also look at ${webUrl(githubHost, '/codespaces')}.`,
    },
    { cause },
  );

// The Codespace of the plan, or the error of the last look, if that failed. The permanent name
// counts as soon as it is known. Before that the display name, which has a random part, finds it.
async function find({ gh, wait }, plan, looks) {
  let lookError;
  for (const pause of looks) {
    if (pause) await wait(pause);
    try {
      const codespace = plan.name
        ? await gh.codespace(plan.name)
        : (await gh.codespaces()).find(({ display_name: displayName }) => displayName === plan.displayName);
      if (codespace) return { codespace };
      lookError = undefined;
    } catch (error) {
      lookError = error;
    }
  }
  return { lookError };
}

// Writes the record, and stops the Codespace when somebody else pays than the plan said.
async function adopt(core, plan, codespace) {
  const created = new Date(codespace.created_at).toISOString();
  const seen = { lastSeen: { state: 'Created', at: created }, on: { since: created, certainty: 'seen' } };
  const payer = codespace.billable_owner?.login;
  const otherPays = Boolean(payer) && payer !== plan.payer.login;
  const stopped = isStopped(codespace.state);
  const toStop = otherPays && !stopped && !stopWouldDelete(codespace);
  // Never "on" for a Codespace that is to be stopped: a connection could go through in between.
  const power = (stopped && 'off') || (toStop && 'stopping');
  await core.records.change(codespace.id, (current) => ({
    id: codespace.id,
    name: codespace.name,
    displayName: codespace.display_name,
    // As GitHub writes it, because the folder there has that name. The person may have typed it in another way.
    repository: codespace.repository?.full_name ?? plan.repository,
    branch: plan.branch,
    kind: plan.codespaceKind,
    bot: plan.bot,
    payer: payer ?? null,
    machine: codespace.machine?.name ?? null,
    planId: plan.id,
    yes: plan.yes,
    settings: plan.settings,
    power: 'on',
    ...noteState(seen, codespace, core.now()),
    ...current,
    githubHost: core.githubHost,
    ...(power && { power }),
  }));

  const notices = compareWithPlan(plan, codespace);
  if (otherPays) {
    let outcome = 'not-tried';
    if (stopped || toStop) outcome = stopped || (await stop(core, codespace)) ? 'yes' : 'not-confirmed';
    notices.unshift(otherPayerNotice(plan, codespace, outcome, core.githubHost));
  }
  return notices;
}

// true once GitHub says that it is stopped. The record says "stopping" until then, so that no
// connection starts it again.
async function stop({ gh, records, wait }, { id, name }) {
  let taken = false;
  for (let look = 0; look < STOP_LOOKS; look += 1) {
    if (look) await wait(STOP_PAUSE_MS);
    // Not known: whether GitHub takes the order while a Codespace is still being set up. So a refused
    // order goes again, and only the state counts.
    taken ||= await gh.stop(name).then(() => true, () => false);
    const state = await gh.codespace(name).then((codespace) => codespace.state, () => null);
    if (isStopped(state)) {
      await records.change(id, (record) => ({ ...record, power: 'off' }));
      return true;
    }
  }
  return false;
}

async function made({ gh, entry }, plan) {
  return { status: 'made', codespace: await entry(await gh.codespace(plan.name), [plan]), notices: plan.notices };
}
