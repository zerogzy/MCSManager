import { execFileSync } from "child_process";
import crypto from "crypto";
import fs from "fs-extra";
import path from "path";
import { Client } from "ssh2";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import { createSftpFixture, INST_A, p, SftpFixture } from "../../../../test/harness/sftp";
import { procFdAvailable } from "../../../tools/fd_path";
import FileManager from "../../system_file";

// Third review (harden-sftp-server design D2, D3, D10): clients that leave the
// daemon's output unread, the cost of the SSH handshake, and requests still
// waiting when their session ends. The clients here misbehave through ssh2's
// own protocol object; the server is the real one.

/** How a connection closed by the daemon ends for the client. */
const CLOSED = /^closed$|ECONNRESET|ECONNABORTED|EPIPE/;

const KiB = 1024;
const MiB = 1024 * KiB;
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let fx: SftpFixture;
let password: string;
const clients: Client[] = [];

beforeEach(async () => {
  fx = createSftpFixture();
  password = await fx.issuePassword();
});

afterEach(async () => {
  clients.splice(0).forEach((client) => (client as any)._sock?.destroy());
  await fx.cleanup();
});

async function login() {
  const client = await fx.connect({ password });
  clients.push(client);
  return client;
}

/** The daemon's side of the only connection. */
const serverConnection = () => [...(fx.server as any).connections.values()][0];

async function until(check: () => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await settle(20);
  return check();
}

const hasLog = (text: string) => fx.logs.some((line) => line.includes(text));

/** An SFTP extended request (id 0, name "x"). */
function extendedRequest() {
  const packet = Buffer.alloc(14);
  packet.writeUInt32BE(10, 0);
  packet[4] = 200; // SSH_FXP_EXTENDED
  packet.writeUInt32BE(1, 9);
  packet[13] = 0x78;
  return packet;
}

/** A connected client that has not logged in; `onLogin` replaces its login attempts. */
function beforeLogin(onLogin: (client: any) => void, algorithms?: any) {
  const client = new Client();
  clients.push(client);
  let started = false;
  const closed = new Promise<string>((resolve) => {
    client.on("error", (error) => resolve(error.message));
    client.on("close", () => resolve("closed"));
  });
  client.connect({
    host: "127.0.0.1",
    port: fx.port(),
    username: INST_A.slice(0, 8),
    readyTimeout: 0,
    hostVerifier: () => true,
    algorithms,
    authHandler: () => {
      if (!started) onLogin(client);
      started = true;
      return undefined as any;
    }
  });
  return { client: client as any, closed };
}

