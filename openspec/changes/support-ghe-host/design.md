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
- **`gh auth status`:** Supports `gh auth status --active --json hosts` (`gh auth status --help`), which exits 0 with `{ "hosts": { "<hostname>": [ ... ] } }` and omits token values unless `--show-token` is passed (`cli/cli` `pkg/cmd/auth/status/status.go`). It performs an HTTP check per host; on `gh` >= 2.108, it also auto-refreshes expiring tokens unless `--no-refresh` is passed (`gh` 2.102.0 does not have `--no-refresh`) `[doc + code + help, 2026-12-29]`.
- **Token environment variables:** `GH_TOKEN` / `GITHUB_TOKEN` apply to both `github.com` and subdomains of `ghe.com` (`gh help environment`; `GH_ENTERPRISE_TOKEN` is for GHES only) `[help, gh 2.102.0, 2026-12-29]`.

### What differs for Codespaces on GHE.com

- **Enterprise Managed Users (EMU) only — no user-owned Codespaces:** Every enterprise on `*.ghe.com` uses Enterprise Managed Users `[doc, 2026-12-29]`. Managed user accounts **cannot** be the billable owner of a Codespace, cannot create Codespaces for personal repositories or GitHub's public templates, and cannot publish a template Codespace to a new repository. Every Codespace on GHE.com must be **organization-owned and organization-billed** (the organization must enable and pay for Codespaces for the user) `[doc, 2026-12-29]`:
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
  - Note: inside a Codespace, GitHub sets `GITHUB_SERVER_URL`, `GITHUB_API_URL`, and `GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` (`https://docs.github.com/en/enterprise-cloud@latest/codespaces/developing-in-a-codespace/default-environment-variables-for-your-codespace`) `[doc, 2026-12-29]`. Whether `GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN` differs on GHE.com was not stated; this plugin tunnels the desktop over `ssh -L` and never constructs a port-forwarding domain URL.
- **Web editor and VS Code desktop:** Web editor works on the enterprise's GHE.com domain; VS Code desktop requires configuring `github-enterprise.uri` and `github.codespaces.authProvider` (`https://docs.github.com/en/enterprise-cloud@latest/codespaces/developing-in-a-codespace/using-github-codespaces-in-visual-studio-code`) `[doc, 2026-12-29]`. Orca connects via `gh codespace ssh`, not VS Code desktop.

---

## Maintainer decisions (Maintainer, 2026-12-29)

1. **One GitHub host at a time, switchable in the panel** — not multiple active hosts side by side.
2. **Chosen from `gh`'s signed-in hosts** — no free-text host input in the panel. When the wanted host is not signed in, the panel shows only the one sign-in command for the person to run.
3. **Sign-in and scope hints name the host in use.**
4. **Status bar shows the host when it is not `github.com`.**
5. **Default stays `github.com`, and today's use does not change.**

---

## Audit: every place that fixes `github.com`

### Code, scripts, and UI

