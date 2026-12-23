# Proposal

## Why

`build.sh` / `build.bat` bundle every dependency into `app.js` (`BUNDLE=1`), so the release packages need no `node_modules`, and the CI integration tests already run `app.js` in a directory where no `node_modules` is reachable. The runtime stages of both Dockerfiles still run `npm install --production --strict-allow-scripts` next to `app.js`. That install is redundant, and it lets the bundle load an external native module (`cpu-features`, a webpack external) that the tested setup never has. The previous change (`2026-12-23-enforce-install-script-policy`, design D4 alternative C and Follow-ups) deferred removing it to its own change.

Separately, `openspec validate --specs --strict` fails on `spec/instance-mods`: requirement "Mod Toggle and Deletion" is longer than 500 characters.

## What Changes

- Remove the `RUN npm install --production --strict-allow-scripts` line from the runtime stage of `dockerfile/daemon.dockerfile` and `dockerfile/web.dockerfile`. Nothing else in the Dockerfiles changes.
- Keep copying `package.json` and `package-lock.json` in `build.sh` / `build.bat`: `daemon/src/service/version.ts` and the panel and daemon `upgrade_service.ts` read `package.json` at runtime.
- `dependency-install-policy`: the Docker runtime stage no longer installs dependencies, replacing the "runtime-stage install is strict" rule and scenario. Because OpenSpec refuses a MODIFIED block that drops a scenario, the requirement "Repository install commands do not bypass the policy" is removed and split into "Repository install commands use no bypass flag" (same no-bypass rule and scenario) and "Docker runtime stages install no dependencies".
- `docs/dependency-install-scripts.md`: the "Docker 运行阶段" row states that the runtime stage installs nothing.
- `instance-mods`: rewrite "Mod Toggle and Deletion" so that its body states only the rule and the identifier details move into scenarios. No behavior changes.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `dependency-install-policy`: requirement "Repository install commands do not bypass the policy" is removed and replaced by "Repository install commands use no bypass flag" (unchanged rule) and "Docker runtime stages install no dependencies" (new rule replacing the strict-mode rule for runtime-stage installs).
- `instance-mods`: "Mod Toggle and Deletion" is reworded (body shortened, details moved into scenarios), with the same meaning.

## Impact

- Docker images: the daemon and web images no longer contain `node_modules` in `/opt/mcsmanager/{daemon,web}`; image builds no longer reach the npm registry in the runtime stage. The images run only the bundled `app.js`, as the release packages and CI integration tests do.
- Docs: `docs/dependency-install-scripts.md`.
- Specs: `openspec/specs/dependency-install-policy/spec.md`, `openspec/specs/instance-mods/spec.md`.
- No code, test or build script changes.
