import { execFile } from "child_process";
import fs from "fs-extra";
import { downloadToFile } from "mcsmanager-common";
import path from "path";
import { promisify } from "util";
import { RESTIC_PATH, SEVEN_ZIP_PATH } from "../../const";
import {
  ComponentLogger,
  ComponentState,
  DOWNLOAD_TIMEOUT_MS,
  VerifiedComponent,
  VerifiedComponentOptions,
  verifyFile
} from "../verified_component";
import release from "./restic_release.json";

const execFilePromise = promisify(execFile);

const EXTRACT_TIMEOUT_MS = 2 * 60 * 1000;

export type BackupComponentState = ComponentState;

interface ComponentRelease {
  version: string;
  platforms: Record<string, { file: string; archiveSha256: string; binarySha256: string }>;
}

export interface BackupComponentOptions extends VerifiedComponentOptions {
  sevenZip: string;
  release?: ComponentRelease;
}

/** The restic binary of this node (design D15). */
export class BackupComponent extends VerifiedComponent<BackupComponentOptions> {
  protected readonly label = "Backup component";
  protected readonly consequence = "backups are disabled";

  private get source(): ComponentRelease {
    return this.options.release ?? release;
  }

  private get entry() {
    return this.source.platforms[this.platform];
  }

  protected get release() {
    return `restic v${this.source.version}`;
  }

  protected get expectedSha256() {
    return this.entry?.binarySha256;
  }

  protected async fetch(staging: string) {
    const { sevenZip } = this.options;
    const { file: name, archiveSha256, binarySha256 } = this.entry;
    const base =
      this.options.baseUrl ??
      `https://github.com/restic/restic/releases/download/v${this.source.version}`;
    const archive = path.join(staging, name);
    await downloadToFile(`${base}/${name}`, archive, DOWNLOAD_TIMEOUT_MS);
    await verifyFile(archive, archiveSha256);

    const extracted = path.join(staging, "extracted");
    await fs.chmod(sevenZip, 0o755);
    await execFilePromise(sevenZip, ["e", "-y", `-o${extracted}`, archive], {
      timeout: EXTRACT_TIMEOUT_MS
    });
    const files = await fs.readdir(extracted);
    if (files.length !== 1) throw new Error("unexpected archive content");
    const binary = path.join(extracted, files[0]);
    await verifyFile(binary, binarySha256);
    return binary;
  }
}

export function createBackupComponent(log: ComponentLogger) {
  return new BackupComponent({ file: RESTIC_PATH, sevenZip: SEVEN_ZIP_PATH, log });
}
