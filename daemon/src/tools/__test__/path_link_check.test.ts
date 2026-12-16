import { execFileSync } from "child_process";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resolvePhysicalPath } from "../path_link_check";

// resolvePhysicalPath must mirror kernel path resolution: symbolic links are
// expanded in place, so a '..' AFTER a link applies to the directory the link
// resolved to. path.resolve()/path.normalize() collapse '..' textually and
// never observe the link — that difference is the containment-check bug
// (raw-value-vs-lexical-bounds-check).

const sandbox = {
  root: "",
  ws: "",
  outside: ""
};

// dir links: junctions work unprivileged on win32, dir symlinks elsewhere.
let linkOk = false;
// relative-target links need real symlinks (junction targets are absolutized).
let relLinkOk = false;

beforeAll(() => {
  sandbox.root = fs.mkdtempSync(path.join(os.tmpdir(), "mcs-phys-"));
  sandbox.ws = path.join(sandbox.root, "ws");
  sandbox.outside = path.join(sandbox.root, "outside");
  fs.mkdirSync(path.join(sandbox.ws, "sub"), { recursive: true });
  fs.mkdirSync(path.join(sandbox.outside, "deep"), { recursive: true });
  fs.writeFileSync(path.join(sandbox.ws, "plain.txt"), "PLAIN");
  fs.writeFileSync(path.join(sandbox.outside, "secret.txt"), "OUTSIDE");

  try {
    fs.symlinkSync(
      sandbox.outside,
      path.join(sandbox.ws, "link"),
      process.platform === "win32" ? "junction" : "dir"
    );
    linkOk = true;
  } catch {
    linkOk = false;
  }

  try {
    fs.symlinkSync(path.join("..", "outside"), path.join(sandbox.ws, "rellink"), "dir");
    relLinkOk = true;
  } catch {
    relLinkOk = false;
  }

  try {
    // self-referential link: a guaranteed cycle
    fs.symlinkSync(
      path.join(sandbox.ws, "loop"),
      path.join(sandbox.ws, "loop"),
      process.platform === "win32" ? "junction" : "dir"
    );
  } catch {
    linkOk = linkOk && false;
  }
});

afterAll(() => {
  if (sandbox.root) fs.removeSync(sandbox.root);
});

// path.join() would collapse '..' lexically and hide the physical semantics;
// only raw concatenation preserves the shape a client can send.
const raw = (...segs: string[]) => [sandbox.ws, ...segs].join(path.sep);

