import { execFile } from "child_process";
import { createHash } from "crypto";
import fs from "fs-extra";
import { downloadToFile } from "mcsmanager-common";
import path from "path";
import { setTimeout } from "timers/promises";
import { promisify } from "util";
import { RESTIC_PATH, SEVEN_ZIP_PATH } from "../../const";
import release from "./restic_release.json";

const execFilePromise = promisify(execFile);

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
// Connections to GitHub fail at random in some countries.
const DOWNLOAD_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5000;
const EXTRACT_TIMEOUT_MS = 2 * 60 * 1000;

export type BackupComponentState = "ok" | "downloading" | "missing";

interface ComponentRelease {
  version: string;
  platforms: Record<string, { file: string; archiveSha256: string; binarySha256: string }>;
}

interface ComponentLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface BackupComponentOptions {
  /** Where the binary belongs, e.g. lib/restic_linux_x64. */
  file: string;
  sevenZip: string;
  log: ComponentLogger;
  platform?: string;
  release?: ComponentRelease;
  baseUrl?: string;
  retryDelayMs?: number;
}

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * The restic binary of this node (design D15). It is trusted only after its hash
 * matched the one in the daemon code; anything else is replaced by a verified
 * download. Nothing here may stop or delay the daemon start.
 */
export class BackupComponent {
  private current: BackupComponentState = "missing";
  private running?: Promise<void>;

  constructor(private readonly options: BackupComponentOptions) {}

  get state() {
    // Deleted while the daemon runs, for example by an antivirus: fetch it again.
    if (this.current === "ok" && !fs.existsSync(this.options.file)) {
      this.current = "downloading";
      void this.start();
    }
    return this.current;
  }

  get file() {
    return this.options.file;
  }

  private get release(): ComponentRelease {
    return this.options.release ?? release;
  }

  private get entry() {
    const platform = this.options.platform ?? `${process.platform}_${process.arch}`;
    return this.release.platforms[platform];
  }

  /** Checks the installed binary and downloads it when needed. Never rejects. */
  start(): Promise<void> {
    this.running ??= this.checkOrDownload().finally(() => (this.running = undefined));
    return this.running;
  }

  /** Resolves when no check or download is running any more. */
  async settled() {
    await this.running;
  }

  private async checkOrDownload() {
    const { log, file } = this.options;
    try {
      if (!this.entry) {
        log.warn("Backup component: not available for this platform, backups are disabled");
        return;
      }
      if (await this.isInstalled()) {
        this.current = "ok";
        return;
      }
      this.current = "downloading";
      log.info(`Backup component: downloading restic v${this.release.version}...`);
      await this.downloadWithRetries();
      this.current = "ok";
      log.info(`Backup component: restic v${this.release.version} installed`);
    } catch (error: any) {
      this.current = "missing";
      log.warn(`Backup component: cannot install ${path.basename(file)}: ${error?.message}`);
    }
  }

  private async isInstalled() {
    const { file } = this.options;
    if (!(await fs.pathExists(file))) return false;
    if ((await sha256File(file)) !== this.entry.binarySha256) return false;
    await fs.chmod(file, 0o755);
    return true;
  }

  private async downloadWithRetries() {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.download();
      } catch (error) {
        if (attempt === DOWNLOAD_ATTEMPTS) throw error;
        await setTimeout(this.options.retryDelayMs ?? RETRY_DELAY_MS);
      }
    }
  }

  private async download() {
    const { file, sevenZip } = this.options;
    const { file: name, archiveSha256, binarySha256 } = this.entry;
    const base =
      this.options.baseUrl ??
      `https://github.com/restic/restic/releases/download/v${this.release.version}`;
    // Next to the target, so the final move is a rename within one file system.
    const staging = path.join(path.dirname(file), ".restic-download");
    try {
      await fs.emptyDir(staging);
      const archive = path.join(staging, name);
      await downloadToFile(`${base}/${name}`, archive, DOWNLOAD_TIMEOUT_MS);
      await this.verify(archive, archiveSha256);

      const extracted = path.join(staging, "extracted");
      await fs.chmod(sevenZip, 0o755);
      await execFilePromise(sevenZip, ["e", "-y", `-o${extracted}`, archive], {
        timeout: EXTRACT_TIMEOUT_MS
      });
      const files = await fs.readdir(extracted);
      if (files.length !== 1) throw new Error("unexpected archive content");
      const binary = path.join(extracted, files[0]);
      await this.verify(binary, binarySha256);
      await fs.chmod(binary, 0o755);
      await fs.move(binary, file, { overwrite: true });
    } finally {
      await fs.remove(staging).catch(() => {});
    }
  }

  private async verify(file: string, expected: string) {
    const got = await sha256File(file);
    if (got !== expected) {
      throw new Error(`${path.basename(file)} has sha256 ${got}, expected ${expected}`);
    }
  }
}

export function createBackupComponent(log: ComponentLogger) {
  return new BackupComponent({ file: RESTIC_PATH, sevenZip: SEVEN_ZIP_PATH, log });
}
