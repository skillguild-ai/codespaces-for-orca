# Design: GitHub Enterprise Cloud (GHE.com) host setting

## Step 1: Premise check (outside facts, read 2026-12-29)

All facts below were read directly from GitHub's public documentation, `gh` 2.102.0 `--help`, and `cli/cli` source on 2026-12-29. **Nothing here was tested live against a real `*.ghe.com` host** `[not tested live on GHE.com]`.

### Does GitHub Codespaces work on GHE.com?

- **Yes.** GitHub Codespaces is available on GitHub Enterprise Cloud with data residency (`<name>.ghe.com`) in all data residency regions **except Brazil** (supported regions listed: Australia, EU, India, Japan, US; Brazil is listed under "Currently unavailable features: GitHub Codespaces — Currently unavailable in Brazil") `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/admin/data-residency/feature-overview-for-github-enterprise-cloud-with-data-residency`
  - `https://docs.github.com/en/enterprise-cloud@latest/admin/data-residency/about-github-enterprise-cloud-with-data-residency`
- **Not self-hosted GHES:** GitHub Enterprise Server (self-hosted, custom domain outside `*.ghe.com`) does not offer GitHub Codespaces and uses different API paths (`/api/v3/`) and token variables (`GH_ENTERPRISE_TOKEN`) `[doc + code, 2026-12-29]`.

### How `gh` reaches a `*.ghe.com` host

- **`gh api --hostname <host>` and `GH_HOST`:** `gh api --help` documents `--hostname string` and `GH_HOST` `[help, gh 2.102.0, 2026-12-29]`. For `<name>.ghe.com`, `gh` routes REST requests to `https://api.<name>.ghe.com/` (`cli/cli` `internal/ghinstance/host.go`, `RESTPrefix`) `[code, 2026-12-29]`, matching the Codespaces REST API docs ("If you access GitHub at GHE.com, replace `api.github.com` with your enterprise's dedicated subdomain at `api.SUBDOMAIN.ghe.com`") `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/rest/codespaces/codespaces`
- **`gh codespace` subcommands (`create`, `list`, `ssh`, `ports`, `rebuild`):** Have **no `--hostname` flag** `[help, gh 2.102.0, 2026-12-29]`. `gh` resolves the host via `GITHUB_API_URL` / `GITHUB_SERVER_URL` if set, otherwise `cfg.Authentication().DefaultHost()`, which reads `GH_HOST` (`cli/cli` `internal/codespaces/api/api.go`, `gh help environment`, and `https://docs.github.com/en/enterprise-cloud@latest/github-cli/github-cli/using-multiple-accounts`) `[doc + code + help, 2026-12-29]`.
- **`gh secret set --user`:** Also has **no `--hostname` flag** and uses `cfg.Authentication().DefaultHost()` (`GH_HOST`) (`cli/cli` `pkg/cmd/secret/set/set.go`) `[code, 2026-12-29]`.
- **`gh auth login / refresh / switch`:** Accept `-h` / `--hostname <host>` (`gh auth login --help`, `gh auth refresh --help`, `https://docs.github.com/en/enterprise-cloud@latest/github-cli/github-cli/authenticating-with-github-cli`) `[doc + help, 2026-12-29]`.
- **`gh auth status`:** Supports `gh auth status --active --json hosts` since **`gh` v2.81.0** (`cli/cli` `pkg/cmd/auth/status/status.go`, absent in v2.80.0; `gh auth status --help`), which exits 0 with `{ "hosts": { "<hostname>": [ { "state": "success"|"error"|"timeout"|"refresh_expired", "active": true, ... } ] } }` and omits token values unless `--show-token` is passed. It probes each configured host over HTTP. Since **`gh` v2.103.0**, `gh auth status` automatically refreshes expired or near-expiry refreshable tokens unless **`--no-refresh`** is passed (and removes credentials whose refresh token is rejected); **`gh` v2.108.0** made expiring sign-ins the default for new `gh auth login` and warned not to kill `gh auth status` during a refresh (`gh` 2.102.0 does not have `--no-refresh` and does not auto-refresh) `[doc + code + help, 2026-12-29]`.
- **Token environment variables:** `GH_TOKEN` / `GITHUB_TOKEN` apply to both `github.com` and subdomains of `ghe.com` (`gh help environment`; `GH_ENTERPRISE_TOKEN` is for GHES only) `[help, gh 2.102.0, 2026-12-29]`.

### What differs for Codespaces on GHE.com

- **Enterprise Managed Users (EMU) only — no user-owned Codespaces:** Every enterprise on `*.ghe.com` uses Enterprise Managed Users `[doc, 2026-12-29]`. Managed user accounts **cannot** be the billable owner of a Codespace, cannot create Codespaces for personal repositories or GitHub's public templates, and cannot publish a template Codespace to a new repository. Managed users can only create Codespaces that are owned by the enterprise / organization and billed to the organization (the organization must enable and pay for Codespaces for the user) `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/admin/managing-iam/understanding-iam-for-enterprises/abilities-and-restrictions-of-managed-user-accounts`
  - `https://docs.github.com/en/enterprise-cloud@latest/codespaces/managing-codespaces-for-your-organization/choosing-who-owns-and-pays-for-codespaces-in-your-organization`
