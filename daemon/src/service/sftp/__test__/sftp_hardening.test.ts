import { execFileSync, spawn, spawnSync } from "child_process";
import crypto from "crypto";
import { Dir } from "fs";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});

import { procFdAvailable } from "../../../tools/fd_path";
import {
  codeOf,
  createSftpFixture,
  INST_A,
  INST_B,
  p,
  SftpFixture
} from "../../../../test/harness/sftp";
import { utils } from "ssh2";

const { STATUS_CODE } = utils.sftp;

// Session resource limits and end of input (harden-sftp-server design D2, D3, D5, D12).

let fx: SftpFixture;

beforeEach(() => {
  fx = createSftpFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function session() {
  const password = await fx.issuePassword();
  const client = await fx.connect({ password });
  const sftp = await fx.openSftp(client);
  return { client, sftp, password };
}

/** Open descriptors of this process (Linux), to detect leaks. */
function openFdCount() {
  return fs.readdirSync("/proc/self/fd").length;
}

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("handle limit under pipelining (D2)", () => {
  it("500 opens sent without waiting yield at most 64 handles", async () => {
    const { client, sftp } = await session();
    fs.writeFileSync(path.join(fx.dir(), "h.txt"), "handle");
    const results = await Promise.all(
      Array.from({ length: 500 }, () => codeOf(p.open(sftp, "/h.txt", "r")))
    );
    expect(results.filter((r) => r === "ok").length).toBeLessThanOrEqual(64);
    expect(results.filter((r) => r === "ok").length).toBeGreaterThan(0);
    client.end();
  });

  it.skipIf(!procFdAvailable())(
    "opens finishing after the session ended leave no descriptor behind",
    async () => {
      const password = await fx.issuePassword();
      fs.writeFileSync(path.join(fx.dir(), "h.txt"), "handle");
      // Warm up so lazily opened descriptors (host key, logs) are not counted.
      const warm = await fx.connect({ password });
      warm.end();
      await settle(300);
      const before = openFdCount();
      for (let round = 0; round < 5; round++) {
        const client = await fx.connect({ password });
        const sftp = await fx.openSftp(client);
        for (let i = 0; i < 300; i++) sftp.open("/h.txt", "r", () => {});
        client.end();
        await fx.waitClose(client).catch(() => undefined);
      }
      await settle(1000);
      expect(openFdCount() - before).toBeLessThan(10);
    },
    30000
  );
});

describe("batched listings (D3, second review)", () => {
  const opendir = (s: any, dir: string) =>
    new Promise<Buffer>((res, rej) => s.opendir(dir, (e: any, h: Buffer) => (e ? rej(e) : res(h))));
  // One READDIR on a handle; null at the end of the listing (EOF status).
  const readdirOnce = (s: any, handle: Buffer) =>
    new Promise<any[] | null>((res, rej) =>
      s.readdir(handle, (e: any, list: any[]) =>
        e ? (e.code === STATUS_CODE.EOF ? res(null) : rej(e)) : res(list)
      )
    );

  it("lists a 20,000-entry directory completely, reading one batch per request", async () => {
    const { client, sftp } = await session();
    const dir = path.join(fx.dir(), "many");
    fs.mkdirsSync(dir);
    for (let i = 0; i < 20000; i++) fs.writeFileSync(path.join(dir, `f${i}`), "");
    const read = vi.spyOn(Dir.prototype, "read");
    const handle = await opendir(sftp, "/many");
    const first = await readdirOnce(sftp, handle);
    // The directory is read as it is listed, not up front.
    expect(first!.length).toBeLessThanOrEqual(128);
    expect(read.mock.calls.length).toBeLessThanOrEqual(129);
    const names = new Set(first!.map((entry) => entry.filename));
    let batches = 1;
    for (;;) {
      const list = await readdirOnce(sftp, handle);
      if (!list) break;
      expect(list.length).toBeLessThanOrEqual(128);
      list.forEach((entry) => names.add(entry.filename));
      batches++;
    }
    expect(names.size).toBe(20000);
    expect(batches).toBeGreaterThanOrEqual(Math.ceil(20000 / 128));
    await p.close(sftp, handle);
    client.end();
  }, 60000);

  it.skipIf(!procFdAvailable())(
    "directory handles release their descriptors at session end",
    async () => {
      const password = await fx.issuePassword();
      fs.mkdirsSync(path.join(fx.dir(), "d"));
      const warm = await fx.connect({ password });
      warm.end();
      await settle(300);
      const before = openFdCount();
      const client = await fx.connect({ password });
      const sftp = await fx.openSftp(client);
      for (let i = 0; i < 50; i++) await opendir(sftp, "/d");
      expect(openFdCount() - before).toBeGreaterThanOrEqual(50);
      client.end();
      await fx.waitClose(client).catch(() => undefined);
      await settle(1000);
      expect(openFdCount() - before).toBeLessThan(10);
    },
    30000
  );
});

describe("request flow control (D3)", () => {
  it("relies on ssh2 internals that still exist", () => {
    const { windowAdjust } = require("ssh2/lib/Channel.js");
    expect(typeof windowAdjust).toBe("function");
    const sftpSource = fs.readFileSync(require.resolve("ssh2/lib/protocol/SFTP.js"), "utf8");
    expect(sftpSource).toContain("this._buffer = [];");
    const serverSource = fs.readFileSync(require.resolve("ssh2/lib/server.js"), "utf8");
    expect(serverSource).toContain("if (channel.push(data) === false) {");
    expect(serverSource).toContain("channel._waitChanDrain = true;");
    // Second review: window overrun detection and the socket's write buffer.
    expect(serverSource).toContain("channel.incoming.window -= data.length;");
    expect(serverSource).toContain("this._sock = socket;");
    expect(sftpSource).toContain("this._client = client;");
  });

  it("a client that stops reading cannot make the daemon buffer its replies", async () => {
    const { client, sftp } = await session();
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), crypto.randomBytes(256 * 1024));
    const handle = await p.open(sftp, "/big.bin", "r");
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    // Stop reading replies, then send 20,000 READs of 32 KiB.
    (client as any)._sock.pause();
    if (global.gc) global.gc();
    const before = process.memoryUsage();
    const buf = Buffer.alloc(32 * 1024);
    for (let i = 0; i < 20000; i++) sftp.read(handle, buf, 0, buf.length, 0, () => {});
    // The daemon throttles (stops starting requests, stops the client's window)
    // and closes the session once the client queues more than 2048 requests.
    // A paused client socket does not notice the close, so watch the daemon log.
    const deadline = Date.now() + 8000;
    while (!fx.logs.some((line) => line.includes("queued requests")) && Date.now() < deadline) {
      await settle(50);
    }
    const after = process.memoryUsage();
    const grown = after.heapUsed + after.arrayBuffers - (before.heapUsed + before.arrayBuffers);
    expect(fx.logs.some((line) => line.includes("queued requests"))).toBe(true);
    expect(grown).toBeLessThan(96 * 1024 * 1024);
    (client as any)._sock.resume();
    const outcome = await Promise.race([
      closed.then(() => "closed"),
      settle(5000).then(() => "open")
    ]);
    expect(outcome).toBe("closed");
  }, 30000);

  it("pipelined transfers still complete byte-exact", async () => {
    const { client, sftp } = await session();
    const data = crypto.randomBytes(8 * 1024 * 1024);
    const localUp = path.join(fx.root, "up.bin");
    const localDown = path.join(fx.root, "down.bin");
    fs.writeFileSync(localUp, data);
    await new Promise<void>((resolve, reject) =>
      sftp.fastPut(localUp, "/up.bin", { concurrency: 64, chunkSize: 32768 }, (e: any) =>
        e ? reject(e) : resolve()
      )
    );
    expect(fs.readFileSync(path.join(fx.dir(), "up.bin")).equals(data)).toBe(true);
    await new Promise<void>((resolve, reject) =>
      sftp.fastGet("/up.bin", localDown, { concurrency: 64, chunkSize: 32768 }, (e: any) =>
        e ? reject(e) : resolve()
      )
    );
    expect(fs.readFileSync(localDown).equals(data)).toBe(true);
    client.end();
  }, 30000);
});

