import { downloadToFile } from "mcsmanager-common";
import path from "path";
import { HIDE_HARDWARE_PATH } from "../../const";
import {
  ComponentLogger,
  DOWNLOAD_TIMEOUT_MS,
  VerifiedComponent,
  VerifiedComponentOptions,
  verifyFile
} from "../verified_component";
import release from "./component_release.json";

const RETRY_INTERVAL_MS = 60 * 60 * 1000;
const PLATFORM = "linux_x64";

export interface HidingComponentOptions extends VerifiedComponentOptions {
  release?: { version: string; file: string; sha256: string };
  retryIntervalMs?: number;
}

/** The native program that hides the hardware of the host (design D9). */
export class HidingComponent extends VerifiedComponent<HidingComponentOptions> {
  protected readonly label = "Hiding component";
  protected readonly consequence = "host hardware cannot be hidden";
  private retry?: NodeJS.Timeout;

  private get source() {
    return this.options.release ?? release;
  }

  get version() {
    return this.source.version;
  }

  protected get release() {
    return `hide-hardware v${this.version}`;
  }

  protected get expectedSha256() {
    return this.platform === PLATFORM ? this.source.sha256 : undefined;
  }

  protected async fetch(staging: string) {
    const { file, sha256 } = this.source;
    const base =
      this.options.baseUrl ??
      `https://github.com/zerogzy/MCSManager/releases/download/hide-hardware-v${this.version}`;
    const binary = path.join(staging, file);
    await downloadToFile(`${base}/${file}`, binary, DOWNLOAD_TIMEOUT_MS);
    await verifyFile(binary, sha256);
    return binary;
  }

  /** Like start(), and tries again every hour while the binary is missing. */
  async keepInstalled() {
    this.retry ??= setInterval(() => {
      if (this.state === "missing") void this.start();
    }, this.options.retryIntervalMs ?? RETRY_INTERVAL_MS).unref();
    await this.start();
  }

  stopRetrying() {
    clearInterval(this.retry);
    this.retry = undefined;
  }

  /** The path of the binary after checking it once more. To be called before every launch. */
  async verified(): Promise<string> {
    const before = this.state;
    if (!(await this.isInstalled())) {
      // Otherwise a download is running, or failed and is repeated every hour.
      if (before === "ok") void this.start();
      throw new Error("the hiding component is missing or was changed");
    }
    return this.file;
  }
}

export function createHidingComponent(log: ComponentLogger) {
  return new HidingComponent({ file: HIDE_HARDWARE_PATH, log });
}
