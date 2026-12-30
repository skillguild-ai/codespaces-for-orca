// Another machine for a Codespace that the plugin made. GitHub applies it at the next start, and
// stops the Codespace for it only when the disk gets another size (its documentation, 2026-12-22).
import { randomBytes } from 'node:crypto';
import { PluginError } from './errors.js';
import { short } from './foreign-text.js';
import { DEFAULT_HOST, hostLine } from './host.js';
import { isStopped, sizesOf } from './on-time.js';
import { holdsUntil, payerName, planHost } from './plan.js';
import { dollars, listPriceNote, priceOf } from './prices.js';
import { stopWouldDelete } from './read-back.js';
import { codespaceOf, mustHold, replace, sameAccount, withPlan } from './two-steps.js';

const NOTHING_CHANGED = 'Nothing was changed.';

export async function draftSize(core, name, wish) {
  const { cores, machine: wanted } = wish ?? {};
  if ((cores === undefined) === (wanted === undefined) || !((Number.isInteger(cores) && cores > 0) || (typeof wanted === 'string' && wanted))) {
    throw refusal('bad-wish', 'The new size must be given as a positive whole number of cores.', 'Correct it and ask for the plan again.');
  }
  const account = await core.gh.account();
  const codespace = await core.gh.codespace(name);
  const record = await core.records.mustRead(codespace);
  if (!isStopped(codespace.state) && stopWouldDelete(codespace)) {
    throw refusal(
      'stop-would-delete',
      `A new size needs a stop, and a stop could delete the Codespace ${name} with everything on it: GitHub keeps it for zero days, or did not say how long.`,
      'Tell the person. A Codespace of another size can be created instead.',
    );
  }
  const offered = await core.gh.machinesFor(name);
  const from = codespace.machine ? sizeOf(codespace.machine) : null;

  // The disk of today first, because with it GitHub does not stop the Codespace.
  const otherDisk = (machine) => (sizeOf(machine).diskGb === from?.diskGb ? 0 : 1);
  const [machine] = offered
    .filter((one) => (wanted === undefined ? one.cpus === cores : one.name === wanted))
    .sort((one, other) => otherDisk(one) - otherDisk(other) || one.storage_in_bytes - other.storage_in_bytes);
  if (!machine) {
    throw refusal(
      'machine-not-offered',
      `GitHub does not offer ${wanted === undefined ? `a machine with ${cores} cores` : `the machine "${wanted}"`} for the Codespace ${name}.`,
      `It offers: ${offered.map((one) => `${one.name} (${one.display_name})`).join('; ') || 'none'}.`,
    );
  }
  if (machine.name === from?.name) throw refusal('bad-wish', `The Codespace ${name} has this size already: ${from.label}.`, 'Choose another size.');
  const price = priceOf(machine.cpus);
  if (!price) {
    throw refusal('price-unknown', `The price of a machine with ${machine.cpus} cores is not known to this plugin.`, 'Choose another size, or ask for a newer version of the plugin.');
  }

  const to = sizeOf(machine);
  const { login, type } = codespace.billable_owner ?? {};
  const plan = {
    kind: 'size',
    id: randomBytes(8).toString('hex'),
    status: 'shown',
    githubHost: core.githubHost,
    expiresAt: holdsUntil(core.now()),
    account,
    codespace: { id: codespace.id, name },
    payer: login ? { login, type } : null,
    running: sizesOf(record, codespace).machine,
    from,
    to,
    diskGb: to.diskGb,
    price,
  };
  return { ...plan, text: planText(plan) };
}

const sizeOf = ({ name, cpus, display_name: label, storage_in_bytes: bytes }) => ({ name, cores: cpus, label, diskGb: Math.round(bytes / 2 ** 30) });