| Place | What fixes `github.com` today | Change needed |
| --- | --- | --- |
| `core/gh.js` | `api()` and `order()` pass `--hostname github.com`; `environment()` sets `GH_HOST: 'github.com'`; `APPROVAL` regex matches `https://github.com/`; `explain()` and `scopeMissing()` print `-h github.com`. | Parameterize `openGh` by host (snapshot per operation). Build `APPROVAL` for the active host. Add `signedInHosts()` running `gh auth status --active --json hosts` with `GH_HOST` unset. |
| `bin/connect.sh` | `export GH_HOST=github.com`; `"$gh" api --hostname github.com ...`. | Read `"host"` from the Codespace's record file (default `github.com`, validated as `github.com` or `<name>.ghe.com`); pass it to `GH_HOST` and `--hostname`. |
| `core/connection.js` | SSH block marker uses numeric `<id>` alone (`# >>> codespaces-for-orca <id> ...`), which could collide with another host's Codespace of the same numeric ID. | Keep `<id>` for `github.com`; use `<host>/<id>` for `*.ghe.com`. Point `ProxyCommand` at the host's record path. |
| `core/records.js` | Stores `<recordsDir>/<id>.json` in one flat folder. | Keep `<recordsDir>` for `github.com`; store `*.ghe.com` records under `<recordsDir>/hosts/<host>/`. Record `"host"` on creation. |
| `core/index.js` | Creates one static `gh`, `records`, `connection`, `unreadable` for `github.com`; `plansWithCreation()` scans all plans without host filter. | Read active host at the start of each operation via `core/host.js`, scope `gh`, `records`, `unreadable`, `connection` (block key + dir), and filter `plansWithCreation()` by host. |
| `core/plan.js` | Plans carry no `host`; `samePromise` does not compare `host`; `planText` omits host and appends `LIST_PRICES` ("before any free hours"); payer prefix handles `Organization` only. | Store `host` on plan; include `host` in `samePromise`; show `Host: <host>` when not `github.com`; use GHE.com billing note (no free hours) when not `github.com`; handle `Enterprise` payer type alongside `Organization`. |
| `core/two-steps.js` | `sameAccount` prints `gh auth switch -h github.com -u ...`; no host check on `codespace_yes`. | Check `(plan.host ?? 'github.com') === activeHost` before acting (refuse with `other-host`); print `-h <host>` in `sameAccount`. |
| `core/create.js` | `sameAccount` prints `-h github.com`; `creation-unknown` and `made-not-finished` link to `https://github.com/codespaces`. | Check plan host; use `webUrl(host, '/codespaces')` and `-h <host>`; write `host` into the new Codespace record. |
| `core/delete.js` | `account-not-known` and `delete-not-confirmed` link to `https://github.com/codespaces`; `begunPlan` and `isBeingDeleted` ignore host. | Store `host` on delete plans; filter `begunPlan` and `isBeingDeleted` by host; use `webUrl(host, '/codespaces')`. |
| `core/size.js` | Resize plans carry no `host`; `samePromise` ignores `host`; `planText` uses `LIST_PRICES`. | Store `host` on resize plans; check `host` in `samePromise` and `changeSize`; show `Host: <host>` and non-free-hours price note when not `github.com`. |
| `core/copy.js` | `copies` plans carry no `host`; `sameAccount` prints `-h github.com`; `written()` builds `https://github.com/${repository}/commit/${commit}`; `pushRefused()` prints `gh auth refresh -h github.com -s repo`. | Store `host` on copy plans; refuse on `other-host` in `writeCopy`; use active `host` for commit URL and `gh auth` hints; show `Host: <host>` in plan text when not `github.com`. |
| `core/power.js` | `otherAccount` prints `gh auth switch -h github.com -u ...`; `stopNotConfirmed` links to `https://github.com/codespaces`. | Use active `host` for `-h <host>` and `webUrl(host, '/codespaces')`. |
| `core/read-back.js` | `otherPayerNotice` links to `https://github.com/codespaces`. | Pass `host` and use `webUrl(host, '/codespaces')`. |
| `core/access-ways.js` | `YOUR_SECRETS`, `YOUR_TOKENS`, `YOUR_CLASSIC_TOKENS`, and `link()` hardcode `https://github.com/settings/...`; `gh secret set` omits `GH_HOST`. | Build all settings URLs from active `host`; prefix `GH_HOST=<host> ` before `gh secret set` when `host !== 'github.com'`. |
| `core/access.js` | `REASONS['other-helper']` says `github.com`; `repositoryName()` strips `https://github.com/` only; `textOf()` prints `GH_TOKEN="$OTHER_REPOS_TOKEN" gh ...`. | Pass active `host`: accept `https://<host>/`, pass `ACCESS_HOST` to `access.sh`, name `<host>` in `other-helper`, and include `GH_HOST=<host>` in the `gh` hint when `host !== 'github.com'`. |
| `core/access.sh` | Hardcodes `https://github.com/$ACCESS_REPOSITORY` and `github\.com` in `git config` regexes. | Read `ACCESS_HOST` (default `github.com`), validate it, and build the URL and regexes from it. |
| `core/orca.js` | `projectPath()` builds `github.com/${repository}`. | Take `host` (default `github.com`) and match `${host}/${repository}`. |
| `core/template.js` | `rebuildText()` prints `gh codespace rebuild` without `GH_HOST`. | Take `host` (default `github.com`) and prefix `GH_HOST=<host> ` when `host !== 'github.com'`. |
| `core/prices.js` | `LIST_PRICES` always says "before any free hours". | Provide host-aware note: unchanged on `github.com`, "Organizations and enterprises have no free hours." on `*.ghe.com`. |
| `core/overview.js` | `overview()` omits host; `yeses()` lists approvals from all hosts; `countOn()` reads only root records dir. | Return `host` in `overview()`; filter `yeses()` by active host; read active host's records in `countOn()`. |
| `core/panel.js` | `OUR_LINKS` allowlists `https://github.com/codespaces` only; `wordsOf()` and `count()` ignore host; no handlers to read or switch host; `outcomes` is not cleared on switch. | Allow active host's `https://<host>/codespaces` in `OUR_LINKS`; include host in status bar text/tooltip when not `github.com` and update immediately on switch; add `hosts` and `switch-host` handlers; clear `outcomes` and close open desktops on switch. |
| `panel.tsx` | No host selector or sign-in hint in Settings; no host indicator in Everyday view; footer hardcodes `Estimates, before free hours.` and `https://github.com/settings/billing`. | Add compact `GitHub host` section in Settings; show host in Everyday view when not `github.com`; replace personal billing link and "before free hours" with org/enterprise billing note when not `github.com`; fence and clear state on switch. |
| `template/start.sh` | `sign_in()` hardcodes `credential.https://github.com` and `github.com` regexes. | Derive host from `GITHUB_SERVER_URL` (strip `https://` and trailing `/`, validate `github.com` or `<name>.ghe.com`, default `github.com`). |
| `template/image/git-sign-in.sh` | Hardcodes `https://github.com/...`, `[ "$host" = github.com ]`, and `https://api.github.com/user`. | Derive host from `GITHUB_SERVER_URL` and API base from `GITHUB_API_URL` (default `github.com` / `https://api.github.com`), validated against `github.com` or `<name>.ghe.com`. |

