import type { SftpIdentity } from "./credential_store";

// Per-session accounting, sent to the panel as one summary when the session ends (design D9).

export interface SftpSessionSummary {
  userUuid: string;
  userName: string;
  instanceUuid: string;
  address: string;
  startedAt: number;
  endedAt: number;
  uploads: number;
  uploadBytes: number;
  downloads: number;
  downloadBytes: number;
  deletions: number;
  renames: number;
}

export class SftpSessionStats {
  public readonly startedAt: number;
  public uploads = 0;
  public uploadBytes = 0;
  public downloads = 0;
  public downloadBytes = 0;
  public deletions = 0;
  public renames = 0;

  constructor(
    private readonly identity: SftpIdentity,
    public readonly address: string,
    now = Date.now()
  ) {
    this.startedAt = now;
  }

  addUploadBytes(bytes: number) {
    this.uploadBytes += bytes;
  }

  addDownloadBytes(bytes: number) {
    this.downloadBytes += bytes;
  }

  // Counted when a handle closes, so a file uploaded in many WRITEs counts once.
  fileUploaded() {
    this.uploads++;
  }

  fileDownloaded() {
    this.downloads++;
  }

  deleted() {
    this.deletions++;
  }

  renamed() {
    this.renames++;
  }

  hasActivity() {
    return (
      this.uploads + this.downloads + this.deletions + this.renames > 0 ||
      this.uploadBytes + this.downloadBytes > 0
    );
  }

  summary(now = Date.now()): SftpSessionSummary {
    return {
      userUuid: this.identity.userUuid,
      userName: this.identity.userName,
      instanceUuid: this.identity.instanceUuid,
      address: this.address,
      startedAt: this.startedAt,
      endedAt: now,
      uploads: this.uploads,
      uploadBytes: this.uploadBytes,
      downloads: this.downloads,
      downloadBytes: this.downloadBytes,
      deletions: this.deletions,
      renames: this.renames
    };
  }
}