describe("a client that does not read the daemon's output", () => {
  // Each message makes ssh2 or the handler answer; none passes through READ / WRITE.
  const messages: [string, (client: any, sftp: any) => void][] = [
    ["global requests", (client) => client._protocol.ping()],
    [
      "channel opens the daemon rejects",
      (client) =>
        client._protocol.openssh_directStreamLocal(99, 2 ** 21, 32768, { socketPath: "/x" })
    ],
    [
      "SFTP extended requests",
      (client, sftp) => {
        sftp.outgoing.window = 2 ** 31;
        client._protocol.channelData(sftp.outgoing.id, extendedRequest());
      }
    ]
  ];

  /** Sends until the daemon takes no more input or hangs up; 64 MiB would mean it never stops. */
  async function floodUntilStopped(client: any, send: () => void) {
    const start = client._sock.bytesWritten;
    for (let before = -1; before !== client._sock.bytesWritten;) {
      // Nothing more is written once the daemon has closed the connection.
      before = client._sock.bytesWritten;
      for (let i = 0; i < 2000; i++) send();
      expect(client._sock.bytesWritten - start).toBeLessThan(64 * MiB);
      await settle(0); // until() returns without yielding when nothing is pending
      if (!(await until(() => client._sock.writableLength < MiB, 1500))) return;
    }
  }

  /** Resolves once the daemon has read nothing from the connection for 500 ms. */
  async function inputStopped(socket: { bytesRead: number }) {
    for (let taken = -1, i = 0; taken !== socket.bytesRead; i++) {
      expect(i).toBeLessThan(40);
      taken = socket.bytesRead;
      await settle(500);
    }
  }

  it.each(messages)(
    "%s: the daemon stops reading from it",
    async (_, send) => {
      const client: any = await login();
      const sftp = await fx.openSftp(client);
      const conn = serverConnection();
      client._sock.pause();
      client._protocol.channelWindowAdjust((sftp as any).outgoing.id, 2 ** 31);
      await floodUntilStopped(client, () => send(client, sftp));
      // Measured on the daemon's socket: what it took in and what it still holds.
      await inputStopped(conn.socket);
      expect(conn.socket.writableLength).toBeLessThan(4 * MiB);
      // The other sessions of the daemon are served meanwhile.
      const other = await login();
      expect((await p.readdir(await fx.openSftp(other), "/")).length).toBe(0);
    },
    60000
  );

  it("reading again resumes the connection", async () => {
    // Pause at the first unread output, and stop sending then: megabytes of tiny
    // packets nobody reads make the kernel itself recover only slowly.
    await fx.cleanup();
    fx = createSftpFixture({ limits: { unreadInputBytes: 1 } });
    password = await fx.issuePassword();
    const client: any = await login();
    const sftp = await fx.openSftp(client);
    const conn = serverConnection();
    client._sock.pause();
    const behind = () => conn.socket.bytesRead < client._sock.bytesWritten;
    do {
      for (let n = 0; n < 1000; n++) client._protocol.ping();
    } while (await until(() => !behind(), 1000));
    await inputStopped(conn.socket);
    expect(behind()).toBe(true);
    client._sock.resume();
    expect(await p.realpath(sftp, ".")).toBe("/");
    expect(behind()).toBe(false);
  }, 60000);

  it("handles one chunk of input per event loop turn", async () => {
    const client: any = await login();
    const conn = serverConnection();
    let turn = 0;
    let most = 0;
    let total = 0;
    conn.socket.on("data", (chunk: Buffer) => {
      if (turn === 0) setImmediate(() => (turn = 0));
      turn += chunk.length;
      total += chunk.length;
      most = Math.max(most, turn);
    });
    for (let n = 0; n < 60000; n++) client._protocol.ping();
    expect(await until(() => total > 2 * MiB)).toBe(true);
    // Node buffers one more chunk after pause(); libuv alone would read 2 MiB.
    expect(most).toBeLessThanOrEqual(128 * KiB);
  }, 30000);

  it("a slow reader still completes its download", async () => {
    const client: any = await login();
    const sftp = await fx.openSftp(client);
    const data = crypto.randomBytes(8 * MiB);
    fs.writeFileSync(path.join(fx.dir(), "slow.bin"), data);
    // At most 64 KiB per 20 ms, so the daemon's output keeps piling up.
    const sock = client._sock;
    const started = Date.now();
    sock.on("data", () => {
      sock.pause();
      setTimeout(() => sock.resume(), 20);
    });
    const target = path.join(fx.root, "slow.bin");
    await new Promise<void>((resolve, reject) =>
      sftp.fastGet("/slow.bin", target, { concurrency: 64, chunkSize: 32768 }, (e: any) =>
        e ? reject(e) : resolve()
      )
    );
    expect(Date.now() - started).toBeGreaterThan(2000);
    expect(fs.readFileSync(target).equals(data)).toBe(true);
  }, 60000);

  it("is refused SFTP with a tiny channel packet size", async () => {
    // ssh2 would split every reply into packets of this size, and loop forever at 0.
    for (const size of [0, 1]) {
      const client: any = await login();
      const open = client._protocol.session.bind(client._protocol);
      client._protocol.session = (channel: number, window: number) => open(channel, window, size);
      await expect(fx.openSftp(client)).rejects.toBeTruthy();
      client.end();
    }
  });

  it("a second SFTP subsystem on a connection is refused", async () => {
    const client = await login();
    const sftp = await fx.openSftp(client);
    const second = await Promise.race([
      fx.openSftp(client).then(
        () => "opened",
        () => "refused"
      ),
      settle(3000).then(() => "no answer")
    ]);
    expect(second).toBe("refused");
    expect(await p.realpath(sftp, ".")).toBe("/");
  });
});

