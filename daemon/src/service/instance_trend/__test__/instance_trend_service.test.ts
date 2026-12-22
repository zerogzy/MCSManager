import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonFeatures, InstanceTrendService, RETENTION_MS } from "../index";
import { MINUTE_MS, TrendSample } from "../trend_collector";

const UUID = "a".repeat(32);
const DAY = 24 * 60 * MINUTE_MS;
const quiet = { error: () => {}, warn: () => {} };

function sample(cpu: number, memBytes: number): TrendSample {
  return {
    containerId: "c0ffee0123456789",
    cpu,
    memBytes,
    memLimit: 4e9,
    rxTotal: 10,
    txTotal: 20,
    startedAt: Date.now()
  };
}

describe("InstanceTrendService", () => {
  let dir: string;
  let service: InstanceTrendService;
  const rows = () =>
    service.trendStore!.database!.prepare("SELECT * FROM samples ORDER BY ts").all() as any[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 12, 0, 10)));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-trend-service-"));
    service = new InstanceTrendService();
    service.start(path.join(dir, "InstanceTrend", "trend.db"), quiet);
  });

  afterEach(() => {
    service.stop();
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("writes one averaged row at the minute boundary, then nothing while stopped", () => {
    expect(service.enabled).toBe(true);
    service.record(UUID, sample(100, 1e9));
    vi.advanceTimersByTime(4_000);
    service.record(UUID, sample(300, 3e9));
    expect(rows()).toHaveLength(0);
    vi.advanceTimersByTime(50_000); // crosses 12:01:00
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].ts).toBe(Date.UTC(2026, 11, 1, 12, 0, 0));
    expect(r[0].cpu).toBe(200);
    expect(r[0].mem_bytes).toBe(2e9);
    vi.advanceTimersByTime(5 * MINUTE_MS); // no samples: the instance is stopped
    expect(rows()).toHaveLength(1);
  });

  it("prunes rows older than 30 days at start-up and hourly", () => {
    const now = Date.now();
    const store = service.trendStore!;
    const base = {
      instanceUuid: UUID,
      seconds: 60,
      cpu: 1,
      memPct: 1,
      memBytes: 1,
      memLimit: 1,
      rx: 0,
      tx: 0,
      rxTotal: 0,
      txTotal: 0,
      containerId: "c0ffee012345"
    };
    const minute = (t: number) => t - (t % MINUTE_MS);
    store.upsertRows([
      { ...base, ts: minute(now - 31 * DAY) },
      { ...base, ts: minute(now - 29 * DAY - 30 * MINUTE_MS) }
    ]);
    vi.advanceTimersByTime(60 * MINUTE_MS); // hourly pass
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].ts).toBe(minute(now - 29 * DAY - 30 * MINUTE_MS));
    expect(now - r[0].ts).toBeLessThan(RETENTION_MS);

    // Start-up pass: a fresh service prunes immediately on open.
    service.stop();
    vi.advanceTimersByTime(2 * DAY); // the 29-day row is now 31 days old
    service = new InstanceTrendService();
    service.start(path.join(dir, "InstanceTrend", "trend.db"), quiet);
    expect(rows()).toHaveLength(0);
  });

  it("deleteInstance removes the instance's rows and pending samples only", () => {
    const other = "b".repeat(32);
    service.record(UUID, sample(10, 1e9));
    service.record(other, sample(20, 1e9));
    vi.advanceTimersByTime(MINUTE_MS);
    service.record(UUID, sample(10, 1e9));
    service.deleteInstance(UUID);
    vi.advanceTimersByTime(MINUTE_MS);
    const r = rows();
    expect(r).toHaveLength(1);
    expect(r[0].instance_uuid).toBe(other);
  });

  it("reports the instance-trend capability only while enabled", () => {
    expect(daemonFeatures(service)).toEqual(["instance-trend"]);
    service.stop();
    expect(daemonFeatures(service)).toEqual([]);
  });

  it("stays a no-op when the store cannot open", () => {
    const blocked = new InstanceTrendService();
    fs.writeFileSync(path.join(dir, "blocker"), "file");
    blocked.start(path.join(dir, "blocker", "trend.db"), quiet);
    expect(blocked.enabled).toBe(false);
    expect(daemonFeatures(blocked)).toEqual([]);
    expect(() => blocked.record(UUID, sample(1, 1))).not.toThrow();
    expect(() => blocked.deleteInstance(UUID)).not.toThrow();
    blocked.stop();
  });
});
