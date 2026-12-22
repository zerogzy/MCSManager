import { beforeEach, describe, expect, it, vi } from "vitest";

// Startup migration of the persisted update sources (`detectConfig()`).
// The daemon global configuration and the storage layer are replaced by
// in-memory doubles so the test observes exactly what the migration writes.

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

async function detect() {
  const { default: versionAdapter } = await import("../version_adapter");
  versionAdapter.detectConfig();
}

function setSources(primary: string, fallback: string) {
  state.config.updateSourceUrl = primary;
  state.config.updateSourceUrlFallback = fallback;
  state.stores = 0;
}

describe("daemon startup migration of update sources", () => {
  beforeEach(() => setSources("", ""));

  it("migrates the official GitHub primary source to the fork default and persists it", async () => {
    setSources(OFFICIAL, CUSTOM);
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe(CUSTOM);
    expect(state.stores).toBe(1);
  });

  it("migrates the legacy mcsmanager.com primary source straight to the fork default", async () => {
    setSources(LEGACY, "");
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.stores).toBe(1);
  });

  it("clears the legacy mcsmanager.com backup source", async () => {
    setSources(CUSTOM, LEGACY);
    await detect();
    expect(state.config.updateSourceUrl).toBe(CUSTOM);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stores).toBe(1);
  });

  it("migrates both previous defaults with a single write", async () => {
    setSources(OFFICIAL, LEGACY);
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stores).toBe(1);
  });

  it("leaves operator-customized and empty values untouched without rewriting the config", async () => {
    for (const [primary, fallback] of [
      [CUSTOM, "https://backup.example.com/manifest.json"],
      ["", ""],
      [FORK, ""]
    ]) {
      setSources(primary, fallback);
      await detect();
      expect(state.config.updateSourceUrl).toBe(primary);
      expect(state.config.updateSourceUrlFallback).toBe(fallback);
      expect(state.stores).toBe(0);
    }
  });

  it("is idempotent: a second run changes and writes nothing", async () => {
    setSources(OFFICIAL, LEGACY);
    await detect();
    state.stores = 0;
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stores).toBe(0);
  });
});
