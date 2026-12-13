import { execFileSync, spawn, spawnSync } from "child_process";
import crypto from "crypto";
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
import { codeOf, createSftpFixture, INST_A, p, SftpFixture } from "../../../../test/harness/sftp";
import { SftpQuota } from "../quota";

// Session resource limits and end of input (harden-sftp-server design D2, D3, D5, D9).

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

describe("request flow control (D3)", () => {
  it("relies on ssh2 internals that still exist", () => {
    const { windowAdjust } = require("ssh2/lib/Channel.js");
    expect(typeof windowAdjust).toBe("function");
    const sftpSource = fs.readFileSync(require.resolve("ssh2/lib/protocol/SFTP.js"), "utf8");
    expect(sftpSource).toContain("this._buffer = [];");
    const serverSource = fs.readFileSync(require.resolve("ssh2/lib/server.js"), "utf8");
    expect(serverSource).toContain("if (channel.push(data) === false) {");
    expect(serverSource).toContain("channel._waitChanDrain = true;");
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

describe("quota between measurements (D9)", () => {
  const MiB = 1024 * 1024;

  it("counts bytes added since the last measurement and resets on a new one", () => {
    const instance = { info: { storageUsage: 90 * MiB, storageLimit: 100 * MiB } };
    const quota = new SftpQuota(instance);
    quota.check(10 * MiB);
    quota.add(10 * MiB);
    expect(() => quota.check(1)).toThrow("Disk quota exceeded");
    expect(() => quota.check()).toThrow("Disk quota exceeded");
    instance.info.storageUsage = 95 * MiB; // a new measurement
    expect(quota.pending()).toBe(0);
    expect(() => quota.check(5 * MiB)).not.toThrow();
  });

  it("an upload crossing the remaining space fails with the quota message", async () => {
    const { client, sftp } = await session();
    fx.instances.get(INST_A)!.info = { storageUsage: 0, storageLimit: 10 * MiB };
    const handle = await p.open(sftp, "/fill.bin", "w");
    const chunk = Buffer.alloc(MiB, 1);
    let failure: any;
    for (let i = 0; i < 11 && !failure; i++) {
      await p.write(sftp, handle, chunk, i * MiB).catch((e) => (failure = e));
    }
    await p.close(sftp, handle);
    expect(failure?.message).toContain("Disk quota exceeded");
    expect(fs.statSync(path.join(fx.dir(), "fill.bin")).size).toBeLessThanOrEqual(10 * MiB);
    client.end();
  });

  it("a write far past the end counts the whole growth", async () => {
    const { client, sftp } = await session();
    fx.instances.get(INST_A)!.info = { storageUsage: 0, storageLimit: 10 * MiB };
    const handle = await p.open(sftp, "/sparse.bin", "w");
    const error = await p.write(sftp, handle, Buffer.from("x"), 20 * MiB).catch((e) => e);
    await p.close(sftp, handle);
    expect(error?.message).toContain("Disk quota exceeded");
    expect(fs.statSync(path.join(fx.dir(), "sparse.bin")).size).toBe(0);
    client.end();
  });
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
