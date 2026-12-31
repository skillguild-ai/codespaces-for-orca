# Codespaces for Orca

A plugin for [Orca](https://orca.dev/docs): your bot makes a GitHub Codespace, a computer at GitHub that you rent by the hour, and gives the work to agents there. A small panel shows what is on, until when, and about what it costs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-panel-dark.png">
  <img src="docs/screenshot-panel-light.png" alt="The panel of the plugin beside the words: See what is on, until when, and about what it costs. A made-up Codespace is on for 3 h 12 min of 12 h at most, with its bot, the time by which it stops, about 2.52 dollars this month, and the buttons Open project, Stop, Open desktop and Show password.">
</picture>

## Install

On a Mac with Orca 1.4.319 or newer, run this in a terminal in Orca. For another terminal, first switch on **`orca` in other terminals** in Orca's **Settings → General → Command line**.

```
orca plugin install skillguild-ai/codespaces-for-orca
```

It stops once and shows the command that says yes. The plugin is also in [Orca's plugin directory](https://orca.dev/plugins/skillguild-ai/codespaces-for-orca). Before your first Codespace, see [What you need](#what-you-need) and [Set up](#set-up).

- **What it costs:** the plugin is free. GitHub charges from 0.18 US dollars for each hour that a Codespace is on, after the free hours of your account. See [Cost](#cost).
- **What you do:** put the plugin into Orca, give its tools to a bot, and say what you want. Before your bot makes, resizes or deletes a Codespace, it shows you a plan and asks you. The plan for a new one has the price in it. GitHub itself deletes a Codespace that has been off for 30 days, unless you set fewer; the panel shows the date.

## What you need

- **A Mac.** On Windows and Linux nobody has tried it. `git` must be installed on your Mac.
- **[Orca](https://orca.dev/docs/install)** 1.4.319 or newer. It was tested with 1.4.319 and 1.4.320, and the names of Orca's buttons, menus and settings here were checked against 1.4.319, 1.4.320 and 1.4.321. Another version can call them something else. In **Settings → General → Command line**, switch on **`orca` in other terminals**.
- **A GitHub account**, and GitHub's command `gh` 2.81 or newer on your Mac (needed to list signed-in hosts in panel Settings, including on `github.com`). First [install it](https://cli.github.com). Then sign it in with the right to use Codespaces: open the app Terminal and type:

  ```
  gh auth login -h github.com -s codespace
  ```

  If you are signed in already, this adds the right:

  ```
  gh auth refresh -h github.com -s codespace
  ```

  For GitHub Enterprise Cloud with data residency (`<name>.ghe.com`), sign in to your enterprise host with your own subdomain in place of `<name>`:

  ```
  gh auth login -h <name>.ghe.com -s codespace
  ```

- **An account of an agent tool**, the program that does the work: Claude Code, Codex, Antigravity or GitHub Copilot. At least one agent tool must be installed and signed in on your Mac, because the bot of step 2 runs there.
- **A repository on GitHub** that you may write to. A repository is a project's folder with its history. It needs at least one commit, because an empty repository fails.

## Set up

**1. Put the plugin into Orca.** In **Settings → Plugins**, choose **Add plugin → From a Git URL…**, paste this address, then choose **Continue** and **Install**:

```
https://github.com/skillguild-ai/codespaces-for-orca
```

Nothing runs yet. The page of the plugin opens and says what it may do: on your Mac, as much as you can. If you trust it, choose **Enable plugin**. *It went well when* a cloud with the name **Codespaces** is in the bar on the right.

If you like the terminal better, `orca plugin install skillguild-ai/codespaces-for-orca` does the same. It stops once and shows the command that says yes.

**2. Have a bot.** If you have none: in Orca's sidebar, at **Bots**, choose **+ → New bot**, give it a name, and choose **Create**.

**3. Give the bot the tools.** In the panel **Codespaces**, choose **Settings**, the gear at the top. Under **Which bots may use the plugin** choose the bot, then **Give the tools**. *It went well when* it says "This bot has the tools."

**4. Say the first sentence** in the chat of that bot, with your own repository in it:

> Make a Codespace for octo-person/hello.

The bot asks which agent tools you want there, and whether you want a desktop or Chrome: that is for work with a browser, which the agent can use and you can watch. Then it shows two plans, one after the other, and waits for your yes to each:

- The **template**: a folder `.devcontainer/orca` that it adds to your repository on GitHub, on its main branch if you name no other. It says what is installed on the Codespace. From then on it is yours to change.
- The **Codespace**: its size, its price, who pays, and when it stops.

A plan holds for 24 hours. *It went well when* the bot says that the Codespace is made, and gives you a name that starts with `codespace-`.

**5. Connect Orca to it, once for each Codespace.** Open **Settings → Remote hosts**. The name is in the list **SSH Hosts**. Move the mouse over it and click **Connect**. This takes a few minutes and shows no progress. *It went well when* your bot tells you by itself that the Codespace is ready.

If the name is not in the list, click **Sync ~/.ssh/config** there. If you removed it from Orca before, choose **⋯ → Restore removed hosts** (Orca shows how many after it) beside that button.

**6. Sign in to your agent tool there**, once for each Codespace. Say:

> Open the sign-in for Claude Code on my Codespace.

A terminal opens in Orca with a link, and the bot says what to do. A code goes only between your browser and that terminal, never into a chat. *It went well when* the bot looks again and says "stored there".

**7. Give it work:**

> On the Codespace, correct the spelling in the README, and open a pull request.

Your bot starts a worker there, and tells you when it is done.

## Every day

| You want | Say to your bot |
| --- | --- |
| a new one | "Make a Codespace for octo-person/hello." |
| to see what there is | "Which Codespaces do I have, and what do they cost?" |
| to start or stop one | "Start my Codespace." "Stop my Codespace." |
| another size or other times | "Change my Codespace: tell me what is possible and what it costs." |
| to delete one | "Delete my Codespace, and tell me first what is only there." |

With more than one Codespace, say which one. Its name is in the panel.

**The panel** starts and stops a Codespace, and opens its project in Orca. Behind **Settings**, the gear at the top, you choose the **GitHub host** and which bots may use the plugin, and find under **Your approvals** the words of your most recent approvals of making, resizing and deleting, 20 at most, and the prices behind the estimates. The line at the bottom of Orca says how many of those that the plugin made are on. When an agent is at work, **Stop** names it and asks again.

**GitHub host.** The plugin defaults to `github.com` and uses one GitHub host at a time. To work on GitHub Enterprise Cloud (`<name>.ghe.com`), sign in to it with `gh`, then switch under **Settings → GitHub host** — only hosts signed in with `gh` are offered. Stop any running Codespaces on the current host in the panel before switching away. When the active host is not `github.com`, both the panel and the status bar at the bottom of Orca show the host name.

**The desktop**, if you chose one, shows you the browser and the windows there. **Show password** shows its password for one minute. **Open desktop** makes the way there, then **Open in the browser** opens it.

**Another repository.** A Codespace can change only its own repository. Say: "The Codespace also needs octo-person/docs." The bot checks this, and gives you the steps with links. Often you make a *token*, a key that GitHub makes for one purpose. You paste it into a terminal on your Mac, never into a chat. A new token takes the place of the old one, and the command replaces the whole list of repositories whose Codespaces get it. So copy the bot's command as a whole.

**A bot that lives there.** Usually your bot stays on your Mac and sends work to the Codespace. While your Mac sleeps, that bot sleeps too, and gives no new work. When work with many steps must go on without your Mac, let a bot live there. Say: "Make a Codespace for octo-person/hello where bots live." When it is connected, make a bot as in step 2, and choose the Codespace in the field **Host**. A bot on your Mac still starts and stops it.

**After an update of the plugin**, a chat whose tools started before the update goes on with the old version's tools until it starts them again, and can show an old price. A chat that starts its tools after the update gets the new version. So start a new chat with your bot, or close the old chat and open it again.

## When it is on, and when it stops

**On** is always your word, or your bot's. Nothing wakes a Codespace by itself, and Orca does not either. If you start a stopped Codespace on GitHub's page, the plugin leaves it on and counts the time without work from then — except within two minutes after a stop: then the plugin stops it once more, because a connection from just before the stop can start it. Start it again, and it stays on.

**It stops:**

- after 30 minutes without work. The plugin does this while Orca is open;
- while your Mac is closed, after 30 minutes without use. GitHub does this, and an agent that Orca reports as working holds it off;
- 12 hours after its start, whatever happens. That is GitHub's limit. Your bot is told 30 minutes before.

The plugin looks for agents and keys. GitHub sees only what goes over a connection, so a small program on the Codespace reports to it while Orca there says that an agent is working. An agent in a terminal that Orca does not report as working is not counted.

A stop ends programs and terminals. Files, sign-ins and bots stay.

| Work | Not work |
| --- | --- |
| an agent that is working | an agent that waits for you |
| a key that you type in a terminal | text that a program prints |
| a key or the mouse on the desktop | a desktop that is only open |

Keys that you type ahead, while a program runs that does not read them, count only when they are read. A program that you start and leave alone is not work either. For that, say "Keep my Codespace on for three hours", or "Running programs count as work".

When the plugin cannot tell whether there is work, it does not stop the Codespace. It tells your bot, because that goes on costing money.

**GitHub deletes** a Codespace that has been off for 30 days, with everything that is only there. Each stop starts the 30 days anew. The panel shows the date.

These numbers are settings. Tell your bot in your own words to change them, for one Codespace or for all new ones, as far as the table allows:

| Setting | Now | Possible |
| --- | --- | --- |
| minutes without work until the plugin stops it (`stopAfterMinutes`) | 30 | 5 or more, or "never" |
| a running program counts as work (`programsCount`) | false | true, false |
| stay on until this time, also without work (`stayOnUntil`) | none | up to 12 hours from now, only for one that exists |
| minutes before the 12 hours end when your bot is told (`tellBeforeEndMinutes`) | 30 | 0 to 720 |
| the size, in cores (`cores`) | 2 | 2, 4, 8, 16, 32 |
| minutes without use until GitHub stops it (`idleMinutes`) | 30 | 5 to 240, only for a new one |
| days off until GitHub deletes it (`retentionDays`) | 30 | 1 to 30, only for a new one |

Whatever you set, GitHub stops a Codespace after 12 hours.

## Cost

[GitHub's prices](https://docs.github.com/en/billing/concepts/product-billing/github-codespaces) in US dollars, read on 2026-12-22:

| Size | 2 cores | 4 cores | 8 cores | 16 cores | 32 cores |
| --- | --- | --- | --- | --- | --- |
| Each hour that it is on | 0.18 | 0.36 | 0.72 | 1.44 | 2.88 |

- **Storage** costs 0.07 for each GB and month, **also while the Codespace is off**. Only deleting it ends that. The system, the tools and your files count. A Codespace for a test, with all four agent tools and no desktop, had about 3 GB. A desktop, Chrome and your project come on top.
- **Free each month:** 120 core hours and 15 GB of storage with GitHub Free, 180 and 20 with GitHub Pro. A core hour is one core for one hour, so 120 are 60 hours with 2 cores. Organizations get none.
- **Who pays:** usually you. For a repository of an organization it can be the organization. The plan says who, before your yes.
- **Set a limit.** The plugin only estimates, and what it did not see, it does not count. The real bill is at [github.com/settings/billing](https://github.com/settings/billing). There, under **Budgets and alerts → New budget**, choose the budget for a product, then Codespaces, and switch on **Stop usage when budget limit is reached**. Without that switch GitHub only sends you a mail.
- **On GitHub Enterprise Cloud (`<name>.ghe.com`):** Codespaces are billed to your organization or enterprise, with no personal free hours. Estimates still use GitHub's public list prices above and do not include negotiated enterprise discounts; check your organization or enterprise billing settings for actual charges.

## Safety

- **The way of the traffic.** Your Mac connects to the Codespace through GitHub, with `gh`. No server of the company that makes Orca is in between, and you need no account there.
- **What Orca sends on its own.** Orca sends its makers data about how the app is used, without your files, prompts or names, [as they say](https://orca.dev/docs/telemetry). To switch it off: **Settings → Privacy & security → Share anonymous usage data**. Orca looks for updates too: **Settings → General → Updates**. With both off, it still asks orca.dev every 30 minutes for news and switches for the app, and every 6 hours for a list of blocked plugins. Neither request carries anything of your work.
- **Agents there may do everything.** They run commands and change files without asking first. They can reach all that is on the Codespace: its files, the sign-ins of your agent tools, the tokens you put there, and its repository. Put nothing there that they must not see. The plugin copies no key or sign-in from your Mac.
- **Ports stay private.** A port is a door through which a browser reaches a program on the Codespace. The plugin opens none to others. Somebody with your rights on GitHub can still open one elsewhere. The plugin sees that only at its next look, such as when Orca starts the plugin, or after a start or a connection of the Codespace. Then it makes the port private again, checks that, and tells you. When it cannot, it says so.
- **Tokens** can be read by every program on the Codespace. Give each one few rights and an end. The kind that GitHub calls *classic* reaches everything that you can reach on GitHub. The bot says when only that kind works.
- **The plugin's own notes** are on your Mac, in the hidden folder `~/.codespaces-for-orca`: what it knows of your Codespaces, your settings, your words of each yes, and what the connection needs. For each Codespace it also has one marked entry in the file `~/.ssh/config`. It keeps no password or token of GitHub.

## What it does not do

- Move a bot from your Mac to a Codespace.
- Work without a bot.
- Start a Codespace by itself.
- Look after a Codespace that was made elsewhere. The panel shows it only while it is on, starts or stops, with the words "Not made by this plugin". Your bot can stop or delete it.
- Update the template in your repository. Your bot can show you what is new.

### Not tried yet

These are built, but nobody has tried them yet the way this page says it:

- the whole way in one go with steps 6 and 7. On 2026-12-26 a bot in a chat went from the plans of step 4 to the deletion: it wrote the template and made a Codespace with 2 cores after a yes to each, said it was ready after one click on **Connect**, and showed the plan of the deletion and deleted it after a yes. Nothing was left on GitHub, in `~/.ssh/config` or in Orca's list of hosts but the template's folder. The sign-in and a worker were not part of that try. On 2026-12-28 a new Codespace went in one go from the plan to a worker that reported back, with OpenCode and its free online model and no sign-in. On 2026-12-29 it was deleted after the plan and a yes, and then the plugin, GitHub and Orca's list of hosts had no Codespace left. In another try, Orca connected again by itself within about 30 seconds after the plugin started a stopped Codespace, without a click
- step 1 in **Settings**, updating the plugin there, and removing it. It was put in with `orca plugin install`, the way for the terminal
- closing a chat and opening it again after an update
- the buttons **Give the tools** and **Take them back** in the panel. The tools were given with a command
- the sign-in the way step 6 says it, where a terminal opens with a link. On the second test Codespace (2026-12-22), all four tools stayed signed in after two restarts. On a Codespace made from the template, Claude Code, Codex and Antigravity were signed in another way and the bot says "stored there" for each, while Copilot's sign-in has not been seen to stay yet
- a worker of GitHub Copilot. Workers of Claude Code and Antigravity started on a Codespace that was signed in already, and reported back. A worker of Codex was tried there too and stopped, because Codex was no longer signed in there
- a bot that lives there
- an agent at work while the Mac sleeps. On 2026-12-28 the Mac's link to the Codespace was cut for an hour instead, while an OpenCode worker worked there: the Codespace stayed on, the report arrived, and Orca connected again by itself afterwards. That Codex, Claude Code, GitHub Copilot or Antigravity keeps it on in the same way was not shown. An old Codex with an unusual set-up worked in a terminal, but Orca did not report it as an agent, so it was not counted. That says nothing about a current Codex, and is no failure
- another repository with a real token. A made-up one was tried
- the sign-ins of the agent tools after a rebuild. The rebuild on 2026-12-28 used no sign-in
- news to a paused bot. The tests cover it with a stand-in for Orca
- news while a bot's Home Chat is really closed. One that was open but not on screen got its letter once
- the buttons for the desktop inside the real Orca, and the desktop in Safari or Firefox. The way to it was tried with Chrome, up to the page that asks for the password
- an agent that uses Chrome there. Chrome was started by hand
- a real GitHub Enterprise Cloud (`<name>.ghe.com`) host. No real GHE.com host has been tried live yet: all checks used simulated stand-ins, and live validation awaits real enterprise users

## Take it off again

In this order, because without the plugin only GitHub's own limits stop a Codespace:

1. **The Codespaces.** Say to your bot: "Delete my Codespace, and tell me first what is only there." Do this for each one. If you used more than one GitHub host, switch under **Settings → GitHub host** and repeat step 1 on each host.
2. **The tools of your bots.** In the panel, choose **Settings**, the gear at the top. Under **Which bots may use the plugin** choose each bot, then **Take them back**.
3. **The plugin.** In **Settings → Plugins → Installed**, open **⋯** at the plugin, then **Remove…**.
4. **Its notes.** In the Finder, choose **Go → Home**. Press ⌘⇧. (Command, Shift and the full stop) to show hidden folders, and drag the folder `.codespaces-for-orca` to the Bin. The same keys hide them again.
5. **In your repositories.** Delete the folder `.devcontainer/orca`, if you do not want it any more.
6. **On GitHub**, if you made a token: delete the secret `OTHER_REPOS_TOKEN` in [your settings for Codespaces](https://github.com/settings/codespaces), and the token itself. A Codespace that is on can keep the deleted secret until its next start. It is in the list of [fine-grained tokens](https://github.com/settings/personal-access-tokens) or of [classic tokens](https://github.com/settings/tokens). For a GHE.com host, open the same pages on your enterprise host: `https://<name>.ghe.com/settings/codespaces`, `https://<name>.ghe.com/settings/personal-access-tokens`, or `https://<name>.ghe.com/settings/tokens`.

**To see that nothing is left:** [github.com/codespaces](https://github.com/codespaces) (and `https://<name>.ghe.com/codespaces` if you used GHE.com) shows no Codespace that you do not want, and Orca's **Settings → Remote hosts** has no name that starts with `codespace-`.

## For those who want to build along

Read [AGENTS.md](AGENTS.md) before you change code or specs.

**What you need to run the checks:**

- **Node** with `node:sqlite` (Node 24 or newer; the check on GitHub runs on Node 26).
- **Command-line tools used by the tests:** `git` 2.43 or newer, `jq`, `timeout`, `ssh`, `ssh-keygen`, `bash` and `curl`. On macOS, `perl` is used too (macOS ships it) and `flock` is not needed; if `jq` or `timeout` is missing, install them, for example with Homebrew (`coreutils` installs `timeout` as `gtimeout` unless you add its `gnubin` folder to your `PATH`). On Linux, the tests also use `flock`, and the Linux-only terminal tests use `script` (skipped on macOS).
- **`orca`** on your `PATH`, only for `npm run check:orca`.

**Run the checks:**

```
npm ci
npm test
npm run spec:validate
npm run check:orca
```

`npm test` runs the unit tests without calling real `gh`, `orca` or the network. `npm run spec:validate` checks the OpenSpec files. `npm run check:orca` runs Orca's plugin checks and panel tests against a temporary home folder and stand-ins for `gh`, `ssh` and `orca`.

**Propose a change:** if your change alters what the plugin does, open an issue first so we can agree on the change before writing code. Then open a pull request with tests for the change, and put the output of `npm run check:orca` in the pull request; without `orca`, say so there.

The licence is [MIT](LICENSE). This is not a product of GitHub or of Orca's makers.
