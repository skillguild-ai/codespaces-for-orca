Each numbered group is one GitHub issue in skillguild-ai/codespaces-for-orca. The maintainer agreed to this spec on 2026-12-22. Tests come first and from another author than the code. Each pull request gets one review round by another company's model. What needs a real Codespace is run on a real one, with the maintainer's yes for it, and removed after. Order: 1 and 2 first. That order slipped once: 3.1 to 3.3 merged before the answers of group 2 were written into the design. Then 3, 4 and 5 side by side. They could, because each has a part of its own: 3 the Codespaces at GitHub, 4 the connection from the person's computer, 5 the template inside the Codespace. They were not wholly apart, though. Some pieces use a piece of another group, and each of those waited until that piece was merged. For example, 4.1 uses the records and the lock of 3.1, 3.4 removes the connection of 4.1, and 4.3 writes the keeper's settings (5.2). The desktop of 5.3 opens only after the port check of 4.4, which 7.2 wired in. Then 6 to 8. 9 is the acceptance.

## 1. Repository

- [x] 1.1 The empty repository is made. MIT licence, AGENTS.md, CI and the pinned OpenSpec 2.4.1, as in skillguild-ai/heyfleet. This change folder goes in first.
- [x] 1.2 A plugin that loads in Orca and shows its status bar item; `orca plugin validate` passes.

## 2. Questions for a real Codespace, before the code that depends on them

- [x] 2.1 The keeper as a whole: does Orca's server there tell it which agents are at work, one by one; does it start again at each start of the container; does the Codespace live while one agent works and another waits, and stop after both are done?
- [x] 2.2 After a stop of more than ten minutes and a new start: does Orca connect by itself, and if not, what is the least that the person must do?
- [x] 2.3 Do agents that Orca starts there see Codespaces secrets? `CLAUDE_CODE_OAUTH_TOKEN` as a secret was left out, see design.md.
- [x] 2.4 Sign-in and first start of each of the four agent tools there.
- [x] 2.5 The time of the last key in Orca's terminals, also when nothing is shown; the connection script with the three words for a whole hour with Orca open, with no start in between.
- [x] 2.6 The answers go into design.md, and into the specs where they change a promise, before group 3. A promise that falls goes to the maintainer.

## 3. Codespaces

- [x] 3.1 Records with a lock, and the one place that calls `gh` and `orca`, with clear errors.
- [x] 3.2 Create, with payer, retention and the look after an error; list and look up without waking.
- [x] 3.3 `check` on the Codespace: work that is not pushed, bots, use.
- [x] 3.4 Change the size; delete, with the check and the clean-up. The plan takes GitHub's idle time and the days that it is kept, compares both again before the creation, and says that agents start with all permissions open.
- [x] 3.5 The settings: one place with defaults and limits, for one Codespace and for all new ones.

## 4. Connection

- [x] 4.1 The key, the marked block, the check of what really holds, and the connection script; byte for byte the same configuration after removal.
- [x] 4.2 Notice the connection, add the repository, the sign-ins, the account, the check that an agent starts. A worker of each tool on a real Codespace is part of 9.1.
- [x] 4.3 Stop with no work, stay stopped, start again; also a stop at the same time as a start, and a worker that dies in the middle.
- [x] 4.4 Ports: found open, set back to private, or said that they are not. The desktop asks `core.closePorts` before it opens (5.3).

## 5. Template

- [x] 5.1 The base, the four agent tools with the look for newer versions, the place for own commands, and the folders that live through a rebuild.
- [x] 5.2 The keeper.
- [x] 5.3 Desktop and Chrome as options, with a password made on each Codespace. The desktop stays shut unless `core.closePorts` says `private` or `set-back`: the call that opens it asks first (7.2).
- [x] 5.4 Copy into the repository, and the word that a newer template exists.
- [x] 5.5 The helper for a token of other repositories.
- [x] 5.6 Running programs count as work when the person says so: `check` tells for each terminal whether one runs, and the keeper goes by it.

## 6. Bots

- [x] 6.1 Attached and standalone, the managing bot, and the case that the bot is gone.
- [x] 6.2 News by Orca mail, once for each event, with the notification when it fails. Also when the worker ended between the note in the record and the news, as with `connected`.
- [x] 6.3 Staying on does not work: at the look after a connection, the keeper's log tells that its calls failed. The bot hears once that it will stop when the computer is closed. Calls that were taken without effect cannot be told apart from a stop by hand (design.md, "Staying on").

## 7. Tools and panel

- [x] 7.1 The tool server: who may call what, and the two steps for what costs or destroys. Asked for a public port, it refuses and says how to open one privately in Orca.
- [x] 7.2 The panel and the status bar item, with the hours and the estimated cost.

## 8. README

- [x] 8.1 Set up, daily use, the way of the traffic, cost, limits, taking it off again. In general words; the README names no bot kit (decided by a maintainer, 2026-12-25). Also that someone with the person's rights can open a port elsewhere, and when the plugin sees it.

## 9. Acceptance on a real Codespace

- [x] 9.1 Attached: from "I want a Codespace" to a worker that reports back, then deletion. Nothing is left in Orca, in the SSH configuration or on GitHub except the template's folder. Once, on the signed-in machine: a worker of each of the four tools (left open by 4.2). Tried on 2026-12-26 in two parts, not in one go: a new Codespace went from the plans to the deletion without sign-ins or a worker, and workers reported back from the kept, signed-in Codespace, which was then deleted with the plugin's plan and yes. Nothing was left of either. Two of the four tools ran a worker there; the maintainer decided that the other two need none (maintainer, 2026-12-26). Run again in one go on 2026-12-28, on a new 2-core test Codespace that cost nothing, with an OpenCode worker on its free online model and no sign-in: from the plan to the worker's report it passed. On 2026-12-29 that Codespace was deleted with the plugin's plan and a yes to it. Then the plugin listed no Codespace, GitHub listed none for the account, and Orca's list of hosts had none but this computer. A later check found no entry for that Codespace in `~/.ssh/config`.
- [ ] 9.2 Standalone: two bots on it, a managing bot on the Mac, the Mac asleep for an hour while an agent works. Then a rebuild: Orca connects again without a click, the bots are still there, and so are the sign-ins that design.md says are kept. Tried on 2026-12-28 on the same Codespace, made standalone. The Mac was not put to sleep, because other work runs on it; instead its link to the Codespace was cut for an hour while an OpenCode worker worked there. The Codespace stayed on, the worker's report arrived, and Orca connected again by itself: passed. The rebuild: Orca connected again without a click, and Orca's kept folders were still there: passed. Not tested: the two bots that live there, because the way that was tried asked for a new sign-in to Orca on the Codespace (the trial did not show that the dialog New bot needs one), and the sign-ins, because none were used (design.md, "Staying on", "A rebuild", "Bots that live there").
- [x] 9.3 One run to GitHub's 12 hours. Run on 2026-12-28 on the same Codespace: GitHub stopped it about 12 hours and 3 minutes after its start, and the rebuild did not reset that clock. Its bot got the warning about 30 minutes before and the news of the stop, and nothing started it again (design.md, "Since when it is on").
- [x] 9.4 What was not checked is written into the README.
