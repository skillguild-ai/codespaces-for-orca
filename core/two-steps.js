// The second of the two steps for what costs or destroys (specs/agent-tools): a yes that names a
// plan. The plan's lock is held for the whole call, so of two calls only one acts.
import { PluginError } from './errors.js';
import { planHost } from './plan.js';

// Callers that start together can turn each other away at a single try, so that none gets the plan.
// A call that is really at work holds it for longer than this.
export const PLAN_WAIT_MS = 1_000;
export const DELETED = 'Deleted';
const NOTHING_DONE = 'This call did nothing.';
const ASK_AGAIN = 'Ask for a new plan with the tool that gave this one, and show it to the person.';

// `kind` is what the plan was made for. `work` gets the plan's file and the plan, in whatever state.
export async function withPlan(core, { planId, yes }, kind, work) {
  if (typeof yes !== 'string' || yes.trim() === '') {
    throw refusal('yes-missing', "The person's yes is missing.", 'Show the plan to the person, and pass on the words with which the person said yes.');
  }
  if (!/^[0-9a-f]{16}$/.test(planId)) throw planNotFound();
  try {
    return await core.plans.hold(planId, PLAN_WAIT_MS, async (file) => {
      const { status, value: plan, reason } = await file.read();
      if (status === 'missing') throw planNotFound();
      if (status === 'unreadable') {
        throw new PluginError('plan-not-found', {
          what: `The plan is damaged: ${reason}`,
          state: 'It is not known whether something was done with it before. This call did nothing.',
          next: 'Look at the list of Codespaces with codespaces_look, then ask for a new plan.',
        });
      }
      mustUsePlanHost(core.githubHost, plan);
      if ((plan.kind ?? 'create') !== kind) {
        throw refusal('plan-for-something-else', 'This plan was made for something else.', 'Pass it to codespace_yes, which knows what each plan is for, or ask for a new one.');
      }
      return work(file, plan);
    });
  } catch (error) {
    // Only the plan itself: a record can be busy too.
    if (error.code !== 'record-busy' || error.key !== planId) throw error;
    throw new PluginError('plan-in-use', {
      what: 'Another call is using this plan right now.',
      state: 'That call may be at work. This one did nothing.',
      next: 'Wait for the other call, or look with codespaces_look in a few minutes.',
    });
  }
}

export function mustUsePlanHost(activeHost, plan) {
  const githubHost = planHost(plan);
  if (githubHost === activeHost) return;
  throw new PluginError('other-host', {
    what: `This plan belongs to ${githubHost}. The active GitHub host is ${activeHost}.`,
    state: NOTHING_DONE,
    next: 'Ask the person to switch the GitHub host in the Codespaces panel, then call codespace_yes again with the same plan.',
    githubHost,
  });
}

export function mustHold(core, plan) {
  if (plan.status === 'used') throw refusal('plan-used', 'This plan was used up before.', ASK_AGAIN);
  if (!holds(core, plan)) throw refusal('plan-expired', 'This plan is older than 24 hours.', ASK_AGAIN);
}

// The Codespace that a plan is for, or null when GitHub has it no longer. A name can come back: one
// with another id is not it.
export async function codespaceOf(core, plan) {
  const { id, name } = plan.codespace;
  const present = await core.gh.codespace(name).catch((error) => {
    if (error.code !== 'not-found') throw error;
    return null;
  });
  if (present?.id === id && present.state !== DELETED) return present;
  // For another account, GitHub's "not found" says nothing about it.
  await sameAccount(core, plan);
  return null;
}

export async function sameAccount(core, { account, codespace }) {
  const present = await core.gh.account();
  if (present === account) return;
  throw new PluginError('other-account', {
    what: `The account ${present} is signed in, but the plan for ${codespace.name} was made with ${account}.`,
    state: NOTHING_DONE,
    next: `Sign in as ${account} again with: gh auth switch -h ${core.githubHost} -u ${account}`,
  });
}

export const holds = (core, plan) => core.now() <= new Date(plan.expiresAt);

// The yes was for other facts: the old plan is used up, and the person gets a new one.
export async function replace(core, file, plan, fresh, what) {
  await file.write({ ...plan, status: 'used' });
  const newPlan = await core.show(fresh);
  throw new PluginError('plan-changed', {
    what,
    state: NOTHING_DONE,
    next: `Show the new plan to the person:\n${newPlan.text}`,
    newPlan,
  });
}

const refusal = (code, what, next) => new PluginError(code, { what, state: NOTHING_DONE, next });
const planNotFound = () => refusal('plan-not-found', 'There is no such plan.', ASK_AGAIN);
