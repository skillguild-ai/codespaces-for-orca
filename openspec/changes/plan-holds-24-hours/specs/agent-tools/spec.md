## MODIFIED Requirements

### Requirement: A plan holds once and not for long

A plan SHALL be good for one use and for 24 hours. When GitHub asks for the person's approval of extra permissions before a creation, the plan SHALL hold for 24 more hours from then. At the yes the plugin SHALL compare the plan with what is there now. It SHALL no longer hold when a fact in it has changed: account, payer, size, price, work that is not pushed, or an agent at work on the Codespace that was not at work in the plan. On such a difference it SHALL NOT act, and SHALL show the difference first.

#### Scenario: A yes some hours later

- **WHEN** the person says yes 23 hours after the plan was shown, and nothing in it has changed
- **THEN** the second call SHALL act

#### Scenario: A yes after a day

- **WHEN** the second call comes more than 24 hours after the plan was shown
- **THEN** it SHALL do nothing, and SHALL say that a new plan is needed

#### Scenario: The facts changed

- **WHEN** new work that is not pushed appears after the plan was shown
- **THEN** the second call SHALL delete nothing and SHALL answer with a new plan

#### Scenario: An agent began to work

- **WHEN** an agent that was not at work when a deletion plan was shown is at work at the yes
- **THEN** the second call SHALL delete nothing and SHALL answer with a new plan that names the agent at work

#### Scenario: Two calls at once

- **WHEN** two calls use the same plan at the same time
- **THEN** only one SHALL act
