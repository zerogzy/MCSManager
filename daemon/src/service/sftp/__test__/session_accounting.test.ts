import fs from "fs-extra";
import path from "path";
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
  createSftpFixture,
  hashOf,
  INST_A,
  p,
  SftpFixture,
  USER
} from "../../../../test/harness/sftp";
import { SftpSessionStats } from "../session_stats";

let fx: SftpFixture;
afterEach(async () => {
  await fx?.cleanup();
});

async function waitFor(check: () => boolean, ms = 3000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("SftpSessionStats", () => {
  it("counts files and bytes", () => {
    const stats = new SftpSessionStats(
      { userUuid: "u", userName: "n", instanceUuid: "i", passwordHash: Buffer.alloc(32) },
      "1.2.3.4",
      1000
    );
    expect(stats.hasActivity()).toBe(false);
    stats.addUploadBytes(10);
    stats.fileUploaded();
    stats.addDownloadBytes(5);
    stats.fileDownloaded();
    stats.deleted();
    stats.renamed();
    expect(stats.summary(4000)).toEqual({
      userUuid: "u",
      userName: "n",
      instanceUuid: "i",
      address: "1.2.3.4",
      startedAt: 1000,
      endedAt: 4000,
      uploads: 1,
      uploadBytes: 10,
      downloads: 1,
      downloadBytes: 5,
      deletions: 1,
      renames: 1
    });
  });
});

describe("session summary and daemon log", () => {
  it("summarizes 3 uploads, 1 download, 1 deletion and 1 rename when the session ends", async () => {
    fx = createSftpFixture();
    fx.entitle();
    const password = await fx.issuePassword("very-secret-password-123");
    fs.writeFileSync(path.join(fx.dir(), "dl.txt"), "download-me");
    const client = await fx.connect({ password });
    const sftp = await fx.openSftp(client);
    await p.writeFile(sftp, "/1.txt", "one");
    await p.writeFile(sftp, "/2.txt", "two");
    await p.writeFile(sftp, "/3.txt", "three");
    await p.readFile(sftp, "/dl.txt");
    await p.unlink(sftp, "/1.txt");
    await p.rename(sftp, "/2.txt", "/two.txt");
    client.end();
    await waitFor(() => fx.summaries.length === 1);
    expect(fx.summaries[0]).toMatchObject({
      userUuid: USER,
      userName: "alice",
      instanceUuid: INST_A,
      uploads: 3,
      uploadBytes: 11,
      downloads: 1,
      downloadBytes: 11,
      deletions: 1,
      renames: 1
    });
    expect(fx.summaries[0].address).toMatch(/127\.0\.0\.1/);
    const log = fx.logs.join("\n");
    expect(log).toContain("SFTP login user=alice");
    expect(log).toContain("rename /2.txt -> /two.txt");
    expect(log).toContain("delete /1.txt");
    expect(log).toContain("write /3.txt");
    expect(log).toContain("SFTP logout");
    expect(log).not.toContain(password);
    expect(log).not.toContain(hashOf(password));
    expect(JSON.stringify(fx.summaries[0])).not.toContain(hashOf(password));
  });
});
