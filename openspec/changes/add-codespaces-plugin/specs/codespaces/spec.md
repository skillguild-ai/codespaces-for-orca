## ADDED Requirements

### Requirement: Guided creation

Before it makes a Codespace, the plugin SHALL settle these points with the person, and SHALL recommend an answer for each: how many Codespaces, and the bot for each; the repository and branch; whether to use one that the plugin made before; attached or standalone; the machine size; access to other repositories; the agent tools; the desktop and Chrome.

#### Scenario: Two groups of bots

- **WHEN** the person wants one Codespace for each of two bots
- **THEN** there SHALL be two plans, and each needs its own yes

### Requirement: A plan and a yes before anything is made

The plugin SHALL show one plan for each Codespace, with the price per hour, the price of storage while it is stopped, and the account that pays. It SHALL say that Orca starts agents there with all permissions open. It SHALL make nothing before the person says yes to that plan.

#### Scenario: Plan before creation

- **WHEN** the person asks for a new Codespace and has answered the points
- **THEN** the plugin SHALL show the plan with size, price and payer, and no Codespace SHALL exist until the person says yes

#### Scenario: Another account would pay

- **WHEN** GitHub names an organization as the payer
- **THEN** the plan SHALL say so in its first line; and when the Codespace turns out to have another payer than the plan said, the plugin SHALL stop it and tell the person, unless a stop could delete it, in which case it SHALL only tell the person

#### Scenario: The person says no

- **WHEN** the person refuses the plan
- **THEN** nothing SHALL be made and no file SHALL be changed

### Requirement: One yes makes one Codespace

One yes SHALL make at most one Codespace. When GitHub answers a creation with an error, the plugin SHALL look through all Codespaces of the account for the one it asked for before it tries again. When it cannot tell, it SHALL NOT try again and SHALL ask the person.

#### Scenario: GitHub answers with an error but made it

- **WHEN** GitHub answers the creation with HTTP 502 and the Codespace exists
- **THEN** the plugin SHALL go on with that Codespace and make no second one

#### Scenario: GitHub wants an approval first

- **WHEN** the plan asks for access to another repository and GitHub wants the person's approval
- **THEN** the plugin SHALL give the link, SHALL say that nothing is made yet, and SHALL go on after the approval with the same plan and no fewer rights

### Requirement: Access to other repositories, explained

The plugin SHALL explain two ways to reach more repositories, and when each fits. Fixed access is written in the devcontainer file, works for repositories of the same owner, and reaches only Codespaces made after it. A token that the person makes on GitHub fits access that changes, and is stored as an encrypted Codespaces secret.

#### Scenario: Access that is known beforehand

- **WHEN** the work needs to write to a second repository of the same owner
- **THEN** the plugin SHALL propose the devcontainer entry, and SHALL say that GitHub asks the person to approve it and that a Codespace that exists does not get it

#### Scenario: Access that changes later

- **WHEN** the person wants access that changes without a new Codespace
- **THEN** the plugin SHALL lead the person to make a token with the least rights and to store it as a secret, and SHALL say that it is on a running Codespace after a few seconds without a restart (a program that wants it as a variable needs a new terminal)

### Requirement: Tokens stay out of sight

The value of a token SHALL be entered only in GitHub's own page or prompt. It SHALL NOT pass through a chat, a tool of the plugin, a log or a file of the repository.

#### Scenario: A token in the chat

- **WHEN** a tool of the plugin gets a value that looks like a GitHub token
- **THEN** it SHALL refuse, store nothing, and say where the token belongs

### Requirement: Access is checked

After either way of giving access the plugin SHALL check from the Codespace that reading and pushing work, and SHALL say which one does not.

#### Scenario: Reading works, pushing does not

- **WHEN** the token lets the Codespace read the other repository but not push to it
- **THEN** the plugin SHALL say so before a worker relies on it

### Requirement: Look up all Codespaces

The plugin SHALL list all Codespaces of the signed-in GitHub account and SHALL say which ones it made. For each it SHALL show the state, taken from GitHub and not from Orca; the repository and branch; the size and price; and, when it is stopped, the date when GitHub will delete it.

#### Scenario: Orca says connected, GitHub says stopped

- **WHEN** Orca still shows the host as connected and GitHub reports the Codespace as stopped
- **THEN** the plugin SHALL show it as stopped

