import Router from "@koa/router";
import type Koa from "koa";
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
import { logger } from "../service/log";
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

const target = (ctx: Koa.ParameterizedContext) => ({
  daemonId: String(ctx.query.daemonId),
  instanceUuid: String(ctx.query.uuid)
});

function send(ctx: Koa.ParameterizedContext, event: string, data: object) {
  const service = RemoteServiceSubsystem.getInstance(target(ctx).daemonId);
  return new RemoteRequest(service).request(event, data);
}

async function logTask(
  ctx: Koa.ParameterizedContext,
  type: "instance_task_create" | "instance_task_delete",
  name: string
) {
  const { daemonId, instanceUuid } = target(ctx);
  operationLogger.log(type, {
    ...getOperationLoggerOperator(ctx),
    instance_id: instanceUuid,
    daemon_id: daemonId,
    instance_name: await getInstanceNameSafely(daemonId, instanceUuid),
    task_name: name
  });
}

/** The checked task of a request. Undefined when the user may not save it; that is answered. */
async function readTask(ctx: Koa.ParameterizedContext) {
  const { daemonId, instanceUuid } = target(ctx);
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
      return undefined;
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
  return {
    instanceUuid,
    name,
    count: Number(task.count),
    time: String(task.time),
    actions: task.actions,
    type: Number(task.type)
  };
}

const TASK = {
  query: { daemonId: String, uuid: String },
  body: { name: String, count: Number, time: String, actions: Array, type: Number }
};

// [Low-level Permission]
// create a scheduled task
router.post("/", permission({ level: ROLE.USER }), validator(TASK), async (ctx) => {
  try {
    const task = await readTask(ctx);
    if (!task) return;
    await logTask(ctx, "instance_task_create", task.name);
    ctx.body = await send(ctx, "schedule/register", task);
  } catch (err) {
    ctx.body = err;
  }
});

// [Low-level Permission]
// Replace the scheduled task of the same name. When that fails the previous one is
// kept, also one this user may not create again: a task with a backup continues to
// run after the permission was withdrawn.
router.put("/", permission({ level: ROLE.USER }), validator(TASK), async (ctx) => {
  try {
    const task = await readTask(ctx);
    if (!task) return;
    const { instanceUuid, name } = task;
    const tasks: { name: string }[] = await send(ctx, "schedule/list", { instanceUuid });
    const previous = tasks.find((v) => v.name === name);
    await logTask(ctx, "instance_task_delete", name);
    await logTask(ctx, "instance_task_create", name);
    try {
      await send(ctx, "schedule/delete", { instanceUuid, name });
      ctx.body = await send(ctx, "schedule/register", task);
    } catch (err) {
      if (previous) await restoreTask(ctx, previous);
      throw err;
    }
  } catch (err) {
    ctx.body = err;
  }
});

async function restoreTask(ctx: Koa.ParameterizedContext, task: { name: string }) {
  try {
    await send(ctx, "schedule/register", task);
  } catch (error: any) {
    // Also when nothing was lost: the node refuses a name that is still in use.
    logger.warn(`Schedule ${task.name} was not registered again: ${error?.message}`);
  }
}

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
