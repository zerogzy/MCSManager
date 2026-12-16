import net from "net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import {
  addressGroup,
  RATE_PACKET_BYTES,
  SFTP_LIMITS,
  SftpConnectionLimiter,
  SftpRateLimiter
} from "../limits";
import { createSftpFixture, p, SftpFixture } from "../../../../test/harness/sftp";

describe("limits defaults", () => {
  it("match the spec", () => {
    expect(SFTP_LIMITS).toMatchObject({
      handshakeTimeoutMs: 120000,
      sshHandshakeTimeoutMs: 20000,
      maxUnauthenticated: 128,
      earlyDropStart: 32,
      maxUnauthenticatedPerAddress: 16,
      maxSessionsPerUser: 10,
      idleTimeoutMs: 30 * 60 * 1000,
      maxHandles: 64,
      maxAuthAttempts: 6,
      maxAuthRequests: 20,
      maxSessionChannels: 4,
      minChannelPacketSize: 1024,
      unreadInputBytesBeforeLogin: 64 * 1024,
      unreadInputBytes: 256 * 1024,
      maxKeyExchangesPerMinute: 60,
      keyExchangeTimeoutMs: 120000
    });
  });
});

describe("addressGroup", () => {
  it.each([
    ["1.2.3.4", "1.2.3.4"],
    ["::ffff:1.2.3.4", "1.2.3.4"],
    ["2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:0db8:0001:0002::/64"],
    ["2001:db8:1:2::1", "2001:0db8:0001:0002::/64"],
    ["2001:db8:1:3::1", "2001:0db8:0001:0003::/64"],
    ["::1", "0000:0000:0000:0000::/64"],
    ["fe80::1%eth0", "fe80:0000:0000:0000::/64"]
  ])("%s -> %s", (ip, group) => {
    expect(addressGroup(ip)).toBe(group);
  });
});

describe("SftpConnectionLimiter", () => {
  it("caps unauthenticated connections per address and in total", () => {
    const limiter = new SftpConnectionLimiter({
      ...SFTP_LIMITS,
      maxUnauthenticated: 3,
      maxUnauthenticatedPerAddress: 2
    });
    const a1 = limiter.acquireUnauthenticated("1.1.1.1");
    const a2 = limiter.acquireUnauthenticated("1.1.1.1");
    expect(limiter.acquireUnauthenticated("::ffff:1.1.1.1")).toBeUndefined();
    const b1 = limiter.acquireUnauthenticated("2.2.2.2");
    expect(limiter.acquireUnauthenticated("3.3.3.3")).toBeUndefined();
    a1!();
    a1!(); // double release is harmless
    expect(limiter.acquireUnauthenticated("1.1.1.1")).toBeDefined();
    a2!();
    b1!();
  });

  it("groups IPv6 addresses by /64", () => {
    const limiter = new SftpConnectionLimiter({ ...SFTP_LIMITS, maxUnauthenticatedPerAddress: 1 });
    expect(limiter.acquireUnauthenticated("2001:db8::1")).toBeDefined();
    expect(limiter.acquireUnauthenticated("2001:db8::2")).toBeUndefined();
    expect(limiter.acquireUnauthenticated("2001:db8:0:1::1")).toBeDefined();
  });

  it("drops new connections at random above 32, rising linearly to 100 % at 128", () => {
    let roll = 0;
    const limiter = new SftpConnectionLimiter(SFTP_LIMITS, () => roll);
    const held: Array<() => void> = [];
    // Distinct addresses, so only the total matters.
    const take = (i: number) => limiter.acquireUnauthenticated(`10.0.${i >> 8}.${i & 255}`);
    for (let i = 0; i < 32; i++) held.push(take(i)!);
    expect(limiter.dropProbability()).toBe(0);
    roll = 0;
    held.push(take(32)!); // 32 held: never dropped
    for (let i = 33; i < 80; i++) {
      roll = 0.999;
      held.push(take(i)!);
    }
    expect(limiter.dropProbability()).toBeCloseTo((80 - 32) / 96);
    roll = 0.49;
    expect(take(1000)).toBeUndefined();
    roll = 0.51;
    const accepted = take(1001);
    expect(accepted).toBeDefined();
    held.push(accepted!);
    held.forEach((release) => release());
    expect(limiter.dropProbability()).toBe(0);
  });

  it("caps sessions per user across instances", () => {
    const limiter = new SftpConnectionLimiter({ ...SFTP_LIMITS, maxSessionsPerUser: 2 });
    const r1 = limiter.acquireSession("u");
    expect(limiter.acquireSession("u")).toBeDefined();
    expect(limiter.acquireSession("u")).toBeUndefined();
    expect(limiter.acquireSession("other-user")).toBeDefined();
    r1!();
    expect(limiter.acquireSession("u")).toBeDefined();
  });
});

