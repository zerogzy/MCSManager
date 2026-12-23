import { defineConfig } from "vitest/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Like the common/src rule in webpack.config.js: the packages common imports
// resolve from this app's node_modules, so tests run the copies the bundle ships.
const commonPackage = JSON.parse(readFileSync(path.resolve(HERE, "../common/package.json"), "utf8"));

export default defineConfig({
  resolve: {
    extensions: [".ts", ".tsx", ".mjs", ".js", ".jsx", ".json"],
    dedupe: Object.keys(commonPackage.dependencies ?? {}),
    alias: {
      "mcsmanager-common": path.resolve(HERE, "../common/src/index.ts"),
      "@languages": path.resolve(HERE, "../languages")
    }
  },
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    environment: "node",
    passWithNoTests: true,
    // Instance_router.integration.test.ts calls process.chdir() to isolate
    // StorageSubsystem.DATA_PATH (derived from process.cwd() at import time),
    // which Node does not support inside worker_threads. The "forks" pool runs
    // each test file in a child process, where chdir works (same approach as
    // the common/ vitest config). Never switch this to "threads".
    pool: "forks"
  }
});
