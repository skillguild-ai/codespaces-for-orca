## Why

The maintainer runs fleets of AI agents in Orca and wants to move part of that work to GitHub Codespaces, so that it does not depend on one computer. By hand this takes many steps, and three things go wrong: a Codespace stops while agents still work, it runs on and costs money when nobody needs it, and nobody sees how it is doing. No plugin in Orca's catalog does this for Codespaces (looked up on 2026-12-22).

The need, as the maintainer put it on 2026-12-22: the plugin looks after all the Codespaces that are on; a Codespace is an extension of the person's Orca on their computer and is paired with it; it comes with a template, a Codespace that is already set up; and forwarded ports are always private. The product is built new from these ideas.

## What changes

- **Codespaces**: a guided creation with a plan and a price before the yes; look up without waking; change of size; deletion only after a check for work that is not pushed.
- **Bots**: a Codespace is attached to one local bot, or standalone with bots of its own and a managing bot that the person names. The plugin tells that bot the news. Work goes there with Orca's own commands and mail.
- **Connection**: Orca's own SSH connection through `gh`. No server of the Orca company. Ports always private. The Codespace cannot control the computer.
- **Template**: a devcontainer that the person copies into their repository and changes: ready for Orca, agent tools by choice in the newest version, desktop and Chrome as options.
- **Time and cost**: a Codespace stays on while agents work, up to GitHub's 12 hours. With no work it is stopped after 30 minutes and stays stopped until the person or its bot says start (decided by the maintainer, 2026-12-22). The person is told what it costs.
- **Agent tools and panel**: everything by talking to an agent, and one small panel.

## Not in the first version

- Moving a bot that exists on the computer to a Codespace (decided by the maintainer, 2026-12-22).
- Using a Codespace with no bot and no pairing (decided by the maintainer, 2026-12-22).
- The Orca desktop app inside a Codespace (decided by the maintainer, 2026-12-22).
- A feature that wakes a stopped Codespace by itself (decided by the maintainer, 2026-12-22). The person or its bot says start.
- Permission given beforehand for automatic starts, and a limit on hours: they belonged to that feature.
- Taking over a Codespace that was made elsewhere: it is listed, and can be stopped and deleted.
- A managing bot on another computer.
- A message system of its own.
- Windows and Linux computers, tested.

## Capabilities

### New Capabilities

- `codespaces`: make, look up, change and delete Codespaces, and access to other repositories.
- `bots`: attached and standalone, the managing bot, and the news it gets.
- `connection`: the SSH connection to Orca, private ports, sign-ins.
- `template`: the devcontainer that the person copies and adapts.
- `time-and-cost`: staying on while agents work, the 12 hours, stopping, and the cost.
- `agent-tools`: the tools for agents, the panel, and how errors are told.

## Impact

- New repository skillguild-ai/codespaces-for-orca, MIT licence.
- On the person's computer: one plugin in Orca, one marked block per Codespace in `~/.ssh/config`, one folder with the plugin's records, and GitHub's `gh` signed in with the right for Codespaces.
- On GitHub: one folder in the repository that the person names, and the Codespaces, paid by the account that the plan names: 2 cores 0.18 US dollars an hour, 4 cores 0.36, storage 0.07 per GB and month; 120 core-hours a month are free on the Free plan (docs.github.com, read 2026-12-22).
