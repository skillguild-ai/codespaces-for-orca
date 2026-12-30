## MODIFIED Requirements

### Requirement: A plan and a yes before anything is made

The plugin SHALL show one plan for each Codespace, with the price per hour, the price of storage while it is stopped, and the account that pays. When the active GitHub host is not `github.com`, the plan SHALL name the host and SHALL NOT say that estimates are before personal free hours. It SHALL say that Orca starts agents there with all permissions open. It SHALL make nothing before the person says yes to that plan.

#### Scenario: Plan before creation on github.com

- **WHEN** the active host is `github.com` and the person asks for a new Codespace and has answered the points
- **THEN** the plugin SHALL show the plan with size, price and payer as today, and no Codespace SHALL exist until the person says yes

#### Scenario: Plan before creation on a GHE.com host

- **WHEN** the active host is `example.ghe.com` and the person asks for a new Codespace
- **THEN** the plan SHALL name `example.ghe.com`, name the organization or enterprise that pays, omit personal free hours, and make nothing until the person says yes

#### Scenario: Another account would pay

- **WHEN** GitHub names an organization as the payer
- **THEN** the plan SHALL say so in its first line; and when the Codespace turns out to have another payer than the plan said, the plugin SHALL stop it and tell the person, unless a stop could delete it, in which case it SHALL only tell the person

#### Scenario: The person says no

- **WHEN** the person refuses the plan
- **THEN** nothing SHALL be made and no file SHALL be changed

### Requirement: Look up all Codespaces

The plugin SHALL list all Codespaces of the signed-in GitHub account on the active GitHub host and SHALL say which ones it made. When the active host is not `github.com`, the answer SHALL name the host. For each it SHALL show the state, taken from GitHub and not from Orca; the repository and branch; the size and price; and, when it is stopped, the date when GitHub will delete it.

#### Scenario: Orca says connected, GitHub says stopped

- **WHEN** Orca still shows the host as connected and GitHub reports the Codespace as stopped
- **THEN** the plugin SHALL show it as stopped

#### Scenario: Looking up on a GHE.com host

- **WHEN** the active host is `example.ghe.com` and a bot calls `codespaces_look`
- **THEN** the plugin SHALL query `example.ghe.com` and name `example.ghe.com` in the answer
