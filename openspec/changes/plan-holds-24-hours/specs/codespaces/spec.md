## MODIFIED Requirements

### Requirement: Delete only with a yes that names it

The plugin SHALL delete a Codespace only after a yes that names it. After the deletion it SHALL remove the Codespace's entries from Orca and from the SSH configuration, and SHALL check on GitHub that the Codespace is gone.

#### Scenario: A Codespace that the plugin did not make

- **WHEN** the person asks to delete a Codespace that the plugin did not make
- **THEN** the question SHALL say that the plugin cannot tell what is on it

#### Scenario: An old yes

- **WHEN** a deletion was begun, its plan is older than 24 hours, and GitHub still has the Codespace
- **THEN** the plugin SHALL delete nothing without a new look and a new yes

#### Scenario: Another Codespace with the same name

- **WHEN** the Codespace of the plan is gone and another one has its name
- **THEN** the plugin SHALL NOT delete, change or disconnect the other one

#### Scenario: Deleted elsewhere

- **WHEN** GitHub has a Codespace no longer that the plugin made, and the account that made it is signed in
- **THEN** after a yes the plugin SHALL clear up what is left of it on this computer, and SHALL send GitHub no order
