# Design

## Context

The previous change made the Docker runtime-stage install strict (D4) and listed its removal as a follow-up. The bundled `app.js` resolves nothing from `node_modules` at runtime except optional modules: `bufferutil` and `utf-8-validate` are not in the lockfiles, and `cpu-features` cannot build on Node 26, so `ssh2` falls back to its `try/catch` path. Removing the install makes the images match the release packages and the CI integration setup.

## Decisions

**D1 Delete only the install line.** The runtime stages keep their base images, `WORKDIR`, `COPY`, `EXPOSE`, `ENV`, `VOLUME` and `CMD`. The copied `package.json` / `package-lock.json` stay in `production-code/{daemon,web}` because `daemon/src/service/version.ts` and both `upgrade_service.ts` read `package.json` at runtime; the lock is harmless and keeps the release package layout unchanged.

**D2 Spec states the absence of an install.** The Docker rule becomes "the runtime stage runs no `npm install` / `npm ci`", so a future reintroduction is a visible spec change rather than a silent one. OpenSpec 2.3 refuses a MODIFIED requirement that drops a scenario (validate and archive both check it), so "Repository install commands do not bypass the policy" is REMOVED and two requirements are ADDED: "Repository install commands use no bypass flag" (its first sentence and the "No bypass flag in install commands" scenario, word for word) and "Docker runtime stages install no dependencies". Alternative: keep the old scenario name with new content, which would leave a scenario titled "strict" that says the opposite.

**D3 instance-mods is a wording-only edit.** The requirement body keeps the normative rules (toggle renames the suffix, delete removes the file, both confined to the workspace, the daemon returns a `path` identifier and the panel forwards it as `fileName`); the identifier format, the POSIX backslash note and the Windows separator note move into scenarios. Every existing scenario is kept.

## Risks / Trade-offs

- An operator image that relied on a module only present via the runtime install would break. No such module exists: the CI integration tests already run `app.js` without `node_modules`.
