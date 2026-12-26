export enum OperationLoggerAction {
  InstanceStart = "instance_start",
  InstanceStop = "instance_stop",
  InstanceRestart = "instance_restart",
  InstanceUpdate = "instance_update",
  InstanceKill = "instance_kill",
  InstanceConfigChange = "instance_config_change",
  InstanceCreate = "instance_create",
  InstanceDelete = "instance_delete",
  InstanceFileDownloadFromUrl = "instance_file_download_from_url",
  InstanceFileUpload = "instance_file_upload",
  InstanceFileUpdate = "instance_file_update",
  InstanceFileDownload = "instance_file_download",
  InstanceFileDelete = "instance_file_delete",
  InstanceFileRename = "instance_file_rename",
  InstanceFileMove = "instance_file_move",
  InstanceFileCompress = "instance_file_compress",
  InstanceFileDecompress = "instance_file_decompress",
  InstanceFileSftpSession = "instance_file_sftp_session",
  InstanceTaskCreate = "instance_task_create",
  InstanceTaskDelete = "instance_task_delete",
  InstanceBackupCreate = "instance_backup_create",
  InstanceBackupRestore = "instance_backup_restore",
  InstanceBackupDelete = "instance_backup_delete",
  InstanceBackupClear = "instance_backup_clear",
  InstanceBackupDismiss = "instance_backup_dismiss",
  InstanceBackupSettings = "instance_backup_settings",
  DaemonCreate = "daemon_create",
  DaemonRemove = "daemon_remove",
  DaemonConfigChange = "daemon_config_change",
  UserCreate = "user_create",
  UserDelete = "user_delete",
  UserConfigChange = "user_config_change",
  UserApiKeyChange = "user_apikey_change",
  UserSftpPasswordChange = "user_sftp_password_change",
  UserLogin = "user_login",
  SsoUnbind = "sso_unbind",
  SystemConfigChange = "system_config_change"
}

type GlobalGeneralOptions = {
  operation_id: string;
  operation_time: string;
  operation_level: "info" | "warning" | "error";
  operator_ip: string;
  operator_name?: string;
  operator_source?: "api";
};

type InstanceGeneralOptions = {
  instance_id: string;
  daemon_id: string;
  instance_name?: string;
  daemon_name?: string;
} & GlobalGeneralOptions;

type InstanceStartOptions = {
  type: "instance_start";
} & InstanceGeneralOptions;

type InstanceStopOptions = {
  type: "instance_stop";
} & InstanceGeneralOptions;

type InstanceRestartOptions = {
  type: "instance_restart";
} & InstanceGeneralOptions;

type InstanceUpdateOptions = {
  type: "instance_update";
} & InstanceGeneralOptions;

type InstanceKillOptions = {
  type: "instance_kill";
} & InstanceGeneralOptions;

type InstanceConfigChangeOptions = {
  type: "instance_config_change";
  config_before?: any;
  config_after?: any;
} & InstanceGeneralOptions;

type InstanceCreateOptions = {
  type: "instance_create";
} & InstanceGeneralOptions;

type InstanceDeleteOptions = {
  type: "instance_delete";
} & InstanceGeneralOptions;

type InstanceFileDownloadFromUrlOptions = {
  type: "instance_file_download_from_url";
  url: string;
  file: string;
} & InstanceGeneralOptions;

type InstanceFileUploadOptions = {
  type: "instance_file_upload";
  file?: string;
} & InstanceGeneralOptions;

type InstanceFileUpdateOptions = {
  type: "instance_file_update";
  file?: string;
} & InstanceGeneralOptions;

type InstanceFileDownloadOptions = {
  type: "instance_file_download";
  file: string;
} & InstanceGeneralOptions;

type InstanceFileDeleteOptions = {
  type: "instance_file_delete";
  // Deletion is always a batch operation
  file: string | string[];
} & InstanceGeneralOptions;

type InstanceTaskCreateOptions = {
  type: "instance_task_create";
  task_name: string;
} & InstanceGeneralOptions;

type InstanceTaskDeleteOptions = {
  type: "instance_task_delete";
  task_name: string;
} & InstanceGeneralOptions;

type InstanceBackupCreateOptions = {
  type: "instance_backup_create";
} & InstanceGeneralOptions;

type InstanceBackupRestoreOptions = {
  type: "instance_backup_restore";
  // Time of the backup in milliseconds
  backup_time: number;
  // "exact" also deletes files that are not in the backup
  mode: "exact" | "keep";
  // Only selected files were restored
  partial: boolean;
} & InstanceGeneralOptions;

type InstanceBackupDeleteOptions = {
  type: "instance_backup_delete";
  backup_time: number;
} & InstanceGeneralOptions;

type InstanceBackupClearOptions = {
  type: "instance_backup_clear";
} & InstanceGeneralOptions;

type InstanceBackupDismissOptions = {
  type: "instance_backup_dismiss";
} & InstanceGeneralOptions;

