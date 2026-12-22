# Proposal

## Why

This repository is a fork that no longer tracks the official MCSManager releases, yet self-update still defaults to the official GitHub Release manifest (primary) and the official mcsmanager.com manifest (backup). An operator who follows the update prompt installs the official build and silently loses every fork change. Release packaging has the same leak: the generated manifest points at the official repository's packages.

## What Changes

- **BREAKING (default value)**: the default primary update source becomes `https://github.com/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json`.
- **BREAKING (default value)**: the default backup update source (`updateSourceUrlFallback`) becomes the empty string, meaning "no backup source". A configuration file without the field loads as `""`.
- Startup migration on panel and daemon (idempotent, operator-customized values untouched):
  - primary `https://github.com/MCSManager/MCSManager/releases/latest/download/mcsmanager_update_manifest.json` → fork default;
  - primary `https://mcsmanager.com/upgrade/manifest.json` (the older migration) → fork default directly;
  - backup `https://mcsmanager.com/upgrade/manifest.json` → `""`.
- Release workflow passes `--repo "${GITHUB_REPOSITORY}"` to `scripts/build-release-update-packages.mjs`; the script's `--repo` default becomes `zerogzy/MCSManager`, so manifest package URLs point at this fork's release assets.
- UI and docs links to `github.com/MCSManager/MCSManager` become `github.com/zerogzy/MCSManager`: header GitHub button, settings page repository/issues links, README/DEVELOPMENT download/install/clone commands, `repository` fields of the common/daemon/panel `package.json`.
- Settings page and the 12 language files: the primary placeholder shows the fork URL; the backup placeholder and description no longer show an official URL and state that the backup source is empty (unused) by default.
- Docs and main specs (`docs/auto-update.md`, `openspec/specs/auto-update`, `openspec/specs/release-artifacts`) describe the new defaults.
- Explicitly unchanged: docs/script/download.mcsmanager.com services, `MCSManager/PTY` and `MCSManager/Zip-Tools` binaries, the MCSManager-Desktop download in `release.yml`, the official-image gate in `docker.yml`, historical official issue links and the contributor chart in README, and `openspec/changes/archive/`.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `auto-update`: default primary source becomes the fork's GitHub Release manifest; default backup source becomes empty; new requirement for the startup migration of persisted official/legacy defaults.
- `release-artifacts`: the published manifest's package URLs point at the publishing repository's own release, not the official repository.

## Impact

- Code: `common/src/upgrade.ts` (+ exports in `common/src/index.ts`), `panel/src/app/entity/setting.ts`, `daemon/src/entity/config.ts`, `panel/src/app/service/version_adapter.ts`, `daemon/src/service/version_adapter.ts`, `frontend/src/hooks/useHeaderMenus.ts`, `frontend/src/widgets/Settings.vue`.
- Tests: `common/src/__test__/upgrade.test.ts`, `daemon/src/entity/__test__/config.test.ts`, `panel/src/__test__/system_config_default.test.ts`, plus new/updated migration and source-resolution tests in panel and daemon.
- i18n: `languages/*.json` (12 files), keys `TXT_CODE_AUTOUPDATE_WEB_SOURCE_PH`, `TXT_CODE_AUTOUPDATE_WEB_SOURCE_BACKUP_PH`, `TXT_CODE_AUTOUPDATE_WEB_SOURCE_BACKUP_DESC` (and `TXT_CODE_AUTOUPDATE_WEB_SOURCE_DESC` wording).
- CI/scripts: `.github/workflows/release.yml`, `scripts/build-release-update-packages.mjs`.
- Docs: `README.md`, `DEVELOPMENT.md`, `docs/auto-update.md`, main specs above; `repository` field of three `package.json` files.
- Operator-visible: existing installs on the old defaults are re-pointed at the fork on next start. Until the fork publishes a release newer than the running version that carries `mcsmanager_update_manifest.json` (the current latest fork release, v10.16.7, has none), update checks report no update.
- Not covered: a panel/daemon that is still running an official build keeps its official defaults; this change only affects builds produced from this fork.