- **Billing & no free quota:** "GitHub plans for organizations and enterprises do not include a free quota for GitHub Codespaces." The published list price table in the Enterprise Cloud billing docs matches `github.com` ($0.18/hr for 2 cores up to $2.88/hr for 32 cores; $0.07/GB-month storage). Billing is managed at the organization/enterprise level, not a personal `github.com/settings/billing` page `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/billing/concepts/product-billing/github-codespaces`
- **API and web URLs:** API is `https://api.<name>.ghe.com` (all API endpoints require authentication); web UI is `https://<name>.ghe.com`. Git over SSH uses `SUBDOMAIN@SUBDOMAIN.ghe.com:OWNER/REPO.git`; Git over HTTPS uses `https://<name>.ghe.com/OWNER/REPO.git` `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/admin/data-residency/network-details-for-ghecom`
- **Repository visibility:** Public repositories and gists are permanently unavailable on GHE.com (private and internal repositories only) `[doc, 2026-12-29]`.
- **Port forwarding & prebuilds:** Both are documented under Enterprise Cloud Codespaces with the same visibility model (`private`, `org`, `public`, default `private`, restrictable by org policy) and prebuild support for org repos with billing enabled `[doc, 2026-12-29]`:
  - `https://docs.github.com/en/enterprise-cloud@latest/codespaces/developing-in-a-codespace/forwarding-ports-in-your-codespace`
  - `https://docs.github.com/en/enterprise-cloud@latest/codespaces/prebuilding-your-codespaces/about-github-codespaces-prebuilds`
  - Note: inside a Codespace, GitHub sets `GITHUB_SERVER_URL`, `GITHUB_API_URL`, and `GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` (`https://docs.github.com/en/enterprise-cloud@latest/codespaces/developing-in-a-codespace/default-environment-variables-for-your-codespace`) `[doc, 2026-12-29]`. That page gives only `github.com` examples; exact values on GHE.com were not stated and are not verified live. This plugin tunnels the desktop over `ssh -L` and never constructs a port-forwarding domain URL.
- **Web editor and VS Code desktop:** Web editor works on the enterprise's GHE.com domain; VS Code desktop requires configuring `github-enterprise.uri` and `github.codespaces.authProvider` (`https://docs.github.com/en/enterprise-cloud@latest/codespaces/developing-in-a-codespace/using-github-codespaces-in-visual-studio-code`) `[doc, 2026-12-29]`. Orca connects via `gh codespace ssh`, not VS Code desktop.

---

## Maintainer decisions (Maintainer, 2026-12-29)

1. **One GitHub host at a time, switchable in the panel** — not multiple active hosts side by side.
2. **Chosen from `gh`'s signed-in hosts** — no free-text host input in the panel. When a wanted host is not signed in, the panel shows only the one sign-in command for the person to run.
3. **Sign-in and scope hints name the host in use.**
4. **Status bar shows the host when it is not `github.com`.**
5. **Default stays `github.com`, and today's use does not change.**

---

## Audit: every place that fixes `github.com`

### Code, scripts, and UI