describe("SftpRateLimiter", () => {
  it("is unlimited at rate 0", () => {
    const limiter = new SftpRateLimiter(
      () => 0,
      () => 1000
    );
    expect(limiter.reserve(100 * 1024 * 1024)).toBe(0);
  });

  it("spaces traffic to rate x 64 KiB per second after a short burst", () => {
    let now = 10_000;
    const limiter = new SftpRateLimiter(
      () => 16,
      () => now
    );
    const perSecond = 16 * RATE_PACKET_BYTES;
    let waited = 0;
    // Send 10 seconds worth of data in 32 KiB requests without real time passing.
    for (let sent = 0; sent < perSecond * 10; sent += 32 * 1024)
      waited = limiter.reserve(32 * 1024);
    // The last request waits for ~10 s minus the 200 ms burst allowance.
    expect(waited).toBeGreaterThan(9_700);
    expect(waited).toBeLessThanOrEqual(10_000);
    // After the wait has passed, the next request is immediate-ish again.
    now += waited + 1000;
    expect(limiter.reserve(1024)).toBe(0);
  });

  it("reads the rate on every call", () => {
    let rate = 0;
    const limiter = new SftpRateLimiter(
      () => rate,
      () => 0
    );
    expect(limiter.reserve(RATE_PACKET_BYTES * 10)).toBe(0);
    rate = 1;
    expect(limiter.reserve(RATE_PACKET_BYTES * 10)).toBeGreaterThan(9_000);
  });
});

describe("SftpRateLimiter: session end", () => {
  it("a waiting transfer returns at once when the session ends", async () => {
    const limiter = new SftpRateLimiter(() => 1);
    const ended = new AbortController();
    const started = Date.now();
    const waiting = limiter.consume(10 * 1024 * 1024, ended.signal); // 160 s at 64 KiB/s
    setTimeout(() => ended.abort(), 50);
    await waiting;
    await limiter.consume(10 * 1024 * 1024, ended.signal); // already ended
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("connection limits on a real server", () => {
  let fx: SftpFixture;
  afterEach(async () => {
    await fx?.cleanup();
  });

  function rawConnect(port: number) {
    return new Promise<net.Socket>((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => resolve(socket));
      socket.resume(); // consume the server banner so the FIN is observed
      socket.on("error", reject);
    });
  }

  function closedWithin(socket: net.Socket, ms: number) {
    return new Promise<boolean>((resolve) => {
      if (socket.destroyed) return resolve(true);
      const timer = setTimeout(() => resolve(false), ms);
      socket.once("close", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  it("closes the next unauthenticated connection from an address at the cap", async () => {
    fx = createSftpFixture({ limits: { maxUnauthenticatedPerAddress: 2 } });
    fx.entitle();
    await fx.issuePassword();
    const a = await rawConnect(fx.port());
    const b = await rawConnect(fx.port());
    const c = await rawConnect(fx.port());
    expect(await closedWithin(c, 2000)).toBe(true);
    expect(await closedWithin(a, 200)).toBe(false);
    a.destroy();
    b.destroy();
  });

  it("closes connections that do not finish the SSH handshake in time", async () => {
    fx = createSftpFixture({ limits: { sshHandshakeTimeoutMs: 300 } });
    fx.entitle();
    await fx.issuePassword();
    const silent = await rawConnect(fx.port());
    expect(await closedWithin(silent, 3000)).toBe(true);
    // A client that completes the handshake is not affected by this timer.
    const password = await fx.issuePassword();
    const client = await fx.connect({ password });
    await new Promise((resolve) => setTimeout(resolve, 600));
    const sftp = await fx.openSftp(client);
    expect(await p.realpath(sftp, ".")).toBe("/");
    client.end();
  });

  it("closes connections that do not authenticate in time", async () => {
    fx = createSftpFixture({ limits: { handshakeTimeoutMs: 200 } });
    fx.entitle();
    await fx.issuePassword();
    const socket = await rawConnect(fx.port());
    expect(await closedWithin(socket, 3000)).toBe(true);
  });

  it("caps sessions per user", async () => {
    fx = createSftpFixture({ limits: { maxSessionsPerUser: 1 } });
    fx.entitle();
    const password = await fx.issuePassword();
    const first = await fx.connect({ password });
    await expect(fx.connect({ password })).rejects.toBeTruthy();
    first.end();
    await fx.waitClose(first);
    // The slot is released when the server side of the session ends (retry briefly).
    let again: any;
    for (let i = 0; i < 40 && !again; i++) {
      again = await fx.connect({ password }).catch(() => undefined);
      if (!again) await new Promise((r) => setTimeout(r, 50));
    }
    expect(again).toBeDefined();
    again.end();
  });

  it("closes sessions that stay idle", async () => {
    fx = createSftpFixture({ limits: { idleTimeoutMs: 800 } });
    fx.entitle();
    const client = await fx.connect({ password: await fx.issuePassword() });
    const sftp = await fx.openSftp(client);
    // Activity keeps it alive past one idle period ...
    const started = Date.now();
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 150));
      await p.readdir(sftp, "/");
    }
    expect(Date.now() - started).toBeGreaterThan(800);
    // ... and silence closes it.
    await fx.waitClose(client, 5000);
  });

  it("throttles downloads to the node download rate", async () => {
    fx = createSftpFixture();
    fx.entitle();
    const fs = await import("fs-extra");
    const path = await import("path");
    // 2 packets/s = 128 KiB/s; a 384 KiB file takes about 3 s minus the burst.
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), Buffer.alloc(384 * 1024, 1));
    fx.rates.download = 2;
    const client = await fx.connect({ password: await fx.issuePassword() });
    const sftp = await fx.openSftp(client);
    const started = Date.now();
    const data = await p.readFile(sftp, "/big.bin");
    const elapsed = Date.now() - started;
    expect(data.length).toBe(384 * 1024);
    expect(elapsed).toBeGreaterThan(2500);
    client.end();
  }, 15000);
});
