import { describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());
vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendHistory: () => ({ execute })
}));

import {
  chooseBucketMinutes,
  DAY_MS,
  HOUR_MS,
  summarizeTrend,
  useInstanceTrend
} from "../useInstanceTrend";

const bucket = (partial: object) => ({
  t: 0,
  minutes: 1,
  rx: 0,
  tx: 0,
  seconds: 60,
  cpu: 0,
  mem: 0,
  memBytes: 0,
  memLimit: 0,
  ...partial
});

describe("chooseBucketMinutes", () => {
  it("picks the bucket from the visible span", () => {
    expect(chooseBucketMinutes(15 * 60_000)).toBe(1);
    expect(chooseBucketMinutes(6 * HOUR_MS)).toBe(1);
    expect(chooseBucketMinutes(6 * HOUR_MS + 0.0002)).toBe(1); // float drift of a drag
    expect(chooseBucketMinutes(6 * HOUR_MS + 1)).toBe(5);
    expect(chooseBucketMinutes(DAY_MS)).toBe(5);
    expect(chooseBucketMinutes(DAY_MS + 1)).toBe(30);
    expect(chooseBucketMinutes(7 * DAY_MS)).toBe(30);
    expect(chooseBucketMinutes(30 * DAY_MS)).toBe(120);
  });
});

describe("summarizeTrend", () => {
  it("sums traffic and weights averages by minutes", () => {
    const s = summarizeTrend([
      bucket({ minutes: 5, rx: 100, tx: 10, cpu: 100, mem: 10 }),
      bucket({ minutes: 1, rx: 50, tx: null, cpu: 400, mem: 70 })
    ]);
    expect(s.download).toBe(150);
    expect(s.upload).toBe(10);
    expect(s.cpu).toBe(150);
    expect(s.mem).toBe(20);
  });

  it("reports unknown values without data", () => {
    expect(summarizeTrend([])).toEqual({ download: null, upload: null, cpu: null, mem: null });
    expect(summarizeTrend([bucket({ rx: null, tx: null })]).download).toBeNull();
  });

  it("follows the range: a longer range gives new totals", () => {
    const six = [bucket({ rx: 10 })];
    const day = [...six, bucket({ rx: 30 }), bucket({ rx: 60 })];
    expect(summarizeTrend(six).download).toBe(10);
    expect(summarizeTrend(day).download).toBe(100);
  });
});

describe("useInstanceTrend", () => {
  it("requests the range with the chosen bucket and keeps the response", async () => {
    execute.mockResolvedValueOnce({ value: { buckets: [] } });
    const t = useInstanceTrend(
      () => "d1",
      () => "u1"
    );
    await t.load(1_000, 1_000 + DAY_MS);
    expect(execute).toHaveBeenCalledWith({
      params: { daemonId: "d1", uuid: "u1", from: 1_000, to: 1_000 + DAY_MS, bucket: 5 },
      forceRequest: true
    });
    expect(t.data.value).toEqual({ buckets: [] });
    expect(t.loading.value).toBe(false);
  });

  it("keeps the newest response when an older request finishes later", async () => {
    let resolveOld!: (v: unknown) => void;
    execute
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockResolvedValueOnce({ value: { nickname: "new" } });
    const t = useInstanceTrend(
      () => "d1",
      () => "u1"
    );
    const old = t.load(0, HOUR_MS);
    await t.load(0, 2 * HOUR_MS);
    resolveOld({ value: { nickname: "old" } });
    await old;
    expect(t.data.value?.nickname).toBe("new");
  });

  it("hands over every response, also a superseded one, with the range it was asked for", async () => {
    let resolveOld!: (v: unknown) => void;
    execute
      .mockImplementationOnce(() => new Promise((r) => (resolveOld = r)))
      .mockResolvedValueOnce({ value: { nickname: "new" } });
    const onResponse = vi.fn();
    const t = useInstanceTrend(
      () => "d1",
      () => "u1",
      { onResponse, now: () => 42 }
    );
    const old = t.load(0.5, HOUR_MS);
    await t.load(0, 2 * HOUR_MS);
    resolveOld({ value: { nickname: "old" } });
    await old;
    expect(onResponse.mock.calls).toEqual([
      [{ nickname: "new" }, { from: 0, to: 2 * HOUR_MS, at: 42 }],
      [{ nickname: "old" }, { from: 0, to: HOUR_MS, at: 42 }]
    ]);
    expect(t.loaded.value).toEqual({ from: 0, to: 2 * HOUR_MS });
  });

  it("exposes the error message, e.g. an offline node", async () => {
    execute.mockRejectedValueOnce(new Error("TREND_NODE_OFFLINE"));
    const t = useInstanceTrend(
      () => "d1",
      () => "u1"
    );
    await t.load(0, HOUR_MS);
    expect(t.error.value).toBe("TREND_NODE_OFFLINE");
  });
});
