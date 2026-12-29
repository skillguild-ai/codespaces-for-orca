## MODIFIED Requirements

### Requirement: Delete only with a yes that names it

The plugin SHALL delete a Codespace only after a yes that names it. After the deletion it SHALL remove the Codespace's entries from Orca and from the SSH configuration, and SHALL check on GitHub that the Codespace is gone.

#### Scenario: A Codespace that the plugin did not make

- **WHEN** the person asks to delete a Codespace that the plugin did not make
- **THEN** the question SHALL say that the plugin cannot tell what is on it

#### Scenario: An old yes

- **WHEN** a deletion was begun, its plan is older than 24 hours, and GitHub still has the Codespace
- **THEN** the plugin SHALL delete nothing without a new look and a new yes

#### Scenario: A deletion that was begun is tried again

- **WHEN** a deletion was begun and not confirmed, its plan still holds, GitHub still has the Codespace, and the call is made again with the same yes
- **THEN** the plugin SHALL look at the Codespace again before any new order, and when what would be lost differs from the plan, or the new look is not complete (it is not current, or not everything could be looked at), also when the plan's look was not complete either, it SHALL send no order and SHALL answer with a new plan that needs a new yes

#### Scenario: A deletion that was begun is asked for again

- **WHEN** the person asks again for the deletion of a Codespace whose deletion was begun, and GitHub still has the Codespace
- **THEN** the plugin SHALL answer with a new plan from a new look, and the old yes SHALL no longer count

#### Scenario: Another Codespace with the same name

- **WHEN** the Codespace of the plan is gone and another one has its name
- **THEN** the plugin SHALL NOT delete, change or disconnect the other one

#### Scenario: Deleted elsewhere

- **WHEN** GitHub has a Codespace no longer that the plugin made, and the account that made it is signed in
- **THEN** after a yes the plugin SHALL clear up what is left of it on this computer, and SHALL send GitHub no order
