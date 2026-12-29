// Fetch the hiding component (daemon/native/hide-hardware) for release builds.
//
// Version and hash come from
// daemon/src/service/hide_hardware/component_release.json, the same file the
// daemon uses when it downloads a missing component itself. The file is verified
// before it is moved into place, so a mismatch leaves no file behind and exits
// non-zero.
//
// Usage:
//   node scripts/fetch-hide-hardware.mjs --out <dir>
//       Download, verify and place the component and its license text.
//   node scripts/fetch-hide-hardware.mjs --record <file> [--out <dir>]
//       Write the version, size and hash of a component built from the current
//       sources into component_release.json. With --out also place it there. CI
//       uses this to test sources that are not published yet.
//   node scripts/fetch-hide-hardware.mjs --check-sources [--published]
//       Fail when the sources changed but VERSION did not. With --published fail
//       also when the recorded component is not the one of the current sources.
// Options:
//   --release <file>    other release description (for tests)
//   --sources <dir>     other source directory (for tests)
//   --base-url <url>    other download address (for tests)

import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { parseArgs } from "util";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "hide_hardware_linux_x64";
const DOWNLOAD_ATTEMPTS = 3;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;

const { values: args } = parseArgs({
  options: {
    out: { type: "string" },
    record: { type: "string" },
    "check-sources": { type: "boolean" },
    published: { type: "boolean" },
    release: {
      type: "string",
      default: path.join(REPO, "daemon/src/service/hide_hardware/component_release.json")
    },
    sources: { type: "string", default: path.join(REPO, "daemon/native/hide-hardware") },
    "base-url": { type: "string" }
  }
});

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const readVersion = () => fs.readFileSync(path.join(args.sources, "VERSION"), "utf-8").trim();
const readRelease = () => JSON.parse(fs.readFileSync(args.release, "utf-8"));

/** One hash over everything that decides what the binary is, whatever the line endings. */
function hashSources() {
  const names = ["Dockerfile", "Makefile", "build.sh", "deps.sha256"].concat(
    fs
      .readdirSync(path.join(args.sources, "src"))
      .sort()
      .map((name) => `src/${name}`)
  );
  const hash = createHash("sha256");
  for (const name of names) {
    const text = fs.readFileSync(path.join(args.sources, name), "utf-8").replaceAll("\r\n", "\n");
    hash.update(`${name}\0${text}\0`);
  }
  return hash.digest("hex");
}

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (error) {
      if (attempt >= DOWNLOAD_ATTEMPTS)
        throw new Error(`${url}: ${error.message}`, { cause: error });
    }
  }
}

function place(binary) {
  fs.mkdirSync(args.out, { recursive: true });
  const target = path.join(args.out, FILE);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, binary, { mode: 0o755 });
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, target);
  fs.writeFileSync(
    path.join(args.out, "hide-hardware-license.txt"),
    ["NOTICE", "LICENSE"].map((n) => fs.readFileSync(path.join(args.sources, n), "utf-8")).join("")
  );
}

function record(file) {
  const binary = fs.readFileSync(file);
  const release = {
    version: readVersion(),
    file: FILE,
    size: binary.length,
    sha256: sha256(binary),
    sources: hashSources()
  };
  fs.writeFileSync(args.release, JSON.stringify(release, null, 2) + "\n");
  if (args.out) place(binary);
  console.log(`[fetch-hide-hardware] recorded v${release.version} ${release.sha256}`);
}

function checkSources() {
  const release = readRelease();
  const version = readVersion();
  const same = hashSources() === release.sources;
  if (!same && version === release.version) {
    throw new Error(`the sources changed since v${version}: raise VERSION`);
  }
  if (args.published && (!same || version !== release.version)) {
    throw new Error(`v${version} of the sources is not published and recorded yet`);
  }
  console.log(`[fetch-hide-hardware] sources v${version}, recorded v${release.version}`);
}

async function fetchComponent() {
  const release = readRelease();
  const target = path.join(args.out, FILE);
  let binary = fs.existsSync(target) ? fs.readFileSync(target) : undefined;
  if (!binary || sha256(binary) !== release.sha256) {
    const base =
      args["base-url"] ??
      `https://github.com/zerogzy/MCSManager/releases/download/hide-hardware-v${release.version}`;
    binary = await download(`${base}/${release.file}`);
    const got = sha256(binary);
    if (got !== release.sha256) {
      throw new Error(`${release.file}: expected sha256 ${release.sha256}, got ${got}`);
    }
  }
  place(binary);
  console.log(`[fetch-hide-hardware] ${FILE} v${release.version} verified`);
}

try {
  if (args.record) record(args.record);
  else if (args["check-sources"]) checkSources();
  else if (args.out) await fetchComponent();
  else throw new Error("missing --out <dir>");
} catch (error) {
  console.error(`[fetch-hide-hardware] ERROR: ${error.message}`);
  process.exitCode = 1;
}
