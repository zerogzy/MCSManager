// Fetch the restic binaries the daemon needs for instance backups.
//
// Version, file names and hashes come from
// daemon/src/service/backup/restic_release.json, the same file the daemon uses
// when it downloads a missing binary itself. The archive is verified before it
// is extracted and the binary before it is moved into place, so a mismatch
// leaves no file behind and exits non-zero.
//
// Usage:
//   node scripts/fetch-restic.mjs --out daemon/lib [--platform linux_x64,linux_arm64]
// Options:
//   --out <dir>        target directory (required), usually daemon/lib
//   --platform <list>  comma-separated platforms (default: the current one)
//   --release <file>   other release description (for tests)
//
// Needs `bzip2` on the PATH for the Linux files (they are .bz2); the Windows
// file is a .zip and is extracted here.

import { execFileSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { inflateRawSync } from "zlib";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BACKUP_DIR = path.join(REPO, "daemon/src/service/backup");
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_BINARY_BYTES = 200 * 1024 * 1024;

const args = new Map();
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i].startsWith("--")) args.set(process.argv[i].slice(2), process.argv[++i] ?? "");
}

function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}

function verify(label, data, expected) {
  const got = sha256(data);
  if (got !== expected) throw new Error(`${label}: expected sha256 ${expected}, got ${got}`);
}

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (attempt >= DOWNLOAD_ATTEMPTS) throw new Error(`${url}: ${error.message}`, { cause: error });
    }
  }
}

/** The only entry of a .zip archive, located through its central directory. */
function unzipSingleEntry(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || zip.readUInt16LE(end + 10) !== 1) throw new Error("unexpected zip layout");
  const central = zip.readUInt32LE(end + 16);
  const method = zip.readUInt16LE(central + 10);
  const size = zip.readUInt32LE(central + 20);
  const local = zip.readUInt32LE(central + 42);
  const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
  const data = zip.subarray(start, start + size);
  return method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_BINARY_BYTES });
}

function extract(file, archive) {
  if (file.endsWith(".zip")) return unzipSingleEntry(archive);
  return execFileSync("bzip2", ["-dc"], { input: archive, maxBuffer: MAX_BINARY_BYTES });
}

async function fetchPlatform(release, platform, outDir) {
  const entry = release.platforms[platform];
  if (!entry) {
    throw new Error(
      `restic is not available for ${platform} (known: ${Object.keys(release.platforms).join(", ")})`
    );
  }
  const name = `restic_${platform}${platform.startsWith("win32") ? ".exe" : ""}`;
  const target = path.join(outDir, name);
  if (fs.existsSync(target) && sha256(fs.readFileSync(target)) === entry.binarySha256) {
    fs.chmodSync(target, 0o755);
    console.log(`[fetch-restic] ${name} is already v${release.version}`);
    return;
  }
  const archive = await download(
    `https://github.com/restic/restic/releases/download/v${release.version}/${entry.file}`
  );
  verify(entry.file, archive, entry.archiveSha256);
  const binary = extract(entry.file, archive);
  verify(name, binary, entry.binarySha256);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, binary, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, target);
  console.log(`[fetch-restic] ${name} v${release.version} verified`);
}

try {
  if (!args.get("out")) throw new Error("missing --out <dir>");
  const outDir = path.resolve(args.get("out"));
  const release = JSON.parse(
    fs.readFileSync(args.get("release") || path.join(BACKUP_DIR, "restic_release.json"), "utf-8")
  );
  const platforms = (args.get("platform") || `${process.platform}_${process.arch}`)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  fs.mkdirSync(outDir, { recursive: true });
  await Promise.all(platforms.map((platform) => fetchPlatform(release, platform, outDir)));
  fs.copyFileSync(
    path.join(BACKUP_DIR, "restic-license.txt"),
    path.join(outDir, "restic-license.txt")
  );
} catch (error) {
  console.error(`[fetch-restic] ERROR: ${error.message}`);
  process.exitCode = 1;
}