describe("flow control against hostile clients (D3, second review)", () => {
  const KiB = 1024;
  const MiB = 1024 * 1024;
  const flowOf = () => fx.server.flowStates()[0];
  const writeAll = (sftp: any, handle: Buffer, count: number, chunk: Buffer) =>
    Array.from(
      { length: count },
      (_, i) =>
        new Promise<string>((resolve) =>
          sftp.write(handle, chunk, 0, chunk.length, i * chunk.length, (e: any) =>
            resolve(e ? "error" : "ok")
          )
        )
    );

  it("a client that grants a huge window and stops reading cannot grow the socket buffer", async () => {
    const { client, sftp } = await session();
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), crypto.randomBytes(256 * KiB));
    const handle = await p.open(sftp, "/big.bin", "r");
    // Let the daemon send up to 2 GiB without waiting for window, then stop reading.
    (client as any)._protocol.channelWindowAdjust((sftp as any).outgoing.id, 2 ** 31);
    (client as any)._sock.pause();
    const buf = Buffer.alloc(32 * KiB);
    let answered = 0;
    // 1,500 READs (48 MiB of replies): fewer than the 2048 queued that close a session.
    for (let i = 0; i < 1500; i++) sftp.read(handle, buf, 0, buf.length, 0, () => answered++);
    await settle(2000);
    const state = flowOf();
    // Unsent replies stop new requests at 1 MiB; at most 64 running reads add 64 KiB each.
    expect(state.unsent).toBeLessThan(1 * MiB + 64 * 64 * KiB + 256 * KiB);
    // Measured independently of the unsent count: most READs were never started
    // (1 MiB of replies is 32 of them), so their replies were never buffered.
    expect(state.queued).toBeGreaterThan(1000);
    expect(fx.logs.some((line) => line.includes("session closed"))).toBe(false);
    (client as any)._sock.resume();
    for (let i = 0; i < 200 && answered < 1500; i++) await settle(50);
    expect(answered).toBe(1500);
    client.end();
  }, 30000);

  it("a client that sends more than its window is disconnected", async () => {
    fx.rates.upload = 1; // 64 KiB/s: writes pile up and the window is withheld
    const { client, sftp } = await session();
    const handle = await p.open(sftp, "/overrun.bin", "w");
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    // Pretend the daemon granted 2 GiB: the client then ignores the real window.
    (sftp as any).outgoing.window = 2 ** 31;
    writeAll(sftp, handle, 300, Buffer.alloc(32 * KiB));
    const outcome = await Promise.race([
      closed.then(() => "closed"),
      settle(10000).then(() => "open")
    ]);
    expect(outcome).toBe("closed");
    expect(fx.logs.some((line) => line.includes("more data than its window"))).toBe(true);
  }, 30000);

  it("slow writes keep the window withheld and the queued write data bounded", async () => {
    fx.rates.upload = 1;
    const { client, sftp } = await session();
    const handle = await p.open(sftp, "/slow.bin", "w");
    // Large WRITEs (some clients send 256 KiB): 48 of them stay below the 64
    // running requests, so only the write-data limit can stop the window.
    (sftp as any)._maxWriteLen = 200 * KiB;
    const chunk = crypto.randomBytes(200 * KiB);
    const writes = writeAll(sftp, handle, 48, chunk); // 9.4 MiB
    await settle(1500);
    const state = flowOf();
    // 4 MiB of write data stop the window; the client can add at most the 2 MiB it holds.
    expect(state.writeBytes).toBeLessThanOrEqual(4 * MiB + 2 * MiB + 200 * KiB);
    expect(state.writeBytes).toBeGreaterThan(1 * MiB);
    expect(state.window).toBeGreaterThanOrEqual(0);
    fx.rates.upload = 0;
    expect(new Set(await Promise.all(writes))).toEqual(new Set(["ok"]));
    await p.close(sftp, handle);
    const written = fs.readFileSync(path.join(fx.dir(), "slow.bin"));
    expect(written.length).toBe(48 * chunk.length);
    expect(written.subarray(47 * chunk.length).equals(chunk)).toBe(true);
    client.end();
  }, 30000);
});

