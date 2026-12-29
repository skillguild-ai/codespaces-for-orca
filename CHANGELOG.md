# Change log

## Unreleased

- A plan of a new Codespace, a deletion, the template's copy or a new size holds for 24 hours, not 15 minutes. It is still used once, and at the yes the plugin still looks again and does nothing when something changed.
- A deletion that was begun but not confirmed looks at the Codespace again before it is tried once more. When what would be lost changed, or the new look is not complete, also when the first look was not complete either, it asks again with a new plan.
- An agent that began to work on a Codespace after its deletion plan was shown stops the deletion, and the new plan names it, also when another agent of the same name was at work before.

## 0.1.1 (2026-12-26)

No change in what the plugin does.

- New icon, cover, screenshots and description for the Orca plugin catalog.
- A new top of the README.
- A picture for shared links (`docs/social-preview.png`).

## 0.1.0 (2026-12-26)

The first version, for one person on a Mac.

- A bot in Orca makes, starts, stops, resizes and deletes Codespaces with the plugin's tools. Each creation and size change shows a plan with its price first, each deletion shows what would be lost, and each happens only after your yes.
- Orca connects to each Codespace over SSH through GitHub's `gh`. Ports stay private.
- A Codespace stays on while agents work there, and stops after 30 minutes without work, or at GitHub's 12 hours. Its bot is told the news.
- A devcontainer template for your repository: ready for Orca, with the agent tools that you choose, and a desktop and Chrome as options.
- A small panel shows which Codespaces are on, until when, and about what they cost this month.