describe("cost of the SSH handshake", () => {
  it.each([
    ["compression", { compress: ["zlib"] }],
    ["a large Diffie-Hellman group", { kex: ["diffie-hellman-group18-sha512"] }]
  ])("%s is not offered", async (_, algorithms) => {
    let reached = false;
    const { closed } = beforeLogin(() => (reached = true), algorithms);
    expect(await closed).toMatch(/no matching/);
    expect(reached).toBe(false);
  });

  it("closes after 20 login requests of any method", async () => {
    const { client, closed } = beforeLogin((c) => {
      for (let i = 0; i < 21; i++) c._protocol.authNone(INST_A.slice(0, 8));
    });
    let answers = 0;
    client._protocol._handlers.USERAUTH_FAILURE = () => answers++;
    expect(await closed).toMatch(CLOSED);
    expect(answers).toBeGreaterThanOrEqual(20);
    expect(answers).toBeLessThanOrEqual(21);
  });

  it("closes on another key exchange before login", async () => {
    const { closed } = beforeLogin((c) => c._protocol.rekey());
    expect(await closed).toMatch(CLOSED);
    expect(hasLog("another key exchange before login")).toBe(true);
  });

  it("a transfer survives a key re-exchange in the middle", async () => {
    const client: any = await login();
    const sftp = await fx.openSftp(client);
    const data = crypto.randomBytes(50 * MiB);
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), data);
    const target = path.join(fx.root, "big.bin");
    let exchanges = 0;
    client.on("handshake", () => exchanges++);
    let half = false;
    await new Promise<void>((resolve, reject) =>
      sftp.fastGet(
        "/big.bin",
        target,
        {
          step: (total: number) => {
            if (!half && total > 25 * MiB) {
              half = true;
              client._protocol.rekey();
            }
          }
        },
        (e: any) => (e ? reject(e) : resolve())
      )
    );
    expect(exchanges).toBe(1);
    expect(fs.readFileSync(target).equals(data)).toBe(true);
  }, 60000);

  it("closes after too many key exchanges in a minute", async () => {
    await fx.cleanup();
    fx = createSftpFixture({ limits: { maxKeyExchangesPerMinute: 3 } });
    password = await fx.issuePassword();
    const client: any = await login();
    const again = () => setImmediate(() => client._sock?.writable && client._protocol.rekey());
    client.on("handshake", again);
    again();
    expect(await until(() => hasLog("too many key exchanges"))).toBe(true);
    expect(await until(() => serverConnection() === undefined)).toBe(true);
  });

  it("starts no request during a key exchange and closes when it does not finish", async () => {
    await fx.cleanup();
    fx = createSftpFixture({ limits: { keyExchangeTimeoutMs: 1500 } });
    password = await fx.issuePassword();
    const client: any = await login();
    const sftp = await fx.openSftp(client);
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), Buffer.alloc(MiB));
    const handle = await p.open(sftp, "/big.bin", "r");
    const conn = serverConnection();
    client._protocol.channelWindowAdjust((sftp as any).outgoing.id, 2 ** 30);
    // Keep reading from the socket, but never answer the daemon's key exchange.
    client._sock.removeAllListeners("data");
    client._sock.on("data", () => {});
    const buf = Buffer.alloc(64 * KiB);
    for (let i = 0; i < 1900; i++) sftp.read(handle, buf, 0, buf.length, 0, () => {});
    client._protocol.rekey();
    let held = 0;
    const closed = await until(() => {
      const queue: Buffer[] = conn.client._protocol._queue ?? [];
      held = Math.max(
        held,
        queue.reduce((sum, packet) => sum + packet.length, 0)
      );
      return hasLog("key exchange not finished");
    });
    expect(closed).toBe(true);
    // At most the 64 requests that were already running.
    expect(held).toBeLessThanOrEqual(64 * 65 * KiB);
  }, 30000);
});