### Tool texts, specs, design docs, and README

| Place | What fixes `github.com` today | Change needed |
| --- | --- | --- |
| `core/tool-texts.js` | `TOKEN_GIVEN` statically imports `https://github.com/settings/...` links; `ESTIMATE_NOTE` always says "before any free hours". | Build `tokenGiven(host)` and `estimateNote(host)` from the active host. |
| `core/tools.js` | `codespaces_look` does not name the host; `TOKEN_GIVEN_TEXT` is static. | Read active host in `codespaces_look` (name `Host: <host>.` when not `github.com`) and for `tokenGiven(host)`. |
| `openspec/changes/add-codespaces-plugin/specs/` and `plan-holds-24-hours/specs/` | Assume one implicit GitHub host (no host setting, no host in status bar or panel, no host in plan facts). | Modified by the spec delta in this change (`connection`, `agent-tools`, `codespaces`). |
| `openspec/changes/add-codespaces-plugin/design.md` | Lines 460–483 fix `github.com` / `api.github.com` and list "GitHub on another host than github.com" as left out; lines 533–536 describe Settings with two sections and personal billing footer. | Left unchanged as the historical v1 design (`AGENTS.md`); superseded by this `design.md`. |
| `README.md` | Lines 30, 36 (`gh auth ... -h github.com`), 95 (panel Settings), 158 (`github.com/settings/billing`), 175–194 ("Not tried yet"), 205–207 (uninstall links). | Document GHE.com host setup, switching in Settings, org/enterprise billing, host-specific uninstall links, and add "no real GHE.com host tried live yet" under "Not tried yet". |

### Intentionally unchanged `github.com` references

- Plugin repository URLs (`orca-plugin.json`, `package.json`, `README.md` install link).
- External documentation and status links (`docs.github.com`, `cli.github.com`, `www.githubstatus.com`).
- Code comment citing `heyfleet` (`core/mcp.js`), and `package-lock.json` metadata.

---

## Technical decisions (AI, 2026-12-29)

### 1. Where the setting lives, and how the panel and running tool servers both read it

