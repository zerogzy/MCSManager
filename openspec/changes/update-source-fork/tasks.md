# Tasks

## 1. Defaults and migration in common

- [ ] 1.1 Update `common/src/__test__/upgrade.test.ts` first: `DEFAULT_UPDATE_SOURCE_URL` is the fork URL, `DEFAULT_UPDATE_SOURCE_URL_FALLBACK` is `""`; `migrateLegacyUpdateSourceUrl` maps both the official GitHub URL and the mcsmanager.com URL to the fork URL, leaves operator URLs and `""` unchanged, and is idempotent; `migrateLegacyUpdateSourceUrlFallback` maps mcsmanager.com to `""`, leaves everything else unchanged, and is idempotent; `fetchJsonFromSources(primary, "")` with a failing primary makes exactly one request and rejects. Verify the new cases fail before the code change (`cd common && npm test`).
- [ ] 1.2 Implement in `common/src/upgrade.ts` (constants `OFFICIAL_UPDATE_SOURCE_URL`, `DEFAULT_UPDATE_SOURCE_URL_FALLBACK`, new `DEFAULT_UPDATE_SOURCE_URL`, extended `migrateLegacyUpdateSourceUrl`, new `migrateLegacyUpdateSourceUrlFallback`, updated doc comments) and export from `common/src/index.ts`. Verify `cd common && npx tsc --noEmit -p tsconfig.json && npm test` passes.

## 2. Panel defaults, migration and source resolution

- [ ] 2.1 Update `panel/src/__test__/system_config_default.test.ts`: fresh config has the fork primary and `""` backup; a stored config file without `updateSourceUrlFallback` loads as `""`. Verify the new assertions fail first (`cd panel && npm test`).
- [ ] 2.2 Add a panel `version_adapter` test (temp data dir, real config file): official GitHub primary → fork; mcsmanager.com primary → fork; mcsmanager.com backup → `""`; operator values unchanged and file not rewritten; second `detectConfig()` run changes nothing.
- [ ] 2.3 Add a panel `upgrade_service` test: `updateSourceUrlFallback = ""`, primary served by a local HTTP server returning 404 → `getUpgradeInfo()` reports `updateAvailable: false` with `error` set, and the recorded request list contains only the primary URL (no official URL). Also: primary 404 with the fork URL shape (`.../releases/latest/download/mcsmanager_update_manifest.json`) reports no update.
- [ ] 2.4 Implement: `panel/src/app/entity/setting.ts` default `DEFAULT_UPDATE_SOURCE_URL_FALLBACK` and comments; `panel/src/app/service/version_adapter.ts` `upgradeUpdateSourceUrl()` migrates both fields, stores once. Verify `cd panel && npx tsc --noEmit && npm test` passes.

## 3. Daemon defaults, migration and source resolution

- [ ] 3.1 Update `daemon/src/entity/__test__/config.test.ts`: fresh config defaults and missing-key load → `""`. Verify new assertions fail first (`cd daemon && npm test`).
- [ ] 3.2 Add a daemon `version_adapter` test mirroring 2.2 on `GlobalConfiguration`.
- [ ] 3.3 Add a daemon `upgrade_service` test mirroring 2.3, including the forwarded-override path with an empty forwarded backup and empty local backup.
- [ ] 3.4 Implement: `daemon/src/entity/config.ts` default and comments; `daemon/src/service/version_adapter.ts` migrates both fields. Verify `cd daemon && npx tsc --noEmit && npm test` passes.

## 4. Frontend links and settings text

- [ ] 4.1 Update `frontend/src/widgets/__test__/Settings.test.ts` if it asserts placeholder/description text or links; add an assertion that the rendered repository/issues links point at `github.com/zerogzy/MCSManager`.
- [ ] 4.2 Change `frontend/src/hooks/useHeaderMenus.ts` GitHub button and `frontend/src/widgets/Settings.vue` repository and issues links to `https://github.com/zerogzy/MCSManager`; confirm no hardcoded official URL remains in the backup input. Verify `cd frontend && npm run type-check && npm test` passes.
- [ ] 4.3 Edit `languages/*.json` (12 files): `TXT_CODE_AUTOUPDATE_WEB_SOURCE_PH` → fork URL; `TXT_CODE_AUTOUPDATE_WEB_SOURCE_BACKUP_PH` → localized "leave empty for no backup source" hint; `TXT_CODE_AUTOUPDATE_WEB_SOURCE_BACKUP_DESC` → "empty by default, i.e. no backup source; used only when filled in and the primary fails; clear both to disable checks"; `TXT_CODE_AUTOUPDATE_WEB_SOURCE_DESC` → "falls back to the backup source if one is configured". Verify every file parses (`node -e` JSON.parse loop) and `grep` finds no `mcsmanager.com/upgrade` or `MCSManager/MCSManager` in `languages/`.

## 5. Release pipeline

- [ ] 5.1 `.github/workflows/release.yml`: add `--repo "${GITHUB_REPOSITORY}"` to the `build-release-update-packages.mjs` call. `scripts/build-release-update-packages.mjs`: default `--repo` and usage comment → `zerogzy/MCSManager`. Verify by running the script against a minimal fixture production dir with and without `--repo` and checking every manifest `url` prefix (record the command and output).

## 6. Repository links and docs

- [ ] 6.1 `README.md` download/install commands and `DEVELOPMENT.md` clone command → `github.com/zerogzy/MCSManager`; keep historical official issue links and the contributor chart. `repository.url` in `common/`, `daemon/`, `panel/` `package.json` → `https://github.com/zerogzy/MCSManager`.
- [ ] 6.2 `docs/auto-update.md`: new primary default, empty backup default, migration list, example manifest URLs on the fork. Sync `openspec/specs/auto-update/spec.md` Purpose text if it names the official release. Verify by grep.

## 7. Integration gate and residue audit

- [ ] 7.1 Run the full gate per `mcsmanager-test` skill and AGENTS.md §10 for all four packages: type checks; root `npm run lint -- --max-warnings 0`; `npm test` in common/daemon/panel/frontend; `BUNDLE=1` build; `cd frontend && npm run test:smoke`; `cd common && npm run test:integration` (copy `daemon/lib` from the main checkout, use `common/test/integration/fixtures/market_cache.json` as `panel/data/market_cache.json`). Record command, exit code and pass/fail counts.
- [ ] 7.2 Prove "no update until the fork publishes a manifest": request the real fork URL (`releases/latest/download/mcsmanager_update_manifest.json`) to record its current HTTP status, and run the built panel's update check against it (or the 2.3 test against a 404 server) to show `updateAvailable: false`.
- [ ] 7.3 Grep the whole repo for `MCSManager/MCSManager` and `mcsmanager.com/upgrade`; list every remaining hit with the reason it stays.
- [ ] 7.4 Commit in several focused commits on `chore/update-source-fork` (English messages, Co-Authored-By trailer, no `--no-verify`, no `.local/`, `CLAUDE.local.md`, `.claude/settings.local.json`); do not merge or push.

## Workflow follow-up

- After review, archive the change with `openspec-archive-change`, which syncs the deltas into `openspec/specs/auto-update` and `openspec/specs/release-artifacts`.
