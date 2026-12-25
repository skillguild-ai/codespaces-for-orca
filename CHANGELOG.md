# Change log

## 0.1.0 (not released yet)

The first version, for one person on a Mac.

- A bot in Orca makes, starts, stops, resizes and deletes Codespaces with the plugin's tools. Each creation and size change shows a plan with its price first, each deletion shows what would be lost, and each happens only after your yes.
- Orca connects to each Codespace over SSH through GitHub's `gh`. Ports stay private.
- A Codespace stays on while agents work there, and stops after 30 minutes without work, or at GitHub's 12 hours. Its bot is told the news.
- A devcontainer template for your repository: ready for Orca, with the agent tools that you choose, and a desktop and Chrome as options.
- A small panel shows which Codespaces are on, until when, and about what they cost this month.
