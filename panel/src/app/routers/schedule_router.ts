import Router from "@koa/router";
import {
  hasBackupAction,
  validateScheduleActions,
  validateScheduleTrigger
} from "mcsmanager-common";
import { FILENAME_BLACKLIST } from "../const";
import { ROLE } from "../entity/user";
import { $t } from "../i18n";
import permission from "../middleware/permission";
import validator from "../middleware/validator";
import { canUseBackups } from "../service/backup/access";
import { checkBackupOutdated } from "../service/backup/support";
import { getInstanceNameSafely } from "../service/instance_name_service";
import { getOperationLoggerOperator, operationLogger } from "../service/operation_logger";
import { getUserFromCtx, getUserUuid } from "../service/passport_service";
import { isHaveInstanceByUuid } from "../service/permission_service";
import RemoteRequest from "../service/remote_command";
import RemoteServiceSubsystem from "../service/remote_service";
import { systemConfig } from "../setting";
const router = new Router({ prefix: "/protected_schedule" });

function validateTaskName(name: unknown): asserts name is string {
  if (
    typeof name !== "string" ||
    !name ||
    name.includes("\0") ||
    FILENAME_BLACKLIST.some((ch) => name.includes(ch))
  ) {
    throw new Error($t("TXT_CODE_router.schedule.invalidName"));
  }
}

// Routing permission verification middleware
router.use(async (ctx, next) => {
  const instanceUuid = String(ctx.query.uuid);
  const daemonId = String(ctx.query.daemonId);
  const userUuid = getUserUuid(ctx);
  if (isHaveInstanceByUuid(userUuid, daemonId, instanceUuid)) {
    await next();
  } else {
    ctx.status = 403;
    ctx.body = $t("TXT_CODE_permission.forbiddenInstance");
  }
});

// [Low-level Permission]
// Get the list of scheduled tasks
router.get(
  "/",
  permission({ level: ROLE.USER }),
  validator({ query: { daemonId: String, uuid: String } }),
  async (ctx) => {
    try {
      const daemonId = String(ctx.query.daemonId);
      const instanceUuid = String(ctx.query.uuid);
      const list = await new RemoteRequest(RemoteServiceSubsystem.getInstance(daemonId)).request(
        "schedule/list",
        {
          instanceUuid
        }
      );
      ctx.body = list;
    } catch (err) {
      ctx.body = err;
    }
  }
);

// [Low-level Permission]
// create a scheduled task
router.post(
  "/",
  permission({ level: ROLE.USER }),
  validator({
    query: { daemonId: String, uuid: String },
    body: { name: String, count: Number, time: String, actions: Array, type: Number }
  }),
  async (ctx) => {
    try {
      const daemonId = String(ctx.query.daemonId);
      const instanceUuid = String(ctx.query.uuid);
      const task = ctx.request.body;

      const name = String(task.name);
      validateTaskName(name);
      // Same rule as the daemon (common/src/schedule_trigger.ts); checked here so an
      // invalid trigger is never logged or forwarded.
      const triggerError =
        validateScheduleTrigger(task.type, task.time) ??
        validateScheduleActions(task.type, task.time, task.actions);
      if (triggerError) throw new Error($t(triggerError.key, triggerError.params ?? {}));
      if (hasBackupAction(task.actions)) {
        if (!canUseBackups(getUserFromCtx(ctx), systemConfig)) {
          ctx.status = 403;
          ctx.body = $t("TXT_CODE_permission.forbidden");
          return;
        }
        // An older node would accept the task and then do nothing.
        const service = RemoteServiceSubsystem.getInstance(daemonId);
        if (service?.available) {
          if (await checkBackupOutdated(service)) {
            throw new Error($t("TXT_CODE_backup.nodeOutdated"));
          }
          // Still not known: the same text as for any other request without an answer.
          if (!service.supportsBackup) throw new Error($t("TXT_CODE_bd99b64e"));
        }
      }

      operationLogger.log("instance_task_create", {
        ...getOperationLoggerOperator(ctx),
        instance_id: instanceUuid,
        daemon_id: daemonId,
        instance_name: await getInstanceNameSafely(daemonId, instanceUuid),
        task_name: name
      });

      ctx.body = await new RemoteRequest(RemoteServiceSubsystem.getInstance(daemonId)).request(
        "schedule/register",
        {
          instanceUuid,
          name,
          count: Number(task.count),
          time: String(task.time),
          actions: task.actions,
          type: Number(task.type)
        }
      );
    } catch (err) {
      ctx.body = err;
    }
  }
);

// [Low-level Permission]
// delete scheduled task
router.delete(
  "/",
  permission({ level: ROLE.USER }),
  validator({ query: { daemonId: String, uuid: String } }),
  async (ctx) => {
    try {
      const daemonId = String(ctx.query.daemonId);
      const instanceUuid = String(ctx.query.uuid);
      const name = ctx.query.task_name;
      validateTaskName(name);

      operationLogger.log("instance_task_delete", {
        ...getOperationLoggerOperator(ctx),
        instance_id: instanceUuid,
        daemon_id: daemonId,
        instance_name: await getInstanceNameSafely(daemonId, instanceUuid),
        task_name: name
      });

      ctx.body = await new RemoteRequest(RemoteServiceSubsystem.getInstance(daemonId)).request(
        "schedule/delete",
        {
          instanceUuid,
          name
        }
      );
    } catch (err) {
      ctx.body = err;
    }
  }
);

export default router;