### Requirement: How the other side is doing

For a Codespace that it made, the plugin SHALL also show how long it has been on and when the 12 hours end, or that this is not known; its bot, and whether that bot exists; and the bots and agents there, what each one is doing, and when this was last seen.

#### Scenario: Started while the computer slept

- **WHEN** the plugin did not see when a Codespace was started
- **THEN** it SHALL call the end of its 12 hours an estimate or not known

### Requirement: Looking does not wake

Looking up SHALL NOT start a stopped Codespace.

#### Scenario: Looking at a stopped one

- **WHEN** the person asks how a stopped Codespace is doing
- **THEN** the plugin SHALL answer with what it last knew and when that was, and the Codespace SHALL stay stopped

### Requirement: Codespaces made elsewhere

The plugin SHALL list a Codespace that it did not make, and SHALL be able to stop and delete it when the person asks. It SHALL NOT connect it to Orca, pair it with a bot, stop it by itself or change anything on it.

#### Scenario: Asked to pair one

- **WHEN** the person asks to use a Codespace that the plugin did not make
- **THEN** the plugin SHALL say that the first version works only with its own, and SHALL offer to make one for the same repository

### Requirement: A stop never deletes

The plugin SHALL ask GitHub to keep a stopped Codespace for the set number of days, by default 30 and at least one, and SHALL read after the creation what GitHub really set. When GitHub would delete the Codespace at its stop, or this cannot be read, the plugin SHALL say so before any work starts there and SHALL NOT stop it by itself.

#### Scenario: A rule of the organization

- **WHEN** a rule sets the time to zero days
- **THEN** the plugin SHALL tell the person that a stop deletes everything there, and SHALL treat a stop like a deletion

### Requirement: Change

The plugin SHALL change the machine size on the person's yes, and SHALL say the new price and when the change takes effect. When the person asks for a change that needs a new Codespace or a rebuild, it SHALL say so and say what is lost by it.

#### Scenario: A bigger machine

- **WHEN** the person asks for 4 cores instead of 2 while agents work there
- **THEN** the plugin SHALL give the new price, say that the change needs a restart that ends the running programs, and change nothing before the yes

#### Scenario: Something fixed at creation

- **WHEN** the person asks to change the idle time of GitHub for a Codespace that exists
- **THEN** the plugin SHALL say that GitHub sets it only at creation

### Requirement: Delete only with a yes that names it

The plugin SHALL delete a Codespace only after a yes that names it. After the deletion it SHALL remove the Codespace's entries from Orca and from the SSH configuration, and SHALL check on GitHub that the Codespace is gone.

#### Scenario: A Codespace that the plugin did not make

- **WHEN** the person asks to delete a Codespace that the plugin did not make
- **THEN** the question SHALL say that the plugin cannot tell what is on it

#### Scenario: An old yes

- **WHEN** a deletion was begun, its plan is older than 15 minutes, and GitHub still has the Codespace
- **THEN** the plugin SHALL delete nothing without a new look and a new yes

#### Scenario: Another Codespace with the same name

- **WHEN** the Codespace of the plan is gone and another one has its name
- **THEN** the plugin SHALL NOT delete, change or disconnect the other one

#### Scenario: Deleted elsewhere

- **WHEN** GitHub has a Codespace no longer that the plugin made, and the account that made it is signed in
- **THEN** after a yes the plugin SHALL clear up what is left of it on this computer, and SHALL send GitHub no order

### Requirement: What would be lost is told first

Before it asks for the yes to a deletion, the plugin SHALL report what exists only there: files that are not committed, stashes, commits and branches that are not on GitHub, in every checkout of every repository there, and the bots that live there with their memory. It SHALL say when it looked and what it could not look at.

#### Scenario: Work that is not pushed

- **WHEN** the person asks to delete a Codespace with a branch that is not on GitHub and is checked out nowhere
- **THEN** the plugin SHALL name the branch and offer to push it first, and SHALL delete nothing before the yes

#### Scenario: Bots live there

- **WHEN** the Codespace is standalone
- **THEN** the question SHALL name the bots that go with it

#### Scenario: Stopped, and used after the last look

- **WHEN** the Codespace is stopped and was used after the last look
- **THEN** the plugin SHALL say that it does not know whether everything is pushed, and SHALL offer to start it to look