- **What (AI, 2026-12-29):** Store the active host in `~/.codespaces-for-orca/settings/host.json` as `{ "host": "<hostname>" }`, managed by `openStore` (atomic rename + SQLite exclusive lock `host.lock`). A missing file means `github.com`. Accept only `github.com` or a single-label GHE.com data-residency subdomain matching `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ghe\.com$` (normalized to lowercase). If `host.json` exists and is unreadable or invalid, fail closed with an error naming the file instead of silently falling back to `github.com`. Both the plugin worker (`worker.mjs` / `core/panel.js`) and every running MCP tool server (`bin/server.js`) read `host.json` from disk at the start of each operation.
- **Why:** MCP tool servers run as separate Node processes spawned per bot chat and have no access to Orca's `storage:own` API, whereas every process already shares `~/.codespaces-for-orca/` via `openStore`. Keeping `host.json` separate from `settings/defaults.json` keeps per-Codespace creation/idle defaults (`codespace_change`) cleanly isolated from the global host setting and prevents schema clashes with older processes. Reading fresh per operation means switching hosts in the panel takes effect on the very next turn of every open bot chat with no restart. Restricting to `github.com` and `<name>.ghe.com` matches the hosts that actually support Codespaces and guarantees `https://api.<host>` and `https://<host>` URLs are valid and safe to embed in shell commands and regexes.
- **Drawback:** Every operation does one tiny (~30-byte) file read; if a user manually edits `host.json` with a typo, calls fail until the file is fixed or deleted. Self-hosted GHES hosts cannot be stored (intentional: GHES does not support Codespaces).
- **What else was possible:**
  - Storing `host` inside `settings/defaults.json` (rejected: `defaults.json` is mutated by bots via `codespace_change` and rejects unknown keys, mixing per-Codespace defaults with global host selection).
  - Storing `host` in Orca `storage:own` and syncing it to a file (rejected: two sources of truth that can drift).
  - Caching `host` once at `createCore()` startup (rejected: open bot chats would keep talking to the old host after a switch until reopened).

### 2. How each `gh` call, SSH connection, web link, and Codespace script gets the host

- **What (AI, 2026-12-29):** Introduce `core/host.js` as the single source of truth for `DEFAULT_HOST`, host validation, `openHost(recordsDir)`, `webUrl(host, path)`, and `ghCommand(host, args)` (which prepends `GH_HOST=<host> ` only when `host !== 'github.com'`). At the start of each core operation (or background round), read the active host **once** and pass that fixed `host` into a host-scoped `gh` client (`openGh(command, host)`) and into all link/hint formatters for the duration of that operation. Inside `core/gh.js`, pass `--hostname <host>` to `gh api`, set `GH_HOST=<host>` in `environment()` (still unsetting `GITHUB_API_URL`, `GITHUB_SERVER_URL`, and `VSCS_*`), build the `APPROVAL` regex for `https://<escaped-host>/\S+`, and format `gh auth login/refresh -h <host> -s codespace`. For `bin/connect.sh`, read `"host"` from the Codespace's record file (defaulting to `github.com` only when the `"host"` field is absent; if present and not `github.com` or a valid `<name>.ghe.com`, refuse to connect) and set `GH_HOST` and `--hostname` from it. On the Codespace itself, `template/start.sh` and `template/image/git-sign-in.sh` derive the host and API URL from `GITHUB_SERVER_URL` and `GITHUB_API_URL` (defaulting to `github.com` / `https://api.github.com`), and `core/access.sh` receives `ACCESS_HOST` from `core/access.js` (escaping dots in the host when building `git config --get-regexp` patterns). In `core/panel.js`, build `OUR_LINKS` dynamically for the active host's `https://<host>/codespaces` URL (plus `www.githubstatus.com` and `cli.github.com`).
- **Why:** Snapshotting the host once per operation prevents an in-flight multi-call workflow (such as `draftPlan` calling `account`, `defaultBranch`, `creationDefaults`, `machines`) from mixing answers from two hosts if the user switches mid-call. Having `bin/connect.sh` read `"host"` from the record file keeps existing 0.1.2 `~/.ssh/config` blocks working with zero rewrite and ensures each SSH connection always talks to the host that owns that Codespace.
- **Drawback:** Adding a host parameter touches many modules (`core/gh.js`, `core/plan.js`, `core/create.js`, `core/delete.js`, `core/copy.js`, `core/power.js`, `core/read-back.js`, `core/access-ways.js`, `core/access.js`, `core/orca.js`, `core/template.js`, `core/tool-texts.js`, `core/panel.js`). Updating `template/` also changes the template hash in `template.json`, so existing `github.com` copies will show a harmless "newer template" notice (no action required on `github.com`).
- **What else was possible:**
  - Re-reading `host.json` inside every individual `gh` subprocess call (rejected: races mid-operation across a host switch).
  - Passing `<host>` as a 5th positional argument to `bin/connect.sh` in `~/.ssh/config` (rejected: would cause existing SSH blocks to differ on update or require two formats, whereas `bin/connect.sh` already reads the record file on every run).
  - Leaving `template/start.sh` and `template/image/git-sign-in.sh` hardcoded to `github.com` (rejected: `codespace_access` for another repository on GHE.com would fail).

