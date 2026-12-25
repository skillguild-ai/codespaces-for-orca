## ADDED Requirements

### Requirement: Orca's own SSH connection

The plugin SHALL connect a Codespace to Orca as an SSH host, through GitHub's `gh` command. It SHALL prepare everything, and SHALL then tell the person the few clicks that Orca leaves to a person. It SHALL say that the first connection takes a few minutes and shows no progress, and SHALL report by itself when the connection stands.

#### Scenario: First connection

- **WHEN** the Codespace is ready and the person clicks Connect as told
- **THEN** the plugin SHALL notice the connection without being asked, add the repository to Orca there, and tell the bot that it is ready

#### Scenario: Key not there yet

- **WHEN** this computer has no SSH key for Codespaces
- **THEN** the plugin SHALL have the key made before Orca opens its first connection

### Requirement: The person's SSH configuration stays theirs

The plugin SHALL write only inside one marked block per Codespace in the SSH configuration, and only after the person agreed to it once. Every other byte SHALL stay as it was. When the Codespace is removed, its block SHALL be removed. Before the first connection, and after each change of the file, the plugin SHALL check which settings really hold for the Codespace. When another entry of the person changes them, the plugin SHALL refuse to connect, name that entry, and leave it alone.

#### Scenario: Add and remove

- **WHEN** a Codespace is connected and later deleted
- **THEN** the SSH configuration SHALL be byte for byte what it was before

#### Scenario: A block that a person changed

- **WHEN** the person edited the inside of a marked block
- **THEN** the plugin SHALL show the difference and ask before it writes there

#### Scenario: A rule for all hosts

- **WHEN** the person's configuration forwards the SSH agent to all hosts
- **THEN** it SHALL still not be forwarded to the Codespace, or the plugin SHALL refuse to connect and say why

### Requirement: No server of the Orca company

Connecting, managing and working on a Codespace SHALL NOT need an account at, or a server of, the Orca company. The README SHALL say which way the traffic goes, and which data Orca's desktop app sends on its own and how to switch that off.

#### Scenario: Signed out of Orca

- **WHEN** the person has no Orca account
- **THEN** every function of the plugin SHALL work

### Requirement: Ports are always private

The plugin and its template SHALL NOT make a forwarded port visible to an organization or to the public, and SHALL offer no option for it. The README SHALL say that someone with the person's GitHub rights can open a port elsewhere, and that the plugin sees this only at its next look.

#### Scenario: Asked to open one

- **WHEN** an agent or the person asks the plugin for a public port
- **THEN** it SHALL refuse and say how to open the port privately

### Requirement: An open port is closed

The plugin SHALL look at the ports each time it connects to a Codespace and each time it opens a port or a way to the desktop. When it finds one that is not private, it SHALL set it back, look again, and tell the person at once. Until it is private, the plugin SHALL NOT open the desktop.

#### Scenario: A port was opened

- **WHEN** a port of a Codespace is found to be public
- **THEN** the plugin SHALL set it to private, check that it is, and say which port it was

#### Scenario: It cannot be set back

- **WHEN** GitHub refuses to make the port private
- **THEN** the plugin SHALL tell the person at once and offer to stop the Codespace

### Requirement: The Codespace does not control the computer

The connection SHALL NOT forward the SSH agent, and SHALL leave Orca's option that lets a host control the desktop off. The plugin SHALL NOT copy keys, tokens or sign-ins from the computer to the Codespace.

#### Scenario: A program on the Codespace

- **WHEN** a program on the Codespace runs an `orca` command
- **THEN** it SHALL reach the Codespace's own agents and terminals, and not those of the computer

### Requirement: Signing in is the person's act

When GitHub's `gh` is not signed in or lacks the right for Codespaces, the plugin SHALL name the command that the person runs, and SHALL NOT run it. For each agent tool that needs a sign-in on a new Codespace, it SHALL open the sign-in there and tell the person where to click. After the sign-in it SHALL make that account the active one there.

#### Scenario: The right is missing

- **WHEN** `gh` is signed in without the right for Codespaces
- **THEN** the plugin SHALL show the command that adds it and what it allows, and SHALL change nothing itself

#### Scenario: Signed in on the Codespace

- **WHEN** the person finishes the sign-in of an agent tool on the Codespace
- **THEN** a worker of that tool SHALL start there without another step

#### Scenario: Signed in already, or not known

- **WHEN** a sign-in is asked for and the tool is signed in there, or its state cannot be told, or its sign-in is open already
- **THEN** the plugin SHALL open no sign-in and SHALL say which of these it is

#### Scenario: The check that an agent starts

- **WHEN** the person wants to see that an agent of a tool starts
- **THEN** the plugin SHALL start at most one for each tool of a Codespace, without a message to a model
