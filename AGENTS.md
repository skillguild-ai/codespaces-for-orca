# codespaces-for-orca

## Specs and design

- `openspec/specs/` says what the plugin does now. It is empty until the first change is archived; do not edit it by hand.
- `openspec/changes/<name>/` holds one open change. Current open changes:
  - `add-codespaces-plugin`: creates the base specs for the whole first version (`proposal.md`, `design.md`, `specs/` and `tasks.md`). It stays as the maintainer agreed to it.
  - `plan-holds-24-hours`: extends plan validity to 24 hours, treats an agent at work as a change in a deletion plan, and re-checks before retrying a deletion.
  - `support-ghe-host`: adds single-active-host switching for `github.com` and `<name>.ghe.com`, cross-host plan/record isolation, and organization/enterprise billing wording.
- Archive order: `add-codespaces-plugin` creates the base specs and must be archived before dependent changes that modify those specs. Archive `plan-holds-24-hours` before `support-ghe-host`, because both modify the `agent-tools` requirement `A plan holds once and not for long` and `support-ghe-host` builds on `plan-holds-24-hours`.
- Further work goes into new, small changes. One change holds no more than twenty or thirty points that the maintainer settles. When work would need more, first propose to the maintainer how to split it into smaller changes, and in which order. A change of wording that keeps the meaning needs no new change.
- A numbered group in `tasks.md` is one GitHub issue and one pull request, unless the issue says otherwise.
- When a test on a real Codespace shows something else than the design says, correct the design in the same pull request. When a promise in `specs/` falls, stop and ask the maintainer. The issue then records the outcome, not the maintainer's private words.
- A repair that makes the code do what the spec says needs no change of the spec.
- Write each decision of weight in `design.md` beside what it is about: what, why, its drawback, what else was possible, the date, and who decided ("AI" or "maintainer").

## Tests

- Write tests before the code, and have them written by someone other than the code's author: another person, or a fresh agent session that works from the issue and the public interface. The author of the code does not change them; a test that seems wrong goes back to its author.
- Keep tests deterministic and event-driven: no wall-clock sleeps, no timing retries, and no pass-on-rerun fixes. Wait on explicit events or drive time with a fake or injected clock.
- Ensure clean teardown of child processes, detached process groups, and held stand-ins on interruption (`SIGINT`/`SIGTERM`), as guarded by `test/run.js` and `test/stopped-runs.test.js`.
- Never weaken, skip, or delete assertions or checks to reach green.
- `npm test` runs the unit tests. They reach no network and call no real `gh` or `orca`.
- `npm run check:orca` needs the `orca` command, so CI does not run it: run it on your computer before a pull request and put its output there; without `orca`, say so in the pull request. It checks the plugin folder with Orca's own tools and runs `test-orca/` against Orca's test kit, which refuses what the manifest does not ask for. It does not touch the running Orca.
- `orca plugin check` starts the plugin's worker for real: run it only through `npm run check:orca`, which gives it an empty home folder and stand-ins for `gh`, `ssh` and `orca`, and works on a copy without `test/`.
- Nothing starts, stops or deletes a real Codespace unless the issue says that a maintainer agreed to it.
- `npm run spec:validate` checks the specs. Run OpenSpec only through `node scripts/openspec.js`, which switches its usage statistics off.

## Pull requests and hygiene

- Every pull request requires an independent cross-company review (from a reviewer using a different model provider than the author) before merging, with a verified review record at the merged head commit and no self-approval.
- Public-PR hygiene checklist:
  - Git author and committer emails use a GitHub noreply address, never a personal or private email.
  - Keep out private paths, secrets, tokens, personal emails, and internal identifiers across code, docs, tests, issues, and pull requests.
  - Keep existing public-text, copy, and hygiene guards intact: `test/readme.test.js`, `test/server-text.test.js`, `test/core-foreign-text.test.js`, `test/helpers/server-place.js`, `test/helpers/world.js`, and `test/agents-md.test.js`.

## Limits

- Forwarded ports are private, always.
- No secret, token or private address in the code, a log, a record or a test.
- Texts for people and agents say "paired bot" and "managing bot", and assume no bot kit.
- No code from hydrangeas/orca-codespaces: it has no licence.
- No third-party package at run time.