### 3. What happens on a switch: records, list, SSH entries, plans, and work under way

- **What (AI, 2026-12-29):**
  - **Per-host records and SSH block keys:** Keep `github.com` records in `~/.codespaces-for-orca/<id>.json` (with `<id>.checked`, `<id>.sock`, `news/<id>.json`) and its SSH block key as `<id>` — zero migration and zero change for existing users. Store `*.ghe.com` records under `~/.codespaces-for-orca/hosts/<host>/<id>.json` (with its own `<id>.checked`, `<id>.sock`, `news/<id>.json`) and key its SSH blocks as `<host>/<id>` (`# >>> codespaces-for-orca example.ghe.com/42 ...`). Keep `plans/` and `copies/` in their existing folders, stamped with `host` (missing `host` counts as `github.com`).
  - **Plans made on another host:** At `codespace_yes` (for all four kinds: create, size, delete, template, including resuming `sent`, `approval`, or `gone` plans), refuse with code `other-host` when `(plan.host ?? 'github.com') !== activeHost`. Do nothing and do not mark the plan `used`, so switching back within 24 hours still allows resuming an unconfirmed `sent` creation/deletion safely without creating duplicates. Include `host` in `samePromise` as defense-in-depth, and filter `plansWithCreation()`, `begunPlan()`, `isBeingDeleted()`, and Settings' `yeses()` by active host.
  - **SSH entries of the old host:** Leave them intact in `~/.ssh/config` (do not delete or unmark `.checked` on switch). Stopped Codespaces on the old host stay stopped because `bin/connect.sh` checks `power === "on"` in their own record; any running Codespace on the old host still has its SSH config verified by `cksum` on new connections.
  - **Work under way & running Codespaces:**
    - If a panel click (`busy.size > 0`) or any unfinished start/stop `order` exists in the current host's records, **refuse the switch**, name the Codespace and what is under way, and wait until it finishes.
    - Close any open local desktop port forwards (`forwards.close()`) when switching.
    - If any plugin-made Codespace on the current host has `power === 'on'` (steady state, no order under way), show an inline warning callout in Settings naming those Codespaces and stating that the plugin stops watching and auto-stopping them while switched away (only GitHub's own idle timeout and 12-hour limit apply), and switch only when the person confirms ("Switch anyway" / "Cancel"). When none are on, switch immediately in one click.
    - In-flight MCP tool calls that started before the switch complete cleanly against their snapshotted host and its record directory.
  - **Panel list & status bar:** On switch, clear the worker's click `outcomes`, update `statusBar.update` immediately (tracking both count and host), fence off in-flight `overview` calls in `panel.tsx`, clear the displayed list/errors/password, and load `overview` for the new host.
- **Why:** GitHub numeric Codespace IDs are per-instance and could collide between `github.com` and `example.ghe.com`; per-host record directories and `<host>/<id>` SSH block keys eliminate collisions while preserving 100% backwards compatibility on `github.com`. Keeping plans in the shared `plans/` directory with a `host` field lets `codespace_yes` give a clear "wrong host" refusal rather than "plan not found". Keeping SSH entries intact avoids forcing the person to re-sync and re-click Connect in Orca every time they switch back and forth. Warning before switching away from a running Codespace prevents silent surprise charges from unmonitored idle time.
- **Drawback:** While switched away, the plugin does not watch, auto-stop, check ports, or send 12-hour warnings for Codespaces on the old host; their SSH entries remain visible in Orca's Remote hosts list. A tool call that started one second before a switch can still finish writing a record on the old host.
- **What else was possible:**
  - Removing old-host SSH blocks on switch and re-adding them on switch-back (rejected: breaks Orca's Remote hosts state, fails on hand-edited blocks, and forces re-clicking Connect on every switch).
  - Keeping all records in one flat folder with a `host` field (rejected: numeric ID collisions between `github.com` and `*.ghe.com` would corrupt records and SSH blocks).
  - Marking all plans `used` when switching hosts (rejected: stranding a `sent` creation or deletion plan would risk duplicate creation or orphan cleanup if the person switched back).
  - Continuing background `rounds`/`watch`/`news` for all hosts at once (rejected: contradicts the maintainer's decision of one host at a time and multiplies `gh` calls and complexity).

### 4. How the list of signed-in hosts is read, and what the panel shows for one host

- **What (AI, 2026-12-29):**
  - **Reading signed-in hosts:** Run `gh auth status --active --json hosts` (with `GH_HOST` unset, `GH_PROMPT_DISABLED=1`, `GH_NO_UPDATE_NOTIFIER=1`, `NO_COLOR=1`, 30-second timeout) ONLY when Settings opens or the person refreshes the host list — never in the 1-minute background loop. Parse `.hosts` keys, normalize to lowercase, keep only valid Codespaces hosts (`github.com` and `<name>.ghe.com`), and sort `github.com` first followed by `*.ghe.com` alphabetically. If `gh` rejects `--json` (older than `gh` 2.70), return a clear error telling the person to update `gh`.
  - **Panel layout (keeping daily use small):**
    - **Everyday view:** Unchanged when `host === 'github.com'`. When `host !== 'github.com'`, show a subtle muted host label (`example.ghe.com`) right under the `Codespaces` heading, and replace the personal billing footer with `Estimates at GitHub's list prices. Billed to your organization or enterprise.`
    - **Settings view — one compact `GitHub host` section:**
      - **2 or more signed-in supported hosts:** `<Select>` dropdown with the active host selected, plus one muted hint line: `To add another host, sign in in Terminal: gh auth login -h example.ghe.com -s codespace`.
      - **1 signed-in supported host, matching the active host (e.g. `github.com` only):** No dropdown — just `Current host: <host>` and the one muted sign-in command line (`gh auth login -h example.ghe.com -s codespace`).
      - **1 signed-in supported host, NOT matching the active host (e.g. default `github.com`, while `gh` is signed in only to `example.ghe.com` — the issue 40 first-time case):** Show that the current host is not signed in and offer the switcher / button to switch directly to the signed-in host (`example.ghe.com`), plus the one sign-in command line.
      - **0 signed-in supported hosts:** Show the current host and only the one sign-in command (`gh auth login -h <activeHost> -s codespace`, or `example.ghe.com` hint).
      - **Active host signed out externally while other hosts exist:** Show the current host as not signed in with its `gh auth login -h <activeHost> -s codespace` command alongside the switcher to signed-in hosts.
- **Why:** `gh auth status --active --json hosts` is `gh`'s public machine-readable interface, never exposes tokens unless `--show-token` is passed, works across keyring and environment-variable tokens, and returns `.hosts` keys even if a host times out over VPN. Running it only in Settings keeps background traffic zero and avoids interfering with `gh` token refreshes. Omitting the dropdown when only the active host is signed in keeps Settings tidy for everyday `github.com`-only users, while explicitly handling the "1 host, not active" case solves the exact issue 40 onboarding flow.
- **Drawback:** `gh auth status` probes each configured host over HTTP, so opening Settings while off a corporate VPN can wait up to 30 seconds if a GHE.com host hangs; on `gh` >= 2.108, it may refresh an expiring token (30s timeout avoids cutting a refresh short); requires `gh` >= 2.70 for `--json hosts`.
- **What else was possible:**
  - Reading `~/.config/gh/hosts.yml` directly (rejected: relies on an undocumented internal YAML format, misses env-var tokens, and opens a file that can contain plaintext tokens when `--insecure-storage` was used).
  - Hiding the `GitHub host` section completely when only 1 host is signed in (rejected: breaks the issue 40 first-time case where `gh` is signed in only to `example.ghe.com` and the plugin defaults to `github.com`, and hides the sign-in command that tells a person how to add a GHE.com host).
  - Putting a host switcher in the Everyday view header (rejected: adds daily clutter for the majority who stay on one host).

### 5. Handling GHE.com differences from Step 1

- **What (AI, 2026-12-29):**
  - **Plans (`core/plan.js`, `core/size.js`, `core/delete.js`, `core/copy.js`) and `codespaces_look` (`core/tools.js`):** Include `Host: <host>` when `host !== 'github.com'`. Support `billable_owner.type === 'Enterprise'` alongside `'Organization'` in creation plan wording.
  - **Cost & billing wording (`core/prices.js`, `core/tool-texts.js`, `panel.tsx`, `README.md`):** On `github.com`, keep `"before any free hours"` and the link to `https://github.com/settings/billing`. On `*.ghe.com`, replace `"before any free hours"` with `"Organizations and enterprises have no free hours."` (and keep `"GitHub's list prices, read on <date>"`) and replace the personal billing link in the panel footer with `"Estimates at GitHub's list prices. Billed to your organization or enterprise."`
  - **Personal repo refusal on GHE.com:** Do not add client-side guesses about whether a repository is org-owned or user-owned; let `gh.creationDefaults()` / `gh.create()` report GitHub's real refusal, and document in `README.md` that GHE.com supports organization-billed Codespaces only.
- **Why:** On GHE.com, every user is an Enterprise Managed User with no personal Codespaces quota and no personal Codespaces billing page. Showing `"before free hours"` and linking to `github.com/settings/billing` would be factually wrong and send enterprise users to the wrong site. Leaving eligibility checks to GitHub avoids hardcoding policy rules that vary by org/fork configuration.
- **Drawback:** Enterprise contracts can have negotiated rates different from GitHub's public list prices; estimates remain based on public list prices (clearly labeled as such).
- **What else was possible:**
  - Linking to `https://<host>/settings/billing` on GHE.com (rejected: managed users do not have personal Codespaces billing there; billing lives on enterprise/organization pages whose slug varies).
  - Pre-checking `owner.type === 'User'` and blocking creation on GHE.com client-side (rejected: GitHub allows forks of org repositories in a managed user's namespace when the org pays for them, so GitHub's own `codespaces/new` endpoint is the source of truth).

---

## Known limits (not built in this change)

| Limit | Likelihood | Notes |
| --- | --- | --- |
| No real `*.ghe.com` host has been tried live | Certain until tested with an enterprise account | All verification uses stand-ins for `gh`, `ssh`, and `orca`. In particular, live `gh codespace ssh`, `gh codespace ports`, GHE.com approval URLs, `GITHUB_SERVER_URL`/`GITHUB_API_URL` inside a GHE.com Codespace, and Orca's `gitRemoteIdentity.canonicalKey` on GHE.com are unverified live. |
| Only one GitHub host is active and watched at a time | Medium (for users working on both `github.com` and `*.ghe.com` on one Mac) | By maintainer decision. Codespaces left on for an inactive host are not watched, auto-stopped, or port-checked by the plugin; only GitHub's idle timeout and 12-hour limit apply. |
| Self-hosted GitHub Enterprise Server (GHES) is not selectable | Low | GitHub does not offer Codespaces on GHES; only `github.com` and `<name>.ghe.com` are accepted. |
| No free-text host entry in the panel | Low | By maintainer decision. `gh` must be signed in to the host first via `gh auth login -h example.ghe.com -s codespace`. |
| Multiple accounts on the same host are not switchable in the panel | Low | Use `gh auth switch -h <host> -u <account>` in a terminal. |
| GitHub Codespaces on GHE.com is unavailable in Brazil | Low | GitHub platform limitation (documented 2026-12-29). |
| Enterprise negotiated pricing is not reflected in cost estimates | Medium (on GHE.com) | Estimates use GitHub's published list prices and state so. |
| SSH entries for an inactive host stay in `~/.ssh/config` and Orca's Remote hosts | Medium (for switchers) | Intentional so switching back does not require re-connecting each Codespace in Orca. |
| Opening Settings off corporate VPN can wait up to 30 seconds for `gh auth status` | Medium (for VPN-gated GHE.com users) | `gh auth status --active --json hosts` probes each configured host over HTTP before returning. |
| No agent tool to switch the GitHub host | Low | By maintainer decision, host switching happens in the panel. |
| Older template copies need a rebuild for GHE.com `git-sign-in.sh` / `start.sh` | Low | No GHE.com Codespace was created by the plugin before this change. |
