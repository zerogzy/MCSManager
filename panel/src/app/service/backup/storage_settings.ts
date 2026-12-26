import {
  normalizeBackupStorage,
  validateBackupStorage,
  type BackupStorageSettings
} from "mcsmanager-common";
import SystemConfig from "../../entity/setting";
import { $t } from "../../i18n";
import { saveSystemConfig, systemConfig } from "../../setting";

// The one storage configuration of the panel (design D12). These fields are
// written only here, so saving another settings tab cannot clear them.

function currentConfig(): SystemConfig {
  if (!systemConfig) throw new Error("The panel configuration is not loaded");
  return systemConfig;
}

export function getBackupStorage(): BackupStorageSettings {
  const config = currentConfig();
  return {
    endpoint: config.backupS3Endpoint,
    bucket: config.backupS3Bucket,
    prefix: config.backupS3Prefix,
    accessKey: config.backupS3AccessKey,
    secretKey: config.backupS3SecretKey
  };
}

/** What a browser may see: whether a secret is stored, never the secret. */
export function getPublicBackupStorage() {
  const { secretKey, ...rest } = getBackupStorage();
  return { ...rest, secretSet: secretKey !== "" };
}

/** Checks submitted settings. An empty secret means the stored one. */
export function completeBackupStorage(input: unknown): BackupStorageSettings {
  const settings = normalizeBackupStorage(input);
  if (!settings.secretKey) settings.secretKey = getBackupStorage().secretKey;
  const error = validateBackupStorage(settings);
  if (error) throw new Error($t(error));
  return settings;
}

export const EMPTY_BACKUP_STORAGE: BackupStorageSettings = {
  endpoint: "",
  bucket: "",
  prefix: "",
  accessKey: "",
  secretKey: ""
};

/** Stores settings returned by `completeBackupStorage`, or the empty ones. */
export function saveBackupStorage(settings: BackupStorageSettings) {
  const config = currentConfig();
  config.backupS3Endpoint = settings.endpoint;
  config.backupS3Bucket = settings.bucket;
  config.backupS3Prefix = settings.prefix;
  config.backupS3AccessKey = settings.accessKey;
  config.backupS3SecretKey = settings.secretKey;
  saveSystemConfig(config);
}