describe("session and channel limits (D8)", () => {
  it("a stalled session of a user does not slow down that user's other sessions", async () => {
    const { client, sftp, password } = await session();
    fs.writeFileSync(path.join(fx.dir(), "big.bin"), crypto.randomBytes(256 * 1024));
    const handle = await p.open(sftp, "/big.bin", "r");
    (client as any)._protocol.channelWindowAdjust((sftp as any).outgoing.id, 2 ** 31);
    (client as any)._sock.pause();
    const buf = Buffer.alloc(32 * 1024);
    for (let i = 0; i < 1500; i++) sftp.read(handle, buf, 0, buf.length, 0, () => {});
    await settle(1000);
    expect(fx.server.flowStates()[0].queued).toBeGreaterThan(1000);
    const other = await fx.connect({ password });
    const otherSftp = await fx.openSftp(other);
    const started = Date.now();
    await p.writeFile(otherSftp, "/other.bin", Buffer.alloc(1024 * 1024));
    expect((await p.readFile(otherSftp, "/other.bin")).length).toBe(1024 * 1024);
    expect(Date.now() - started).toBeLessThan(3000);
    (client as any)._sock.destroy();
    other.end();
  }, 30000);

  it("counts a user's sessions across instances", async () => {
    fx = createSftpFixture({ limits: { maxSessionsPerUser: 3 } });
    fx.entitle(undefined, [INST_A, INST_B]);
    const password = await fx.issuePassword();
    const onB = { password, username: INST_B.slice(0, 8) };
    const held = [
      await fx.connect({ password }),
      await fx.connect({ password }),
      await fx.connect(onB)
    ];
    await expect(fx.connect(onB)).rejects.toBeTruthy();
    expect(fx.logs.some((line) => line.includes("too many sessions"))).toBe(true);
    held.forEach((client) => client.end());
  });

  it("refuses a fifth open session channel on one connection", async () => {
    const { client } = await session(); // the SFTP channel is the first
    const attempt = () =>
      new Promise<string>((resolve) =>
        client.exec("id", (error: any) => resolve(String(error?.message ?? "opened")))
      );
    // The ssh2 client keeps a channel open after its exec request was refused.
    for (let i = 0; i < 3; i++) expect(await attempt()).toMatch(/Unable to exec/);
    expect(await attempt()).toMatch(/Channel open failure/);
    client.end();
  });
});

