## ADDED Requirements

### Requirement: One GitHub host at a time

The plugin SHALL use one GitHub host at a time (`github.com` default, or `<name>.ghe.com`) for all `gh` calls, SSH scripts, and GitHub links. Switching SHALL be refused while an action runs or a plugin-made Codespace on the current host is on, starting, stopping, or its state cannot be told. When the current host cannot be reached at all, the plugin SHALL decide by its own records, and SHALL allow the switch when they all say off. On `github.com`, behaviour SHALL stay unchanged.

#### Scenario: Default host

- **WHEN** no GitHub host has been configured
- **THEN** the plugin SHALL use `github.com` and behave as it does today

#### Scenario: Switching to a GHE.com host

- **WHEN** all plugin-made Codespaces on the current host are off and no action is under way, and the person switches the host in the panel to `example.ghe.com`
- **THEN** subsequent `gh` calls, web links, background rounds, and open bot chats' tool calls SHALL use `example.ghe.com` without restarting Orca or reopening chats

#### Scenario: Switching while a Codespace on the current host is on or busy

- **WHEN** any plugin-made Codespace on the current host is on, being started, or being stopped (or a panel action is under way) and the person tries to switch to another host
- **THEN** the plugin SHALL refuse the switch, SHALL name those Codespaces, SHALL tell the person to stop them first in the panel (or wait for the action to finish), and SHALL keep the current host

#### Scenario: Switching when the current host cannot be reached

- **WHEN** the current host cannot be reached at all and the person tries to switch to another host
- **THEN** the plugin SHALL decide by its own records: the switch SHALL be allowed when every plugin-made Codespace's record says off, and SHALL be refused when any record says on or stopping or has an order

#### Scenario: Tool called for a Codespace of another host

- **WHEN** a tool call names a plugin-made Codespace whose record is under another GitHub host
- **THEN** the plugin SHALL do nothing, SHALL name that GitHub host, and SHALL say that the person switches the host in the panel

#### Scenario: Switching back keeps prior SSH entries and records

- **WHEN** the person switches from `github.com` to `example.ghe.com` and later switches back to `github.com`
- **THEN** the SSH configuration entries and records for `github.com` Codespaces SHALL still be intact, and a stopped Codespace on an inactive host SHALL NOT be started by Orca's reconnects

## MODIFIED Requirements

### Requirement: Signing in is the person's act

When GitHub's `gh` is not signed in to the configured host or lacks the right for Codespaces on it, the plugin SHALL name the command with `-h <host>` that the person runs, and SHALL NOT run it. When Settings opens, the panel SHALL have no text input for a host name, SHALL show one general sign-in command line, and for each listed host that is not signed in SHALL show its own sign-in or refresh command. For each agent tool that needs a sign-in on a new Codespace, it SHALL open the sign-in there and tell the person where to click. After the sign-in it SHALL make that account the active one there.

#### Scenario: Not signed in to the active GHE.com host

- **WHEN** the active host is `example.ghe.com` and `gh` is not signed in to it
- **THEN** the plugin SHALL show `gh auth login -h example.ghe.com -s codespace` and SHALL NOT run it

#### Scenario: The right is missing on the active host

- **WHEN** `gh` is signed in to `example.ghe.com` without the right for Codespaces
- **THEN** the plugin SHALL show `gh auth refresh -h example.ghe.com -s codespace` and what it allows, and SHALL change nothing itself

#### Scenario: Wanted host is not signed in

- **WHEN** Settings opens in the panel
- **THEN** it SHALL offer no text input for a host name, SHALL show one general sign-in command line (`gh auth login -h <activeHost> -s codespace` when the active host is not signed in, else the visible placeholder `gh auth login -h <name>.ghe.com -s codespace`, never `example.ghe.com`), and for each listed host that is not signed in SHALL show its own sign-in or refresh command

#### Scenario: Signed in on the Codespace

- **WHEN** the person finishes the sign-in of an agent tool on the Codespace
- **THEN** a worker of that tool SHALL start there without another step

#### Scenario: Signed in already, or not known

- **WHEN** a sign-in is asked for and the tool is signed in there, or its state cannot be told, or its sign-in is open already
- **THEN** the plugin SHALL open no sign-in and SHALL say which of these it is

#### Scenario: The check that an agent starts

- **WHEN** the person wants to see that an agent of a tool starts
- **THEN** the plugin SHALL start at most one for each tool of a Codespace, without a message to a model
