import Router from "@koa/router";
import type Koa from "koa";
import { diffConfig } from "../common/config_diff";
import { ROLE } from "../entity/user";
import { $t } from "../i18n";
import { speedLimit } from "../middleware/limit";
import permission from "../middleware/permission";
import validator from "../middleware/validator";
import { canPickBackupFiles, canUseBackups } from "../service/backup/access";
import { isRefusal, requestBackup } from "../service/backup/request";
import { getInstanceNameSafely } from "../service/instance_name_service";
import { getOperationLoggerOperator, operationLogger } from "../service/operation_logger";
import { getUserFromCtx, getUserUuid } from "../service/passport_service";
import { isHaveInstanceByUuid } from "../service/permission_service";
import { systemConfig } from "../setting";

// Backups of one instance. Requests the node understands but does not carry out
// are answered with status 200 and { accepted: false, code } (design D13).

const router = new Router({ prefix: "/protected_backup" });

type Ctx = Koa.ParameterizedContext;

/** Listing a large folder makes restic read the whole tree. */
const LIST_TIMEOUT_MS = 30 * 1000;
const WRITE_COOLDOWN_SECONDS = 3;

const TARGET = { query: { daemonId: String, uuid: String } };
const user = permission({ level: ROLE.USER });
const admin = permission({ level: ROLE.ADMIN });

function forbid(ctx: Ctx, message = $t("TXT_CODE_permission.forbidden")) {
  ctx.status = 403;
  ctx.body = message;
}

const target = (ctx: Ctx) => ({
  daemonId: String(ctx.query.daemonId),
  instanceUuid: String(ctx.query.uuid)
});

function send(ctx: Ctx, event: string, data?: object, timeout?: number) {
  const { daemonId, instanceUuid } = target(ctx);
  return requestBackup(daemonId, instanceUuid, event, data, timeout);
}

async function logFields(ctx: Ctx) {
  const { daemonId, instanceUuid } = target(ctx);
  return {
    ...getOperationLoggerOperator(ctx),
    daemon_id: daemonId,
    instance_id: instanceUuid,
    instance_name: await getInstanceNameSafely(daemonId, instanceUuid)
  };
}

const mayPickFiles = (ctx: Ctx) => canPickBackupFiles(getUserFromCtx(ctx), systemConfig);
const isAdmin = (ctx: Ctx) => (getUserFromCtx(ctx)?.permission ?? 0) >= ROLE.ADMIN;

router.use(async (ctx, next) => {
  const { daemonId, instanceUuid } = target(ctx);
  if (!isHaveInstanceByUuid(getUserUuid(ctx), daemonId, instanceUuid)) {
    return forbid(ctx, $t("TXT_CODE_permission.forbiddenInstance"));
  }
  if (!canUseBackups(getUserFromCtx(ctx), systemConfig)) return forbid(ctx);
  await next();
});

// [Low-level Permission]
// Everything the backup page shows; polled every few seconds
router.get(
  "/status",
  speedLimit(0.1),
  permission({ level: ROLE.USER, speedLimit: false }),
  validator(TARGET),
  async (ctx) => {
    ctx.body = await send(ctx, "status", { refresh: ctx.query.refresh === "true" });
  }
);

// [Low-level Permission]
// One page of a folder inside a backup
router.get(
  "/files",
  speedLimit(0.1),
  user,
  validator({ query: { ...TARGET.query, backupId: String } }),
  async (ctx) => {
    if (!mayPickFiles(ctx)) return forbid(ctx);
    ctx.body = await send(
      ctx,
      "list_files",
      {
        backupId: ctx.query.backupId,
        folder: String(ctx.query.folder ?? ""),
        page: Number(ctx.query.page) || 1
      },
      LIST_TIMEOUT_MS
    );
  }
);

// [Low-level Permission]
// Scope and number of kept backups; administrators also set the size limit
router.put(
  "/settings",
  speedLimit(WRITE_COOLDOWN_SECONDS),
  user,
  validator(TARGET),
  async (ctx) => {
    const { scope, keep, limitGb } = ctx.request.body ?? {};
    if (limitGb !== undefined && !isAdmin(ctx)) return forbid(ctx);
    if (scope !== undefined && !mayPickFiles(ctx)) return forbid(ctx);
    const answer = await send(ctx, "settings", { scope, keep, limitGb });
    if (!isRefusal(answer)) {
      const diff = diffConfig(answer.before, answer.after);
      if (diff) {
        operationLogger.log("instance_backup_settings", {
          ...(await logFields(ctx)),
          config_before: diff.before,
          config_after: diff.after
        });
      }
    }
    ctx.body = answer;
  }
);

// [Low-level Permission]
// Start a backup
router.post("/", speedLimit(WRITE_COOLDOWN_SECONDS), user, validator(TARGET), async (ctx) => {
  const answer = await send(ctx, "create");
  if (!isRefusal(answer)) {
    operationLogger.log("instance_backup_create", await logFields(ctx));
  }
  ctx.body = answer;
});

// [Low-level Permission]
// Cancel the waiting or running task
router.post("/cancel", speedLimit(WRITE_COOLDOWN_SECONDS), user, validator(TARGET), async (ctx) => {
  ctx.body = await send(ctx, "cancel");
});

// [Low-level Permission]
// Start a restore of the whole backup, or of the given items
router.post(
  "/restore",
  speedLimit(WRITE_COOLDOWN_SECONDS),
  user,
  validator({ ...TARGET, body: { backupId: String, mode: String } }),
  async (ctx) => {
    const { backupId, mode, items = [] } = ctx.request.body;
    if (!Array.isArray(items)) throw new Error('"items" is not an array');
    const partial = items.length > 0;
    if (partial && !mayPickFiles(ctx)) return forbid(ctx);
    const answer = await send(ctx, "restore", { backupId, mode, items });
    if (!isRefusal(answer)) {
      operationLogger.log(
        "instance_backup_restore",
        { ...(await logFields(ctx)), backup_time: answer.backupTime, mode, partial },
        "warning"
      );
    }
    ctx.body = answer;
  }
);

// [Low-level Permission]
// Forget an unfinished restore without repairing it
router.post(
  "/dismiss",
  speedLimit(WRITE_COOLDOWN_SECONDS),
  user,
  validator(TARGET),
  async (ctx) => {
    const answer = await send(ctx, "dismiss");
    if (!isRefusal(answer)) {
      operationLogger.log("instance_backup_dismiss", await logFields(ctx), "warning");
    }
    ctx.body = answer;
  }
);

// [Low-level Permission]
// Delete one backup
router.delete(
  "/",
  speedLimit(WRITE_COOLDOWN_SECONDS),
  user,
  validator({ query: { ...TARGET.query, backupId: String } }),
  async (ctx) => {
    const answer = await send(ctx, "delete", { backupId: ctx.query.backupId });
    if (!isRefusal(answer)) {
      operationLogger.log(
        "instance_backup_delete",
        { ...(await logFields(ctx)), backup_time: answer.backupTime },
        "warning"
      );
    }
    ctx.body = answer;
  }
);

// [Top-level Permission]
// Delete all backups of the instance
router.delete("/all", admin, validator(TARGET), async (ctx) => {
  const answer = await send(ctx, "clear");
  if (!isRefusal(answer)) {
    operationLogger.log("instance_backup_clear", await logFields(ctx), "error");
  }
  ctx.body = answer;
});

// [Top-level Permission]
// Repeat the download of the backup component of the node
router.post("/component", admin, validator(TARGET), async (ctx) => {
  ctx.body = await send(ctx, "component_download");
});

export default router;
