import GlobalVariable from "./global_variable";
import InstanceStreamListener from "./instance_stream";
import StorageSubsystem from "./system_storage";

import MCServerStatus from "./mcping";

export { ProcessWrapper, killProcess } from "./process_tools";
export {
  IDataSource,
  LocalFileSource,
  MySqlSource,
  QueryMapWrapper,
  QueryWrapper
} from "./query_wrapper";
export { systemInfo } from "./system_info";

export {
  configureEntityParams,
  isEmpty,
  supposeValue,
  toBoolean,
  toNumber,
  toText
} from "./typecheck";

export { arrayUnique } from "./array";

export {
  applyUpgradePackage,
  compareVersions,
  DEFAULT_UPDATE_SOURCE_URL,
  DEFAULT_UPDATE_SOURCE_URL_FALLBACK,
  downloadToFile,
  extractArchive,
  extractTarGz,
  extractZip,
  fetchJson,
  fetchJsonFromSources,
  isComparableVersion,
  LEGACY_DEFAULT_UPDATE_SOURCE_URL,
  migrateLegacyUpdateSourceUrl,
  migrateLegacyUpdateSourceUrlFallback,
  normalizeVersion,
  OFFICIAL_UPDATE_SOURCE_URL
} from "./upgrade";
export type { FetchedJsonResult } from "./upgrade";

export { removeTrail } from "./string_utils";

export {
  LOG_DIR_MODE,
  LOG_FILE_MODE,
  LOG_RETENTION_DAYS,
  LogEventAppender,
  LogRotationLayouts,
  LogRotationWarn,
  MAX_LOG_SIZE,
  RotatingAppenderConfig,
  archiveLogFile,
  compressPlainArchives,
  ensureLogDir,
  formatLogTimestamp,
  pruneOldLogs,
  restrictPermission,
  rotatingFileAppender,
  runLogMaintenance
} from "./log_rotation";

export {
  normalizeDockerArchitecture,
  normalizeDockerOS,
  normalizeDockerPlatform
} from "./docker_utils";

export { GlobalVariable, InstanceStreamListener, MCServerStatus, StorageSubsystem };

export {
  MAX_CRON_LENGTH,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  SCHEDULE_TYPE,
  ScheduleTriggerError,
  hasBackupAction,
  validateCronTrigger,
  validateIntervalTrigger,
  validateScheduleActions,
  validateScheduleTrigger
} from "./schedule_trigger";

export {
  resolveInsideDir,
  SUPPORTED_JAVA_DISTRIBUTIONS,
  validateJavaDownloadRequest
} from "./java_download";

export { normalizeLanguageCode } from "./language_code";

export {
  isBackupStorageEmpty,
  normalizeBackupStorage,
  validateBackupStorage
} from "./backup_storage";
export type { BackupStorageSettings, BackupStorageTestResult } from "./backup_storage";
