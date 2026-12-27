import path from "path";
import { DefaultDocker } from "../docker_service";
import logger from "../log";
import { createBackupComponent } from "./component";
import { ResticRunner } from "./restic_runner";
import { BackupService } from "./service";
import { BackupStorageStore } from "./storage";

async function isContainerRunning(instanceUuid: string) {
  try {
    const containers = await new DefaultDocker().listContainers({
      filters: { label: [`mcsmanager.instance.uuid=${instanceUuid}`] }
    });
    return containers.length > 0;
  } catch (error: any) {
    // No Docker on this node, so no container either. Any other error refuses the restore.
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

export const backupComponent = createBackupComponent(logger);
export const backupStorage = new BackupStorageStore();
export const backupService = new BackupService({
  component: backupComponent,
  settings: backupStorage,
  runner: new ResticRunner({
    command: [backupComponent.file],
    cacheDir: path.join(process.cwd(), "data/BackupCache"),
    onLinksUnavoidable() {
      if (process.platform !== "linux") return;
      logger.warn(
        "Backup: this system cannot keep backups from following symbolic links that a running instance creates meanwhile. Do not let untrusted users make backups, see docs/backup.md."
      );
    }
  }),
  log: logger,
  isContainerRunning
});