describe("end of input (D5)", () => {
  it("the server closes the SFTP channel when the client ends its input", async () => {
    const { client, sftp } = await session();
    const channelClosed = new Promise<void>((resolve) => {
      sftp.once("close", () => resolve());
      sftp.once("end", () => resolve());
    });
    // Half-close: send CHANNEL_EOF only (what OpenSSH sftp does at the end of a batch).
    (sftp as any)._protocol.channelEOF((sftp as any).outgoing.id);
    const outcome = await Promise.race([
      channelClosed.then(() => "closed"),
      settle(3000).then(() => "open")
    ]);
    expect(outcome).toBe("closed");
    client.end();
  });

  const sftpBinary =
    process.platform !== "win32" &&
    spawnSync("sh", ["-c", "command -v sftp"], { encoding: "utf8" }).stdout.trim();

  it.skipIf(!sftpBinary)(
    "the real OpenSSH sftp client finishes a batch and exits",
    async () => {
      const password = await fx.issuePassword("openssh-batch-password");
      const work = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-openssh-"));
      try {
        const askpass = path.join(work, "askpass.sh");
        fs.writeFileSync(askpass, '#!/bin/sh\nprintf "%s\\n" "$MCSM_TEST_SFTP_PASSWORD"\n', {
          mode: 0o700
        });
        const payload = crypto.randomBytes(300 * 1024);
        fs.writeFileSync(path.join(work, "up.bin"), payload);
        const batch = path.join(work, "batch.txt");
        fs.writeFileSync(
          batch,
          [
            `put ${path.join(work, "up.bin")} /up.bin`,
            `get /up.bin ${path.join(work, "down.bin")}`,
            "ls /"
          ].join("\n") + "\n"
        );
        const child = spawn(
          sftpBinary as string,
          [
            "-oBatchMode=no",
            "-oStrictHostKeyChecking=no",
            "-oUserKnownHostsFile=/dev/null",
            "-oPreferredAuthentications=password",
            "-P",
            String(fx.port()),
            "-b",
            batch,
            `${INST_A.slice(0, 8)}@127.0.0.1`
          ],
          {
            env: {
              ...process.env,
              SSH_ASKPASS: askpass,
              SSH_ASKPASS_REQUIRE: "force",
              DISPLAY: process.env.DISPLAY || ":0",
              MCSM_TEST_SFTP_PASSWORD: password
            },
            stdio: ["ignore", "pipe", "pipe"],
            detached: true
          }
        );
        let stderr = "";
        child.stderr.on("data", (d) => (stderr += d));
        const exit = await Promise.race([
          new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code))),
          settle(15000).then(() => "timeout" as const)
        ]);
        if (exit === "timeout") child.kill("SIGKILL");
        expect(exit, stderr).toBe(0);
        expect(fs.readFileSync(path.join(work, "down.bin")).equals(payload)).toBe(true);
        expect(fs.readFileSync(path.join(fx.dir(), "up.bin")).equals(payload)).toBe(true);
      } finally {
        fs.removeSync(work);
      }
    },
    30000
  );
});