| Place | What fixes `github.com` today | Change needed |
| --- | --- | --- |
| `core/gh.js` | `api()` and `order()` pass `--hostname github.com`; `environment()` sets `GH_HOST: 'github.com'`; `APPROVAL` regex matches `https://github.com/`; `explain()` and `scopeMissing()` print `-h github.com`. | Parameterize `openGh` by `githubHost` (snapshot per operation). Build `APPROVAL` for the active host. Add `signedInHosts()` (in slice 5) running `gh auth status --active --json hosts` (with `--no-refresh` when supported) and `GH_HOST` unset. |
| `bin/connect.sh` | `export GH_HOST=github.com`; `"$gh" api --hostname github.com ...`. | Read `"githubHost"` from the Codespace's record file (default `github.com` only when absent; refuse invalid values); pass it to `GH_HOST` and `--hostname`. |
| `core/connection.js` | SSH block marker uses numeric `<id>` alone (`# >>> codespaces-for-orca <id> ...`), which could collide with another host's Codespace of the same numeric ID. | Keep `<id>` for `github.com`; use `<githubHost>/<id>` for `*.ghe.com`. Point `ProxyCommand` at the host's record path. |
| `core/records.js` | Stores `<recordsDir>/<id>.json` in one flat folder. | Keep `<recordsDir>` for `github.com`; store `*.ghe.com` records under `<recordsDir>/hosts/<githubHost>/`. Record `"githubHost"` on creation (keep `host` for the Orca host name everywhere). |
| `core/index.js` | Creates one static `gh`, `records`, `connection`, `unreadable` for `github.com`; `plansWithCreation()` scans all plans without host filter. | Read active `githubHost` at the start of each operation via `core/host.js`, scope `gh`, `records`, `unreadable`, `connection` (block key + dir), filter `plansWithCreation()` by `githubHost`, and detect plugin-made Codespaces stored under another host so calls refuse with `other-host`. |
| `core/plan.js` | Plans carry no `githubHost`; `samePromise` does not compare `githubHost`; `planText` omits host and appends `LIST_PRICES` ("before any free hours"); payer prefix handles `Organization` only. | Store `githubHost` on plan; include `githubHost` in `samePromise`; show `Host: <githubHost>` when not `github.com`; use GHE.com billing note (no free hours) when not `github.com`; handle `Enterprise` payer type alongside `Organization`. |
| `core/two-steps.js` | `sameAccount` prints `gh auth switch -h github.com -u ...`; no host check on `codespace_yes`. | Check `(plan.githubHost ?? 'github.com') === activeHost` before acting (refuse with `other-host` without marking the plan `used`); print `-h <githubHost>` in `sameAccount`. |
| `core/create.js` | `sameAccount` prints `-h github.com`; `creation-unknown` and `made-not-finished` link to `https://github.com/codespaces`. | Check `plan.githubHost`; use `webUrl(githubHost, '/codespaces')` and `-h <githubHost>`; write `githubHost` into the new Codespace record. |
| `core/delete.js` | Uses `plan.host` for the SSH/Orca host name; `account-not-known` and `delete-not-confirmed` link to `https://github.com/codespaces`; `begunPlan` and `isBeingDeleted` ignore `githubHost`. | Store `githubHost` (never `host`) on delete plans so `plan.host` keeps its Orca host name meaning; filter `begunPlan` and `isBeingDeleted` by `githubHost`; use `webUrl(githubHost, '/codespaces')`. |
| `core/size.js` | Resize plans carry no `githubHost`; `samePromise` ignores `githubHost`; `planText` uses `LIST_PRICES`. | Store `githubHost` on resize plans; check `githubHost` in `samePromise` and `changeSize`; show `Host: <githubHost>` and non-free-hours price note when not `github.com`. |
| `core/copy.js` | `copies` plans carry no `githubHost`; `sameAccount` prints `-h github.com`; `written()` builds `https://github.com/${repository}/commit/${commit}`; `pushRefused()` prints `gh auth refresh -h github.com -s repo`. | Store `githubHost` on copy plans; refuse on `other-host` in `writeCopy` without marking the plan `used`; use active `githubHost` for commit URL and `gh auth` hints; show `Host: <githubHost>` in plan text when not `github.com`. |
| `core/power.js` | `otherAccount` prints `gh auth switch -h github.com -u ...`; `stopNotConfirmed` links to `https://github.com/codespaces`. | Use active `githubHost` for `-h <githubHost>` and `webUrl(githubHost, '/codespaces')`. |
| `core/read-back.js` | `otherPayerNotice` links to `https://github.com/codespaces`. | Pass `githubHost` and use `webUrl(githubHost, '/codespaces')`. |
| `core/access-ways.js` | `YOUR_SECRETS`, `YOUR_TOKENS`, `YOUR_CLASSIC_TOKENS`, and `link()` hardcode `https://github.com/settings/...`; `gh secret set` omits `GH_HOST`. | Build all settings URLs from active `githubHost`; prefix `GH_HOST=<githubHost> ` before `gh secret set` when `githubHost !== 'github.com'`. |
| `core/access.js` | `REASONS['other-helper']` says `github.com`; `repositoryName()` strips `https://github.com/` only; `textOf()` prints `GH_TOKEN="$OTHER_REPOS_TOKEN" gh ...`. | Pass active `githubHost`: accept `https://<githubHost>/`, pass `ACCESS_HOST` to `access.sh`, name `<githubHost>` in `other-helper`, and include `GH_HOST=<githubHost>` in the `gh` hint when `githubHost !== 'github.com'`. |
| `core/access.sh` | Hardcodes `https://github.com/$ACCESS_REPOSITORY` and `github\.com` in `git config` regexes. | Read `ACCESS_HOST` (default `github.com`), validate it, escape dots for `git config --get-regexp`, and build the URL and regexes from it. |
| `core/orca.js` | `projectPath()` builds `github.com/${repository}`. | Take `githubHost` (default `github.com`) and match `${githubHost}/${repository}`. |
| `core/template.js` | `rebuildText()` prints `gh codespace rebuild` without `GH_HOST`. | Take `githubHost` (default `github.com`) and prefix `GH_HOST=<githubHost> ` when `githubHost !== 'github.com'`. |
| `core/prices.js` | `LIST_PRICES` always says "before any free hours". | Provide host-aware note: unchanged on `github.com`, "Organizations and enterprises have no free hours." on `*.ghe.com`. |
| `core/overview.js` | `overview()` omits `githubHost`; `yeses()` lists approvals from all hosts; `countOn()` reads only root records dir. | Return `githubHost` in `overview()` (keeping `host` for Orca host names); filter `yeses()` by active `githubHost`; read active host's records in `countOn()`. |
| `core/panel.js` | `OUR_LINKS` allowlists `https://github.com/codespaces` only; `wordsOf()` and `count()` ignore `githubHost`; no handlers to read or switch host; `outcomes` is not cleared on switch. | Allow active host's `https://<githubHost>/codespaces` in `OUR_LINKS`; include `githubHost` in status bar text/tooltip when not `github.com` and update immediately on switch; add `hosts` and `switch-host` handlers (refusing switch while any plugin-made Codespace on current host is on, starting, stopping, or `busy`); clear `outcomes` on switch. |
| `panel.tsx` | No host selector or sign-in hint in Settings; no host indicator in Everyday view; footer hardcodes `Estimates, before free hours.` and `https://github.com/settings/billing`. | Draw Settings immediately while `GitHub host` section loads asynchronously; show host in Everyday view when not `github.com`; replace personal billing link and "before free hours" with org/enterprise billing note when not `github.com`; fence and clear state on switch. |
| `template/start.sh` | `sign_in()` hardcodes `credential.https://github.com` and `github.com` regexes. | Derive host from `GITHUB_SERVER_URL` (strip `https://` and trailing `/`, validate `github.com` or `<name>.ghe.com`, default `github.com`). |
| `template/image/git-sign-in.sh` | Hardcodes `https://github.com/...`, `[ "$host" = github.com ]`, and `https://api.github.com/user`. | Derive host from `GITHUB_SERVER_URL` and API base from `GITHUB_API_URL` (default `github.com` / `https://api.github.com`), validated against `github.com` or `<name>.ghe.com`. |

