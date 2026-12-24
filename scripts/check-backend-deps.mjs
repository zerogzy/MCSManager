// Dependency and bundle check for the backend packages (common, daemon, panel).
//
//   node scripts/check-backend-deps.mjs                 range check only
//   node scripts/check-backend-deps.mjs --bundle        + the release bundles build.sh writes
//                                                         (production-code/daemon/app.js, production-code/web/app.js)
//   node scripts/check-backend-deps.mjs --bundle=apps   + the BUNDLE=1 app builds
//                                                         (daemon/production/app.js, panel/production/app.js)
//
// Range check: every package in the "dependencies" of common/package.json must
// be listed in the "dependencies" of daemon/package.json and panel/package.json
// with the identical range. The webpack configs resolve the imports of
// common/src from the app's own node_modules, so the app must install them.
//
// knip exemption check: knip attributes the imports of common/src to common, so
// a dependency an app declares only for common needs another reference in the
// app. That is "resolve.dedupe" in the app's vitest.config.mts, which lists
// common's runtime dependencies and which knip counts as used; no exemption is
// needed and knip.json has none. Should an app's "ignoreDependencies" be used
// again, every entry must be a runtime dependency of common, or this check
// fails.
//
// Bundle check: lists every package bundled from more than one folder (version,
// folder, what requires it) without failing; upstream version ranges keep some
// of those. Fails when a bundle contains a module from common/node_modules (a
// second copy of a shared package) or when a bundle file is missing.
//
// Plain Node, no dependencies: it also runs after a root-only install.
// Exit code: 0 when every check that ran passed, 1 otherwise.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APPS = ["daemon", "panel"];
const BUNDLES = {
  release: { daemon: "production-code/daemon/app.js", panel: "production-code/web/app.js" },
  apps: { daemon: "daemon/production/app.js", panel: "panel/production/app.js" }
};

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
}

function parseArgs(argv) {
  let bundle = null;
  for (const arg of argv) {
    if (arg === "--bundle" || arg === "--bundle=release") bundle = "release";
    else if (arg === "--bundle=apps") bundle = "apps";
    else {
      console.error(`Unknown argument: ${arg}`);
      console.error("Usage: node scripts/check-backend-deps.mjs [--bundle | --bundle=apps]");
      process.exit(2);
    }
  }
  return { bundle };
}

// ---------------------------------------------------------------- ranges ---

function checkRanges() {
  const common = readJson("common/package.json").dependencies ?? {};
  const problems = [];
  for (const app of APPS) {
    const deps = readJson(`${app}/package.json`).dependencies ?? {};
    for (const [name, range] of Object.entries(common)) {
      if (!(name in deps)) {
        problems.push(
          `${app}/package.json: "${name}" is missing from dependencies (common/package.json: "${range}")`
        );
      } else if (deps[name] !== range) {
        problems.push(
          `${app}/package.json: "${name}" is "${deps[name]}", common/package.json has "${range}"`
        );
      }
    }
  }
  console.log(`Range check: ${Object.keys(common).length} runtime dependencies of common, apps ${APPS.join(", ")}`);
  if (problems.length === 0) {
    console.log("  ok: both apps declare them with identical ranges");
    return true;
  }
  for (const p of problems) console.log(`  FAIL ${p}`);
  return false;
}

// ------------------------------------------------------- knip exemptions ---

function checkKnipExemptions() {
  const common = readJson("common/package.json").dependencies ?? {};
  const workspaces = readJson("knip.json").workspaces ?? {};
  const problems = [];
  let count = 0;
  for (const app of APPS) {
    for (const name of workspaces[app]?.ignoreDependencies ?? []) {
      count++;
      if (!(name in common)) {
        problems.push(
          `knip.json: workspaces.${app}.ignoreDependencies lists "${name}", which is not a runtime dependency of common; remove the entry (and the dependency from ${app}/package.json if ${app} does not import it itself)`
        );
      }
    }
  }
  console.log(`knip exemption check: ${count} ignoreDependencies entries of ${APPS.join(", ")}`);
  if (problems.length === 0) {
    console.log("  ok: every entry is a runtime dependency of common");
    return true;
  }
  for (const p of problems) console.log(`  FAIL ${p}`);
  return false;
}

// ---------------------------------------------------------------- bundles ---

const MODULE_HEADER = /^\/\*\*\*\/ "([^"]+)"$/gm;

