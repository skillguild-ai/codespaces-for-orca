## ADDED Requirements

### Requirement: On while agents work

A Codespace SHALL stay on while an agent on it is at work, also when no computer is connected to it, until GitHub's limit of 12 hours. An agent that waits for a person is not at work. What keeps it on SHALL do so only while an agent is at work, while a program runs when the person said that programs count, or for a time that the person set, and SHALL need no token from the person.

#### Scenario: The computer is closed

- **WHEN** the person closes the computer while an agent works on the Codespace for two more hours
- **THEN** the Codespace SHALL stay on until the agent is done

#### Scenario: Done, with nobody connected

- **WHEN** the last agent is done and no computer is connected
- **THEN** the Codespace SHALL stop by GitHub's idle time, 30 minutes unless the person or a rule of the organization set another

#### Scenario: Staying on does not work

- **WHEN** GitHub no longer accepts the means that keeps the Codespace on
- **THEN** the plugin SHALL find this at its next connection, SHALL say that the Codespace will stop when the computer is closed, and SHALL tell the bot once

### Requirement: No work, so it stops

The plugin SHALL stop a Codespace that has had no work for the set time, by default 30 minutes, also while Orca is connected to it. No work means: no agent at work, no key typed in a terminal there, nobody at its desktop, and no program running when the person said that programs count. After the stop it SHALL ask, through the bot, whether to keep the Codespace, start it again or delete it.

#### Scenario: The work is done

- **WHEN** the last agent is done and nobody uses the Codespace for 30 minutes, with Orca connected
- **THEN** the Codespace SHALL stop, and the news SHALL name any work that is not pushed

#### Scenario: The person types where nothing is shown

- **WHEN** no agent is at work and the person typed in a terminal 10 minutes ago, with no output since
- **THEN** the Codespace SHALL stay on

#### Scenario: Typed ahead

- **WHEN** a program that does not read the keyboard runs in a terminal, and the person types the next command into it and leaves
- **THEN** these keys SHALL count as work only from the moment when they are read, and the README SHALL say so

#### Scenario: A log that prints without end

- **WHEN** a program prints a line every minute, nobody works there, and the person has not said that programs count as work
- **THEN** the Codespace SHALL stop

#### Scenario: One agent waits, another works

- **WHEN** one agent waits for a person and another one works
- **THEN** the Codespace SHALL stay on

#### Scenario: Only waiting agents

- **WHEN** an agent has waited for a person for 30 minutes and nothing else happens there
- **THEN** the Codespace SHALL stop, and the news SHALL name the agent that was waiting

### Requirement: Stay on for a given time

The person SHALL be able to say for how long a Codespace stays on whether or not there is work, up to the 12 hours.

#### Scenario: A long program of the person

- **WHEN** the person says that the Codespace must stay on for three hours
- **THEN** it SHALL stay on for that time, also with the computer closed

### Requirement: The person can change the settings

The times and choices that the plugin makes for the person SHALL be settings with a default, and none of them SHALL be fixed in the code. The person SHALL be able to change each one at any time, for one Codespace and as the default for new ones. A new default SHALL change no Codespace that exists. A change SHALL hold without a rebuild. What GitHub lets nobody change after the creation SHALL be free to choose at the creation.

#### Scenario: Which ones

- **WHEN** the person asks what can be changed
- **THEN** the plugin SHALL name at least these with their present value: how long without work before the stop, or no stop at all; whether a running program counts as work, by default not; how long it stays on whatever happens there; how long before the end of the 12 hours the bot is told; and, at the creation, the machine, GitHub's idle time and the days that a stopped Codespace is kept

#### Scenario: A longer time

- **WHEN** the person says that a Codespace stops only after two hours without work, or never
- **THEN** this SHALL hold from the next look on, and the plugin SHALL say about what it can cost a day, and that GitHub's idle time goes on counting while the computer is closed

#### Scenario: Programs count as work