### Tool texts, specs, design docs, and README

| Place | What fixes `github.com` today | Change needed |
| --- | --- | --- |
| `core/tool-texts.js` | `TOKEN_GIVEN` statically imports `https://github.com/settings/...` links; `ESTIMATE_NOTE` always says "before any free hours". | Build `tokenGiven(githubHost)` and `estimateNote(githubHost)` from the active host. |
| `core/tools.js` | `codespaces_look` does not name the host; `TOKEN_GIVEN_TEXT` is static. | Read active `githubHost` in `codespaces_look` (name `Host: <githubHost>.` when not `github.com`) and for `tokenGiven(githubHost)`. |
| `openspec/changes/add-codespaces-plugin/specs/` and `plan-holds-24-hours/specs/` | Assume one implicit GitHub host (no host setting, no host in status bar or panel, no host check on plans). | Modified by the spec delta in this change (`connection`, `agent-tools`, `codespaces`). |
| `openspec/changes/add-codespaces-plugin/design.md` | Lines 460–483 fix `github.com` / `api.github.com` and list "GitHub on another host than github.com" as left out; lines 533–536 describe Settings with two sections and personal billing footer. | Left unchanged as the historical v1 design (`AGENTS.md`); superseded by this `design.md`. |
| `README.md` | Lines 30, 36 (`gh auth ... -h github.com`), 95 (panel Settings), 158 (`github.com/settings/billing`), 175–194 ("Not tried yet"), 205–207 (uninstall links). | Document GHE.com sign-in command, `gh` >= 2.81 requirement for the host list, switching in Settings, org/enterprise billing, host-aware uninstall links, and add "no real GHE.com host tried live yet" under "Not tried yet". |

### Intentionally unchanged `github.com` references

- Plugin repository URLs (`orca-plugin.json`, `package.json`, `README.md` install link).
- External documentation and status links (`docs.github.com`, `cli.github.com`, `www.githubstatus.com`).
- Code comments citing `heyfleet` (`core/mcp.js`) or GitHub docs (`core/secrets.js`), and `package-lock.json` metadata.

---

## Technical decisions (AI, 2026-12-29)

### 1. Where the setting lives, field naming, and how the panel and running tool servers read it