// "./node_modules/a/node_modules/@s/b/lib/x.js" -> { dir: "./node_modules/a/node_modules/@s/b", name: "@s/b" }
function packageOf(moduleId) {
  const marker = "node_modules/";
  const at = moduleId.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = moduleId.slice(at + marker.length).split("/");
  const name = rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0];
  return { dir: moduleId.slice(0, at + marker.length) + name, name };
}

function ownerOf(moduleId) {
  const pkg = packageOf(moduleId);
  if (pkg) return pkg.dir;
  if (moduleId.startsWith("../common/")) return "common source";
  if (moduleId.startsWith("../languages/")) return "languages";
  return "app source";
}

function versionOf(appDir, pkgDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(appDir, pkgDir, "package.json"), "utf8")).version;
  } catch {
    return "?";
  }
}

function checkBundle(app, bundleFile) {
  const file = path.join(ROOT, bundleFile);
  console.log(`\nBundle check: ${app} (${bundleFile})`);
  if (!fs.existsSync(file)) {
    console.log(`  FAIL ${bundleFile} does not exist; build it first`);
    return false;
  }
  const source = fs.readFileSync(file, "utf8");

  // Split the bundle into modules: each starts at its "/***/ "<id>"" header.
  const headers = [...source.matchAll(MODULE_HEADER)];
  const modules = headers.map((m, i) => ({
    id: m[1],
    body: source.slice(m.index + m[0].length, i + 1 < headers.length ? headers[i + 1].index : source.length)
  }));
  if (modules.length === 0) {
    console.log("  FAIL no named modules found (expected a BUNDLE=1 build with moduleIds \"named\")");
    return false;
  }
  const ids = new Set(modules.map((m) => m.id));

  // Who requires each package folder: the owners of modules that reference one of its modules.
  const requirers = new Map();
  for (const mod of modules) {
    const from = ownerOf(mod.id);
    for (const ref of mod.body.matchAll(/"(\.\.?\/[^"]+)"/g)) {
      if (!ids.has(ref[1])) continue;
      const to = ownerOf(ref[1]);
      if (to === from) continue;
      if (!requirers.has(to)) requirers.set(to, new Set());
      requirers.get(to).add(from);
    }
  }

  // Package folders per package name.
  const folders = new Map();
  for (const mod of modules) {
    const pkg = packageOf(mod.id);
    if (!pkg) continue;
    if (!folders.has(pkg.name)) folders.set(pkg.name, new Set());
    folders.get(pkg.name).add(pkg.dir);
  }

  const appDir = path.join(ROOT, app);
  const duplicates = [...folders.entries()].filter(([, dirs]) => dirs.size > 1).sort(([a], [b]) => a.localeCompare(b));
  const fromCommon = modules.filter((m) => m.id.startsWith("../common/node_modules/"));

  console.log(`  ${modules.length} modules, ${folders.size} packages, ${duplicates.length} bundled from more than one folder`);
  for (const [name, dirs] of duplicates) {
    console.log(`  ${name}`);
    for (const dir of [...dirs].sort()) {
      const by = [...(requirers.get(dir) ?? [])].map((r) => (r.includes("node_modules/") ? packageOf(`${r}/x`).name : r));
      console.log(`    ${versionOf(appDir, dir).padEnd(10)} ${dir}  <- ${[...new Set(by)].sort().join(", ") || "?"}`);
    }
  }

  if (fromCommon.length === 0) {
    console.log("  ok: no module from common/node_modules");
    return true;
  }
  const byPackage = new Map();
  for (const m of fromCommon) {
    const dir = packageOf(m.id).dir;
    byPackage.set(dir, (byPackage.get(dir) ?? 0) + 1);
  }
  console.log(`  FAIL ${fromCommon.length} modules come from common/node_modules (a second copy of a shared package):`);
  for (const [dir, count] of [...byPackage.entries()].sort()) {
    console.log(`    ${dir} (${count} modules, e.g. ${fromCommon.find((m) => m.id.startsWith(`${dir}/`)).id})`);
  }
  console.log("  Declare the package in the app's dependencies (same range as common) and rebuild.");
  return false;
}

// ------------------------------------------------------------------- main ---

const { bundle } = parseArgs(process.argv.slice(2));
let ok = checkRanges();
ok = checkKnipExemptions() && ok;
if (bundle) {
  for (const app of APPS) ok = checkBundle(app, BUNDLES[bundle][app]) && ok;
}
console.log(ok ? "\nAll checks passed." : "\nCheck failed.");
process.exit(ok ? 0 : 1);
