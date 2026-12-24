# backend-build Specification

## Purpose

Defines how the backend packages (`common`, `daemon`, `panel`) are type-checked and bundled, so that every backend file, test code included, is checked by one compiler setup and the production bundles carry a single copy of each shared dependency.

## Requirements

### Requirement: Backend packages use one TypeScript version
`common`, `daemon` and `panel` SHALL declare the same `typescript` version range, so that the same compiler checks and emits all backend code.

#### Scenario: Declared ranges match
- **WHEN** the `typescript` entry of `common/package.json`, `daemon/package.json` and `panel/package.json` is read
- **THEN** all three name the same version range, and in `common` it is a `devDependencies` entry

#### Scenario: Installed compilers match
- **WHEN** `tsc --version` runs in each of the three package directories after `npm ci`
- **THEN** all three print the same version

### Requirement: Backend packages share one compiler configuration
The `tsconfig.json` of each backend package SHALL extend one shared base configuration that holds every type-checking and emit option; a package config SHALL add only which files it covers and, for `common`, where its declaration output goes. No backend config SHALL use `baseUrl`, the `node`/`node10` module resolution, or a `paths` entry that points into a `node_modules` folder.

#### Scenario: Option set in one place
- **WHEN** a type-checking option (for example `strict` or `target`) is looked up for any backend package
- **THEN** it is defined in the shared base configuration and not repeated or overridden in the package config

#### Scenario: No deprecated or removed options
- **WHEN** the backend configs are checked by the declared TypeScript version
- **THEN** no diagnostic reports a deprecated or removed compiler option

#### Scenario: Readable by the repository root's TypeScript
- **WHEN** the backend configs are checked with the TypeScript version installed at the repository root (used by ESLint), which may be an older major than the backend's
- **THEN** it reports no configuration diagnostic and the same type errors as the backend's declared version

### Requirement: Backend code is checked against Node typings only
Backend type-checking SHALL use the ECMAScript library of the supported Node.js version plus Node's own typings, and SHALL NOT load browser or Windows Script Host library typings (DOM, WebWorker, ScriptHost).

#### Scenario: Browser-only global is rejected
- **WHEN** backend source code refers to a browser-only global such as `document` or `localStorage` outside a string
- **THEN** type-checking fails with an error at that reference

#### Scenario: Timer handles have Node types
- **WHEN** backend code stores the result of `setTimeout` or `setInterval`
- **THEN** type-checking treats it as Node's timer handle, not as a number

### Requirement: Backend test code is type-checked
Each backend package SHALL provide an `npm run typecheck` command that type-checks its source code and its test code, including `daemon/test` and `common/test/integration`, and exits non-zero when any of them has a type error. Test code SHALL be checked with the module semantics the test runner uses.

#### Scenario: Type error in a unit test
- **WHEN** a `*.test.ts` file under `src/` of any backend package contains a type error and `npm run typecheck` runs in that package
- **THEN** the command exits non-zero and reports the file and position

#### Scenario: Type error in an integration suite or harness
- **WHEN** a file under `common/test/integration/` or `daemon/test/` contains a type error and `npm run typecheck` runs in its package
- **THEN** the command exits non-zero and reports the file and position

#### Scenario: Clean tree passes
- **WHEN** `npm run typecheck` runs in `common`, `daemon` and `panel` on the main branch
- **THEN** each exits zero

### Requirement: CI rejects backend type errors
The CI test job SHALL run `npm run typecheck` in `common`, `daemon` and `panel` and fail when any of them fails.

#### Scenario: Pull request with a test type error
- **WHEN** a pull request introduces a type error in backend test code
- **THEN** the CI test job fails at the type-check step

### Requirement: Bundles take common's dependencies from the app
When `daemon` or `panel` is built with `BUNDLE=1`, every package imported by `common` source code SHALL be resolved from the building app's own dependency tree, and the bundle SHALL NOT contain any module located under `common/node_modules`.

#### Scenario: No module from common's own dependency tree
- **WHEN** the module list of a `BUNDLE=1` `daemon` or `panel` bundle is inspected
- **THEN** no module path lies under `common/node_modules`

#### Scenario: Missing dependency fails the build
- **WHEN** an app is built and `common` source code imports a package that the app does not install
- **THEN** the build fails with an error naming that package

### Requirement: Apps declare common's runtime dependencies with the same ranges
For every package in the `dependencies` of `common/package.json`, `daemon/package.json` and `panel/package.json` SHALL declare the same package in `dependencies` with the identical version range. A dependency check script in the repository SHALL verify this, SHALL run the same way locally and in CI, and SHALL exit non-zero otherwise. `common` SHALL list compile-time-only packages (the compiler and type packages) in `devDependencies`.

#### Scenario: Range mismatch fails the check
- **WHEN** `common` declares a runtime dependency with a range that `daemon` or `panel` declares differently, or does not declare, and the dependency check runs
- **THEN** it exits non-zero with an error naming the app, the package and both ranges

#### Scenario: Matching ranges pass the check
- **WHEN** both apps declare every runtime dependency of `common` with its range and the dependency check runs
- **THEN** it exits zero

#### Scenario: Type packages are not runtime dependencies of common
- **WHEN** the `dependencies` of `common/package.json` are read
- **THEN** they contain neither `typescript` nor any `@types/*` package

### Requirement: knip exemptions for common's dependencies are verified
`knip.json` SHALL NOT list a package under the `ignoreDependencies` of `daemon` or `panel` unless knip reports it as unused only because `common/src` is what imports it. The `resolve.dedupe` list in each app's `vitest.config.mts` contains `common`'s runtime dependencies and knip counts them as used, so none is needed now. The dependency check script SHALL exit non-zero when a listed package is not a runtime dependency of `common`.

#### Scenario: No exemption is needed after a complete install
- **WHEN** `knip.json` has no `ignoreDependencies` for `daemon` and `panel` and `npm run knip` runs after a complete `install-dependents.sh`
- **THEN** it reports no unused dependency for the packages the apps declare for `common`, and the dependency check exits zero

#### Scenario: Exempt package is a runtime dependency of common
- **WHEN** every `ignoreDependencies` entry of `daemon` and `panel` in `knip.json` is in the `dependencies` of `common/package.json` and the dependency check runs
- **THEN** it exits zero

#### Scenario: Stale exemption fails the check
- **WHEN** an `ignoreDependencies` entry of `daemon` or `panel` names a package that is not in the `dependencies` of `common/package.json` and the dependency check runs
- **THEN** it exits non-zero with an error naming the app and the package

### Requirement: Bundles are checked for copies of shared packages
The same dependency check script SHALL, when asked to inspect the `BUNDLE=1` bundles of `daemon` and `panel`, list every package bundled from more than one location with each copy's version, location and requiring packages, and SHALL exit non-zero when a bundle contains a module under `common/node_modules`. Other duplicates, which upstream version ranges keep, SHALL be listed without failing the check. CI SHALL run this check, including the range check, after the `BUNDLE=1` builds.

#### Scenario: Report lists remaining duplicates without failing
- **WHEN** the bundle check runs on `BUNDLE=1` builds whose only duplicates come from upstream version ranges
- **THEN** it prints each package bundled more than once, each copy's version and location, and what requires it, and exits zero

#### Scenario: Copy from common's tree fails the check
- **WHEN** a bundle contains a module under `common/node_modules`
- **THEN** the check exits non-zero naming the bundle and the module

#### Scenario: CI runs the check
- **WHEN** the CI test job has built `daemon` and `panel` with `BUNDLE=1`
- **THEN** it runs the dependency and bundle check and fails if the check fails
