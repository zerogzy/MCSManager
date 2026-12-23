import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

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
    exclude: ["**/node_modules/**", "**/dist/**"],
    environment: "node",
    passWithNoTests: true
  }
});