describe("rename across a real mount point (design D12, Linux as root)", () => {
  const canMount =
    process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0;

  it.skipIf(!canMount)(
    "moves files and trees out of and into a mounted directory",
    async () => {
      const mnt = path.join(fx.dir(), "mnt");
      fs.mkdirsSync(mnt);
      execFileSync("mount", ["-t", "tmpfs", "-o", "size=16m", "tmpfs", mnt]);
      try {
        const data = crypto.randomBytes(2 * 1024 * 1024 + 7);
        fs.writeFileSync(path.join(mnt, "a.bin"), data);
        fs.chmodSync(path.join(mnt, "a.bin"), 0o640);
        fs.chownSync(path.join(mnt, "a.bin"), 65534, 65534);
        fs.utimesSync(path.join(mnt, "a.bin"), 1_000_000, 1_000_000);
        fs.mkdirsSync(path.join(mnt, "tree", "sub"));
        fs.writeFileSync(path.join(mnt, "tree", "sub", "f.txt"), "nested");
        fs.symlinkSync("sub/f.txt", path.join(mnt, "tree", "link"));
        const { client, sftp } = await session();

        await p.rename(sftp, "/mnt/a.bin", "/a.bin");
        const moved = fs.statSync(path.join(fx.dir(), "a.bin"));
        expect(fs.readFileSync(path.join(fx.dir(), "a.bin")).equals(data)).toBe(true);
        expect(moved.mode & 0o777).toBe(0o640);
        expect([moved.uid, moved.gid]).toEqual([65534, 65534]);
        expect(Math.floor(moved.mtimeMs / 1000)).toBe(1_000_000);
        expect(fs.existsSync(path.join(mnt, "a.bin"))).toBe(false);

        await p.rename(sftp, "/mnt/tree", "/tree");
        expect(fs.readFileSync(path.join(fx.dir(), "tree", "sub", "f.txt"), "utf8")).toBe("nested");
        expect(fs.readlinkSync(path.join(fx.dir(), "tree", "link"))).toBe("sub/f.txt");
        expect(fs.existsSync(path.join(mnt, "tree"))).toBe(false);

        // And back into the mount.
        await p.rename(sftp, "/tree", "/mnt/back");
        expect(fs.readFileSync(path.join(mnt, "back", "sub", "f.txt"), "utf8")).toBe("nested");
        expect(fs.existsSync(path.join(fx.dir(), "tree"))).toBe(false);
        client.end();
      } finally {
        execFileSync("umount", ["-l", mnt]);
      }
    },
    30000
  );
});

