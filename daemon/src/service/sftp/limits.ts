import net from "net";

// Connection limits and transfer throttling for the SFTP server (design D7).

export const SFTP_LIMITS = {
  // Until authenticated (OpenSSH LoginGraceTime).
  handshakeTimeoutMs: 2 * 60 * 1000,
  // Until the SSH handshake (version exchange + key exchange) has completed.
  sshHandshakeTimeoutMs: 20 * 1000,
  maxUnauthenticated: 128,
  // Above this many unauthenticated connections new ones are dropped at random,
  // with a probability rising linearly to 100 % at maxUnauthenticated (like
  // OpenSSH MaxStartups 32:0:128).
  earlyDropStart: 32,
  maxUnauthenticatedPerAddress: 16,
  // Sessions of one user on this node, counted across instances. Each session may
  // buffer about 11 MiB (design D3), so this also bounds the memory per user.
  maxSessionsPerUser: 10,
  idleTimeoutMs: 30 * 60 * 1000,
  maxHandles: 64,
  // Password attempts, and login requests of any method, per connection.
  maxAuthAttempts: 6,
  maxAuthRequests: 20,
  // Open session channels per connection (one of them runs SFTP).
  maxSessionChannels: 4,
  // Smallest channel packet size a client may ask for: ssh2 splits every reply
  // into packets of this size (and never finishes with 0).
  minChannelPacketSize: 1024,
  // Input accepted while the client leaves the daemon's output unread, before the
  // connection is paused (design D3, third review).
  unreadInputBytesBeforeLogin: 64 * 1024,
  unreadInputBytes: 256 * 1024,
  // Key re-exchanges after login (OpenSSH does one per GiB).
  maxKeyExchangesPerMinute: 60,
  keyExchangeTimeoutMs: 2 * 60 * 1000
};

// Same unit as the HTTP transfer limits: one packet = 64 KiB.
export const RATE_PACKET_BYTES = 64 * 1024;
// Burst allowance: at most 200 ms worth of traffic is sent without waiting.
const MAX_BURST_MS = 200;

/** Expand an IPv6 address to 8 full hextets. Returns undefined for invalid input. */
function expandIPv6(address: string): string[] | undefined {
  let text = address.split("%")[0];
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4) -> two hextets.
  const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const parts = v4[1].split(".").map(Number);
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = text.slice(0, -v4[1].length) + `${hi}:${lo}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && missing !== 0) return undefined;
  if (missing < 0) return undefined;
  return [...head, ...new Array(missing).fill("0"), ...tail].map((h) =>
    h.toLowerCase().padStart(4, "0")
  );
}

/**
 * Group key for per-address limits: IPv4 (also IPv4-mapped IPv6) as-is, IPv6 by /64.
 */
export function addressGroup(address: string | undefined): string {
  const ip = String(address ?? "");
  if (ip.startsWith("::ffff:") && net.isIPv4(ip.slice(7))) return ip.slice(7);
  if (net.isIPv4(ip)) return ip;
  if (net.isIPv6(ip)) {
    const hextets = expandIPv6(ip);
    if (hextets) return `${hextets.slice(0, 4).join(":")}::/64`;
  }
  return ip || "unknown";
}

/** Counts unauthenticated connections and authenticated sessions per key. */
export class SftpConnectionLimiter {
  private unauthenticatedTotal = 0;
  private readonly unauthenticatedByGroup = new Map<string, number>();
  private readonly sessionsByKey = new Map<string, number>();

  constructor(
    private readonly limits = SFTP_LIMITS,
    private readonly random: () => number = Math.random
  ) {}

  /** Probability of dropping a new unauthenticated connection right now. */
  dropProbability() {
    const start = this.limits.earlyDropStart;
    const max = this.limits.maxUnauthenticated;
    if (this.unauthenticatedTotal <= start || max <= start) return 0;
    return Math.min(1, (this.unauthenticatedTotal - start) / (max - start));
  }

  /** Reserve an unauthenticated slot; returns a release function or undefined when full. */
  acquireUnauthenticated(address: string | undefined) {
    const group = addressGroup(address);
    const current = this.unauthenticatedByGroup.get(group) ?? 0;
    if (this.unauthenticatedTotal >= this.limits.maxUnauthenticated) return undefined;
    if (current >= this.limits.maxUnauthenticatedPerAddress) return undefined;
    const drop = this.dropProbability();
    if (drop > 0 && this.random() < drop) return undefined;
    this.unauthenticatedTotal++;
    this.unauthenticatedByGroup.set(group, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.unauthenticatedTotal--;
      const left = (this.unauthenticatedByGroup.get(group) ?? 1) - 1;
      if (left <= 0) this.unauthenticatedByGroup.delete(group);
      else this.unauthenticatedByGroup.set(group, left);
    };
  }

  /** Reserve a session slot for one user (on any instance of this node). */
  acquireSession(userUuid: string) {
    const key = userUuid;
    const current = this.sessionsByKey.get(key) ?? 0;
    if (current >= this.limits.maxSessionsPerUser) return undefined;
    this.sessionsByKey.set(key, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.sessionsByKey.get(key) ?? 1) - 1;
      if (left <= 0) this.sessionsByKey.delete(key);
      else this.sessionsByKey.set(key, left);
    };
  }

  stats() {
    return {
      unauthenticated: this.unauthenticatedTotal,
      groups: this.unauthenticatedByGroup.size,
      sessionKeys: this.sessionsByKey.size
    };
  }
}

/**
 * Per-session transfer limiter. The rate is read on every call so node setting
 * changes apply to running sessions. Rate is in 64 KiB packets per second; 0 = unlimited.
 */
export class SftpRateLimiter {
  private cursor = 0;

  constructor(
    private readonly getRate: () => number,
    private readonly now: () => number = Date.now
  ) {}

  /** Milliseconds the caller must wait before sending `bytes`. */
  reserve(bytes: number): number {
    const rate = Number(this.getRate());
    if (!Number.isFinite(rate) || rate <= 0 || bytes <= 0) return 0;
    const bytesPerMs = (rate * RATE_PACKET_BYTES) / 1000;
    const now = this.now();
    const start = Math.max(this.cursor, now - MAX_BURST_MS);
    this.cursor = start + bytes / bytesPerMs;
    return Math.max(0, this.cursor - now);
  }

  /** Wait for the turn of `bytes`; returns at once when `signal` aborts. */
  async consume(bytes: number, signal?: AbortSignal) {
    if (signal?.aborted) return;
    const wait = this.reserve(bytes);
    if (wait <= 0) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      signal?.addEventListener("abort", done, { once: true });
    });
  }
}
