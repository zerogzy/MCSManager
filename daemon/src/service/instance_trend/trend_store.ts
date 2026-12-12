import fs from "fs";
import path from "path";
import { DatabaseSync, StatementSync } from "node:sqlite";

/** One stored minute of one instance. `ts` is the minute start (UTC epoch ms). */
export interface TrendRow {
  instanceUuid: string;
  ts: number;
  /** Seconds between the two counter readings the traffic was computed from. */
  seconds: number;
  cpu: number;
  memPct: number;
  memBytes: number;
  memLimit: number;
  /** Bytes in this minute; null when Docker reported no network statistics. */
  rx: number | null;
  tx: number | null;
  rxTotal: number | null;
  txTotal: number | null;
  containerId: string;
}

export interface TrendStoreLogger {
  error(message: string): void;
  warn(message: string): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS samples (
  instance_uuid TEXT NOT NULL,
  ts INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  cpu REAL,
  mem_pct REAL,
  mem_bytes REAL,
  mem_limit REAL,
  rx INTEGER,
  tx INTEGER,
  rx_total INTEGER,
  tx_total INTEGER,
  container_id TEXT,
  PRIMARY KEY (instance_uuid, ts)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`;

const ROW_COLUMNS =
  "instance_uuid, ts, seconds, cpu, mem_pct, mem_bytes, mem_limit, rx, tx, rx_total, tx_total, container_id";

function toRow(r: Record<string, unknown>): TrendRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    instanceUuid: String(r.instance_uuid),
    ts: Number(r.ts),
    seconds: Number(r.seconds),
    cpu: Number(r.cpu ?? 0),
    memPct: Number(r.mem_pct ?? 0),
    memBytes: Number(r.mem_bytes ?? 0),
    memLimit: Number(r.mem_limit ?? 0),
    rx: num(r.rx),
    tx: num(r.tx),
    rxTotal: num(r.rx_total),
    txTotal: num(r.tx_total),
    containerId: String(r.container_id ?? "")
  };
}

/**
 * SQLite-backed per-minute resource history (design.md §1).
 *
 * The store never throws to its callers: when the database cannot be opened,
 * even after moving a corrupt file aside, it disables itself and every
 * operation becomes a no-op.
 */
export class TrendStore {
  private db: DatabaseSync | null = null;
  private stmts: {
    upsert: StatementSync;
    newest: StatementSync;
    newestWithCounters: StatementSync;
    deleteInstance: StatementSync;
    prune: StatementSync;
  } | null = null;
  private _recordingStartedAt = 0;

  constructor(
    public readonly file: string,
    private readonly log: TrendStoreLogger,
    private readonly now: () => number = Date.now
  ) {}

  get enabled() {
    return this.db !== null;
  }

  /** Epoch ms of the first time this store was opened; 0 when disabled. */
  get recordingStartedAt() {
    return this._recordingStartedAt;
  }

  /** Opens the database. Returns whether the store is usable. */
  open(): boolean {
    if (this.db) return true;
    try {
      this.tryOpen();
      return true;
    } catch (error: any) {
      this.log.error(`Instance trend store: cannot open ${this.file}: ${error?.message ?? error}`);
      this.closeQuietly();
    }
    if (this.moveCorruptFileAside()) {
      try {
        this.tryOpen();
        return true;
      } catch (error: any) {
        this.log.error(
          `Instance trend store: cannot open a fresh ${this.file}: ${error?.message ?? error}`
        );
        this.closeQuietly();
      }
    }
    this.log.error("Instance trend store disabled: resource history will not be recorded.");
    return false;
  }

  private tryOpen() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    this.db = db;
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(SCHEMA);
    // A damaged file often opens fine and fails only on first real access.
    const check = db.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    const checkResult = check ? Object.values(check)[0] : "ok";
    if (checkResult !== "ok") throw new Error(`integrity check failed: ${String(checkResult)}`);

    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('recording_started_at', ?)").run(
      String(this.now())
    );
    const meta = db
      .prepare("SELECT value FROM meta WHERE key = 'recording_started_at'")
      .get() as { value: string };
    this._recordingStartedAt = Number(meta.value);

    this.stmts = {
      upsert: db.prepare(
        `INSERT OR REPLACE INTO samples (${ROW_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      ),
      newest: db.prepare(
        `SELECT ${ROW_COLUMNS} FROM samples WHERE instance_uuid = ? ORDER BY ts DESC LIMIT 1`
      ),
      newestWithCounters: db.prepare(
        `SELECT ${ROW_COLUMNS} FROM samples
         WHERE instance_uuid = ? AND rx_total IS NOT NULL AND tx_total IS NOT NULL
         ORDER BY ts DESC LIMIT 1`
      ),
      deleteInstance: db.prepare("DELETE FROM samples WHERE instance_uuid = ?"),
      prune: db.prepare("DELETE FROM samples WHERE ts < ?")
    };
  }