describe("resolvePhysicalPath: kernel-style physical resolution", () => {
  it("returns the path unchanged when no symbolic links are involved", () => {
    const plain = path.join(sandbox.ws, "plain.txt");
    expect(resolvePhysicalPath(plain)).toBe(plain);
  });

  it("keeps non-existent tail segments so callers can create files", () => {
    const pending = path.join(sandbox.ws, "nope", "deep", "file.txt");
    expect(resolvePhysicalPath(pending)).toBe(pending);
  });

  it("returns null for relative input (fail closed)", () => {
    expect(resolvePhysicalPath(path.join("relative", "path"))).toBeNull();
  });

  it("resolves an absolute directory link in place", () => {
    if (!linkOk) return;
    expect(resolvePhysicalPath(raw("link", "secret.txt"))).toBe(
      path.join(sandbox.outside, "secret.txt")
    );
  });

  it("applies '..' after a link to the link target's parent, not the link's", () => {
    if (!linkOk) return;
    // '<ws>/link/../marker.txt' physically means '<root>/marker.txt' because
    // link resolves to '<root>/outside' first — NOT '<ws>/marker.txt'.
    expect(resolvePhysicalPath(raw("link", "..", "marker.txt"))).toBe(
      path.join(sandbox.root, "marker.txt")
    );
  });

  it("resolves a relative link target against the link's own directory", () => {
    if (!relLinkOk) return;
    expect(resolvePhysicalPath(raw("rellink", "secret.txt"))).toBe(
      path.join(sandbox.outside, "secret.txt")
    );
    expect(resolvePhysicalPath(raw("rellink", "..", "marker.txt"))).toBe(
      path.join(sandbox.root, "marker.txt")
    );
  });

  it("returns null on a cyclic link chain (fail closed)", () => {
    if (!linkOk) return;
    expect(resolvePhysicalPath(path.join(sandbox.ws, "loop"))).toBeNull();
    expect(resolvePhysicalPath(path.join(sandbox.ws, "loop", "x.txt"))).toBeNull();
  });

  it("clamps '..' at the filesystem root", () => {
    const root = path.parse(sandbox.root).root;
    const rawBeyondRoot = root + ".." + path.sep + "marker.txt";
    expect(resolvePhysicalPath(rawBeyondRoot)).toBe(path.join(root, "marker.txt"));
  });

  it("still sees a link after leaving a missing directory with '..'", () => {
    if (!linkOk) return;
    expect(resolvePhysicalPath(raw("nope", "deep", "..", "..", "link", "secret.txt"))).toBe(
      path.join(sandbox.outside, "secret.txt")
    );
    // Deeper than the missing directory was.
    const type = process.platform === "win32" ? "junction" : "dir";
    fs.symlinkSync(sandbox.outside, path.join(sandbox.ws, "sub", "inner"), type);
    expect(resolvePhysicalPath(raw("nope", "..", "sub", "inner", "secret.txt"))).toBe(
      path.join(sandbox.outside, "secret.txt")
    );
  });

  it.skipIf(process.platform !== "linux")(
    "refuses a link that lies beyond the longest path the system can look up",
    () => {
      // <ws>/deep/<200 bytes>/... 25 times, built step by step: 5,000 bytes.
      const cwd = process.cwd();
      const name = "d".repeat(200);
      try {
        fs.mkdirSync(path.join(sandbox.ws, "deep"));
        process.chdir(path.join(sandbox.ws, "deep"));
        for (let i = 0; i < 25; i++) {
          fs.mkdirSync(name);
          process.chdir(name);
        }
        fs.symlinkSync(sandbox.outside, "out");
      } finally {
        process.chdir(cwd);
      }
      const half = (n: number) => new Array(n).fill(name).join(path.sep);
      // deep/…(12)/mid leads to the first half, mid/…(13)/out to the link.
      fs.symlinkSync(path.join(sandbox.ws, "deep", half(12)), path.join(sandbox.ws, "mid"), "dir");
      const short = raw("mid", half(13), "out");
      expect(fs.readFileSync(path.join(short, "secret.txt"), "utf8")).toBe("OUTSIDE");
      expect(resolvePhysicalPath(path.join(short, "secret.txt"))).toBeNull();
      // Node cannot remove paths this long.
      execFileSync("rm", ["-rf", path.join(sandbox.ws, "deep")]);
    }
  );

  it("walks a chain of absolute links without rebuilding the path each time", () => {
    if (!relLinkOk) return;
    for (let i = 0; i < 38; i++) {
      fs.symlinkSync(raw(i === 37 ? "gone" : `k${i + 1}`), path.join(sandbox.ws, `k${i}`), "dir");
    }
    const join = vi.spyOn(path, "join");
    expect(resolvePhysicalPath(raw("k0", "x"))).toBe([sandbox.ws, "gone", "x"].join(path.sep));
    expect(join).toHaveBeenCalledTimes(1);
    join.mockRestore();
  });

  it("looks nothing up below a missing directory", () => {
    const lstat = vi.spyOn(fs, "lstatSync");
    const missing = raw("nope", ...new Array(500).fill("a"));
    expect(resolvePhysicalPath(missing)).toBe(missing);
    expect(lstat.mock.calls.length).toBeLessThan(30);
    lstat.mockRestore();
  });

  it("returns null beyond 1,000 components, expanded links included (fail closed)", () => {
    expect(resolvePhysicalPath(raw(...new Array(1001).fill("a")))).toBeNull();
    if (!relLinkOk) return;
    const target = new Array(150).fill("sub" + path.sep + "..").join(path.sep);
    fs.symlinkSync(target, path.join(sandbox.ws, "wider"), "dir");
    expect(resolvePhysicalPath(raw("wider", "plain.txt"))).toBe(raw("plain.txt"));
    expect(resolvePhysicalPath(raw("wider", "wider", "wider", "wider", "plain.txt"))).toBeNull();
  });
});
