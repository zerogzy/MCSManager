import fs from "fs-extra";
import path from "path";
import { BackupRefusedError } from "./reasons";

// Paths a user submits (scope items, restore selections, folders to browse) are
// relative to the workspace, use "/" and are checked here before restic sees
// them. An illegal path is refused, never dropped.

const IS_WINDOWS = process.platform === "win32";
const MAX_PATH_BYTES = 4096;

/** Checks the form of a path. Does not touch the disk. */
export function assertRelativePath(value: unknown): string {
  const invalid = () => new BackupRefusedError("invalidPath", String(value).slice(0, 200));
  if (typeof value !== "string" || !value || value.includes("\0")) throw invalid();
  if (Buffer.byteLength(value) > MAX_PATH_BYTES) throw invalid();
  // On Linux a backslash is an ordinary character of a file name.
  if (IS_WINDOWS && /[\\:]/.test(value)) throw invalid();
  if (value.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw invalid();
  }
  return value;
}

/** True when `item` is `folder` or lies below it. "" stands for the workspace. */
export function isWithin(folder: string, item: string) {
  return folder === "" || item === folder || item.startsWith(`${folder}/`);
}

/** Checks a list of paths and drops those that lie below another one of the list. */
export function normalizeItems(values: unknown): string[] {
  if (!Array.isArray(values)) throw new BackupRefusedError("invalidPath");
  // Shortest first, so a folder comes before everything below it.
  const sorted = values.map(assertRelativePath).sort((a, b) => a.length - b.length);
  const kept = new Set<string>();
  for (const item of sorted) {
    const parents = item.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
    if (!parents.some((parent) => kept.has(parent))) kept.add(item);
  }
  return [...kept].sort();
}

async function lstat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (error: any) {
    if (["ENOENT", "ENOTDIR"].includes(error?.code)) return undefined;
    throw error;
  }
}

/**
 * Looks at a path the way restic will: refuses a symbolic link above the item,
 * because restic would follow it out of the workspace. The item itself may be a
 * link; it is stored and restored as one. Returns whether the item exists.
 */
export async function checkItemOnDisk(root: string, item: string): Promise<boolean> {
  const parts = item.split("/");
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = await lstat(current);
    if (!stat) return false;
    if (index < parts.length - 1 && stat.isSymbolicLink()) {
      throw new BackupRefusedError("pathThroughLink", item);
    }
  }
  return true;
}

/** Makes restic match a path literally instead of as a pattern. */
export function escapePattern(value: string) {
  // On Windows a backslash separates folders, so a character class is used there.
  if (IS_WINDOWS) return value.replace(/\[/g, "[[]");
  return value.replace(/[\\*?[]/g, "\\$&");
}

/** The files a restore writes: everything in `include` except `exclude`. */
export interface RestoreArea {
  include: string[];
  exclude: string[];
}

/** True when a restore of area `a` also restores everything of area `b` (design D9). */
export function covers(a: RestoreArea, b: RestoreArea) {
  return (
    b.include.every((item) => a.include.some((folder) => isWithin(folder, item))) &&
    a.exclude.every(
      (hole) =>
        !b.include.some((item) => isWithin(hole, item)) &&
        (!b.include.some((item) => isWithin(item, hole)) ||
          b.exclude.some((folder) => isWithin(folder, hole)))
    )
  );
}

/** True when the absolute path `target` lies in the area. */
export function areaContains(root: string, area: RestoreArea, target: string) {
  const relative = path.relative(root, target).split(path.sep).join("/");
  if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return false;
  return (
    area.include.some((item) => isWithin(item, relative)) &&
    !area.exclude.some((item) => isWithin(item, relative))
  );
}
