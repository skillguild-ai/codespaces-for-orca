# Change log

## 0.1.2 (2026-12-29)

- A plan of a new Codespace, a deletion, the template's copy or a new size holds for 24 hours, not 15 minutes. It is still used once, and at the yes the plugin still looks again and does nothing when something changed.
- A deletion that was begun but not confirmed looks at the Codespace again before it is tried once more. When what would be lost changed, or the new look is not complete, also when the first look was not complete either, it asks again with a new plan.
- An agent that began to work on a Codespace after its deletion plan was shown stops the deletion, and the new plan names it, also when another agent of the same name was at work before.
- The panel shows a newer answer also when each answer takes longer than the minute between two looks. Before, it could keep the first one, such as "On for 0 min".
- A bot chosen again in the panel while **Give the tools** or **Take them back** still runs for it shows its state after that change, not before.
- The README says more exactly what keeps a Codespace on while your Mac is closed: an agent that Orca reports as working. It also says that a Codespace that is on can keep a deleted secret until its next start. Its list of what nobody has tried yet has the results of the newer trials on a real Codespace.
- The design names the two nearest plugins in Orca's catalog in full, and records the results of the trials on a real Codespace.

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
