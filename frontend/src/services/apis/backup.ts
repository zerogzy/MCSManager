import { useDefineApi } from "@/stores/useDefineApi";

/** The node or the panel did not carry the request out; the code names the reason. */
export interface BackupRefusal {
  accepted: false;
  code: string;
  detail?: string;
}

type Accepted = { accepted: true } | BackupRefusal;

interface Target {
  daemonId: string;
  uuid: string;
}

export interface BackupFile {
  name: string;
  type: "dir" | "file" | "symlink" | "other";
  size: number;
  time: number;
}

export interface BackupStorageForm {
  endpoint: string;
  bucket: string;
  prefix: string;
  accessKey: string;
  /** Empty keeps the stored key. */
  secretKey: string;
}

export interface BackupNodeResult {
  daemonId: string;
  name: string;
  result: "ok" | "unreachable" | "denied" | "noBucket" | "offline" | "outdated" | "failed";
}

export function isBackupRefusal(answer: unknown): answer is BackupRefusal {
  return (answer as BackupRefusal | undefined)?.accepted === false;
}

const URL = "/api/protected_backup";

export const backupStatus = useDefineApi<
  { params: Target & { refresh?: boolean } },
  IBackupStatus | BackupRefusal
>({ url: `${URL}/status`, method: "GET" });

export const backupFiles = useDefineApi<
  { params: Target & { backupId: string; folder: string; page: number } },
  { total: number; pageSize: number; items: BackupFile[] } | BackupRefusal
>({ url: `${URL}/files`, method: "GET" });

export const createBackup = useDefineApi<{ params: Target }, Accepted>({
  url: URL,
  method: "POST"
});

export const cancelBackup = useDefineApi<{ params: Target }, Accepted>({
  url: `${URL}/cancel`,
  method: "POST"
});

export const restoreBackup = useDefineApi<
  { params: Target; data: { backupId: string; mode: "exact" | "keep"; items: string[] } },
  Accepted
>({ url: `${URL}/restore`, method: "POST" });

export const dismissRestore = useDefineApi<{ params: Target }, Accepted>({
  url: `${URL}/dismiss`,
  method: "POST"
});

export const deleteBackup = useDefineApi<{ params: Target & { backupId: string } }, Accepted>({
  url: URL,
  method: "DELETE"
});

export const clearBackups = useDefineApi<{ params: Target }, Accepted>({
  url: `${URL}/all`,
  method: "DELETE"
});

export const saveInstanceBackupSettings = useDefineApi<
  { params: Target; data: { scope?: IBackupScope; keep?: number; limitGb?: number } },
  Accepted
>({ url: `${URL}/settings`, method: "PUT" });

export const downloadBackupComponent = useDefineApi<{ params: Target }, Accepted>({
  url: `${URL}/component`,
  method: "POST"
});

export const backupSummary = useDefineApi<
  { params: { daemonId: string }; data: { uuids: string[] } },
  IBackupSummary
>({ url: "/api/backup/summary", method: "POST" });

export const backupStorage = useDefineApi<
  object,
  Omit<BackupStorageForm, "secretKey"> & { secretSet: boolean }
>({ url: "/api/backup/storage", method: "GET" });

export const saveBackupStorage = useDefineApi<{ data: BackupStorageForm }, BackupNodeResult[]>({
  url: "/api/backup/storage",
  method: "PUT"
});

export const testBackupStorage = useDefineApi<{ data: BackupStorageForm }, BackupNodeResult[]>({
  url: "/api/backup/storage/test",
  method: "POST"
});

export const clearBackupStorage = useDefineApi<object, boolean>({
  url: "/api/backup/storage",
  method: "DELETE"
});
