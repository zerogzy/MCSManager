// Shared validation of Java runtime download requests (panel route and daemon
// handler). The daemon joins `${name}_${version}` into a directory under its Java
// data directory and a storage record name, so both values are whitelisted.
import path from "path";

// Distributions the daemon knows how to download (see daemon service/java_manager.ts).
export const SUPPORTED_JAVA_DISTRIBUTIONS: readonly string[] = ["zulu"];

// "21", "17.0.2": digits and dots only, never a path separator or "..".
const JAVA_VERSION = /^[0-9]{1,3}(\.[0-9]{1,5}){0,3}$/;

/**
 * Returns the i18n catalog key of the first problem, or null when valid.
 */
export function validateJavaDownloadRequest(name: unknown, version: unknown): string | null {
  if (typeof name !== "string" || !SUPPORTED_JAVA_DISTRIBUTIONS.includes(name)) {
    return "TXT_CODE_java_manager.invalidName";
  }
  if (typeof version !== "string" || !JAVA_VERSION.test(version)) {
    return "TXT_CODE_java_manager.invalidVersion";
  }
  return null;
}

/**
 * Resolves `child` under `baseDir` and returns it only if it lies strictly inside
 * `baseDir` (not the directory itself, not outside it); otherwise null.
 */
export function resolveInsideDir(baseDir: string, child: string): string | null {
  const base = path.resolve(baseDir);
  const target = path.resolve(base, child);
  const relative = path.relative(base, target);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (!relative || outside) return null;
  return target;
}
