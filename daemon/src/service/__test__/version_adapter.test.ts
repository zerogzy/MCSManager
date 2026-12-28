import { describe, expect, it, vi } from "vitest";

// The stored update sources belong to the operator: a new version must not rewrite
// them at startup (`detectConfig()`), not even when they equal an earlier default.
// Config and storage are in-memory doubles that count the writes.

const state = vi.hoisted(() => ({
  config: { updateSourceUrl: "", updateSourceUrlFallback: "" } as Record<string, string>,
  stores: 0
}));

vi.mock("../../entity/config", () => ({
  globalConfiguration: {
    config: state.config,
    store: () => {
      state.stores++;
    }
  }
}));
vi.mock("../log", () => {
  const f: any = () => {};
  f.info = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});
vi.mock("../../common/system_storage", () => ({
  default: {
    readDir: () => [],
    readFile: () => "{}",
    writeFile: () => {}
  }
}));

const FORK = "https://github.com/zerogzy/MCSManager/releases/latest/download/mcsmanager_update_manifest.json";
const OFFICIAL =
  "https://github.com/MCSManager/MCSManager/releases/latest/download/mcsmanager_update_manifest.json";
const LEGACY = "https://mcsmanager.com/upgrade/manifest.json";
const CUSTOM = "https://mirror.example.com/manifest.json";

describe("daemon startup and the update sources", () => {
  it.each([
    [OFFICIAL, LEGACY],
    [LEGACY, ""],
    [OFFICIAL, OFFICIAL],
    [CUSTOM, LEGACY],
    [FORK, CUSTOM],
    ["", ""]
  ])("keeps the stored sources %j and %j", async (primary, fallback) => {
    state.config.updateSourceUrl = primary;
    state.config.updateSourceUrlFallback = fallback;
    state.stores = 0;
    const { default: versionAdapter } = await import("../version_adapter");
    versionAdapter.detectConfig();
    expect(state.config.updateSourceUrl).toBe(primary);
    expect(state.config.updateSourceUrlFallback).toBe(fallback);
    expect(state.stores).toBe(0);
  });
});
