import fs from "fs";
import os from "os";
import path from "path";
import { create, extract } from "tar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// java_manager/download unpacks a JDK .tar.gz with
//   extract({ file, cwd: javaPath, strip: 1 })
// This drives that exact call on a real archive laid out like a JDK download
// (one top-level directory), so a tar upgrade that changes it fails here.

let root: string;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-tar-"));
  const src = path.join(root, "src");
  fs.mkdirSync(path.join(src, "zulu21-jdk", "bin"), { recursive: true });
  fs.mkdirSync(path.join(src, "zulu21-jdk", "lib", "server"), { recursive: true });
  fs.writeFileSync(path.join(src, "zulu21-jdk", "bin", "java"), "#!/bin/sh\necho java\n", { mode: 0o755 });
  fs.writeFileSync(path.join(src, "zulu21-jdk", "lib", "server", "libjvm.so"), Buffer.alloc(4096, 7));
  fs.writeFileSync(path.join(src, "zulu21-jdk", "release"), 'JAVA_VERSION="21"\n');
  await create({ file: path.join(root, "jdk.tar.gz"), gzip: true, cwd: src }, ["zulu21-jdk"]);
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("tar extract as used by java_manager/download", () => {
  it("unpacks a .tar.gz into cwd, stripping the top-level directory", async () => {
    const javaPath = path.join(root, "JavaData", "zulu_21");
    fs.mkdirSync(javaPath, { recursive: true });

    await extract({ file: path.join(root, "jdk.tar.gz"), cwd: javaPath, strip: 1 });

    expect(fs.readdirSync(javaPath).sort()).toEqual(["bin", "lib", "release"]);
    expect(fs.readFileSync(path.join(javaPath, "release"), "utf8")).toBe('JAVA_VERSION="21"\n');
    expect(fs.readFileSync(path.join(javaPath, "bin", "java"), "utf8")).toBe("#!/bin/sh\necho java\n");
    expect(fs.statSync(path.join(javaPath, "lib", "server", "libjvm.so")).size).toBe(4096);
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(javaPath, "bin", "java")).mode & 0o111).not.toBe(0);
    }
  });
});
