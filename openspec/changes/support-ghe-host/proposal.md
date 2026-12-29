## Why

The plugin fixes `github.com` in every `gh` call, every sign-in and scope hint, every web link, and its helper scripts. A person whose organization runs its repositories and Codespaces on GitHub Enterprise Cloud with data residency (`<name>.ghe.com`, for example `example.ghe.com`) cannot use the plugin even when `gh` is signed in to that host with the `codespace` scope: the plugin asks `github.com` and tells them to sign in or refresh scopes on `github.com` (issue 40).

## What changes

- **One GitHub host at a time, switchable in the panel** (Maintainer, 2026-12-29). The default stays `github.com`, and everyday use on `github.com` does not change.
- **Host selection from `gh`'s signed-in hosts** (Maintainer, 2026-12-29). In the panel's Settings, the person chooses from the supported hosts (`github.com` and `<name>.ghe.com`) that `gh` is signed in to. When the wanted host is not signed in, the panel shows only the one sign-in command for the person to run in a terminal.
- **Sign-in, scope, and CLI hints name the active host** (Maintainer, 2026-12-29), and every `gh` call and web link uses the active host.
- **Status bar and panel show the host when it is not `github.com`** (Maintainer, 2026-12-29). On `github.com`, both stay as they are today.
- **Safe switching and cross-host isolation.** Plans and template copies belong to the host on which they were made and do not hold on another host. Records and SSH blocks are kept separate per host so numeric Codespace IDs cannot collide and switching back keeps existing records and Orca connections. Switching is refused while a start, stop, or panel action is under way, and warns when a Codespace on the current host is on (because the plugin watches only the active host).
- **GHE.com differences reflected in plans and cost notes.** On `<name>.ghe.com`, Codespaces are always organization- or enterprise-billed with no personal free quota; plans name the host when it is not `github.com`, and cost notes drop the "before free hours" phrase and personal `github.com/settings/billing` link.

## Capabilities

### Modified Capabilities

- `connection`: one active GitHub host at a time (default `github.com`, supporting `<name>.ghe.com`), and host-specific sign-in and scope hints.
- `agent-tools`: switching the GitHub host in panel Settings from `gh`'s signed-in hosts, showing a non-`github.com` host in the status bar and panel, and making the host a fact of every plan so a plan does not hold on another host.
- `codespaces`: listing, planning, accessing, and linking against the active GitHub host, with host-appropriate billing wording on `<name>.ghe.com`.

## Impact

New module `core/host.js`; updates to `core/gh.js`, `bin/connect.sh`, `core/connection.js`, `core/records.js`, `core/index.js`, `core/plan.js`, `core/two-steps.js`, `core/create.js`, `core/delete.js`, `core/size.js`, `core/copy.js`, `core/power.js`, `core/read-back.js`, `core/access-ways.js`, `core/access.js`, `core/access.sh`, `core/orca.js`, `core/template.js`, `core/prices.js`, `core/overview.js`, `core/panel.js`, `core/tools.js`, `core/tool-texts.js`, `panel.tsx`, `template/start.sh`, `template/image/git-sign-in.sh`, `README.md`, and their tests.
