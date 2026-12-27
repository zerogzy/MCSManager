import Router from "@koa/router";
import type Koa from "koa";
import { diffConfig } from "../common/config_diff";
import { ROLE } from "../entity/user";
import permission from "../middleware/permission";
import validator from "../middleware/validator";
import {
  completeBackupStorage,
  EMPTY_BACKUP_STORAGE,
  getPublicBackupStorage,
  saveBackupStorage
} from "../service/backup/storage_settings";
import { checkBackupOutdated } from "../service/backup/support";
import { pushBackupStorageToAll, testBackupStorage } from "../service/backup/sync";
import { getOperationLoggerOperator, operationLogger } from "../service/operation_logger";
import RemoteRequest from "../service/remote_command";
import RemoteServiceSubsystem from "../service/remote_service";
import { systemConfig } from "../setting";

// The storage of all backups, and what administrators need before deleting instances.

const router = new Router({ prefix: "/backup" });
const admin = permission({ level: ROLE.ADMIN });

/** Changes the settings and writes them to the operation log, with masked keys. */
function saveWithLog(ctx: Koa.ParameterizedContext, save: () => void) {
  const before = { ...systemConfig };
  save();
  const diff = diffConfig(before, { ...systemConfig });
  if (!diff) return;
  operationLogger.log(
    "system_config_change",
    { ...getOperationLoggerOperator(ctx), config_before: diff.before, config_after: diff.after },
    "warning"
  );
}

// [Top-level Permission]
// Read the settings; the secret key never leaves the panel
router.get("/storage", admin, async (ctx) => {
  ctx.body = getPublicBackupStorage();
});

// [Top-level Permission]
// Save the settings, send them to every node and report which nodes can connect
router.put("/storage", admin, async (ctx) => {
  const settings = completeBackupStorage(ctx.request.body);
  saveWithLog(ctx, () => saveBackupStorage(settings));
  ctx.body = await testBackupStorage();
});

// [Top-level Permission]
// Clear the settings; the backups in the bucket stay
router.delete("/storage", admin, async (ctx) => {
  saveWithLog(ctx, () => saveBackupStorage(EMPTY_BACKUP_STORAGE));
  await pushBackupStorageToAll();
  ctx.body = true;
});

// [Top-level Permission]
// Test settings on every node without saving them
router.post("/storage/test", admin, async (ctx) => {
  ctx.body = await testBackupStorage(completeBackupStorage(ctx.request.body));
});

// [Top-level Permission]
// The backups of instances that are about to be deleted
router.post(
  "/summary",
  admin,
  validator({ query: { daemonId: String }, body: { uuids: Array } }),
  async (ctx) => {
    const service = RemoteServiceSubsystem.getInstance(String(ctx.query.daemonId));
    // A node without backup support has no backups to lose.
    if (service?.available && (await checkBackupOutdated(service))) {
      ctx.body = { storage: "notConfigured", instances: [] };
      return;
    }
    ctx.body = await new RemoteRequest(service).request("backup/summary", {
      instanceUuids: ctx.request.body.uuids
    });
  }
);

export default router;
