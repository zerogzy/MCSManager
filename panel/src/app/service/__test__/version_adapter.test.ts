import { beforeEach, describe, expect, it, vi } from "vitest";

// Startup migration of the persisted update sources (`detectConfig()`).
// The panel config object and the storage layer are replaced by in-memory
// doubles so the test observes exactly what the migration writes.

const state = vi.hoisted(() => ({
  config: { updateSourceUrl: "", updateSourceUrlFallback: "", presetPackAddr: "" } as Record<
    string,
    string
  >,
  stored: [] as Array<{ category: string; name: string; value: Record<string, string> }>
}));

vi.mock("../../setting", () => ({ systemConfig: state.config }));
vi.mock("../../version", () => ({ hasVersionChanged: () => false }));
vi.mock("../log", () => {
  const f: any = () => {};
  f.info = f;
  f.warn = f;
  f.error = f;
  return { logger: f };
});
vi.mock("../../common/system_storage", () => ({
  default: {
    readDir: () => [],
    readFile: () => "{}",
    writeFile: () => {},
    store: (category: string, name: string, value: Record<string, string>) => {
      state.stored.push({ category, name, value: { ...value } });
    }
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
  state.stored.length = 0;
}

describe("panel startup migration of update sources", () => {
  beforeEach(() => setSources("", ""));

  it("migrates the official GitHub primary source to the fork default and persists it", async () => {
    setSources(OFFICIAL, CUSTOM);
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe(CUSTOM);
    expect(state.stored).toHaveLength(1);
    expect(state.stored[0].category).toBe("SystemConfig");
    expect(state.stored[0].value.updateSourceUrl).toBe(FORK);
  });

  it("migrates the legacy mcsmanager.com primary source straight to the fork default", async () => {
    setSources(LEGACY, "");
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.stored).toHaveLength(1);
  });

  it("clears the legacy mcsmanager.com backup source", async () => {
    setSources(CUSTOM, LEGACY);
    await detect();
    expect(state.config.updateSourceUrl).toBe(CUSTOM);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stored).toHaveLength(1);
    expect(state.stored[0].value.updateSourceUrlFallback).toBe("");
  });

  it("migrates both previous defaults with a single write", async () => {
    setSources(OFFICIAL, LEGACY);
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stored).toHaveLength(1);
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
      expect(state.stored).toHaveLength(0);
    }
  });

  it("is idempotent: a second run changes and writes nothing", async () => {
    setSources(OFFICIAL, LEGACY);
    await detect();
    state.stored.length = 0;
    await detect();
    expect(state.config.updateSourceUrl).toBe(FORK);
    expect(state.config.updateSourceUrlFallback).toBe("");
    expect(state.stored).toHaveLength(0);
  });
});
