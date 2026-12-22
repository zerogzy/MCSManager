# Design

## Context

See proposal.md - Why. Current state (read from code, not yet executed):

- `common/src/upgrade.ts` owns the two default constants (`DEFAULT_UPDATE_SOURCE_URL` = official GitHub manifest, `LEGACY_DEFAULT_UPDATE_SOURCE_URL` = mcsmanager.com manifest) and `migrateLegacyUpdateSourceUrl` (legacy primary → `DEFAULT_UPDATE_SOURCE_URL`). Panel and daemon import them from `mcsmanager-common`.
- `panel/src/app/entity/setting.ts` and `daemon/src/entity/config.ts` set `updateSourceUrlFallback = LEGACY_DEFAULT_UPDATE_SOURCE_URL` as a class-field default. Config loading instantiates the class and overlays the stored JSON, so a missing key keeps the class default.
- `upgradeUpdateSourceUrl()` in both `version_adapter.ts` files runs at startup (`detectConfig`), migrates only the primary field, and stores the config when it changed.
- Source resolution: panel `getSourceUrls()` and daemon `effectiveSourceUrls()` trim and `||` the fields with `""`; `fetchJsonFromSources` skips empty candidates. So `""` already means "no backup" in the resolution path. The panel forwards only non-empty fields to the daemon (`upgrade_router.forwardedSource`).
- Frontend: `getUpgradeInfo` returns `{ configured: true, updateAvailable: false, error }` on fetch failure; `Settings.vue` renders that as the green "up to date" tag (`TXT_CODE_AUTOUPDATE_UP_TO_DATE`) and does not display `error`.
- No unit tests exist for either `version_adapter.ts` or either `upgrade_service.ts`.

## Goals / Non-Goals

**Goals:**
- Fresh, upgraded and old-default installs all resolve to the fork manifest and never request an official update URL unless the operator typed one.
- Keep the single source of truth for defaults and migration in `common`.

**Non-Goals:**
- No change to manifest schema, fail-closed comparison, package application, or the panel→daemon forwarding rule.
- No change to the official-only services listed in the proposal.
- No new UI state for "fetch failed" and no other behavior change: this change only re-points defaults, migration targets and links.

## Decisions

1. **Constants in `common/src/upgrade.ts`.**
   - `DEFAULT_UPDATE_SOURCE_URL` → fork manifest URL.
   - New `DEFAULT_UPDATE_SOURCE_URL_FALLBACK = ""`; panel/daemon class defaults use it instead of `LEGACY_DEFAULT_UPDATE_SOURCE_URL`.
   - New `OFFICIAL_UPDATE_SOURCE_URL` = official GitHub manifest URL (migration input only).
   - `LEGACY_DEFAULT_UPDATE_SOURCE_URL` stays (mcsmanager.com), now documented as a migration input only.
   - Alternative: inline literals in each consumer — rejected, would duplicate URLs across panel/daemon/tests.

2. **Migration functions are pure and live in `common`.**
   - `migrateLegacyUpdateSourceUrl(current)`: same shape as today (trim, compare, return the trimmed value); it now matches `LEGACY_DEFAULT_UPDATE_SOURCE_URL` or `OFFICIAL_UPDATE_SOURCE_URL` and maps both to `DEFAULT_UPDATE_SOURCE_URL`. No other behavior change.
   - New `migrateLegacyUpdateSourceUrlFallback(current)`, written the same way: `LEGACY_DEFAULT_UPDATE_SOURCE_URL` → `""`; otherwise the trimmed value.
   - Idempotent by construction: no output of either function is one of its own inputs that it rewrites.
   - `undefined`/`null` input: returned as-is only if it can occur; in practice the class default fills a missing key before migration runs, so the functions take `string` and the callers pass the loaded field.
   - Alternative: one function per side in panel/daemon — rejected, same logic twice.

3. **`upgradeUpdateSourceUrl()` in both `version_adapter.ts` migrates both fields and stores once** if either changed, logging each rewrite with `logger.warn` as today. Keep the function name.

4. **Missing-field behavior relies on the class default.** With the default now `""`, a config file without `updateSourceUrlFallback` loads as `""`. Verified by tests that write a config JSON lacking the key and load it through the real `StorageSubsystem`/`initSystemConfig` / `GlobalConfiguration.load()` path, as the existing `config.test.ts` / `system_config_default.test.ts` do.

5. **Release manifest repository.** `release.yml` passes `--repo "${GITHUB_REPOSITORY}"`; script default becomes `zerogzy/MCSManager`. Passing the variable (not a hardcoded owner) keeps manifest URLs correct if the repo is renamed or forked again.

6. **Settings page text.** `TXT_CODE_AUTOUPDATE_WEB_SOURCE_PH` → fork URL. `TXT_CODE_AUTOUPDATE_WEB_SOURCE_BACKUP_PH` changes from a URL to a short localized hint ("Leave empty to use no backup source"); `..._BACKUP_DESC` says the backup source is empty by default (no backup), and is tried only when filled in and the primary fails. `..._SOURCE_DESC` changes "falls back to the backup source" to "falls back to the backup source if one is configured". All 12 language files are updated by hand (no `npm run i18n` rewrite needed; keys are unchanged). Alternative: blank placeholder — rejected, an empty input with no hint does not tell the operator what empty means.

7. **Tests added where none exist.**
   - Panel and daemon `version_adapter` migration: real config file in a temp data dir, run `detectConfig()`, assert file contents; run twice for idempotence.
   - Panel `getUpgradeInfo` / daemon equivalent with `fallback = ""` against a local HTTP server returning 404 on the primary: assert exactly one request was made, no update offered, `error` set. "No official URL requested" is asserted by recording every URL passed to the fetch layer (spy on the `common` fetch export or a request-recording server), not by network sniffing.
   - Manifest builder: run the script with and without `--repo` on a fixture production dir and assert `url` prefixes (if the script is cheap to run in a test; otherwise run it once by hand and record the output as evidence).

## Risks / Trade-offs

- [An operator who deliberately chose the official GitHub manifest as primary loses it on upgrade] → The value is indistinguishable from the old default; this is the decided behavior. The `logger.warn` line records the rewrite.
- [Daemon not yet upgraded to this fork, driven by an upgraded panel] → Panel forwards only non-empty fields, so an old daemon keeps its own legacy backup. Accepted: only fork builds are in scope; once that daemon runs a fork build its own migration clears it.
- [Until the fork publishes a manifest, `releases/latest/download/mcsmanager_update_manifest.json` returns 404] → Fail-closed: no update offered. The settings page shows "up to date" because the frontend ignores `error`. Decided: the UI is left as is.
- [Language edits by hand can break JSON] → language files are parsed by the panel/frontend test suites and `npm run lint`; run them.

## Migration Plan

- Deploy as a normal fork release; migration runs on first start and rewrites the config file only when a value changed.
- Rollback: an older build reading a migrated config keeps the fork URL and `""` (both are valid values for older builds), so no data needs reverting.

