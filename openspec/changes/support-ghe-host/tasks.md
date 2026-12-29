Each numbered group is one GitHub issue and one pull request, in order. Tests come first and from another author than the code. Each pull request runs `npm test`, `npm run spec:validate`, and `npm run check:orca` (where `orca` is available), and gets one review round from a model of another company before merge.

## 1. Host setting, `gh` host routing, and signed-in host discovery

- [ ] 1.1 Tests (separate author): `core/host.js` accepts `github.com` and `<name>.ghe.com` (case-normalized) and refuses schemes, ports, paths, GHES/arbitrary hosts, and damaged `host.json`; missing `host.json` defaults to `github.com`; `webUrl` and `ghCommand` format URLs and `GH_HOST` prefixes properly; `openGh(command, host)` sends `--hostname <host>`, `GH_HOST=<host>`, matches `https://<host>/` approval URLs, and prints `-h <host>` in sign-in and scope hints; `signedInHosts()` runs `gh auth status --active --json hosts` with `GH_HOST` unset, filters to `github.com` and `<name>.ghe.com`, handles timeouts/errors and older `gh` without `--json`.
- [ ] 1.2 Add `core/host.js` (`DEFAULT_HOST`, `isValidHost`, `openHost`, `webUrl`, `ghCommand`) backed by `openStore` on `settings/host.json`.
- [ ] 1.3 Update `core/gh.js` to accept a host parameter on `openGh` (default `github.com`), parameterize `--hostname`, `GH_HOST`, `APPROVAL`, `explain`, and `scopeMissing`, and add `signedInHosts()`.

## 2. Per-host records, SSH block keys, `bin/connect.sh`, and Orca project lookup

- [ ] 2.1 Tests (separate author): `github.com` records stay at `<recordsDir>/<id>.json` and SSH blocks stay `<id>`, while `example.ghe.com` records live under `<recordsDir>/hosts/example.ghe.com/<id>.json` with SSH block key `example.ghe.com/<id>` — same numeric ID on both hosts does not collide; `bin/connect.sh` reads `"host"` from the record (defaulting to `github.com` only when absent, refusing an invalid `"host"`) and passes it to `GH_HOST` and `--hostname`; `core/orca.js` `projectPath()` matches `${host}/${repository}`; switching `host.json` immediately routes new operations of an already-created `core` (as in an open MCP tool server) to the new host while keeping an in-flight operation on its snapshotted host.
- [ ] 2.2 Update `core/records.js`, `core/connection.js`, `bin/connect.sh`, `core/orca.js`, and `core/index.js` for per-host record directories, host-qualified SSH block keys for non-`github.com` hosts, `"host"` on created records, and per-operation host snapshots across rounds, watch, news, ports, and tool calls.

## 3. Cross-host plan safety, host-aware links, hints, and GHE.com plan/cost wording

- [ ] 3.1 Tests (separate author): all four plan kinds (create, size, delete, template copy) record `host` and refuse `codespace_yes` with `other-host` when the active host differs (including `sent`, `approval`, and `gone` plans) without marking the plan `used`; `plansWithCreation`, `begunPlan`, `isBeingDeleted`, and `yeses` filter by active host; all web links and `gh auth switch`/`refresh`/`rebuild` hints in `core/two-steps.js`, `core/create.js`, `core/delete.js`, `core/size.js`, `core/copy.js`, `core/power.js`, `core/read-back.js`, `core/template.js`, `core/tool-texts.js`, and `core/tools.js` use the active host; on `example.ghe.com`, plans and `codespaces_look` name the host, `Enterprise` payers are labeled cleanly, and "before any free hours" is replaced with the org/enterprise billing note; on `github.com`, outputs stay unchanged.
- [ ] 3.2 Update `core/plan.js`, `core/two-steps.js`, `core/create.js`, `core/delete.js`, `core/size.js`, `core/copy.js`, `core/power.js`, `core/read-back.js`, `core/template.js`, `core/prices.js`, `core/tool-texts.js`, and `core/tools.js`.

## 4. Access to other repositories and template git sign-in helper on GHE.com

- [ ] 4.1 Tests (separate author): `core/access-ways.js` builds settings/token URLs on `https://example.ghe.com/settings/...` and prefixes `GH_HOST=example.ghe.com` on `gh secret set`; `core/access.js` accepts `https://example.ghe.com/owner/repo`, passes `ACCESS_HOST`, names the host in `other-helper`, and prefixes `GH_HOST=example.ghe.com` on its `gh` hint; `core/access.sh` checks `https://$ACCESS_HOST/...` and git credential config for `$ACCESS_HOST`; `template/start.sh` and `template/image/git-sign-in.sh` derive host and API URL from `GITHUB_SERVER_URL` and `GITHUB_API_URL` and default to `github.com` / `https://api.github.com`.
- [ ] 4.2 Update `core/access-ways.js`, `core/access.js`, `core/access.sh`, `template/start.sh`, and `template/image/git-sign-in.sh`.

## 5. Panel host switcher, switch safety, and status bar host display

- [ ] 5.1 Tests (separate author): in `test/panel-worker.test.js` and `test-orca/panel.test.js`, verify: status bar omits host on `github.com` and shows host on `example.ghe.com` (updating immediately on switch even when count stays 0); `OUR_LINKS` allows the active host's `/codespaces` link and rejects other hosts; Settings shows `<Select>` for 2+ signed-in hosts, compact current host + one sign-in command for 1 matching host, direct switch option when 1 signed-in host differs from the active host, and one sign-in command only when 0 hosts are signed in; switching is refused when a panel click or start/stop order is under way; switching warns and asks confirmation when a Codespace on the current host is on, closes open desktops, clears outcomes/password, fences in-flight looks, and loads the new host; Everyday view is unchanged on `github.com` and shows host label + org/enterprise billing footer on `example.ghe.com`.
- [ ] 5.2 Update `core/overview.js`, `core/panel.js`, and `panel.tsx`.

## 6. Documentation and verification

- [ ] 6.1 Update `README.md`: GHE.com sign-in command (`gh auth login -h example.ghe.com -s codespace`), switching the GitHub host in panel Settings, org/enterprise billing note, host-aware uninstall links, and "Not tried yet" note that no real GHE.com host has been tried live.
- [ ] 6.2 Run `npm test`, `npm run spec:validate`, and `npm run check:orca`, and verify zero regression on `github.com`.