- **WHEN** the person says that running programs count as work on a Codespace
- **THEN** it SHALL stay on while a program runs in the foreground of a terminal there, also with the computer closed, and the plugin SHALL say that a forgotten one can cost up to 12 hours

#### Scenario: A time to stay on, for new ones

- **WHEN** the person asks for a time until which every new Codespace stays on whatever happens there
- **THEN** the plugin SHALL refuse it, and SHALL say that this one is set only for a Codespace that exists

#### Scenario: Something that GitHub fixes

- **WHEN** the person asks for more than GitHub allows, such as 20 hours on without a stop
- **THEN** the plugin SHALL say that this limit is GitHub's, and what is possible

#### Scenario: Changed while it is off

- **WHEN** the person changes a setting while the Codespace is stopped
- **THEN** it SHALL hold from the next start on

#### Scenario: What is not a setting

- **WHEN** someone asks to switch off private ports, or the yes before a creation or a deletion
- **THEN** the plugin SHALL refuse

### Requirement: No stop in doubt

The plugin SHALL look on the Codespace itself right before it stops it for lack of work. When it cannot see for sure that there is no work, it SHALL NOT stop the Codespace, and SHALL tell the bot once.

#### Scenario: The look fails

- **WHEN** the Codespace is on and does not answer the look
- **THEN** it SHALL stay on, and the news SHALL say that it goes on costing money and how to stop it

### Requirement: Stopped stays stopped

The person and the paired or managing bot SHALL be able to stop a Codespace at any time. A stopped Codespace SHALL stay stopped, whoever or whatever stopped it, also against Orca's reconnect, until the person or that bot says start. The plugin SHALL confirm a stop on GitHub before it calls it stopped. When its records are missing or cannot be read, Orca's connection SHALL be refused.

#### Scenario: Orca stays open

- **WHEN** the plugin stopped a Codespace and Orca stays open for an hour
- **THEN** the Codespace SHALL have been off for the whole hour

#### Scenario: Stopped on GitHub's page

- **WHEN** the person stops the Codespace on GitHub's page while an agent works
- **THEN** it SHALL stay stopped

#### Scenario: Started again

- **WHEN** the person or the bot says start
- **THEN** the Codespace SHALL start and Orca SHALL connect to it, or the plugin SHALL name the one click that is needed

#### Scenario: Stopped while agents work

- **WHEN** a bot asks to stop a Codespace on which an agent is at work
- **THEN** the plugin SHALL name that agent, and SHALL stop the Codespace only when the bot asks again with that knowledge

#### Scenario: Started on GitHub's page

- **WHEN** someone starts the stopped Codespace on GitHub's page
- **THEN** the plugin SHALL leave it on, show it as on, and count the set time without work from then, except within two minutes after a stop, when it SHALL stop it once more

### Requirement: The 12 hours

The plugin SHALL say at creation that GitHub stops every Codespace after 12 hours, that programs end then, and that files stay. When a Codespace stops that the plugin did not stop, its bot SHALL be told, with the agents that were last seen at work. The bot can then say start and let the work go on.

#### Scenario: Agents at work

- **WHEN** GitHub stops a Codespace at its limit while an agent works and the computer is on
- **THEN** the bot SHALL be told within three minutes which agent was at work and how to start the Codespace

#### Scenario: Computer asleep

- **WHEN** GitHub stops a Codespace while the computer sleeps, and the computer wakes later
- **THEN** the Codespace SHALL stay stopped, and the bot SHALL then be told what was last seen at work there and when that was

### Requirement: Cost is told

The plugin SHALL show for each Codespace the hours it was on this month and about what they cost at GitHub's list price, and the price of storage for each GB and month (also while it is stopped), saying that storage is not in the estimate because GitHub does not say how much is used. It SHALL call this an estimate, with the date of the price, and SHALL say so when it could not watch for a part of the time.

#### Scenario: The computer was off

- **WHEN** the computer was off while a Codespace may have been on
- **THEN** the shown hours SHALL say that a part of the time was not watched and is not counted
