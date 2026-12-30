// What GitHub really set, against what the plan said. A rule of an organization can change it.
import { webUrl } from './host.js';

const NO_WORK_YET = 'Tell the person before any work starts there.';

const retentionOf = ({ retention_period_minutes: minutes }) => (Number.isFinite(minutes) ? minutes : null);

// Also true when the retention cannot be read: a stop could then delete everything.
export const stopWouldDelete = (codespace) => !(retentionOf(codespace) > 0);

export function compareWithPlan(plan, codespace) {
  const notices = [];
  const tell = (code, text) => notices.push({ code, text });

  if (!codespace.billable_owner?.login) {
    tell('payer-unknown', `GitHub did not say who pays. The plan said ${plan.payer.login}. ${NO_WORK_YET}`);
  }

  const retention = retentionOf(codespace);
  if (retention === null) {
    tell(
      'retention-unknown',
      `It cannot be read how long GitHub keeps this Codespace after a stop, so a stop could delete everything on it. The plugin does not stop it by itself. ${NO_WORK_YET}`,
    );
  } else if (retention === 0) {
    tell(
      'deletes-at-stop',
      `GitHub deletes this Codespace, with everything on it, as soon as it stops: a rule set the time to zero days. The plugin does not stop it by itself. ${NO_WORK_YET}`,
    );
  } else if (retention !== plan.retentionDays * 1440) {
    tell('retention-differs', `GitHub keeps it for ${days(retention)} after a stop, not for ${plan.retentionDays} days.`);
  }

  const idle = codespace.idle_timeout_minutes;
  if (idle !== plan.idleMinutes) {
    tell('idle-differs', `GitHub stops it after ${idle ?? 'an unknown number of'} minutes without use, not after ${plan.idleMinutes}.`);
  }
  if (codespace.machine?.name !== plan.machine.name) {
    tell('machine-differs', `Its size is ${codespace.machine?.display_name ?? 'not known'}, not ${plan.machine.label}.`);
  }
  return notices;
}

const days = (minutes) => {
  const count = Math.round((minutes / 1440) * 10) / 10;
  return `${count} ${count === 1 ? 'day' : 'days'}`;
};

// `stopped`: 'yes' (GitHub says so), 'not-confirmed', or 'not-tried' (a stop could delete it).
export function otherPayerNotice(plan, { name, billable_owner: payer }, stopped, githubHost) {
  const now = {
    yes: 'It is stopped now: GitHub confirmed that.',
    'not-confirmed': `The plugin asked GitHub to stop it, but GitHub did not confirm that. It may still be on and cost ${payer.login} money: look at ${webUrl(githubHost, '/codespaces')}.`,
    'not-tried': `It is on and costs ${payer.login} money. The plugin did not stop it, because a stop could delete everything on it.`,
  }[stopped];
  return {
    code: 'other-payer',
    text: `${payer.login} pays for the Codespace ${name}, not ${plan.payer.login} as the plan said. ${now}`,
  };
}
