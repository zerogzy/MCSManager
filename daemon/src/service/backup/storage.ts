import {
  isBackupStorageEmpty,
  normalizeBackupStorage,
  validateBackupStorage,
  type BackupStorageSettings,
  type BackupStorageTestResult
} from "mcsmanager-common";
import StorageSubsystem from "../../common/system_storage";
import { $t } from "../../i18n";
import { S3Client } from "./s3_client";

const CATEGORY = "BackupStorage";
const FILE = "storage";
const FILE_MODE = 0o600;

/** What restic needs to reach the repository of one instance. */
export interface ResticRepository {
  url: string;
  env: Record<string, string>;
}

/** The place that holds the repositories, one folder per instance. */
export interface BackupStorage {
  /** Identifies the bucket and folder; backups of another location are not visible. */
  readonly location: string;
  /** The location with the server in front. A server can have several addresses. */
  readonly address: string;
  /** Texts that must never reach a log. */
  readonly secrets: string[];
  test(): Promise<BackupStorageTestResult>;
  repository(instanceUuid: string): ResticRepository;
  hasRepository(instanceUuid: string, signal?: AbortSignal): Promise<boolean>;
  usedBytes(instanceUuid: string, signal?: AbortSignal): Promise<number>;
  deleteAll(instanceUuid: string, signal?: AbortSignal): Promise<void>;
}

export class S3BackupStorage implements BackupStorage {
  private readonly client: S3Client;
  readonly location: string;
  readonly address: string;

  constructor(private readonly settings: BackupStorageSettings) {
    this.client = new S3Client(settings);
    this.location = [settings.bucket, settings.prefix].filter(Boolean).join("/");
    this.address = `${settings.endpoint}/${this.location}`;
  }

  get secrets() {
    return [this.settings.accessKey, this.settings.secretKey];
  }

  private folder(instanceUuid: string) {
    if (!/^[A-Za-z0-9_-]+$/.test(instanceUuid)) throw new Error("Invalid instance ID");
    return [this.settings.prefix, instanceUuid].filter(Boolean).join("/");
  }

  test() {
    return this.client.test();
  }

  repository(instanceUuid: string) {
    const { endpoint, bucket, accessKey, secretKey } = this.settings;
    return {
      url: `s3:${endpoint}/${bucket}/${this.folder(instanceUuid)}`,
      env: { AWS_ACCESS_KEY_ID: accessKey, AWS_SECRET_ACCESS_KEY: secretKey }
    };
  }

  hasRepository(instanceUuid: string, signal?: AbortSignal) {
    return this.client.exists(`${this.folder(instanceUuid)}/config`, signal);
  }

  usedBytes(instanceUuid: string, signal?: AbortSignal) {
    return this.client.usedBytes(`${this.folder(instanceUuid)}/`, signal);
  }

  async deleteAll(instanceUuid: string, signal?: AbortSignal) {
    // When this is interrupted, what is left must still be a sound repository:
    // no backup without its data, and no index entry without its data either.
    for (const part of ["snapshots/", "index/", "data/", ""]) {
      await this.client.deletePrefix(`${this.folder(instanceUuid)}/${part}`, signal);
    }
  }
}

class StoredSettings implements BackupStorageSettings {
  endpoint = "";
  bucket = "";
  prefix = "";
  accessKey = "";
  secretKey = "";
}

function parse(data: unknown): BackupStorageSettings {
  const settings = normalizeBackupStorage(data);
  const error = validateBackupStorage(settings);
  if (error) throw new Error($t(error));
  return settings;
}

/** The storage settings of this node: the last complete set the panel sent. */
export class BackupStorageStore {
  private storage?: BackupStorage;
  private loaded = false;

  /** Undefined while no storage is configured. */
  get current() {
    if (!this.loaded) {
      const stored = StorageSubsystem.load(CATEGORY, StoredSettings, FILE);
      this.apply(stored ?? new StoredSettings());
    }
    return this.storage;
  }

  private apply(settings: BackupStorageSettings) {
    this.loaded = true;
    const usable = !validateBackupStorage(settings);
    this.storage = usable ? new S3BackupStorage(settings) : undefined;
  }

  /** Full replacement: empty settings mean "not configured". */
  replace(data: unknown) {
    const settings = normalizeBackupStorage(data);
    if (!isBackupStorageEmpty(settings)) parse(settings);
    StorageSubsystem.store(CATEGORY, FILE, settings, FILE_MODE);
    this.apply(settings);
  }

  /** Tests the given settings, or the stored ones when none are given. */
  async test(data?: unknown): Promise<BackupStorageTestResult | "notConfigured"> {
    if (data) return new S3BackupStorage(parse(data)).test();
    return this.current ? this.current.test() : "notConfigured";
  }
}
