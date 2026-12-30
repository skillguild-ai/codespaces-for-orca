## MODIFIED Requirements

### Requirement: A plan holds once and not for long

A plan SHALL be good for one use and for 24 hours. When GitHub asks for the person's approval of extra permissions before a creation, the plan SHALL hold for 24 more hours from then. At the yes the plugin SHALL compare the plan with what is there now. It SHALL no longer hold when a fact in it has changed: account, payer, size, price, work that is not pushed, or an agent at work on the Codespace that was not at work in the plan. On such a difference it SHALL NOT act, and SHALL show the difference first. On another GitHub host it SHALL NOT act and SHALL name the host the plan belongs to; on its own host it holds as before.

#### Scenario: A yes some hours later

- **WHEN** the person says yes 23 hours after the plan was shown, and nothing in it has changed
- **THEN** the second call SHALL act

#### Scenario: A yes after a day

- **WHEN** the second call comes more than 24 hours after the plan was shown
- **THEN** it SHALL do nothing, and SHALL say that a new plan is needed

#### Scenario: The host changed

- **WHEN** a creation, resize, deletion, or template plan was made on `github.com` and `codespace_yes` is called after switching the host to `example.ghe.com`
- **THEN** the call SHALL do nothing and SHALL refuse, naming both hosts, and the plan SHALL still hold on `github.com` within its 24 hours

#### Scenario: The facts changed

- **WHEN** new work that is not pushed appears after the plan was shown
- **THEN** the second call SHALL delete nothing and SHALL answer with a new plan

#### Scenario: An agent began to work

- **WHEN** an agent that was not at work when a deletion plan was shown is at work at the yes
- **THEN** the second call SHALL delete nothing and SHALL answer with a new plan that names the agent at work

#### Scenario: Two calls at once

- **WHEN** two calls use the same plan at the same time
- **THEN** only one SHALL act

### Requirement: A small panel

The plugin SHALL have one panel in Orca that lists the Codespaces of the active GitHub host with their state, bot, time on and cost this month, and one item in the status bar with the number of Codespaces that the plugin made on the active host and that are on. When the active host is not `github.com`, the status bar item and the panel SHALL show the active host; when it is `github.com`, neither SHALL add a host label. In the panel's Settings, the person SHALL be able to switch the GitHub host among the supported hosts (`github.com` and `<name>.ghe.com`) whose active `gh` account is signed in; Settings SHALL draw at once and fill in only the host section when the host check returns. Settings SHALL offer no text input for a host name, SHALL show one general sign-in command line (for the active host when it is not signed in, else a visible `<name>.ghe.com` placeholder), and for each listed host that is not signed in SHALL show its own sign-in or refresh command. The panel SHALL open a Codespace's project in Orca, SHALL start and stop a Codespace, and SHALL open its desktop and show the password when the person clicks for it. Creating and changing SHALL be left to the talk with an agent.

#### Scenario: One is on at github.com

- **WHEN** the active host is `github.com` and one Codespace is on
- **THEN** the status bar SHALL show the count without a host name, and a click SHALL open the panel

#### Scenario: Status bar on a GHE.com host

- **WHEN** the active host is `example.ghe.com` and two Codespaces are on
- **THEN** the status bar SHALL show both the count and `example.ghe.com`

#### Scenario: Signed in to one host that is already active

- **WHEN** the active host is `github.com` and `gh` is signed in only to `github.com`
- **THEN** the everyday view SHALL stay unchanged, and Settings SHALL show the current host and the one sign-in command without a switcher

#### Scenario: Signed in only to a GHE.com host while default is github.com

- **WHEN** the active host is `github.com` and `gh` is signed in only to `example.ghe.com`
- **THEN** Settings SHALL allow switching to `example.ghe.com`

#### Scenario: Settings draws while the host list loads

- **WHEN** the person opens Settings while `gh` is still checking signed-in hosts
- **THEN** the rest of Settings SHALL draw at once and only the host section SHALL wait for the answer