- **What (AI, 2026-12-29):** Store the active GitHub host in `~/.codespaces-for-orca/settings/host.json` as `{ "githubHost": "<hostname>" }`, managed by `openStore` (atomic rename + SQLite exclusive lock `host.lock`). A missing file means `github.com`. Accept only `github.com` or a single-label GHE.com data-residency subdomain matching `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ghe\.com$` (normalized to lowercase). If `host.json` exists and is unreadable or invalid, fail closed with an error naming the file instead of silently falling back to `github.com`. Across records, plans, copies, and the overview payload, always name this field **`githubHost`** so it never collides with `host`, which already holds the SSH / Orca host name (notably `plan.host` on delete plans in `core/delete.js`, and `host` in `core/overview.js`, `core/ports.js`, and `core/watch.js`). Both the plugin worker (`worker.mjs` / `core/panel.js`) and every running MCP tool server (`bin/server.js`) read `host.json` from disk at the start of each operation.
- **Why:** MCP tool servers run as separate Node processes spawned per bot chat and have no access to Orca's `storage:own` API, whereas every process already shares `~/.codespaces-for-orca/` via `openStore`. Keeping `host.json` separate from `settings/defaults.json` keeps per-Codespace defaults (`codespace_change`) cleanly isolated from the global host setting. Using `githubHost` prevents silent corruption of `plan.host` when resuming deletions. Reading fresh per operation means switching hosts in the panel takes effect on the very next turn of every open bot chat with no restart. Restricting to `github.com` and `<name>.ghe.com` matches the hosts that support Codespaces and guarantees `https://api.<host>` and `https://<host>` URLs are valid and safe to embed in shell commands and regexes.
- **Drawback:** Every operation does one tiny (~35-byte) file read; if a user manually edits `host.json` with a typo, calls fail until the file is fixed or deleted. Self-hosted GHES hosts cannot be stored (intentional: GHES does not support Codespaces).
- **What else was possible:**
  - Naming the field `host` (rejected: collides with `plan.host` in `core/delete.js`, which stores the SSH/Orca host name during deletion cleanup).
  - Storing `githubHost` inside `settings/defaults.json` (rejected: `defaults.json` is mutated by bots via `codespace_change` and rejects unknown keys).
  - Storing `githubHost` in Orca `storage:own` and syncing it to a file (rejected: two sources of truth that can drift).
  - Caching `githubHost` once at `createCore()` startup (rejected: open bot chats would keep talking to the old host after a switch until reopened).

### 2. How each `gh` call, SSH connection, web link, and Codespace script gets the host

- **What (AI, 2026-12-29):** Introduce `core/host.js` as the single source of truth for `DEFAULT_HOST`, host validation, `openHost(recordsDir)`, `webUrl(githubHost, path)`, and `ghCommand(githubHost, args)` (which prepends `GH_HOST=<githubHost> ` only when `githubHost !== 'github.com'`). At the start of each core operation (or background round), read the active `githubHost` **once** and pass that fixed value into a host-scoped `gh` client (`openGh(command, githubHost)`) and into all link/hint formatters for the duration of that operation. Inside `core/gh.js`, pass `--hostname <githubHost>` to `gh api`, set `GH_HOST=<githubHost>` in `environment()` (still unsetting `GITHUB_API_URL`, `GITHUB_SERVER_URL`, and `VSCS_*`), build the `APPROVAL` regex for `https://<escaped-host>/\S+`, and format `gh auth login/refresh -h <githubHost> -s codespace`. For `bin/connect.sh`, read `"githubHost"` from the Codespace's record file (defaulting to `github.com` only when `"githubHost"` is absent; if present and not `github.com` or a valid `<name>.ghe.com`, refuse to connect) and set `GH_HOST` and `--hostname` from it. On the Codespace itself, `template/start.sh` and `template/image/git-sign-in.sh` derive the host and API URL from `GITHUB_SERVER_URL` and `GITHUB_API_URL` (defaulting to `github.com` / `https://api.github.com`), and `core/access.sh` receives `ACCESS_HOST` from `core/access.js` (escaping dots in the host when building `git config --get-regexp` patterns). In `core/panel.js`, build `OUR_LINKS` dynamically for the active host's `https://<githubHost>/codespaces` URL (plus `www.githubstatus.com` and `cli.github.com`).
- **Why:** Snapshotting the host once per operation prevents an in-flight multi-call workflow (such as `draftPlan` calling `account`, `defaultBranch`, `creationDefaults`, `machines`) from mixing answers from two hosts if the user switches mid-call. Having `bin/connect.sh` read `"githubHost"` from the record file keeps existing 0.1.2 `~/.ssh/config` blocks working with zero rewrite and ensures each SSH connection always talks to the host that owns that Codespace.
- **Drawback:** Adding a `githubHost` parameter touches many modules. Updating `template/` also changes the template hash in `template.json`, so existing `github.com` repositories with a copy of the template will show a harmless "newer template" notice (no action required on `github.com`).
- **What else was possible:**
  - Re-reading `host.json` inside every individual `gh` subprocess call (rejected: races mid-operation across a host switch).
  - Passing `<githubHost>` as a 5th positional argument to `bin/connect.sh` in `~/.ssh/config` (rejected: would cause existing SSH blocks to differ on update or require two formats, whereas `bin/connect.sh` already reads the record file on every run).
  - Leaving `template/start.sh` and `template/image/git-sign-in.sh` hardcoded to `github.com` (rejected: `codespace_access` for another repository on GHE.com would fail).

