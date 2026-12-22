import fs from "fs-extra";
import os from "os";
import path from "path";

/**
 * Resolves the real absolute path by walking backwards from the target to
 * find the deepest existing ancestor, then calling realpathSync on it and
 * appending the non-existent tail segments.
 *
 * Returns null if realpathSync fails on the existing ancestor.
 */
export function resolveRealPath(absolutePath: string): string | null {
  let dir = path.resolve(absolutePath);
  const root = path.parse(dir).root;
  const missed: string[] = [];

  while (true) {
    try {
      fs.lstatSync(dir);
      try {
        return path.join(fs.realpathSync(dir), ...missed);
      } catch {
        return null;
      }
    } catch {
      if (dir === root) return null;
      missed.unshift(path.basename(dir));
      dir = path.dirname(dir);
    }
  }
}

// Components looked at per path, expanded links included. Each costs a synchronous
// lstat, and a few dozen links can expand to tens of thousands of components.
const MAX_STEPS = 1000;
const MAX_LINKS = 40;

function splitSegments(p: string): string[] {
  return p.split(os.platform() === "win32" ? /[\\/]/ : path.sep).filter((s) => s.length > 0);
}

// readlink/junction targets may carry the Win32 extended-length prefix, which
// would otherwise defeat root parsing and prefix comparison.
function stripExtendedPrefix(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return "\\\\" + p.slice(8);
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}

/**
 * Resolves an absolute path the way the kernel does: no lexical pre-processing.
 * Every component is lstat-ed in order and symbolic links are expanded in place, so a
 * following '..' applies to the directory the link resolved to — whereas
 * path.resolve()/path.normalize() collapse '..' textually and never observe the link.
 * Returns null for relative input, a cyclic/unreadable link chain or more than
 * MAX_STEPS components (callers fail closed).
 */
export function resolvePhysicalPath(absolutePath: string): string | null {
  const input = stripExtendedPrefix(absolutePath);
  if (!path.isAbsolute(input)) return null;
  let root = path.parse(input).root;
  const queue = splitSegments(input.slice(root.length));
  let links = 0;
  let steps = 0;
  const resolved: string[] = [];
  // Full path of each resolved component.
  const paths: string[] = [];
  // Number of leading components not known to be missing: below a missing one
  // nothing exists, so nothing there needs a lookup.
  let missingAt = Infinity;
  for (let i = 0; i < queue.length; i++) {
    const seg = queue[i];
    if (++steps > MAX_STEPS) return null;
    if (seg === ".") continue;
    if (seg === "..") {
      resolved.pop();
      paths.pop();
      if (resolved.length < missingAt) missingAt = Infinity;
      continue;
    }
    const parent = paths.length > 0 ? paths[paths.length - 1] : root;
    const candidate = parent.endsWith(path.sep) ? parent + seg : parent + path.sep + seg;
    resolved.push(seg);
    paths.push(candidate);
    if (resolved.length > missingAt) continue;
    let st;
    try {
      st = fs.lstatSync(candidate);
    } catch (error: any) {
      // Too long to look up is not missing: it can still be reached through a link.
      if (error?.code === "ENAMETOOLONG") return null;
      missingAt = resolved.length;
      continue;
    }
    if (!st.isSymbolicLink()) continue;
    if (++links > MAX_LINKS) return null;
    let target: string;
    try {
      target = fs.readlinkSync(candidate);
    } catch {
      return null;
    }
    resolved.pop();
    paths.pop();
    target = stripExtendedPrefix(target);
    if (path.isAbsolute(target)) {
      // Start over at the target's root.
      root = path.parse(target).root;
      target = target.slice(root.length);
      resolved.length = 0;
      paths.length = 0;
    }
    const parts = splitSegments(target);
    if (steps + parts.length > MAX_STEPS) return null;
    queue.splice(i + 1, 0, ...parts);
  }
  return path.join(root, ...resolved);
}
