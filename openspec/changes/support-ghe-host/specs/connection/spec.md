## ADDED Requirements

### Requirement: One GitHub host at a time

The plugin SHALL talk to one configured GitHub host at a time: `github.com` by default, or a GitHub Enterprise Cloud with data residency host (`<name>.ghe.com`). Every `gh` call, SSH connection script call, and web link to GitHub SHALL use that host. When the configured host is `github.com`, behaviour SHALL remain unchanged.

#### Scenario: Default host

- **WHEN** no GitHub host has been configured
- **THEN** the plugin SHALL use `github.com` and behave as it does today

#### Scenario: Switching to a GHE.com host

- **WHEN** the person switches the host in the panel to `example.ghe.com`
- **THEN** subsequent `gh` calls, web links, background rounds, and open bot chats' tool calls SHALL use `example.ghe.com` without restarting Orca or reopening chats

#### Scenario: Switching while an action is under way

- **WHEN** a start, stop, or panel action is under way on the current host and the person tries to switch to another host
- **THEN** the plugin SHALL refuse the switch, name what is under way, and keep the current host

#### Scenario: Switching while a Codespace on the current host is on

- **WHEN** one or more plugin-made Codespaces on the current host are on and the person chooses another host
- **THEN** the plugin SHALL warn that it stops watching and auto-stopping them while switched away, and SHALL switch only after the person confirms

#### Scenario: Switching back keeps prior SSH entries and records

- **WHEN** the person switches from `github.com` to `example.ghe.com` and later switches back to `github.com`
- **THEN** the SSH configuration entries and records for `github.com` Codespaces SHALL still be intact, and a stopped Codespace on an inactive host SHALL NOT be started by Orca's reconnects

## MODIFIED Requirements

### Requirement: Signing in is the person's act

When GitHub's `gh` is not signed in to the configured host or lacks the right for Codespaces on it, the plugin SHALL name the command with `-h <host>` that the person runs, and SHALL NOT run it. When a wanted host is not signed in, the panel SHALL show only the one sign-in command for the person to run. For each agent tool that needs a sign-in on a new Codespace, it SHALL open the sign-in there and tell the person where to click. After the sign-in it SHALL make that account the active one there.

#### Scenario: Not signed in to the active GHE.com host

- **WHEN** the active host is `example.ghe.com` and `gh` is not signed in to it
- **THEN** the plugin SHALL show `gh auth login -h example.ghe.com -s codespace` and SHALL NOT run it

#### Scenario: The right is missing on the active host

- **WHEN** `gh` is signed in to `example.ghe.com` without the right for Codespaces
- **THEN** the plugin SHALL show `gh auth refresh -h example.ghe.com -s codespace` and what it allows, and SHALL change nothing itself

#### Scenario: Wanted host is not signed in

- **WHEN** the person opens Settings in the panel and wants a GHE.com host that `gh` is not signed in to
- **THEN** the panel SHALL offer no free-text host input and SHALL show only the one sign-in command for the person to run in a terminal

#### Scenario: Signed in on the Codespace

- **WHEN** the person finishes the sign-in of an agent tool on the Codespace
- **THEN** a worker of that tool SHALL start there without another step

#### Scenario: Signed in already, or not known

- **WHEN** a sign-in is asked for and the tool is signed in there, or its state cannot be told, or its sign-in is open already
- **THEN** the plugin SHALL open no sign-in and SHALL say which of these it is

#### Scenario: The check that an agent starts

- **WHEN** the person wants to see that an agent of a tool starts
- **THEN** the plugin SHALL start at most one for each tool of a Codespace, without a message to a model