describe("limits of a move across a real mount point (design D12 second review, Linux as root)", () => {
  const canMount =
    process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0;
  const MiB = 1024 * 1024;

  /** Mount a tmpfs at `dir` for the duration of `fn`. */
  async function withTmpfs(dir: string, size: string, fn: () => Promise<void>) {
    fs.mkdirsSync(dir);
    execFileSync("mount", ["-t", "tmpfs", "-o", `size=${size}`, "tmpfs", dir]);
    try {
      await fn();
    } finally {
      execFileSync("umount", ["-l", dir]);
    }
  }

  it.skipIf(!canMount)(
    "refuses a 1,500-deep tree and a move into a mount below itself without copying",
    async () => {
      const data = path.join(fx.dir(), "data");
      const mnt = path.join(data, "mnt");
      fs.mkdirsSync(data);
      await withTmpfs(mnt, "16m", async () => {
        let deep = path.join(mnt, "deep");
        for (let i = 0; i < 1500; i++) deep = path.join(deep, "d");
        fs.mkdirsSync(deep);
        const { client, sftp } = await session();
        const before = openFdCount();
        expect(await codeOf(p.rename(sftp, "/data/mnt/deep", "/deep"))).toBe(STATUS_CODE.FAILURE);
        expect(fs.existsSync(path.join(fx.dir(), "deep"))).toBe(false);
        expect(openFdCount() - before).toBeLessThan(10);
        fs.writeFileSync(path.join(data, "f.txt"), "x");
        expect(await codeOf(p.rename(sftp, "/data", "/data/mnt/data"))).toBe(STATUS_CODE.FAILURE);
        expect(fs.existsSync(path.join(mnt, "data"))).toBe(false);
        expect(fs.readFileSync(path.join(data, "f.txt"), "utf8")).toBe("x");
        client.end();
      });
    },
    60000
  );

  it.skipIf(!canMount)(
    "a disconnect during a large copy rolls it back",
    async () => {
      const mnt = path.join(fx.dir(), "mnt");
      await withTmpfs(mnt, "256m", async () => {
        fs.mkdirsSync(path.join(mnt, "many"));
        for (let i = 0; i < 20000; i++) fs.writeFileSync(path.join(mnt, "many", `f${i}`), "x");
        const { client, sftp } = await session();
        sftp.rename("/mnt/many", "/many", () => {});
        await settle(300);
        expect(fs.existsSync(path.join(fx.dir(), "many"))).toBe(true); // copying
        client.end();
        for (let i = 0; i < 200 && fs.existsSync(path.join(fx.dir(), "many")); i++) {
          await settle(50);
        }
        expect(fs.existsSync(path.join(fx.dir(), "many"))).toBe(false);
        expect(fs.readdirSync(path.join(mnt, "many")).length).toBe(20000);
      });
    },
    60000
  );

  it.skipIf(!canMount)(
    "eight concurrent deep moves hold a bounded number of descriptors",
    async () => {
      const mnt = path.join(fx.dir(), "mnt");
      await withTmpfs(mnt, "64m", async () => {
        for (let n = 0; n < 8; n++) {
          let deep = path.join(mnt, `t${n}`);
          for (let i = 0; i < 60; i++) deep = path.join(deep, "d");
          fs.mkdirsSync(deep);
          for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(deep, `f${i}`), "x");
        }
        const sessions = await Promise.all(Array.from({ length: 8 }, () => session()));
        const before = openFdCount();
        let peak = before;
        let running = true;
        const sampler = (async () => {
          while (running) {
            peak = Math.max(peak, openFdCount());
            await settle(2);
          }
        })();
        const results = await Promise.all(
          sessions.map(({ sftp }, n) => codeOf(p.rename(sftp, `/mnt/t${n}`, `/t${n}`)))
        );
        running = false;
        await sampler;
        expect(results).toEqual(Array(8).fill("ok"));
        // Two copies at a time, two descriptors per level of 61: about 250.
        expect(peak - before).toBeLessThan(300);
        sessions.forEach(({ client }) => client.end());
      });
    },
    120000
  );
});
