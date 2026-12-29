import { execFile } from "child_process";
import { createHash, randomUUID } from "crypto";
import fs from "fs-extra";
import path from "path";
import { promisify } from "util";
import { Counters } from "./figures";

/**
 * The files that are mounted into hidden containers. They live on a tmpfs of
 * their own with a fixed size: the default size is half of the memory of the
 * machine, and "df" inside a container would show it.
 */

const MOUNT_OPTIONS = "size=256m,nr_inodes=262144,mode=0700,nosuid,nodev,noexec";

export interface BoxState {
  /** Container ID, empty until the container was created. */
  id: string;
  instanceUuid: string;
  /** Bytes, 0 without a memory limit. */
  limit: number;
  cores: number[];
  /** Version of the component the container was registered with. */
  version: string;
  counters: Counters;
  /** Name of the shared folder with the files about the cores. */
  coreFolder: string;
  /** Set when the container runs without hiding: the reason. Such a box has no files. */
  notHidden?: string;
}

/**
 * Replaces the content of a file without replacing the file: a bind mount
 * follows the inode. A shorter text is filled up with empty lines first, so a
 * reader never finds the end of the old text behind the new one.
 */
export function writeInPlace(file: string, text: string) {
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o644);
  try {
    const content = Buffer.from(text);
    const surplus = fs.fstatSync(fd).size - content.length;
    const all = surplus > 0 ? Buffer.concat([content, Buffer.alloc(surplus, "\n")]) : content;
    fs.writeSync(fd, all, 0, all.length, 0);
    if (surplus > 0) fs.ftruncateSync(fd, content.length);
  } finally {
    fs.closeSync(fd);
  }
}

export class StateFolder {
  constructor(
    public readonly root: string,
    private readonly mount: (root: string) => Promise<void> = mountTmpfs
  ) {}

  private get boxes() {
    return path.join(this.root, "boxes");
  }

  private get coreFolders() {
    return path.join(this.root, "cores");
  }

  private opening?: Promise<void>;

  /** One at a time, or the mount would be made twice. */
  open(): Promise<void> {
    this.opening ??= this.doOpen().finally(() => (this.opening = undefined));
    return this.opening;
  }

  private async doOpen() {
    await this.mount(this.root);
    // Whatever the umask is: every user of a container may read the files.
    for (const folder of [this.boxes, this.coreFolders]) {
      await fs.mkdirp(folder);
      await fs.chmod(folder, 0o755);
    }
  }

  /** Removes everything; a mount that is still in use stays. */
  async close() {
    if (!(await fs.pathExists(this.root))) return;
    await promisify(execFile)("umount", [this.root]).catch(() => {});
    await fs.rmdir(this.root).catch(() => {});
  }

  createBox(): string {
    const folder = path.join(this.boxes, randomUUID());
    fs.mkdirSync(folder);
    fs.chmodSync(folder, 0o755);
    return folder;
  }

  write(folder: string, name: string, text: string) {
    const file = path.join(folder, name);
    const isNew = !fs.existsSync(file);
    writeInPlace(file, text);
    if (isNew) fs.chmodSync(file, 0o644);
  }

  /** state.json is not mounted, so it can be replaced as a whole. */
  save(folder: string, state: BoxState) {
    const file = path.join(folder, "state.json");
    fs.writeFileSync(`${file}.new`, JSON.stringify(state));
    fs.renameSync(`${file}.new`, file);
  }

  /** Folder → state, undefined when the state is missing or damaged. */
  readBoxes(): Map<string, BoxState | undefined> {
    const result = new Map<string, BoxState | undefined>();
    if (!fs.existsSync(this.boxes)) return result;
    for (const name of fs.readdirSync(this.boxes)) {
      const folder = path.join(this.boxes, name);
      let state: BoxState | undefined;
      try {
        state = JSON.parse(fs.readFileSync(path.join(folder, "state.json"), "utf8"));
      } catch {
        // The daemon ended while it created the box.
      }
      result.set(folder, state);
    }
    return result;
  }

  /** Containers with the same cores share one folder. Returns its name. */
  createCoreFolder(files: Record<string, string>): string {
    const name = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
    const folder = this.coreFolder(name);
    if (fs.existsSync(folder)) return name;
    const unfinished = `${folder}.new`;
    fs.removeSync(unfinished);
    const makeFolder = (target: string) => {
      if (fs.existsSync(target)) return;
      if (target !== unfinished) makeFolder(path.dirname(target));
      fs.mkdirSync(target);
      fs.chmodSync(target, 0o755);
    };
    makeFolder(unfinished);
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(unfinished, file);
      if (file.endsWith("/")) {
        makeFolder(path.join(target, "."));
        continue;
      }
      makeFolder(path.dirname(target));
      fs.writeFileSync(target, text);
      fs.chmodSync(target, 0o644);
    }
    fs.renameSync(unfinished, folder);
    return name;
  }

  coreFolder(name: string) {
    return path.join(this.coreFolders, name);
  }

  removeUnusedCoreFolders(used: Set<string>) {
    if (!fs.existsSync(this.coreFolders)) return;
    for (const name of fs.readdirSync(this.coreFolders)) {
      if (!used.has(name)) fs.removeSync(this.coreFolder(name));
    }
  }
}

async function mountTmpfs(root: string) {
  await fs.mkdirp(root);
  const [own, parent] = await Promise.all([fs.stat(root), fs.stat(path.dirname(root))]);
  if (own.dev !== parent.dev) return; // mounted by an earlier run
  await promisify(execFile)("mount", ["-t", "tmpfs", "-o", MOUNT_OPTIONS, "mcsmanager", root]);
}
