import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TrendRow, TrendStore } from "../trend_store";

function makeLog() {
  const errors: string[] = [];
  const warnings: string[] = [];
  return {
    errors,
    warnings,
    error: (m: string) => errors.push(m),
    warn: (m: string) => warnings.push(m)
  };
}

function row(partial: Partial<TrendRow> = {}): TrendRow {
  return {
    instanceUuid: "a".repeat(32),
    ts: 1_700_000_040_000,
    seconds: 60,
    cpu: 50,
    memPct: 20,
    memBytes: 1e9,
    memLimit: 5e9,
    rx: 100,
    tx: 200,
    rxTotal: 1000,
    txTotal: 2000,
    containerId: "c0ffee012345",
    ...partial
  };
}

describe("TrendStore", () => {
  let dir: string;
  let file: string;
  const stores: TrendStore[] = [];
  const make = (now: () => number = () => 1_000) => {
    const log = makeLog();
    const store = new TrendStore(file, log, now);
    stores.push(store);
    return { store, log };
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-trend-store-"));
    file = path.join(dir, "InstanceTrend", "trend.db");
  });

  afterEach(() => {
    for (const s of stores.splice(0)) s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("opens a fresh database in WAL mode and records the start time", () => {
    const { store } = make(() => 1234);
    expect(store.open()).toBe(true);
    expect(store.enabled).toBe(true);
    expect(fs.existsSync(file)).toBe(true);
    expect(store.recordingStartedAt).toBe(1234);
    const mode = store.database!.prepare("PRAGMA journal_mode").get() as Record<string, unknown>;
    expect(Object.values(mode)[0]).toBe("wal");
  });

  it("keeps recording_started_at when reopened", () => {
    const first = make(() => 1000).store;
    first.open();
    first.close();
    const second = make(() => 9999).store;
    second.open();
    expect(second.recordingStartedAt).toBe(1000);
  });

  it("upserts on a duplicate minute and loads the newest row", () => {
    const { store } = make();
    store.open();
    store.upsertRows([row({ ts: 60_000 }), row({ ts: 120_000, cpu: 10 })]);
    store.upsertRows([row({ ts: 120_000, cpu: 99, rx: null, tx: null })]);
    const count = store.database!.prepare("SELECT COUNT(*) n FROM samples").get() as { n: number };
    expect(count.n).toBe(2);
    const newest = store.newestRow("a".repeat(32))!;
    expect(newest.ts).toBe(120_000);
    expect(newest.cpu).toBe(99);
    expect(newest.rx).toBeNull();
    expect(newest.rxTotal).toBe(1000);
    expect(store.newestRow("b".repeat(32))).toBeUndefined();
  });

  it("moves a corrupt file aside and starts fresh", () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.alloc(8192, 0x5a));
    const { store, log } = make(() => 777);
    expect(store.open()).toBe(true);
    expect(fs.existsSync(`${file}.corrupt-777`)).toBe(true);
    expect(log.errors.length).toBeGreaterThan(0);
    store.upsertRows([row()]);
    expect(store.newestRow("a".repeat(32))).toBeDefined();
  });

  it("disables itself without throwing when the location is unusable", () => {
    // A regular file sits where the data directory should be, so nothing can be created there.
    fs.writeFileSync(path.join(dir, "InstanceTrend"), "not a directory");
    const { store, log } = make();
    expect(store.open()).toBe(false);
    expect(store.enabled).toBe(false);
    expect(log.errors.some((m) => m.includes("disabled"))).toBe(true);
    expect(() => store.upsertRows([row()])).not.toThrow();
    expect(store.newestRow("a".repeat(32))).toBeUndefined();
    expect(store.pruneBefore(1)).toBe(0);
  });

  it("deletes one instance and prunes old rows", () => {
    const { store } = make();
    store.open();
    const b = "b".repeat(32);
    store.upsertRows([
      row({ ts: 60_000 }),
      row({ ts: 120_000 }),
      row({ instanceUuid: b, ts: 60_000 })
    ]);
    store.deleteInstance("a".repeat(32));
    expect(store.newestRow("a".repeat(32))).toBeUndefined();
    expect(store.newestRow(b)).toBeDefined();
    expect(store.pruneBefore(120_000)).toBe(1);
    expect(store.newestRow(b)).toBeUndefined();
  });
});