function planText({ githubHost, codespace, payer, running, from, to, price }) {
  const sizeText = (size) => {
    const known = size && priceOf(size.cores);
    return `${short(size?.label ?? 'not known')}${known ? `, ${dollars(known.perHour)} per hour while it is on` : ''}.`;
  };
  const billedTo = payer && (githubHost === DEFAULT_HOST ? payer.login : payerName(payer, githubHost));
  return [
    `The Codespace ${codespace.name} gets another size. ${billedTo ? `${billedTo} pays for it.` : 'GitHub did not say who pays for it.'}`,
    hostLine(githubHost),
    `Now: ${sizeText(running)}`,
    ...(from && from.name !== running.name ? [`From the next start on: ${sizeText(from)}`] : []),
    `New: ${short(to.label)}, ${dollars(price.perHour)} per hour while it is on. These are ${listPriceNote(githubHost !== DEFAULT_HOST)}`,
    'The new size takes effect at the next start. Going through a stop and a start ends the programs that run there; files stay.',
    from?.diskGb === to.diskGb
      ? 'GitHub does not stop the Codespace for this change by itself.'
      : `The disk changes from ${from?.diskGb ?? 'an unknown number of'} GB to ${to.diskGb} GB. For that GitHub stops the Codespace by itself if it is on, which ends the programs there, and it cannot be used for a short time.`,
  ].filter(Boolean).join('\n');
}

const samePromise = (plan, fresh) => {
  const promise = ({ account, codespace, payer, running, from, to, price }) =>
    JSON.stringify([account, codespace.id, payer, running, from, to, price.perHour, price.storagePerGbMonth]);
  return planHost(plan) === planHost(fresh) && promise(plan) === promise(fresh);
};

export const changeSize = (core, order = {}) =>
  withPlan(core, order, 'size', async (file, plan) => {
    const { name } = plan.codespace;
    const isNew = (codespace) => codespace?.machine?.name === plan.to.name;
    if (plan.status === 'done' || plan.status === 'sent') {
      await sameAccount(core, plan);
      const present = await codespaceOf(core, plan);
      if (!present) throw refusal('not-found', `GitHub has the Codespace ${name} of this plan no longer.`, 'Look at the list with codespaces_look.');
      if (plan.status === 'done') return answer(core, plan, present);
      if (isNew(present)) return done(core, file, plan, present);
    }
    mustHold(core, plan);
    const fresh = await draftSize(core, name, { machine: plan.to.name });
    if (!samePromise(plan, fresh)) await replace(core, file, plan, fresh, 'The account, the payer, the size or the price is no longer what the plan said.');

    const sent = await file.write({ ...plan, status: 'sent', yes: plan.yes ?? { words: order.yes, at: core.now().toISOString() } });
    const { outcome, error } = await core.gh.setMachine(name, plan.to.name);
    if (outcome === 'refused') {
      await file.write({ ...sent, status: 'used' });
      throw refusal('change-refused', error.what, 'Solve what it says, then ask for a new plan with codespace_change.');
    }
    const codespace = await codespaceOf(core, plan).catch(() => null);
    if (outcome === 'taken' || isNew(codespace)) return done(core, file, sent, codespace);
    throw new PluginError('change-unknown', {
      what: error.what,
      state: `It is not known whether the Codespace ${name} gets the new size. GitHub ${codespace ? 'still names the old one' : 'could not be asked'}.`,
      next: 'Call codespace_yes again with the same plan: it looks first, and asks for the size again only when it is not there.',
    });
  });

async function done(core, file, plan, codespace) {
  await core.records.change(plan.codespace.id, (record) => ({ ...record, machine: plan.to.name }));
  return answer(core, await file.write({ ...plan, status: 'done' }), codespace);
}

// GitHub names the new size at once, also while the old machine still runs (seen on 2026-12-23). The answer says it when not.
async function answer(core, { to, codespace: { name } }, codespace) {
  const changed = codespace?.machine?.name === to.name;
  return {
    status: changed ? 'changed' : 'accepted',
    codespace: codespace && (await core.entry(codespace, [])),
    text: changed
      ? `GitHub names ${to.label} as the size of ${name} now. It holds from the next start on.`
      : `GitHub took the change of ${name} to ${to.label}, but does not name the new size yet, so this is not confirmed. Look again after the next start.`,
  };
}

const refusal = (code, what, next) => new PluginError(code, { what, state: NOTHING_CHANGED, next });
