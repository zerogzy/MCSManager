import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.mts";

// npm run test:hide-hardware, see test/hide-hardware/harness.ts
const config = mergeConfig(
  base,
  defineConfig({ test: { fileParallelism: false, testTimeout: 60000, hookTimeout: 300000 } })
);
config.test!.include = ["test/hide-hardware/*.itest.ts"];
// Only inside the virtual machines of test/hide-hardware/vm/compare.sh
if (process.env.MCSM_SCAN_OUT) config.test!.include = ["test/hide-hardware/vm/*.itest.ts"];
export default config;
