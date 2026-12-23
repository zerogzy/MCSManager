# Tasks

## 1. Docker runtime stages

- [x] 1.1 Remove `RUN npm install --production --strict-allow-scripts` from `dockerfile/daemon.dockerfile` and `dockerfile/web.dockerfile`; leave every other line unchanged.
- [x] 1.2 Leave the `package.json` / `package-lock.json` copies in `build.sh` / `build.bat` unchanged.
- [x] 1.3 Update the "Docker 运行阶段" row of `docs/dependency-install-scripts.md`.
- [x] 1.4 Verify `git grep -n "install --production"` finds nothing outside `openspec/changes/archive/`.

## 2. Specs

- [x] 2.1 Delta spec for `dependency-install-policy`: remove "Repository install commands do not bypass the policy" and add "Repository install commands use no bypass flag" and "Docker runtime stages install no dependencies".
- [x] 2.2 Delta spec for `instance-mods`: reword "Mod Toggle and Deletion" without changing its meaning.
- [x] 2.3 Verify `openspec validate drop-docker-runtime-install --strict` passes, and after archiving `openspec validate --specs --strict` passes with no failures or warnings.

No module test suite applies: the change touches only Dockerfiles, docs and specs.