  private moveCorruptFileAside(): boolean {
    if (!fs.existsSync(this.file)) return false;
    const target = `${this.file}.corrupt-${this.now()}`;
    try {
      fs.renameSync(this.file, target);
      for (const suffix of ["-wal", "-shm"]) {
        if (fs.existsSync(this.file + suffix)) fs.renameSync(this.file + suffix, target + suffix);
      }
      this.log.warn(`Instance trend store: moved unreadable database to ${target}`);
      return true;
    } catch (error: any) {
      this.log.error(`Instance trend store: cannot move ${this.file} aside: ${error?.message}`);
      return false;
    }
  }

  private closeQuietly() {
    try {
      this.db?.close();
    } catch {
      // already closed or never opened
    }
    this.db = null;
    this.stmts = null;
  }

  close() {
    this.closeQuietly();
  }

  /** Upserts rows in one transaction. A repeated minute replaces the stored row. */
  upsertRows(rows: TrendRow[]) {
    if (!this.db || !this.stmts || rows.length === 0) return;
    const { upsert } = this.stmts;
    try {
      this.db.exec("BEGIN");
      for (const r of rows) {
        upsert.run(
          r.instanceUuid,
          r.ts,
          r.seconds,
          r.cpu,
          r.memPct,
          r.memBytes,
          r.memLimit,
          r.rx,
          r.tx,
          r.rxTotal,
          r.txTotal,
          r.containerId
        );
      }
      this.db.exec("COMMIT");
    } catch (error: any) {
      this.log.error(`Instance trend store: write failed: ${error?.message ?? error}`);
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // no open transaction
      }
    }
  }

  /**
   * The instance's newest stored row, or undefined. With `withCounters`, the
   * newest row that holds cumulative network counters.
   */
  newestRow(instanceUuid: string, opts: { withCounters?: boolean } = {}): TrendRow | undefined {
    if (!this.stmts) return undefined;
    try {
      const stmt = opts.withCounters ? this.stmts.newestWithCounters : this.stmts.newest;
      const r = stmt.get(instanceUuid) as Record<string, unknown> | undefined;
      return r ? toRow(r) : undefined;
    } catch (error: any) {
      this.log.error(`Instance trend store: read failed: ${error?.message ?? error}`);
      return undefined;
    }
  }

  deleteInstance(instanceUuid: string) {
    if (!this.stmts) return;
    try {
      this.stmts.deleteInstance.run(instanceUuid);
    } catch (error: any) {
      this.log.error(`Instance trend store: delete failed: ${error?.message ?? error}`);
    }
  }

  /** Deletes rows older than `before` (epoch ms). Returns the number of rows removed. */
  pruneBefore(before: number): number {
    if (!this.stmts) return 0;
    try {
      return Number(this.stmts.prune.run(before).changes);
    } catch (error: any) {
      this.log.error(`Instance trend store: prune failed: ${error?.message ?? error}`);
      return 0;
    }
  }

  /** Read-only access for the query layer; undefined when disabled. */
  get database(): DatabaseSync | undefined {
    return this.db ?? undefined;
  }
}
