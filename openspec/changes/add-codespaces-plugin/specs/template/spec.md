## ADDED Requirements

### Requirement: The person's own copy

The plugin SHALL bring a devcontainer template and put a copy into the repository that the person names, in a folder of its own beside any devcontainer that the repository has. It SHALL show the files, and SHALL commit and push them only on the person's yes. After that the copy belongs to the person: the plugin SHALL NOT change it.

#### Scenario: The repository has a devcontainer already

- **WHEN** the repository has its own devcontainer
- **THEN** that file SHALL stay unchanged, and the plugin's Codespaces SHALL use the plugin's copy

#### Scenario: A newer template

- **WHEN** a new version of the plugin has a newer template and the person changed their copy
- **THEN** the plugin SHALL say so and show the difference, and the copy SHALL stay as it is until the person asks an agent to take something over

### Requirement: Ready for Orca

A Codespace made from the template SHALL have all that Orca needs to connect over SSH and to run its own server. The Orca desktop app SHALL NOT be installed.

#### Scenario: Fresh Codespace

- **WHEN** a Codespace is made from the template with no option chosen
- **THEN** Orca SHALL connect to it, and a terminal and a worktree SHALL work there

### Requirement: Agent tools by choice, newest version

The person SHALL choose the agent command-line tools, any number of them or none. The first version aims at Claude Code, Codex, Antigravity and GitHub Copilot, and SHALL offer only those whose installation, sign-in and first start were tested on a real Codespace. Each SHALL be installed from its maker in the newest version. At each start of the Codespace the template SHALL look for newer versions and install them. A failure SHALL be reported and SHALL NOT keep the Codespace from starting.

#### Scenario: Two tools chosen

- **WHEN** the person chose Claude Code and Codex
- **THEN** both SHALL run there in their newest version, and the other two SHALL NOT be installed

#### Scenario: A maker's site is down

- **WHEN** a tool cannot be updated at a start
- **THEN** the version that is there SHALL stay usable, and the status SHALL name the failure

#### Scenario: A tool that failed its test

- **WHEN** one of the four could not be signed in on a real Codespace
- **THEN** the plugin SHALL NOT offer it, and the README SHALL say so

### Requirement: Desktop and Chrome are options

A desktop in the browser (noVNC) and Chrome SHALL be two options, both off unless the person chooses them. Chrome SHALL be usable by agents without the desktop. The desktop SHALL have a random password, made on each Codespace and kept out of the repository, and SHALL be reachable only through a private port.

#### Scenario: Nothing chosen

- **WHEN** the person chose neither
- **THEN** neither SHALL be installed

#### Scenario: Desktop chosen

- **WHEN** the person opens the desktop
- **THEN** it SHALL open at an address on their own computer, the password SHALL be shown in the plugin's panel only, and Chrome SHALL be there if it was chosen

### Requirement: A place for the person's own setup

The template SHALL have one marked place for the person's own commands, run when a Codespace is made. A failure there SHALL be reported and SHALL NOT keep Orca from connecting.

#### Scenario: Own command fails

- **WHEN** one of the person's commands ends with an error
- **THEN** Orca SHALL still be able to connect, and the status SHALL show the error
