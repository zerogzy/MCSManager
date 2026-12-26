// Shared validation of the backup storage settings, used by the panel (before it
// saves or tests them) and the daemon (before it stores or uses them). Like
// schedule_trigger.ts it returns an i18n catalog key instead of a message.

export interface BackupStorageSettings {
  endpoint: string;
  bucket: string;
  prefix: string;
  accessKey: string;
  secretKey: string;
}

/** Result of a connection test on one node. */
export type BackupStorageTestResult = "ok" | "unreachable" | "denied" | "noBucket";

const BUCKET = /^[A-Za-z0-9][A-Za-z0-9._-]{1,62}$/;
const PREFIX_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const KEY = /^[\x21-\x7e]{1,256}$/;

/** Trims the fields and drops slashes around the folder and after the address. */
export function normalizeBackupStorage(input: any): BackupStorageSettings {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  return {
    endpoint: text(input?.endpoint).replace(/\/+$/, ""),
    bucket: text(input?.bucket),
    prefix: text(input?.prefix).replace(/^\/+|\/+$/g, ""),
    accessKey: text(input?.accessKey),
    secretKey: text(input?.secretKey)
  };
}

export function isBackupStorageEmpty(v: BackupStorageSettings) {
  return !v.endpoint && !v.bucket && !v.prefix && !v.accessKey && !v.secretKey;
}

function isValidEndpoint(endpoint: string) {
  if (endpoint.length > 256) return false;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return (
    ["http:", "https:"].includes(url.protocol) &&
    !!url.hostname &&
    !url.username &&
    !url.password &&
    url.pathname === "/" &&
    !url.search &&
    !url.hash
  );
}

/** Validates normalized settings. Returns the catalog key of the first problem, or null. */
export function validateBackupStorage(v: BackupStorageSettings): string | null {
  if (!isValidEndpoint(v.endpoint)) return "TXT_CODE_backup.invalidEndpoint";
  if (!BUCKET.test(v.bucket)) return "TXT_CODE_backup.invalidBucket";
  if (
    v.prefix &&
    (v.prefix.length > 200 || !v.prefix.split("/").every((part) => PREFIX_SEGMENT.test(part)))
  ) {
    return "TXT_CODE_backup.invalidPrefix";
  }
  if (!KEY.test(v.accessKey)) return "TXT_CODE_backup.invalidAccessKey";
  if (!KEY.test(v.secretKey)) return "TXT_CODE_backup.invalidSecretKey";
  return null;
}
