## Why

The plugin fixes `github.com` in every `gh` call, every sign-in and scope hint, every web link, and its helper scripts. A person whose organization runs its repositories and Codespaces on GitHub Enterprise Cloud with data residency (`<name>.ghe.com`, for example `example.ghe.com`) cannot use the plugin even when `gh` is signed in to that host with the `codespace` scope: the plugin asks `github.com` and tells them to sign in or refresh scopes on `github.com` (issue 40).

## What changes

- **One GitHub host at a time, switchable in the panel** (Maintainer, 2026-12-29). The default stays `github.com`, and everyday use on `github.com` does not change.
- **Host selection from `gh`'s signed-in hosts** (Maintainer, 2026-12-29). In the panel's Settings, the person chooses from the supported hosts (`github.com` and `<name>.ghe.com`) whose active `gh` account is signed in (`state: "success"`, or an expired `refreshable` token whose refresh token has not expired). Settings draws immediately while the host section loads without refreshing stored tokens. Settings has no text input for a host name; it shows one general sign-in command line plus the sign-in or refresh command for each listed host that is not signed in.
- **Sign-in, scope, and CLI hints name the active host** (Maintainer, 2026-12-29), and every `gh` call and web link uses the active host.
- **Status bar and panel show the host when it is not `github.com`** (Maintainer, 2026-12-29). On `github.com`, both stay as they are today.
- **Safe switching and cross-host isolation.** Switching is refused while any plugin-made Codespace on the current host is on, starting, or stopping (or while a panel action is under way), naming them so the person stops them first in the panel. Plans and template copies carry `githubHost` and do not act on another host (while still holding on their own host within 24 hours). A tool call naming a plugin-made Codespace stored under another host does nothing, names that host, and says that the person switches in the panel. Records and SSH blocks are kept separate per host so numeric Codespace IDs cannot collide and switching back keeps existing records and Orca connections.
- **GHE.com differences reflected in plans and cost notes.** On `<name>.ghe.com`, Codespaces are enterprise- or organization-owned and billed to the organization or enterprise with no personal free quota; plans name the host when it is not `github.com`, and cost notes drop the "before free hours" phrase and personal `github.com/settings/billing` link.

## Capabilities

### Modified Capabilities

- `connection`: one active GitHub host at a time (default `github.com`, supporting `<name>.ghe.com`), refusing switch while any plugin-made Codespace on the current host is on or busy, naming the owning host when a tool asks about an inactive-host Codespace, and host-specific sign-in and scope hints.
- `agent-tools`: switching the GitHub host in panel Settings from `gh`'s signed-in hosts (rendering Settings immediately), showing a non-`github.com` host in the status bar and panel, and refusing to act on a plan on another GitHub host while keeping it valid on its own host.
- `codespaces`: listing, planning, accessing, and linking against the active GitHub host, with host-appropriate billing wording on `<name>.ghe.com`.

## Impact

New module `core/host.js`; updates to `core/gh.js`, `bin/connect.sh`, `core/connection.js`, `core/records.js`, `core/index.js`, `core/plan.js`, `core/two-steps.js`, `core/create.js`, `core/delete.js`, `core/size.js`, `core/copy.js`, `core/power.js`, `core/read-back.js`, `core/access-ways.js`, `core/access.js`, `core/access.sh`, `core/orca.js`, `core/template.js`, `core/prices.js`, `core/overview.js`, `core/panel.js`, `core/tools.js`, `core/tool-texts.js`, `panel.tsx`, `template/start.sh`, `template/image/git-sign-in.sh`, `README.md`, and their tests.
