import path from "path";
import { MINUTE_MS, TrendCollector, TrendSample } from "./trend_collector";
import { TrendStore, TrendStoreLogger } from "./trend_store";

export const RETENTION_MS = 30 * 24 * 60 * MINUTE_MS;
const PRUNE_INTERVAL_MS = 60 * MINUTE_MS;

/**
 * Daemon-wide owner of the resource history (design.md §2 and §4): opens the
 * store, runs the minute-boundary flush timer and the hourly pruning, and is
 * closed on daemon exit. Every method is safe to call while disabled.
 */
export class InstanceTrendService {
  private store: TrendStore | null = null;
  private collector: TrendCollector | null = null;
  private minuteTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  get enabled() {
    return this.store?.enabled === true;
  }

  get trendStore() {
    return this.store?.enabled ? this.store : undefined;
  }

  start(file: string, log: TrendStoreLogger) {
    if (this.store) return;
    this.store = new TrendStore(file, log, this.now);
    if (!this.store.open()) return;
    this.collector = new TrendCollector(this.store);
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), PRUNE_INTERVAL_MS);
    this.pruneTimer.unref?.();
    this.scheduleMinute();
  }

  private scheduleMinute() {
    const delay = MINUTE_MS - (this.now() % MINUTE_MS);
    this.minuteTimer = setTimeout(() => {
      this.collector?.flush(this.now());
      this.scheduleMinute();
    }, delay);
    this.minuteTimer.unref?.();
  }

  /** Deletes rows older than the 30-day retention. */
  prune() {
    this.store?.pruneBefore(this.now() - RETENTION_MS);
  }

  record(instanceUuid: string, sample: TrendSample) {
    this.collector?.addSample(instanceUuid, sample, this.now());
  }

  deleteInstance(instanceUuid: string) {
    this.collector?.forget(instanceUuid);
    this.store?.deleteInstance(instanceUuid);
  }

  /** Stops the timers and closes the database. Samples of the open minute are dropped. */
  stop() {
    if (this.minuteTimer) clearTimeout(this.minuteTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.minuteTimer = null;
    this.pruneTimer = null;
    this.collector = null;
    this.store?.close();
    this.store = null;
  }
}

export const instanceTrendService = new InstanceTrendService();

/** Capability name reported in `info/overview` (design.md §5). */
export const INSTANCE_TREND_FEATURE = "instance-trend";

/** Optional daemon features for `info/overview`; the trend feature is absent while disabled. */
export function daemonFeatures(service: InstanceTrendService = instanceTrendService): string[] {
  return service.enabled ? [INSTANCE_TREND_FEATURE] : [];
}

export function defaultTrendDatabasePath() {
  return path.join(process.cwd(), "data", "InstanceTrend", "trend.db");
}