describe("requests waiting when the session ends", () => {
  it("have no effect after a revocation", async () => {
    const client = await login();
    const sftp = await fx.openSftp(client);
    const file = path.join(fx.dir(), "slow.txt");
    const handle = await p.open(sftp, "/slow.txt", "w");
    await p.write(sftp, handle, Buffer.from("first"), 0);
    fs.writeFileSync(path.join(fx.dir(), "precious.txt"), "precious");
    fx.rates.upload = 1; // 64 KiB/s: the writes wait for their turn
    const chunk = Buffer.alloc(32 * KiB, 1);
    for (let i = 0; i < 40; i++)
      sftp.write(handle, chunk, 0, chunk.length, i * chunk.length, () => {});
    sftp.fsetstat(handle, { size: 0 }, () => {}); // waits behind the writes
    await settle(1000); // between the second and the third chunk
    const size = fs.statSync(file).size;
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(20 * chunk.length);
    fx.store.applySync({ enabled: true, entitlements: [] });
    await settle(1500);
    expect(fs.statSync(file).size).toBe(size);
    // The handler has finished: its descriptor is closed and the summary written.
    expect(fx.summaries.length).toBe(1);
    if (process.platform === "linux") {
      const links = fs.readdirSync("/proc/self/fd").map((fd) => {
        try {
          return fs.readlinkSync(`/proc/self/fd/${fd}`);
        } catch {
          return "";
        }
      });
      expect(links).not.toContain(file);
    }
  });

  it("an OPEN, MKDIR and RENAME caught between check and effect do nothing", async () => {
    const client = await login();
    const sftp = await fx.openSftp(client);
    fs.writeFileSync(path.join(fx.dir(), "precious.txt"), "precious");
    fs.writeFileSync(path.join(fx.dir(), "stay.txt"), "stay");
    // End the session while each request is looking at its parent directory.
    const realpath = fs.realpath.bind(fs) as any;
    const open = fs.open.bind(fs) as any;
    const slow =
      (fn: any) =>
      async (...args: any[]) => {
        await settle(400);
        return fn(...args);
      };
    vi.spyOn(fs, "realpath").mockImplementation(slow(realpath));
    const opening = vi.spyOn(fs, "open").mockImplementation(slow(open));
    sftp.open("/precious.txt", "w", () => {});
    sftp.mkdir("/late-dir", () => {});
    sftp.rename("/stay.txt", "/moved.txt", () => {});
    await settle(150);
    fx.store.applySync({ enabled: true, entitlements: [] });
    await settle(3000);
    vi.restoreAllMocks();
    expect(opening).toBeDefined();
    expect(fs.readdirSync(fx.dir()).sort()).toEqual(["precious.txt", "stay.txt"]);
    expect(fs.readFileSync(path.join(fx.dir(), "precious.txt"), "utf8")).toBe("precious");
  }, 20000);

  it.skipIf(!procFdAvailable())(
    "an OPENDIR that completes late releases its descriptors",
    async () => {
      fs.mkdirsSync(path.join(fx.dir(), "d"));
      const client = await login();
      const sftp = await fx.openSftp(client);
      const opendir = fs.opendir.bind(fs) as any;
      vi.spyOn(fs, "opendir").mockImplementation((async (...args: any[]) => {
        await settle(500);
        return opendir(...args);
      }) as any);
      for (let i = 0; i < 10; i++) sftp.opendir("/d", () => {});
      await settle(200);
      fx.store.applySync({ enabled: true, entitlements: [] });
      await settle(1500);
      vi.restoreAllMocks();
      const left = fs.readdirSync("/proc/self/fd").filter((fd) => {
        try {
          return (
            fs.readlinkSync(`/proc/self/fd/${fd}`) === path.join(fs.realpathSync(fx.dir()), "d")
          );
        } catch {
          return false;
        }
      });
      expect(left).toEqual([]);
    }
  );
});

