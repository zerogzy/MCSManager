import { TrendRow, TrendStore } from "./trend_store";

export const MINUTE_MS = 60_000;
/** Docker short id length; enough to tell two runs of one instance apart (design.md §1). */
const CONTAINER_ID_LENGTH = 12;

/** One reading from `DockerStatsTask.updateStats`. */
export interface TrendSample {
  containerId: string;
  cpu: number | undefined;
  memBytes: number;
  memLimit: number;
  /** Cumulative counters; undefined when Docker reports no network block. */
  rxTotal: number | undefined;
  txTotal: number | undefined;
  /** When this daemon started the instance (`instance.startTimestamp`), 0 when re-attached. */
  startedAt: number;
}

interface Accumulator {
  cpuSum: number;
  cpuCount: number;
  memPctSum: number;
  memBytesSum: number;
  memCount: number;
  memLimit: number;
  latest: TrendSample;
  latestAt: number;
}

interface Counters {
  containerId: string;
  rxTotal: number;
  txTotal: number;
  /** Time of the reading (epoch ms). */
  at: number;
}

/**
 * Turns the 4-second Docker samples into one row per instance per minute
 * (design.md §2). Only instances that sampled since the last flush hold an
 * accumulator, so the map stays bounded by the running Docker instances.
 */
export class TrendCollector {
  private accumulators = new Map<string, Accumulator>();
  /** Last stored counters per instance; null = looked up, none stored. */
  private counters = new Map<string, Counters | null>();

  constructor(private readonly store: TrendStore) {}

  addSample(instanceUuid: string, sample: TrendSample, at: number) {
    if (!this.store.enabled) return;
    let acc = this.accumulators.get(instanceUuid);
    if (!acc) {
      acc = {
        cpuSum: 0,
        cpuCount: 0,
        memPctSum: 0,
        memBytesSum: 0,
        memCount: 0,
        memLimit: 0,
        latest: sample,
        latestAt: at
      };
      this.accumulators.set(instanceUuid, acc);
    }
    if (typeof sample.cpu === "number" && Number.isFinite(sample.cpu)) {
      acc.cpuSum += sample.cpu;
      acc.cpuCount++;
    }
    if (Number.isFinite(sample.memBytes) && sample.memLimit > 0) {
      acc.memBytesSum += sample.memBytes;
      acc.memPctSum += (sample.memBytes / sample.memLimit) * 100;
      acc.memLimit = sample.memLimit;
      acc.memCount++;
    }
    acc.latest = sample;
    acc.latestAt = at;
  }

  /** Number of instances holding samples that are not yet written. */
  get pendingCount() {
    return this.accumulators.size;
  }

  /**
   * Writes one row for every instance with samples, stamped with the minute
   * that closes at the boundary nearest to `now`, then clears the accumulators.
   */
  flush(now: number) {
    if (this.accumulators.size === 0) return;
    const minute = Math.round(now / MINUTE_MS) * MINUTE_MS - MINUTE_MS;
    const rows: TrendRow[] = [];
    for (const [uuid, acc] of this.accumulators) {
      rows.push(this.buildRow(uuid, acc, minute));
    }
    this.accumulators.clear();
    this.store.upsertRows(rows);
  }

  /** Forgets an instance, e.g. after it was deleted. */
  forget(instanceUuid: string) {
    this.accumulators.delete(instanceUuid);
    this.counters.delete(instanceUuid);
  }

  private previousCounters(uuid: string): Counters | null {
    if (this.counters.has(uuid)) return this.counters.get(uuid)!;
    // Not in memory, e.g. after a daemon restart: use the newest stored row
    // that carries counters. Its reading was taken at the end of that minute.
    const newest = this.store.newestRow(uuid, { withCounters: true });
    const found: Counters | null = newest
      ? {
          containerId: newest.containerId,
          rxTotal: newest.rxTotal!,
          txTotal: newest.txTotal!,
          at: newest.ts + MINUTE_MS
        }
      : null;
    this.counters.set(uuid, found);
    return found;
  }

  private buildRow(uuid: string, acc: Accumulator, minute: number): TrendRow {
    const s = acc.latest;
    const containerId = s.containerId.slice(0, CONTAINER_ID_LENGTH);
    let rx: number | null = null;
    let tx: number | null = null;
    let seconds = 60;
    let rxTotal: number | null = null;
    let txTotal: number | null = null;

    if (s.rxTotal !== undefined && s.txTotal !== undefined) {
      rxTotal = s.rxTotal;
      txTotal = s.txTotal;
      const prev = this.previousCounters(uuid);
      if (prev && prev.containerId === containerId) {
        // Same container: the counter only grows; clamp in case it was reset.
        rx = Math.max(0, s.rxTotal - prev.rxTotal);
        tx = Math.max(0, s.txTotal - prev.txTotal);
        seconds = Math.max(1, Math.round((acc.latestAt - prev.at) / 1000));
      } else if (prev || (s.startedAt > 0 && s.startedAt >= this.store.recordingStartedAt)) {
        // A new container started from zero: its counter is this run's traffic.
        rx = s.rxTotal;
        tx = s.txTotal;
      } else {
        // First reading ever, from a container that was already running before
        // recording began: its counter holds traffic from before that time, so
        // it only serves as the baseline.
        rx = 0;
        tx = 0;
      }
      this.counters.set(uuid, {
        containerId,
        rxTotal: s.rxTotal,
        txTotal: s.txTotal,
        at: acc.latestAt
      });
    }

    return {
      instanceUuid: uuid,
      ts: minute,
      seconds,
      cpu: acc.cpuCount ? acc.cpuSum / acc.cpuCount : 0,
      memPct: acc.memCount ? acc.memPctSum / acc.memCount : 0,
      memBytes: acc.memCount ? acc.memBytesSum / acc.memCount : 0,
      memLimit: acc.memLimit,
      rx,
      tx,
      rxTotal,
      txTotal,
      containerId
    };
  }
}
