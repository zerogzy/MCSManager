import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MINUTE_MS, TrendCollector, TrendSample } from "../trend_collector";
import { TrendStore } from "../trend_store";

const MB = 1_000_000;
const UUID = "a".repeat(32);
const CONTAINER_A = "aaaaaaaaaaaa0000000000000000";
const CONTAINER_B = "bbbbbbbbbbbb0000000000000000";
const RECORDING_START = 1_000 * MINUTE_MS;
const T0 = 2_000 * MINUTE_MS; // a minute boundary after recording began

function sample(partial: Partial<TrendSample> = {}): TrendSample {
  return {
    containerId: CONTAINER_A,
    cpu: 100,
    memBytes: 1e9,
    memLimit: 4e9,
    rxTotal: 0,
    txTotal: 0,
    startedAt: T0 - 5 * MINUTE_MS,
    ...partial
  };
}

describe("TrendCollector", () => {
  let dir: string;
  let file: string;
  let store: TrendStore;
  let collector: TrendCollector;

  const openStore = () => {
    store = new TrendStore(file, { error: () => {}, warn: () => {} }, () => RECORDING_START);
    store.open();
    collector = new TrendCollector(store);
  };
  const rows = () =>
    store.database!.prepare("SELECT * FROM samples ORDER BY instance_uuid, ts").all() as any[];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-trend-collector-"));
    file = path.join(dir, "trend.db");
    openStore();
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes one row per minute with averaged CPU and memory", () => {
    collector.addSample(UUID, sample({ cpu: 100, memBytes: 1e9 }), T0 + 4_000);
    collector.addSample(UUID, sample({ cpu: 200, memBytes: 2e9 }), T0 + 8_000);
    collector.addSample(UUID, sample({ cpu: undefined, memBytes: 3e9 }), T0 + 12_000);
    collector.flush(T0 + MINUTE_MS);
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].ts).toBe(T0);
    expect(r[0].cpu).toBe(150);
    expect(r[0].mem_bytes).toBe(2e9);
    expect(r[0].mem_pct).toBe(50);
    expect(r[0].mem_limit).toBe(4e9);
    expect(r[0].container_id).toBe("aaaaaaaaaaaa");
  });

  it("stamps the closing minute even when the timer fires a little early or late", () => {
    collector.addSample(UUID, sample(), T0 + 4_000);
    collector.flush(T0 + MINUTE_MS - 30);
    collector.addSample(UUID, sample(), T0 + MINUTE_MS + 4_000);
    collector.flush(T0 + 2 * MINUTE_MS + 40);
    expect(rows().map((r) => r.ts)).toEqual([T0, T0 + MINUTE_MS]);
  });

  it("writes nothing for an instance without samples and clears accumulators after a flush", () => {
    collector.addSample(UUID, sample(), T0 + 4_000);
    expect(collector.pendingCount).toBe(1);
    collector.flush(T0 + MINUTE_MS);
    expect(collector.pendingCount).toBe(0);
    collector.flush(T0 + 2 * MINUTE_MS); // stopped instance: no samples in this minute
    expect(rows()).toHaveLength(1);
  });

  it("normal minute: 5,000 MB to 5,005 MB records 5 MB", () => {
    collector.addSample(UUID, sample({ txTotal: 5_000 * MB, rxTotal: 100 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(UUID, sample({ txTotal: 5_005 * MB, rxTotal: 160 }), T0 + 116_000);
    collector.flush(T0 + 2 * MINUTE_MS);
    const second = rows()[1];
    expect(second.tx).toBe(5 * MB);
    expect(second.rx).toBe(60);
    expect(second.seconds).toBe(60);
  });

  it("clamps a shrinking counter of the same container at 0", () => {
    collector.addSample(UUID, sample({ rxTotal: 500, txTotal: 500 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(UUID, sample({ rxTotal: 100, txTotal: 600 }), T0 + 116_000);
    collector.flush(T0 + 2 * MINUTE_MS);
    expect(rows()[1].rx).toBe(0);
    expect(rows()[1].tx).toBe(100);
  });

  it("container restarted: A at 5,000 MB then B at 30 MB records 30 MB", () => {
    collector.addSample(UUID, sample({ txTotal: 5_000 * MB, rxTotal: 0 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(
      UUID,
      sample({ containerId: CONTAINER_B, txTotal: 30 * MB, rxTotal: 0 }),
      T0 + 116_000
    );
    collector.flush(T0 + 2 * MINUTE_MS);
    const second = rows()[1];
    expect(second.tx).toBe(30 * MB);
    expect(second.seconds).toBe(60);
    expect(second.container_id).toBe("bbbbbbbbbbbb");
  });

  it("daemon restarted: 12 MB advanced while it was down is kept", () => {
    collector.addSample(UUID, sample({ txTotal: 100 * MB, rxTotal: 0 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    store.close();
    openStore(); // fresh collector, counters reloaded from the newest stored row
    collector.addSample(
      UUID,
      sample({ txTotal: 112 * MB, rxTotal: 0, startedAt: 0 }),
      T0 + 2 * MINUTE_MS + 56_000
    );
    collector.flush(T0 + 3 * MINUTE_MS);
    const last = rows()[1];
    expect(last.ts).toBe(T0 + 2 * MINUTE_MS);
    expect(last.tx).toBe(12 * MB);
    expect(last.seconds).toBe(116); // from the end of the stored minute to this reading
  });

  it("missing network block stores NULL traffic and keeps the previous counters", () => {
    collector.addSample(UUID, sample({ rxTotal: 1_000, txTotal: 1_000 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(UUID, sample({ rxTotal: undefined, txTotal: undefined }), T0 + 116_000);
    collector.flush(T0 + 2 * MINUTE_MS);
    collector.addSample(UUID, sample({ rxTotal: 1_500, txTotal: 1_200 }), T0 + 176_000);
    collector.flush(T0 + 3 * MINUTE_MS);
    const r = rows();
    expect(r[1].rx).toBeNull();
    expect(r[1].tx).toBeNull();
    expect(r[1].rx_total).toBeNull();
    expect(r[1].cpu).toBe(100);
    expect(r[2].rx).toBe(500);
    expect(r[2].tx).toBe(200);
    expect(r[2].seconds).toBe(120);
  });

  it("reloads counters from the newest row that has them after a restart", () => {
    collector.addSample(UUID, sample({ rxTotal: 1_000, txTotal: 1_000 }), T0 + 56_000);
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(UUID, sample({ rxTotal: undefined, txTotal: undefined }), T0 + 116_000);
    collector.flush(T0 + 2 * MINUTE_MS);
    store.close();
    openStore();
    collector.addSample(UUID, sample({ rxTotal: 1_300, txTotal: 1_100, startedAt: 0 }), T0 + 176_000);
    collector.flush(T0 + 3 * MINUTE_MS);
    expect(rows()[2].rx).toBe(300);
    expect(rows()[2].tx).toBe(100);
  });

  it("first reading of a new instance started after recording began counts as is", () => {
    collector.addSample(UUID, sample({ rxTotal: 7 * MB, txTotal: 3 * MB }), T0 + 4_000);
    collector.flush(T0 + MINUTE_MS);
    expect(rows()[0].rx).toBe(7 * MB);
    expect(rows()[0].seconds).toBe(60);
  });

  it("first reading of a container that ran before recording began is only a baseline", () => {
    collector.addSample(
      UUID,
      sample({ rxTotal: 9_000 * MB, txTotal: 4_000 * MB, startedAt: 0 }),
      T0 + 4_000
    );
    collector.flush(T0 + MINUTE_MS);
    collector.addSample(
      UUID,
      sample({ rxTotal: 9_002 * MB, txTotal: 4_001 * MB, startedAt: 0 }),
      T0 + 64_000
    );
    collector.flush(T0 + 2 * MINUTE_MS);
    expect(rows()[0].rx).toBe(0);
    expect(rows()[0].tx).toBe(0);
    expect(rows()[1].rx).toBe(2 * MB);
    expect(rows()[1].tx).toBe(1 * MB);
  });

  it("keeps instances apart and forgets a deleted one", () => {
    const other = "b".repeat(32);
    collector.addSample(UUID, sample({ cpu: 10 }), T0 + 4_000);
    collector.addSample(other, sample({ cpu: 90 }), T0 + 4_000);
    collector.forget(other);
    collector.flush(T0 + MINUTE_MS);
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].instance_uuid).toBe(UUID);
  });

  it("does nothing while the store is disabled", () => {
    store.close();
    collector.addSample(UUID, sample(), T0 + 4_000);
    expect(collector.pendingCount).toBe(0);
  });
});