describe("waking up a blocked session", () => {
  /** Sends all requests at once, so none arrives later and wakes the scheduler. */
  function readAtOnce(client: any, sftp: any, handle: Buffer, count: number, size: number) {
    const buf = Buffer.alloc(size);
    let answered = 0;
    client._sock.cork();
    for (let i = 0; i < count; i++) sftp.read(handle, buf, 0, size, 0, () => answered++);
    client._sock.uncork();
    return () => answered;
  }

  /** A session with a 64 KiB file open for reading. */
  async function reading() {
    const client: any = await login();
    // Without this the last requests wait for the daemon's delayed ACK.
    client._sock.setNoDelay(true);
    const sftp: any = await fx.openSftp(client);
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), Buffer.alloc(64 * KiB));
    return { client, sftp, handle: await p.open(sftp, "/big.bin", "r") };
  }

  it("queued requests continue when the socket drains, without another request", async () => {
    const { client, sftp, handle } = await reading();
    client._protocol.channelWindowAdjust(sftp.outgoing.id, 2 ** 30);
    client._sock.pause();
    // ssh2 splits reads near 32 KiB and more, sending the second half after the
    // first reply; that request would wake the scheduler.
    const answered = readAtOnce(client, sftp, handle, 1200, 16 * KiB);
    await settle(1000);
    const state = fx.server.flowStates()[0];
    expect(state.queued).toBeGreaterThan(0);
    expect(state.active).toBe(0); // nothing running: only a wake-up can continue
    client._sock.resume();
    expect(await until(() => answered() === 1200)).toBe(true);
  }, 30000);

  it("queued requests continue when the client extends its window in small steps", async () => {
    const { client, sftp, handle } = await reading();
    // The client keeps reading the socket but withholds its channel window.
    const protocol = client._protocol;
    const adjust = protocol.channelWindowAdjust.bind(protocol);
    protocol.channelWindowAdjust = () => {};
    readAtOnce(client, sftp, handle, 1200, 4 * KiB);
    await settle(1000);
    const state = fx.server.flowStates()[0];
    expect(state.queued).toBeGreaterThan(0);
    expect(state.active).toBe(0);
    expect(state.socket).toBe(0); // held by ssh2
    // Writes this small never fill the socket buffer, so no drain event comes.
    let drained = 0;
    serverConnection().socket.on("drain", () => drained++);
    for (let i = 0; i < 60; i++) {
      adjust(sftp.outgoing.id, 8 * KiB);
      await settle(5);
    }
    expect(await until(() => fx.server.flowStates()[0].queued < state.queued)).toBe(true);
    expect(drained).toBe(0);
  }, 30000);

  it("queued requests continue when a key re-exchange completes", async () => {
    const { client, sftp, handle } = await reading();
    client._protocol.channelWindowAdjust(sftp.outgoing.id, 2 ** 30);
    // The requests and the client's KEXINIT reach the daemon together.
    client._sock.cork();
    const answered = readAtOnce(client, sftp, handle, 300, 16);
    client._protocol.rekey();
    client._sock.uncork();
    // The exchange stays unfinished until the running requests are done.
    client._sock.pause();
    await settle(500);
    const state = fx.server.flowStates()[0];
    expect(state.queued).toBeGreaterThan(0);
    expect(state.active).toBe(0);
    client._sock.resume();
    expect(await until(() => answered() === 300)).toBe(true);
  });

  it("extended requests wait in the queue like any other", async () => {
    const { client, sftp, handle } = await reading();
    client._protocol.channelWindowAdjust = () => {};
    readAtOnce(client, sftp, handle, 300, 32 * KiB);
    await settle(1000);
    const before = fx.server.flowStates()[0];
    expect(before.queued).toBeGreaterThan(0);
    const packet = extendedRequest();
    for (let i = 0; i < 1000; i++) client._protocol.channelData(sftp.outgoing.id, packet);
    expect(await until(() => fx.server.flowStates()[0].queued === before.queued + 1000)).toBe(true);
    expect(fx.server.flowStates()[0].unsent).toBe(before.unsent); // nothing answered yet
  });

  it("a closed session channel frees its slot", async () => {
    const client: any = await login();
    const attempt = () =>
      new Promise<string>((resolve) =>
        client.exec("id", (error: any) => resolve(String(error?.message ?? "opened")))
      );
    for (let i = 0; i < 4; i++) expect(await attempt()).toMatch(/Unable to exec/);
    await expect(fx.openSftp(client)).rejects.toThrow(/Channel open failure/);
    // The ssh2 client keeps refused channels open; close one by its server id.
    const manager = serverConnection().client._chanMgr;
    const [id] = Object.keys(manager._channels);
    client._protocol.channelClose(Number(id));
    await settle(200);
    expect(await p.realpath(await fx.openSftp(client), ".")).toBe("/");
  });
});

