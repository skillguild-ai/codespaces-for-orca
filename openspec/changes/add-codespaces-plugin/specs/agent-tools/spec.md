## ADDED Requirements

### Requirement: Talking to an agent does everything

Every function of the plugin SHALL be usable by a person who talks to an agent in Orca, except reading the password of a desktop, opening a project in Orca, and opening a desktop, which are a click in the panel. The plugin SHALL give its tools only to the bots that the person names, and SHALL tell the person how to give them to another bot or take them back.

#### Scenario: Asked in plain words

- **WHEN** the person tells a bot with the tools "how is my Codespace doing"
- **THEN** the bot SHALL be able to answer from the plugin's tools alone

#### Scenario: A bot without the tools

- **WHEN** a bot was not named by the person
- **THEN** it SHALL NOT see the plugin's tools

### Requirement: Who may do what

A bot with the tools SHALL be able to look up every Codespace. Only the paired or managing bot SHALL be able to start, stop, change or delete a Codespace through the tools, or name another bot for it. A worker of a bot SHALL only be able to look up. When the plugin cannot tell who calls, it SHALL allow only looking up. Each open chat of a bot SHALL count as the bot; its workers SHALL NOT, and a closed chat SHALL only be able to look up.

#### Scenario: A worker calls

- **WHEN** a worker of the paired bot calls the tool that deletes
- **THEN** the tool SHALL refuse and say that the bot itself has to do it

#### Scenario: Another bot calls

- **WHEN** a bot that is neither paired nor managing asks to stop the Codespace
- **THEN** the tool SHALL refuse and name the bot that can

### Requirement: What every bot with the tools may do

Every bot with the tools, and no worker, SHALL be able to:

- plan and make a Codespace, for itself or for another bot that the person names;
- name a bot for a Codespace that has none;
- change the person's defaults, and write the template's copy;
- stop and delete a Codespace that the plugin did not make, or whose record is damaged and names no bot.

#### Scenario: The bot of a Codespace is gone

- **WHEN** a bot with the tools asks to start a Codespace whose bot is gone
- **THEN** the tool SHALL refuse and say that the person has to name a bot first

#### Scenario: Gone at GitHub, and without a bot

- **WHEN** a bot with the tools asks to clear up a Codespace that GitHub has no longer and that has no bot
- **THEN** the tool SHALL do so after the person's yes, because no bot can be named for it any more

### Requirement: Two steps for what costs or destroys

A tool that makes a Codespace, changes its size, deletes it or writes the template's copy SHALL do nothing at the first call except answer with the plan, for the agent to show to the person. Only a second call that names that plan and carries the words with which the person said yes SHALL act. These words SHALL be kept with the time, and for making, changing the size and deleting the panel SHALL show them.

#### Scenario: Deleting by mistake

- **WHEN** an agent calls the delete tool once
- **THEN** nothing SHALL be deleted, and the answer SHALL name the Codespace and what would be lost

#### Scenario: No words of the person

- **WHEN** the second call comes without the person's words
- **THEN** the tool SHALL refuse

### Requirement: A plan holds once and not for long

A plan SHALL be good for one use and for 15 minutes. When GitHub asks for the person's approval of extra permissions before a creation, the plan SHALL hold for 15 more minutes from then. It SHALL no longer hold when a fact in it has changed: account, payer, size, price or work that is not pushed.

#### Scenario: The facts changed

- **WHEN** new work that is not pushed appears after the plan was shown
- **THEN** the second call SHALL delete nothing and SHALL answer with a new plan

#### Scenario: Two calls at once

- **WHEN** two calls use the same plan at the same time
- **THEN** only one SHALL act

### Requirement: A small panel

The plugin SHALL have one panel in Orca that lists the Codespaces with their state, bot, time on and cost this month, and one item in the status bar with the number of Codespaces that the plugin made and that are on. The panel SHALL open a Codespace's project in Orca, SHALL start and stop a Codespace, and SHALL open its desktop and show the password when the person clicks for it. Creating and changing SHALL be left to the talk with an agent.

#### Scenario: One is on

- **WHEN** one Codespace is on
- **THEN** the status bar SHALL show it, and a click SHALL open the panel

### Requirement: Clear errors

When a step fails, the plugin SHALL say what failed, what state things are in now, and what the person or the agent can do. It SHALL NOT report a step as done before it has checked the result on GitHub or in Orca.

#### Scenario: The network drops during creation

- **WHEN** the connection to GitHub is lost after the yes
- **THEN** the plugin SHALL say that it does not know yet whether the Codespace exists, and SHALL look again before anything else

### Requirement: Systems

The first version SHALL be made and tested for macOS. On another system the plugin SHALL say that it was not tested there.

#### Scenario: On Linux

- **WHEN** the plugin is switched on in Orca on Linux
- **THEN** it SHALL say once that it was tested on macOS only
