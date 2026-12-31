// What `orca plugin check` draws the panel with: made-up Codespaces, no real one.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineCheck } from 'orca/testing';

// The check starts the plugin's worker too, after it has loaded this file, in the same process. Without these
// lines that would write into the home folder of whoever runs the check, and ask GitHub with their sign-in.
// scripts/check-orca.js has a home folder and programs of its own for it, and says so with this mark.
if (!process.env.CODESPACES_FOR_ORCA_CHECK) {
  const home = mkdtempSync(join(tmpdir(), 'codespaces-for-orca-home-'));
  process.env.HOME = home;
  process.env.PATH = home;
  process.on('exit', () => rmSync(home, { recursive: true, force: true }));
}

const HOUR = 3_600_000;
const now = Date.now();
const at = (ms: number) => new Date(now + ms).toISOString();

const cost = (hours: number, perHour: number, unseen = 0) => ({ onMs: hours * HOUR, unseenMs: unseen * HOUR, dollars: hours * perHour, storagePerGbMonth: 0.07 });
const on = {
  name: 'fix-login-7g9x', title: 'hello fix-login', repository: 'octo-person/hello', state: 'on', bot: 'Ranger',
  since: at(-3.2 * HOUR), isEstimate: false, endsAt: at(8.8 * HOUR), deletesAt: null,
  cost: cost(14, 0.18), hasDesktop: true, desktop: null, problems: [],
};
const off = {
  ...on, name: 'docs-site-q4rv', title: 'docs-site main', repository: 'octo-person/docs-site', state: 'off',
  since: null, endsAt: null, deletesAt: at(29 * 24 * HOUR), cost: cost(5.5, 0.36, 26), hasDesktop: false,
};
const troubled = {
  ...on, hasDesktop: false,
  problems: [
    {
      code: 'not-kept',
      text: 'It does not stay on by itself: GitHub may stop it while an agent works there.',
      next: 'Leave this computer on and connected while agents work there.',
    },
  ],
};
const asked = (ms: number) => ({ ...on, outcome: { at: at(ms), notices: [], agents: [{ key: 'one', name: 'Mend the login' }] } });
const failed = { ...off, outcome: { at: at(-2 * HOUR), notices: [], error: { what: 'GitHub refused the start.', state: 'It was not started.', next: 'Try it again later.' } } };
const guessed = { ...on, isEstimate: true, desktop: { address: 'http://127.0.0.1:46080/vnc.html' } };
const unknown = { ...on, name: 'unknown-5h2c', title: 'hello again', bot: null, since: null, endsAt: null, cost: { ...on.cost, dollars: null }, hasDesktop: false };
const soonGone = { ...off, deletesAt: at(2 * 24 * HOUR) };
const noDate = { ...off, name: 'no-date-8k3w', title: 'docs-site old', deletesAt: null };
const withList = (codespaces: object[], others: object[] = []) => ({
  requests: { overview: { at: at(0), githubHost: 'github.com', pricesReadOn: '2026-12-22', storagePerGbMonth: 0.07, codespaces, others, busy: {} } },
});

export default defineCheck({
  'nothing on': withList([off]),
  'one on': withList([on, off], [{ name: 'old-experiment', state: 'off' }]),
  'one with a problem': withList([troubled, off]),
  'one with agents at work after Stop': withList([asked(0), off]),
  'the same two hours later, and a start that failed': withList([asked(-2 * HOUR), failed]),
  'a guessed start and one that is not known, one that is deleted soon and one without a date, and one elsewhere that is on':
    withList([guessed, unknown, soonGone, noDate], [{ name: 'old-experiment', state: 'off' }, { name: 'another-one', state: 'on' }]),
  'none at all': withList([]),
  'only others': withList([], [{ name: 'old-experiment', state: 'off' }]),
});