type InstanceBackupSettingsOptions = {
  type: "instance_backup_settings";
  config_before?: any;
  config_after?: any;
} & InstanceGeneralOptions;

type DaemonCreateOptions = {
  type: "daemon_create";
  daemon_id: string;
  daemon_name?: string;
} & GlobalGeneralOptions;

type DaemonRemoveOptions = {
  type: "daemon_remove";
  daemon_id: string;
  daemon_name?: string;
} & GlobalGeneralOptions;

type DaemonConfigChangeOptions = {
  type: "daemon_config_change";
  daemon_id: string;
  daemon_name?: string;
  config_before?: any;
  config_after?: any;
} & GlobalGeneralOptions;

type UserCreateOptions = {
  type: "user_create";
  target_user_name: string;
} & GlobalGeneralOptions;

type UserDeleteOptions = {
  type: "user_delete";
  target_user_name: string;
} & GlobalGeneralOptions;

type UserConfigChangeOptions = {
  type: "user_config_change";
  target_user_name?: string;
  password_reset?: boolean;
  config_before?: any;
  config_after?: any;
} & GlobalGeneralOptions;

type UserLoginOptions = {
  type: "user_login";
  login_result: boolean;
  login_method?: string;
} & GlobalGeneralOptions;

type SsoUnbindOptions = {
  type: "sso_unbind";
  target_user_name: string;
} & GlobalGeneralOptions;

type SystemConfigChangeOptions = {
  type: "system_config_change";
  config_before?: any;
  config_after?: any;
} & GlobalGeneralOptions;

type InstanceFileRenameOptions = {
  type: "instance_file_rename";
  file_before: string;
  file_after: string;
} & InstanceGeneralOptions;

type InstanceFileMoveOptions = {
  type: "instance_file_move";
  file_before: string;
  file_after: string;
} & InstanceGeneralOptions;

type InstanceFileCompressOptions = {
  type: "instance_file_compress";
  file: string;
  targets?: string[];
} & InstanceGeneralOptions;

type InstanceFileDecompressOptions = {
  type: "instance_file_decompress";
  file: string;
  target_dir?: string;
} & InstanceGeneralOptions;

type UserApiKeyChangeOptions = {
  type: "user_apikey_change";
  target_user_name: string;
  enabled: boolean;
} & GlobalGeneralOptions;

type InstanceFileSftpSessionOptions = {
  type: "instance_file_sftp_session";
  // SFTP user (may differ from the operator when logged by the daemon summary).
  sftp_user_name: string;
  source_address: string;
  started_at: number;
  ended_at: number;
  uploads: number;
  upload_bytes: number;
  downloads: number;
  download_bytes: number;
  deletions: number;
  renames: number;
} & InstanceGeneralOptions;

// The user's SFTP password was generated, reset or disabled. Neither the password
// nor its hash is ever logged.
type UserSftpPasswordChangeOptions = {
  type: "user_sftp_password_change";
  target_user_name: string;
  action: "generate" | "reset" | "disable";
} & GlobalGeneralOptions;

export type OperationLoggerItem =
  | InstanceStartOptions
  | InstanceStopOptions
  | InstanceRestartOptions
  | InstanceUpdateOptions
  | InstanceKillOptions
  | InstanceConfigChangeOptions
  | InstanceCreateOptions
  | InstanceDeleteOptions
  | InstanceFileDownloadFromUrlOptions
  | InstanceFileUploadOptions
  | InstanceFileUpdateOptions
  | InstanceFileDownloadOptions
  | InstanceFileDeleteOptions
  | InstanceFileRenameOptions
  | InstanceFileMoveOptions
  | InstanceFileCompressOptions
  | InstanceFileDecompressOptions
  | InstanceFileSftpSessionOptions
  | InstanceTaskCreateOptions
  | InstanceTaskDeleteOptions
  | InstanceBackupCreateOptions
  | InstanceBackupRestoreOptions
  | InstanceBackupDeleteOptions
  | InstanceBackupClearOptions
  | InstanceBackupDismissOptions
  | InstanceBackupSettingsOptions
  | DaemonCreateOptions
  | DaemonRemoveOptions
  | DaemonConfigChangeOptions
  | UserCreateOptions
  | UserDeleteOptions
  | UserConfigChangeOptions
  | UserApiKeyChangeOptions
  | UserSftpPasswordChangeOptions
  | UserLoginOptions
  | SsoUnbindOptions
  | SystemConfigChangeOptions;

export type OperationLoggerItemPayload = {
  [T in OperationLoggerItem["type"]]: Omit<Extract<OperationLoggerItem, { type: T }>, "type">;
};

export interface OperationLoggerQuery {
  page: number;
  pageSize: number;
  type?: string;
  level?: string;
  operatorName?: string;
  startTime?: number;
  endTime?: number;
  keyword?: string;
}

export interface OperationLoggerQueryResult {
  page: number;
  pageSize: number;
  maxPage: number;
  total: number;
  data: OperationLoggerItem[];
}