describe("cost of path checks", () => {
  it("refuses paths longer than 4,096 bytes or deeper than 256", async () => {
    const sftp = await fx.openSftp(await login());
    await expect(p.stat(sftp, "/" + "x/".repeat(2048))).rejects.toThrow(/Path too long/);
    await expect(p.stat(sftp, "/x".repeat(257))).rejects.toThrow(/Path too deep/);
    await expect(p.stat(sftp, "/x".repeat(256))).rejects.toThrow(/No such file/);
  });

  it("yields to the event loop between the checks of pipelined requests", async () => {
    const sftp = await fx.openSftp(await login());
    const check = vi.spyOn(FileManager.prototype, "check").mockImplementation(() => {
      const end = performance.now() + 5;
      while (performance.now() < end); // a slow lookup
      return false;
    });
    let turn = 0;
    let most = 0;
    const count = setInterval(() => {
      most = Math.max(most, check.mock.calls.length - turn);
      turn = check.mock.calls.length;
    }, 0);
    await Promise.all(Array.from({ length: 64 }, () => p.stat(sftp, "/x").catch(() => {})));
    clearInterval(count);
    expect(check).toHaveBeenCalledTimes(64);
    expect(most).toBeLessThanOrEqual(8); // 10 ms per turn, not 320
  });
});

describe("complete writes", () => {
  const canMount = process.platform === "linux" && process.getuid?.() === 0;
  it.skipIf(!canMount)("a write that does not fit on the disk fails (Linux as root)", async () => {
    const mnt = path.join(fx.dir(), "mnt");
    fs.mkdirsSync(mnt);
    execFileSync("mount", ["-t", "tmpfs", "-o", "size=1m", "tmpfs", mnt]);
    try {
      fs.writeFileSync(path.join(mnt, "fill"), Buffer.alloc(MiB - 16 * KiB));
      const sftp = await fx.openSftp(await login());
      const handle = await p.open(sftp, "/mnt/last.bin", "w");
      await expect(p.write(sftp, handle, Buffer.alloc(30000, 7), 0)).rejects.toThrow(/No space/);
      await p.close(sftp, handle);
    } finally {
      execFileSync("umount", ["-l", mnt]);
    }
  });

  it.skipIf(!procFdAvailable())(
    "a file named 'x (deleted)' is synced under its own name",
    async () => {
      const sftp = await fx.openSftp(await login());
      await p.writeFile(sftp, "/x (deleted)", "a");
      expect(fx.ownership.mock.calls.map((call) => path.basename(call[1]))).toEqual([
        "x (deleted)"
      ]);
    }
  );
});
