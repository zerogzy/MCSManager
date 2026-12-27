#!/usr/bin/env node
import { existsSync, readdirSync, rmSync } from "node:fs";
import { execSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");

// security.* order matters within the group: security_auth runs LAST because it
// ends with the destructive login-failure ban (bans 127.0.0.1 for 10 min in that
// panel process). Each suite boots its own panel, so cross-suite impact is none,
// but keeping the destructive block at the end preserves the original semantics.
const SUITES = [
  "auth",
  "user",
  "appearance",
  "instance",
  "instance_trend",
  "files",
  "mods",
  "sftp",
  "streams",
  "dataplane",
  "proxy_advanced",
  "security_user",
  "security_instance",
  "security_files",
  "security_sso_redirect",
  "security_auth",
  "java_container",
  "docker",
  "backup"
];
const DOCKER_SUITES = ["docker", "backup"];

// docker.test.ts and backup.test.ts execute only on Linux + a reachable dockerd. Their
// `dockerIt = dockerOk ? it : it.skip` already visibly skips `it`s off-Linux, but
// invoking vitest still boots a fresh daemon+panel for each (~12s wasted). Skip the
// Docker suites at the runner level when Docker is unavailable to avoid that boot.
function dockerOk() {
  if (process.platform !== "linux") return false;
  try {
    execSync("docker info", { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function prereq() {
  const missing = [];
  for (const p of [
    "panel/production/app.js",
    "daemon/production/app.js",
    "panel/data/market_cache.json"
  ])
    if (!existsSync(path.join(REPO, p))) missing.push(p);
  // daemon/lib: require at least one pty + one file_zip binary for this platform
  const libDir = path.join(REPO, "daemon/lib");
  const libs = existsSync(libDir) ? readdirSync(libDir) : [];
  if (!libs.some((f) => /^pty_/.test(f))) missing.push("daemon/lib/pty_<os>_<arch>");
  if (!libs.some((f) => /^file_zip_/.test(f))) missing.push("daemon/lib/file_zip_<os>_<arch>");
  if (!libs.some((f) => /^restic_[a-z0-9]+_/.test(f)))
    missing.push("daemon/lib/restic_<os>_<arch> (node scripts/fetch-restic.mjs --out daemon/lib)");
  if (missing.length) {
    console.error("\n[run.mjs] Build prerequisite missing:\n  " + missing.join("\n  "));
    console.error(
      "\nBuild first (BUNDLE=1, like CI and build.sh/build.bat), from common/:\n" +
        "  node test/integration/build.mjs\n" +
        "or build and run in one step:\n" +
        "  npm run test:integration:build"
    );
    console.error(
      "(and install platform binaries via install-dependents.sh if daemon/lib is empty)\n"
    );
    process.exit(1);
  }
}

function runSuite(name) {
  const file = `test/integration/suites/${name}.test.ts`;
  console.log(`\n===== integration suite: ${name} =====`);
  const r = spawnSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      "--config",
      "test/integration/vitest.config.mts",
      file,
      "--reporter=verbose"
    ],
    { cwd: path.resolve(HERE, "../.."), stdio: "inherit" }
  );
  return r.status;
}

const hasDocker = dockerOk();
// In CI a missing Docker would silently take away most of these tests, also those
// of java_container that need it. Elsewhere they are skipped, and the summary says so.
if (!hasDocker && process.env.CI && !["false", "0"].includes(process.env.CI)) {
  console.error(
    `[run.mjs] CI is set, but Docker is not available (platform: ${process.platform}, see "docker info").\n` +
      `These suites need it: java_container, ${DOCKER_SUITES.join(", ")}.`
  );
  process.exit(1);
}

prereq();
// Fresh findings artifact for a full run (suites merge into it via addFinding).
try {
  const fi = path.join(HERE, "FINDINGS.json");
  const fh = path.join(HERE, "FINDINGS.html");
  if (existsSync(fi)) rmSync(fi);
  if (existsSync(fh)) rmSync(fh);
} catch {
  /* best effort */
}
let failed = false;
const summary = [];
for (const name of SUITES) {
  if (DOCKER_SUITES.includes(name) && !hasDocker) {
    summary.push(`${name}: SKIP (non-Linux / no Docker socket)`);
    continue;
  }
  const status = runSuite(name);
  summary.push(`${name}: ${status === 0 ? "PASS" : "FAIL"}`);
  if (status !== 0) {
    failed = true;
    break;
  } // stop on first failure
}
console.log("\n===== integration summary =====\n" + summary.join("\n"));
process.exit(failed ? 1 : 0);
