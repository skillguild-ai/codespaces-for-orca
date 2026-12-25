## ADDED Requirements

### Requirement: Attached or standalone

Each Codespace that the plugin looks after SHALL be attached or standalone. An attached one runs the workers of one local bot, its paired bot. A standalone one has bots of its own, and the person SHALL name a managing bot for it. The paired or managing bot SHALL live on the computer where the plugin runs, and so never on the Codespace that it manages. The plugin SHALL ask which kind the person wants, and SHALL keep the answer. Using a Codespace with no bot is not supported in the first version.

#### Scenario: Attached

- **WHEN** a bot's chat asks for a Codespace for its own workers
- **THEN** the plugin SHALL record that bot as the paired bot

#### Scenario: Standalone

- **WHEN** the person wants bots that live on the Codespace
- **THEN** the plugin SHALL ask which bot manages it and SHALL NOT create it before one is named

#### Scenario: A manager that lives elsewhere

- **WHEN** the person names a bot that lives on that Codespace, or on another computer, as its managing bot
- **THEN** the plugin SHALL refuse and say why: that bot cannot start a Codespace that is stopped, or cannot be reached for sure

### Requirement: The bot is gone

When the paired or managing bot no longer exists, the plugin SHALL ask the person to name another one. Until then it SHALL show the Codespace as having no bot and SHALL bring its news to the person. For a Codespace that GitHub no longer has it SHALL NOT ask.

#### Scenario: Paired bot deleted

- **WHEN** the person deletes the paired bot in Orca
- **THEN** the plugin SHALL tell the person which Codespace has no bot now, and SHALL ask for another one

### Requirement: News for the bot

The plugin SHALL tell the paired or managing bot, in its Home Chat, when the Codespace is ready, when its 12 hours end within the set time, by default 30 minutes, when it has stopped and why as far as known, and when the plugin could not tell whether there is work. A message SHALL state what happened and what the bot may do about it. The plugin SHALL NOT tell the bot of a stop that this bot asked for itself, because it has the answer of its own call.

#### Scenario: Before the 12 hours end

- **WHEN** a Codespace with agents at work has about 30 minutes left and the computer is on
- **THEN** its bot SHALL get one message with the expected time of the stop and the advice to have work pushed

#### Scenario: The computer slept through it

- **WHEN** the computer slept during the last 30 minutes and wakes after the stop
- **THEN** the bot SHALL get the news of the stop only, and not the warning

### Requirement: News is told once and is not lost

Each event SHALL be told once, also when the plugin or Orca starts again in between. Only when the plugin ends between showing a notification and noting that it was shown, that notification MAY come once more. When a message is refused, or it is not known whether it arrived, the person SHALL get a notification with the same content, and the message SHALL NOT be sent again.

#### Scenario: Not delivered

- **WHEN** Orca refuses the message to the bot
- **THEN** the person SHALL see a notification with the same content

### Requirement: Work goes there with Orca's own means

Workers and bots on a Codespace SHALL be started, asked and followed with Orca's own commands and mail. The plugin SHALL add no message system. It SHALL tell the bot the name under which Orca knows the Codespace. It SHALL also say that a worker there does not have the rules, skills and permission settings that the bot has on the local computer.

#### Scenario: First worker

- **WHEN** an attached Codespace is ready
- **THEN** the message to the paired bot SHALL give the server's name, how to start a worker there, and the note on rules and permissions

### Requirement: No bot kit is assumed

Everything that a person or an agent reads from the plugin SHALL work for a person who made one bot by hand. It SHALL NOT assume a bot kit, a fleet or a bot of a certain name. The README MAY recommend a kit.

#### Scenario: One bot, made by hand

- **WHEN** a person with a single bot and no kit goes through creation
- **THEN** no question and no message SHALL mention a kit, a fleet or a bot that the person does not have
