import type {
  InstanceTrendResponse,
  TrendBucket,
  TrendPeriod
} from "@/services/apis/instanceTrend";

// Answers trend queries like the node (daemon trend_query.ts), from one row per minute.

export const MIN = 60_000;
const HISTORY = 30 * 24 * 60 * MIN;

export interface FakeNodeOptions {
  now: () => number;
  /** Whether the instance ran in the minute that starts at `ts`. */
  running?: (ts: number) => boolean;
  recordingSince?: number;
}

const cpuOf = (ts: number) => 50 + ((ts / MIN) % 37);
export const rxOf = (ts: number) => 1000 + ((ts / MIN) % 53) * 10;

export function fakeTrendNode({ now, running = () => true, recordingSince = 0 }: FakeNodeOptions) {
  return (params: { from: number; to: number; bucket: number }): InstanceTrendResponse => {
    const { bucket } = params;
    if (!Number.isInteger(params.from) || !Number.isInteger(params.to)) {
      throw new Error("from and to must be integers");
    }
    if (params.from < now() - HISTORY - 10 * MIN) throw new Error("from is too early");
    const from = Math.max(params.from, now() - HISTORY);
    const to = Math.min(params.to, now());
    if (from >= to) throw new Error("from must be earlier than to");
    const size = bucket * MIN;
    if (Math.ceil((to - (from - (from % size))) / size) > 2000) throw new Error("too many buckets");

    // The row of a minute is written once the minute is over.
    const exists = (ts: number) =>
      ts >= Math.floor(recordingSince / MIN) * MIN && ts + MIN <= now() && running(ts);
    const buckets: TrendBucket[] = [];
    const stops: TrendPeriod[] = [];
    const addStop = (start: number, end: number) => {
      const s = Math.max(start, from, recordingSince);
      const e = Math.min(end, to);
      if (e - s > 2 * MIN) stops.push({ from: s, to: e });
    };
    let previous: number | undefined;
    const first = Math.ceil(from / MIN) * MIN;
    // Far enough back for every stop used in the tests.
    for (let ts = first - MIN; ts > first - 1500 * MIN && previous === undefined; ts -= MIN) {
      if (exists(ts)) previous = ts;
    }
    let seen = 0;
    for (let ts = first; ts < to; ts += MIN) {
      if (!exists(ts)) continue;
      const gap = previous === undefined || ts - previous > 3 * MIN;
      if (previous === undefined) addStop(from, ts);
      else if (gap) addStop(previous + MIN, ts);
      previous = ts;
      seen++;
      const t = ts - (ts % size);
      let b = buckets[buckets.length - 1];
      if (b?.t !== t) {
        b = {
          t,
          minutes: 0,
          rx: null,
          tx: null,
          seconds: 0,
          cpu: 0,
          mem: 0,
          memBytes: 0,
          memLimit: 1
        };
        buckets.push(b);
      }
      b.minutes++;
      b.cpu += cpuOf(ts);
      b.mem += 10;
      if (gap) continue; // its traffic spans the stop
      b.rx = (b.rx ?? 0) + rxOf(ts);
      b.tx = (b.tx ?? 0) + 7;
      b.seconds += 60;
    }
    if (seen || previous !== undefined) addStop(previous! + MIN, to);
    else addStop(from, to);
    for (const b of buckets) {
      b.cpu /= b.minutes;
      b.mem /= b.minutes;
    }
    return {
      from,
      to,
      bucketMinutes: bucket,
      buckets,
      stoppedPeriods: stops,
      recordingSince,
      instanceUuid: "u1",
      nickname: "n",
      status: 3,
      processType: "docker",
      networkMode: "bridge",
      cpuLimit: 0
    };
  };
}
