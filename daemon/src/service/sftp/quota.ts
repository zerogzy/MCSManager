// Storage-quota accounting for SFTP writes (harden-sftp-server design D9).
//
// The instance's usage is measured periodically (disk_limit_service). Between two
// measurements SFTP sessions count the bytes they add to the instance, so a
// single stream cannot run far past the limit before the next measurement. The
// counter is shared by every session of the instance and resets when a new
// measurement arrives (which already includes those bytes).

export interface QuotaInstanceInfo {
  info?: { storageUsage?: number; storageLimit?: number };
}

interface QuotaEntry {
  usage: number;
  added: number;
}

const entries = new WeakMap<object, QuotaEntry>();

export class SftpQuotaExceededError extends Error {
  constructor() {
    super("Disk quota exceeded");
  }
}

export class SftpQuota {
  constructor(private readonly instance: QuotaInstanceInfo) {}

  private entry(): QuotaEntry {
    const usage = Number(this.instance.info?.storageUsage ?? 0) || 0;
    let entry = entries.get(this.instance);
    if (!entry || entry.usage !== usage) {
      entry = { usage, added: 0 };
      entries.set(this.instance, entry);
    }
    return entry;
  }

  /**
   * Throw when adding `growth` bytes would exceed the limit. With no growth
   * (creating an empty file or a directory) the instance must be below the limit.
   */
  check(growth = 0) {
    const limit = Number(this.instance.info?.storageLimit ?? 0);
    if (!(limit > 0)) return;
    const { usage, added } = this.entry();
    const total = usage + added;
    if (growth > 0 ? total + growth > limit : total >= limit) throw new SftpQuotaExceededError();
  }

  /** Record bytes added to the instance since the last measurement. */
  add(bytes: number) {
    if (bytes > 0) this.entry().added += bytes;
  }

  /** Bytes counted since the last measurement (tests, logs). */
  pending() {
    return this.entry().added;
  }
}
