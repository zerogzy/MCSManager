// Smoke test for the BUILT frontend (dist/). Unit tests and type-check never
// load the bundle, so a broken production build (e.g. two chunks importing each
// other and reading a binding before it is initialised) passes them unnoticed.
//
// Checks, in order:
//   1. Static analysis: no import cycle between emitted JS chunks.
//   2. Runtime: serve dist/, mock the two boot APIs, load the page in a real
//      Chromium-based browser and require that the app mounts (the
//      #before-app-mounted loader is closed by App.vue) with no uncaught page
//      error and no failed asset request.
//
// Usage: npm run build-only && npm run test:smoke
// Browser: the installed Google Chrome, then Microsoft Edge. Override with
// SMOKE_BROWSER_CHANNEL (a Playwright channel) or SMOKE_BROWSER_PATH (an
// executable). There is no "skip": without a browser the check fails.

/* global document -- only used inside page.waitForFunction(), which runs in the browser */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const ASSETS = path.join(DIST, "assets");
const MOUNT_TIMEOUT_MS = 30000;

function fail(message) {
  console.error(`\n[smoke] FAILED: ${message}`);
  process.exit(1);
}

// ---------- 1. chunk import cycles ----------

function staticImports(source) {
  const deps = new Set();
  // `import ... from "./x.js"` and `import "./x.js"`, but not `import("./x.js")`.
  const re = /(?:^|[;\n}])\s*import\s*(?:[^"'()]*?from\s*)?["']\.\/([^"']+\.js)["']/g;
  for (const m of source.matchAll(re)) deps.add(m[1]);
  return deps;
}

function findChunkCycles() {
  const files = fs.readdirSync(ASSETS).filter((f) => f.endsWith(".js"));
  const graph = new Map(
    files.map((f) => [f, [...staticImports(fs.readFileSync(path.join(ASSETS, f), "utf8"))]])
  );
  const cycles = [];
  const state = new Map(); // 1 = on stack, 2 = done
  const stack = [];
  const visit = (node) => {
    state.set(node, 1);
    stack.push(node);
    for (const dep of graph.get(node) ?? []) {
      if (state.get(dep) === 1) cycles.push([...stack.slice(stack.indexOf(dep)), dep]);
      else if (!state.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const f of files) if (!state.has(f)) visit(f);
  return { count: files.length, cycles };
}

// ---------- 2. load the app in a browser ----------

const MIME = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf"
};

function serveDist() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    let file = path.join(DIST, urlPath);
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end();
      return;
    }
    // SPA fallback only for extension-less routes; a missing asset must 404.
    if (!path.extname(urlPath)) file = path.join(DIST, "index.html");
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function launchBrowser() {
  if (process.env.SMOKE_BROWSER_PATH) {
    return chromium.launch({ executablePath: process.env.SMOKE_BROWSER_PATH });
  }
  const channels = process.env.SMOKE_BROWSER_CHANNEL
    ? [process.env.SMOKE_BROWSER_CHANNEL]
    : ["chrome", "msedge"];
  const errors = [];
  for (const channel of channels) {
    try {
      const browser = await chromium.launch({ channel });
      console.log(`[smoke] browser: ${channel} ${browser.version()}`);
      return browser;
    } catch (err) {
      errors.push(`${channel}: ${String(err.message).split("\n")[0]}`);
    }
  }
  fail(
    `no browser could be launched (${errors.join("; ")}). Install Google Chrome or ` +
      `Microsoft Edge, or set SMOKE_BROWSER_CHANNEL / SMOKE_BROWSER_PATH.`
  );
}

const envelope = (data) => JSON.stringify({ status: 200, data, time: Date.now() });

async function loadApp(baseUrl) {
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const pageErrors = [];
  const badAssets = [];
  page.on("pageerror", (err) => pageErrors.push(err.stack || err.message));
  page.on("requestfailed", (req) => {
    if (!req.url().includes("/socket.io/"))
      badAssets.push(`${req.url()} (${req.failure()?.errorText})`);
  });
  page.on("response", (res) => {
    if (res.url().startsWith(baseUrl) && !res.url().includes("/api/") && res.status() >= 400) {
      badAssets.push(`${res.url()} (HTTP ${res.status()})`);
    }
  });

  // Just enough backend for the boot sequence in src/main.ts: an installed
  // panel and an empty layout. Everything else answers like a real panel does
  // for a visitor who is not logged in, so the app ends up on the login page.
  await page.route("**/api/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/api/auth/status") {
      return route.fulfill({
        contentType: "application/json",
        body: envelope({
          isInstall: true,
          language: "en_us",
          settings: { businessMode: false, businessId: "" }
        })
      });
    }
    if (pathname === "/api/overview/layout") {
      return route.fulfill({ contentType: "application/json", body: envelope("[]") });
    }
    return route.fulfill({
      status: 403,
      contentType: "application/json",
      body: JSON.stringify({ status: 403, data: "Permission denied", time: Date.now() })
    });
  });
  await page.route("**/socket.io/**", (route) => route.abort());

  await page.goto(baseUrl).catch((err) => pageErrors.push(`navigation failed: ${err.message}`));
  let mounted = true;
  try {
    await page.waitForFunction(
      () =>
        document.getElementById("before-app-mounted")?.style.display === "none" &&
        (document.getElementById("app-mount-point")?.childElementCount ?? 0) > 0,
      null,
      { timeout: MOUNT_TIMEOUT_MS }
    );
  } catch {
    mounted = false;
  }
  const loaderText = await page
    .locator("#before-app-mounted")
    .innerText()
    .catch(() => "");
  const finalUrl = page.url();
  await browser.close();
  return {
    mounted,
    loaderText: loaderText.replace(/\s+/g, " ").trim(),
    finalUrl,
    pageErrors,
    badAssets
  };
}

// ---------- main ----------

if (!fs.existsSync(path.join(DIST, "index.html"))) {
  fail(`${DIST}/index.html not found. Run "npm run build-only" first.`);
}

const { count, cycles } = findChunkCycles();
console.log(`[smoke] chunks: ${count}, import cycles: ${cycles.length}`);
if (cycles.length) {
  fail(`chunks import each other:\n  ${cycles.map((c) => c.join(" -> ")).join("\n  ")}`);
}

const server = await serveDist();
const baseUrl = `http://127.0.0.1:${server.address().port}/`;
const result = await loadApp(baseUrl).finally(() => server.close());
console.log(`[smoke] mounted: ${result.mounted}, final url: ${result.finalUrl}`);

const problems = [];
if (!result.mounted)
  problems.push(
    `app did not mount within ${MOUNT_TIMEOUT_MS} ms (loader shows: "${result.loaderText}")`
  );
if (result.pageErrors.length)
  problems.push(`uncaught page errors:\n  ${result.pageErrors.join("\n  ")}`);
if (result.badAssets.length)
  problems.push(`failed asset requests:\n  ${result.badAssets.join("\n  ")}`);
if (problems.length) fail(problems.join("\n"));
console.log("[smoke] OK");
