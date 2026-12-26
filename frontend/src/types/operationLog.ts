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

type InstanceFileUploadOptions = {
  type: "instance_file_upload";
  file?: string;
} & InstanceGeneralOptions;

type InstanceFileUpdateOptions = {
  type: "instance_file_update";
  file: string;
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

type InstanceFileDownloadFromUrlOptions = {
  type: "instance_file_download_from_url";
  url: string;
  file: string;
} & InstanceGeneralOptions;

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

export type OperationLoggerType = OperationLoggerItem["type"];

export interface OperationLogQueryResult {
  page: number;
  pageSize: number;
  maxPage: number;
  total: number;
  data: OperationLoggerItem[];
}
