#!/usr/bin/env node
// Build the integration-test prerequisites the way CI and build.sh/build.bat do:
// common (tsc), then panel and daemon with BUNDLE=1, so the suites run against
// the self-contained app.js that ships, not a dev build that still require()s
// node_modules. Plain Node instead of `BUNDLE=1 npm ...` so it behaves the same
// in cmd, PowerShell and POSIX shells without adding a cross-env dependency.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const env = { ...process.env, BUNDLE: "1" };

for (const pkg of ["common", "panel", "daemon"]) {
  console.log(`\n===== build ${pkg} (BUNDLE=1) =====`);
  // npm is npm.cmd on Windows, which spawn can only start through a shell.
  const r = spawnSync("npm", ["run", "build"], {
    cwd: path.join(REPO, pkg),
    env,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (r.status !== 0) {
    console.error(`\n[build.mjs] ${pkg} build failed (exit ${r.status ?? r.signal ?? r.error})`);
    process.exit(r.status || 1);
  }
}