### 3. What happens on a switch: records, list, SSH entries, plans, inactive-host lookups, and work under way

- **What (AI, 2026-12-29):**
  - **Per-host records and SSH block keys:** Keep `github.com` records in `~/.codespaces-for-orca/<id>.json` (with `<id>.checked`, `<id>.sock`, `news/<id>.json`) and its SSH block key as `<id>` — zero migration and zero change for existing users. Store `*.ghe.com` records under `~/.codespaces-for-orca/hosts/<githubHost>/<id>.json` (with its own `<id>.checked`, `<id>.sock`, `news/<id>.json`) and key its SSH blocks as `<githubHost>/<id>` (`# >>> codespaces-for-orca example.ghe.com/42 ...`). Keep `plans/` and `copies/` in their existing folders, stamped with `githubHost` (missing `githubHost` counts as `github.com`).
  - **Refusing switch while Codespaces are on or work is under way:** Refuse the switch in `core/panel.js` whenever:
    - any panel click is active (`busy.size > 0`), OR
    - when the list of the current host is read, any plugin-made Codespace on the current host is on, starting, stopping, or `not-known` according to the state the panel shows (`stateOf`, combining GitHub's state and any active order — counting `not-known` as on only for a Codespace whose own state GitHub reports as unclear while the list is read), OR
    - any plugin-made Codespace record on the current host has `power === 'on'`, `power === 'stopping'`, or an active start/stop `order`.
    When the list of the current host cannot be read (for example, while off a company network), decide by the records alone: refuse when any record says `on` or `stopping` or has an active `order`, and allow the switch when all records say `off` (so `bin/connect.sh` keeps them from connecting). The refusal names those Codespaces and tells the person to stop them first in the panel (or wait for the start/stop to finish). Otherwise, close any open local desktop forwards (`forwards.close()`) and switch immediately.
  - **Plans made on another host:** At `codespace_yes` (for all four kinds: create, size, delete, template, including resuming `sent`, `approval`, or `gone` plans), refuse with code `other-host` when `(plan.githubHost ?? 'github.com') !== activeHost`, naming both hosts. Do nothing and do **not** mark the plan `used`, so on its own host it still holds within its 24 hours (especially important for resuming a `sent` creation or deletion without duplicates). Include `githubHost` in `samePromise` as defense-in-depth, and filter `plansWithCreation()`, `begunPlan()`, `isBeingDeleted()`, and Settings' `yeses()` by active `githubHost`.
  - **Tool calls naming a Codespace of an inactive host:** When a tool call names a Codespace that is not found on the active host (or has no record on the active host), check the other host record directories (`<recordsDir>` and `<recordsDir>/hosts/*/`) read-only for a plugin-made record with that `name`. If found, do nothing and refuse with `other-host`, naming that `githubHost` and telling the person to switch the host in the panel.
  - **SSH entries of the old host:** Leave them intact in `~/.ssh/config`. Because switching is refused while any plugin-made Codespace on the current host is on, every old-host Codespace is `power: "off"` at switch time, so `bin/connect.sh` refuses Orca's reconnect attempts and never wakes it.
  - **Panel list & status bar:** On switch, clear the worker's click `outcomes`, update `statusBar.update` immediately (tracking both count and `githubHost`), fence off in-flight `overview` calls in `panel.tsx`, clear the displayed list/errors/password, and load `overview` for the new host.
- **Why:** Refusing a switch while any plugin-made Codespace on the current host is on keeps every existing promise intact without needing background loops for inactive hosts: ports stay guarded, idle auto-stop works, 12-hour warnings and cost tracking never drop silently, and no running Codespace is stranded behind an inactive host. It also simplifies Settings (no warning callout or second confirmation button). Checking inactive host record folders on missing Codespaces gives paired bots and people a clear explanation instead of a misleading "not found" error. Per-host record directories and `<githubHost>/<id>` SSH block keys prevent numeric ID collisions while keeping `github.com` 100% unchanged.
- **Drawback:** A person who wants to switch hosts must stop their running plugin-made Codespaces on the current host first. Old-host SSH entries remain visible in Orca's Remote hosts list while switched away.
- **What else was possible:**
  - Allowing a switch with a warn-and-confirm dialog while old-host Codespaces remain on (rejected: violates standing spec promises for port closing, idle auto-stop, 12-hour bot news, and cost tracking unless those specs are weakened).
  - Removing old-host SSH blocks on switch and re-adding them on switch-back (rejected: breaks Orca's Remote hosts state, fails on hand-edited blocks, and forces re-clicking Connect on every switch).
  - Keeping all records in one flat folder (rejected: numeric ID collisions between `github.com` and `*.ghe.com` would corrupt records and SSH blocks).
  - Continuing background `rounds`/`watch`/`news`/`ports` for all hosts at once (rejected: contradicts the maintainer's decision of one host at a time).

### 4. How the list of signed-in hosts is read, and what the panel shows

- **What (AI, 2026-12-29):**
  - **Reading signed-in hosts (`signedInHosts()` in `core/gh.js`, implemented in slice 5):**
    - Detect once per process whether `gh auth status --help` lists `--no-refresh` (present since `gh` v2.103.0; absent in older `gh` which does not auto-refresh).
    - Run `gh auth status --active --json hosts` (plus `--no-refresh` whenever supported), with `GH_HOST` unset, `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, and a 30-second timeout — ONLY when Settings opens or the person refreshes the host section, never in the 1-minute background loop.
    - Parse `.hosts`: for each supported host (`github.com` or `<name>.ghe.com`, normalized to lowercase), inspect its active entry (`entry.active === true`, or the first entry).
      - Count a host as **signed in** and selectable when `entry.state === 'success'`, **or** when `entry.refreshable === true`, `entry.tokenExpiresAt` has passed, and `entry.refreshTokenExpiresAt` is absent or still in the future (with `--no-refresh`, `gh` reports an expired short-lived access token as `"error"` even though `gh` will renew it automatically on the first real call after switching).
      - Any other state (a non-refreshable `"error"`, an expired refresh token / `"refresh_expired"`, or `"timeout"`) is **not** counted as signed in: return it with its state so Settings shows its own sign-in or refresh command (and for `timeout`, may note `"not reachable now"`).
    - Sort signed-in hosts with `github.com` first (if present) and `<name>.ghe.com` alphabetically after it.
    - If `gh` rejects `--json` (older than `gh` 2.81.0), return a clear error telling the person to update `gh` to 2.81 or newer.
  - **Panel layout (keeping daily use small and Settings responsive):**
    - **Everyday view:** Unchanged when `githubHost === 'github.com'`. When `githubHost !== 'github.com'`, show a subtle muted host label (`<githubHost>`) right under the `Codespaces` heading, and replace the personal billing footer with `Estimates at GitHub's list prices. Billed to your organization or enterprise.`
    - **Settings view — draws immediately; only `GitHub host` waits:** `BotTools`, `Yeses`, and the price note render at once when Settings opens. Only the compact `GitHub host` section shows a spinner while `hosts` loads, then fills in:
      - **No text input for a host name**, in every state.
      - **2 or more signed-in supported hosts:** `<Select>` dropdown with the active host selected.
      - **1 signed-in supported host, matching the active host (e.g. `github.com` only):** No switcher — just `Current host: <githubHost>`.
      - **1 signed-in supported host, NOT matching the active host (e.g. default `github.com`, while `gh` is signed in only to `example.ghe.com` — the issue 40 first-time case):** Show that the active host is not signed in and offer the switcher / button to switch directly to the signed-in host (`example.ghe.com`).
      - **0 signed-in supported hosts:** Show the current host and no switcher.
      - **Per-host sign-in or refresh commands:** For each listed supported host that is not signed in (`error` without a valid refresh token, `refresh_expired`, or `timeout`), show its own sign-in or refresh command (and for `timeout`, `"not reachable now"`).
      - **One general sign-in command line:** Always show one general sign-in line — `gh auth login -h <activeHost> -s codespace` when the active host is not signed in, else the visible placeholder `gh auth login -h <name>.ghe.com -s codespace` (never `example.ghe.com`, so a person does not copy and run a fake domain).
- **Why:** Passing `--no-refresh` when `gh` supports it prevents Settings from mutating or losing a person's refreshable credential if killed on timeout. Requiring `"state": "success"` (or a refreshable token with an unexpired refresh token) prevents offering revoked, unrenewable, or unreachable hosts as signed-in choices. Rendering Settings immediately avoids slowing down `BotTools` and `Yeses` for `github.com`-only users while `gh auth status` runs in the background. Using `<name>.ghe.com` as the placeholder prevents accidental copy-paste of `example.ghe.com`.
- **Drawback:** Opening Settings still triggers one read-only `gh auth status` HTTP probe per configured host (which fills in asynchronously for the host section and can take up to 30 seconds off a corporate VPN); requires `gh` >= 2.81.0 for `--json hosts`.
- **What else was possible:**
  - Reading `~/.config/gh/hosts.yml` directly (rejected: undocumented internal YAML format, misses env-var tokens, and opens a file that can contain plaintext tokens under `--insecure-storage`).
  - Running `gh auth status` without `--no-refresh` (rejected: on `gh` >= 2.103.0 it can rotate or delete stored credentials and a timeout can break the sign-in).
  - Blocking all of Settings until `gh auth status` finishes (rejected: adds noticeable latency to `github.com`-only users who open Settings for `BotTools` or `Yeses`).

### 5. Handling GHE.com differences from Step 1

- **What (AI, 2026-12-29):**
  - **Plans (`core/plan.js`, `core/size.js`, `core/delete.js`, `core/copy.js`) and `codespaces_look` (`core/tools.js`):** Include `Host: <githubHost>` when `githubHost !== 'github.com'`. Support `billable_owner.type === 'Enterprise'` alongside `'Organization'` in creation plan wording.
  - **Cost & billing wording (`core/prices.js`, `core/tool-texts.js`, `panel.tsx`, `README.md`):** On `github.com`, keep `"before any free hours"` and the link to `https://github.com/settings/billing`. On `*.ghe.com`, replace `"before any free hours"` with `"Organizations and enterprises have no free hours."` (keeping `"GitHub's list prices, read on <date>"`) and replace the personal billing link in the panel footer with `"Estimates at GitHub's list prices. Billed to your organization or enterprise."`
  - **Personal repo refusal on GHE.com:** Do not add client-side guesses about whether a repository is org-owned or user-owned; let `gh.creationDefaults()` / `gh.create()` report GitHub's real refusal, and document in `README.md` that GHE.com supports organization-billed Codespaces only.
- **Why:** On GHE.com, every user is an Enterprise Managed User with no personal Codespaces quota and no personal Codespaces billing page. Showing `"before free hours"` and linking to `github.com/settings/billing` would be factually wrong. Leaving eligibility checks to GitHub avoids hardcoding policy rules that vary by org/fork configuration.
- **Drawback:** Enterprise contracts can have negotiated rates different from GitHub's public list prices; estimates remain based on public list prices (clearly labeled as such).
- **What else was possible:**
  - Linking to `https://<githubHost>/settings/billing` on GHE.com (rejected: managed users do not have personal Codespaces billing there; billing lives on enterprise/organization pages whose slug varies).
  - Pre-checking `owner.type === 'User'` and blocking creation on GHE.com client-side (rejected: GitHub allows forks of org repositories in a managed user's namespace when the org pays for them, so GitHub's own `codespaces/new` endpoint is the source of truth).

---

## Known limits (not built in this change)

| Limit | Likelihood | Notes |
| --- | --- | --- |
| No real `*.ghe.com` host has been tried live | Certain until tested with an enterprise account | All verification uses stand-ins for `gh`, `ssh`, and `orca`. In particular, live `gh codespace ssh`, `gh codespace ports`, GHE.com approval URLs, `GITHUB_SERVER_URL`/`GITHUB_API_URL` inside a GHE.com Codespace, and Orca's `gitRemoteIdentity.canonicalKey` on GHE.com are unverified live. |
| A Codespace on an inactive host started on GitHub's own page while switched away is not watched, and a bot cannot stop it, until the person switches back | Low | Same as when the plugin is off today; switching away is refused while any plugin-made Codespace on the current host is on, so only an external start on GitHub's web page while switched away can reach this state, and a bot call for it gets the "other host" answer until the person switches back. |
| Two Codespaces with the same display name on two hosts could get the same Orca host name | Very low | `hostName()` in `core/index.js` derives `codespace-<displayName>` without checking existing `~/.ssh/config` entries, relying on the 10-hex-character (40-bit) random suffix that `core/plan.js` puts in `displayName` (so a collision requires either a 1-in-2^40 coincidence or manually renaming two Codespaces identically before connecting). |
| Self-hosted GitHub Enterprise Server (GHES) is not selectable | Low | GitHub does not offer Codespaces on GHES; only `github.com` and `<name>.ghe.com` are accepted. |
| No free-text host entry in the panel | Low | By maintainer decision. `gh` must be signed in to the host first via `gh auth login -h <name>.ghe.com -s codespace`. |
| Multiple accounts on the same host are not switchable in the panel | Low | Use `gh auth switch -h <host> -u <account>` in a terminal. |
| GitHub Codespaces on GHE.com is unavailable in Brazil | Low | GitHub platform limitation (documented 2026-12-29). |
| Enterprise negotiated pricing is not reflected in cost estimates | Medium (on GHE.com) | Estimates use GitHub's published list prices and state so. |
| SSH entries for an inactive host stay in `~/.ssh/config` and Orca's Remote hosts | Medium (for switchers) | Intentional so switching back does not require re-connecting each Codespace in Orca; stopped entries cannot connect because `bin/connect.sh` checks `power === "on"`. |
| The host section in Settings can wait up to 30 seconds off a corporate VPN | Medium (for VPN-gated GHE.com users) | `gh auth status --active --json hosts` probes each configured host over HTTP (non-blocking for the rest of Settings, and with `--no-refresh` when supported). |
| `gh` 2.81.0 or newer is required to list signed-in hosts in Settings | Low | Older `gh` lacks `--json hosts`; Settings shows an update message. |
| No agent tool to switch the GitHub host | Low | By maintainer decision, host switching happens in the panel. |
| Older template copies need a rebuild for GHE.com `git-sign-in.sh` / `start.sh` | Low | Existing `github.com` repositories will see a harmless "newer template" notice after the template update. |
