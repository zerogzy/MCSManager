// Runs as a session leader without a controlling terminal (started with
// `setsid`), like the daemon under systemd, and calls the real WorkspaceFs on a
// terminal: read, stat and set-stat. Prints the process's tty_nr before and
// after, and the outcome of each call; then stays alive for a moment so the test
// can hang up the terminal and see whether this process is killed by SIGHUP.
// Usage: node --import ./ts_resolve_hook.mjs ctty_probe.mjs <workspace> <relative path>
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [workspace, relative] = process.argv.slice(2);
const ttyNr = () => Number(fs.readFileSync("/proc/self/stat", "utf8").split(") ")[1].split(" ")[4]);

const source = path.join(import.meta.dirname, "../../src/service/sftp/workspace_fs.ts");
const { WorkspaceFs } = await import(pathToFileURL(source).href);

const before = ttyNr();
const wfs = new WorkspaceFs(workspace);
const target = path.join(workspace, relative);
const calls = [
  () => wfs.openFile(target, fs.constants.O_RDONLY, 0o644),
  () => wfs.stat(target),
  () => wfs.withTarget(target, false, async () => undefined)
];
const results = [];
for (const call of calls) {
  try {
    const value = await call();
    if (value && typeof value.fd === "number") fs.closeSync(value.fd);
    results.push("ok");
  } catch (error) {
    results.push(error?.code ?? "error");
  }
}
console.log(`before=${before} after=${ttyNr()} results=${results.join(",")}`);
setTimeout(() => process.exit(0), 1500);
