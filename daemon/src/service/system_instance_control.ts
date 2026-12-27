import { Cron } from "croner";
import {
  hasBackupAction,
  validateScheduleActions,
  validateScheduleTrigger
} from "mcsmanager-common";
import StorageSubsystem from "../common/system_storage";
import Instance, { GLOBAL_INSTANCE_UUID_KEY } from "../entity/instance/instance";
import { $t } from "../i18n";
import { sleep } from "../utils/sleep";
import { backupService } from "./backup";
import logger from "./log";
import { SCHEDULE_CRON_OPTIONS } from "./schedule_cron";
import FileManager from "./system_file";
import InstanceSubsystem from "./system_instance";

export enum ScheduleActionTypeEnum {
  Delay = "delay",
  Command = "command",
  Stop = "stop",
  Start = "start",
  Restart = "restart",
  Kill = "kill",
  Backup = "backup"
}

export const ScheduleTypeEnum = {
  Interval: 1,
  Cycle: 2,
  Specify: 3
};

interface IScheduleAction {
  type: string;
  payload: string;
}

// Scheduled task configuration item interface
interface IScheduleTask {
  instanceUuid: string;
  name: string;
  count: number;
  time: string;
  action: string | undefined;
  payload: string | undefined;
  actions: IScheduleAction[];
  type: number;
}

// Scheduled task timer/periodic task interface
interface IScheduleJob {
  cancel: Function;
}

function validateTaskName(key: string, name: unknown) {
  if (
    typeof name !== "string" ||
    !FileManager.checkFileName(name) ||
    !StorageSubsystem.checkFileName(`${key}_${name}`)
  ) {
    throw new Error($t("TXT_CODE_system_instance_control.illegalName"));
  }
}

// Same rule as the panel (common/src/schedule_trigger.ts). Runs before any
// timer or expression parser sees the trigger.
function assertValidTrigger(task: Pick<IScheduleTask, "type" | "time">) {
  const error = validateScheduleTrigger(task.type, task.time);
  if (error) throw new Error($t(error.key, error.params ?? {}));
}

// Only for new tasks: a stored one with an unknown action loads and skips it.
function assertValidActions(task: IScheduleTask) {
  const error = validateScheduleActions(task.type, task.time, task.actions);
  if (error) throw new Error($t(error.key, error.params ?? {}));
  if (hasBackupAction(task.actions) && task.instanceUuid === GLOBAL_INSTANCE_UUID_KEY) {
    throw new Error($t("TXT_CODE_backup.unsupportedInstance"));
  }
}

// @Entity
// Schedule task configuration data entity class
class TaskConfig implements IScheduleTask {
  instanceUuid = "";
  name = "";
  count = 1;
  time = "";
  action: string | undefined = undefined;
  payload: string | undefined = undefined;
  actions: IScheduleAction[] = [];
  type = 1;
}

class IntervalJob implements IScheduleJob {
  public job: NodeJS.Timeout;

  constructor(private callback: () => void, public time: number) {
    this.job = setInterval(callback, time * 1000);
  }

  cancel() {
    clearInterval(this.job);
  }
}

class CronJob implements IScheduleJob {
  private readonly cron: Cron;

  constructor(pattern: string, callback: () => void) {
    this.cron = new Cron(pattern, { ...SCHEDULE_CRON_OPTIONS }, callback);
  }

  cancel() {
    this.cron.stop();
  }
}

// Scheduled task instance class
class Task {
  constructor(public config: TaskConfig, public job?: IScheduleJob) {}
}

class InstanceControlSubsystem {
  public readonly taskMap = new Map<string, Array<Task>>();
  /** Tasks with a backup that are being executed. */
  private readonly executing = new Set<IScheduleTask>();

  constructor() {
    // Initialize all persistent data and load into memory one by one
    // A stored task that can no longer be registered is skipped with a warning.
    // Its file is never rewritten or deleted here, and startup always continues.
    StorageSubsystem.list("TaskConfig").forEach((uuid) => {
      let config: TaskConfig | undefined;
      try {
        config = StorageSubsystem.load("TaskConfig", TaskConfig, uuid) as TaskConfig;
        // Checked before the legacy migration below, which rewrites the file.
        assertValidTrigger(config);
        // load old task config
        if (config.action && config.payload) {
          config.actions[config.actions.length] = {
            type: config.action,
            payload: config.payload
          };
          config.action = undefined;
          config.payload = undefined;
          StorageSubsystem.store("TaskConfig", uuid, config);
        }
        this.registerScheduleJob(config, false);
      } catch (error: any) {
        logger.warn(
          $t("TXT_CODE_schedule_trigger.skipStored", {
            instance: config?.instanceUuid ?? "",
            name: config?.name ?? uuid,
            reason: error?.message ?? String(error)
          })
        );
      }
    });
  }

  public registerScheduleJob(task: IScheduleTask, needStore = true) {
    const key = `${task.instanceUuid}`;
    validateTaskName(key, task.name);
    assertValidTrigger(task);
    if (needStore) assertValidActions(task);
    if (!this.taskMap.has(key)) {
      this.taskMap.set(key, []);
    }
    const registeredTask = this.taskMap.get(key);
    if (registeredTask && registeredTask?.length >= 8)
      throw new Error($t("TXT_CODE_system_instance_control.execLimit"));
    if (!this.checkTask(key, task.name))
      throw new Error($t("TXT_CODE_system_instance_control.existRepeatTask"));
    if (task.actions?.length > 10) throw new Error($t("TXT_CODE_3e107108"));
    if (needStore)
      logger.info(
        $t("TXT_CODE_system_instance_control.crateTask", {
          name: task.name,
          task: JSON.stringify(task)
        })
      );

    let job: IScheduleJob;

    if (Number(task.type) === ScheduleTypeEnum.Interval) {
      // Unit: seconds (validated by assertValidTrigger)
      const internalTime = Number(task.time);

      // task.type=1: Time interval scheduled task, implemented with built-in timer
      job = new IntervalJob(() => {
        if (this.executing.has(task)) return;
        this.action(task);
        if (task.count === -1) return;
        if (task.count === 1) {
          job.cancel();
          this.deleteTask(key, task.name);
        } else {
          task.count--;
          this.updateTaskConfig(key, task.name, task);
        }
      }, internalTime);
    } else {
      // task.type=2/3: cron trigger (validated by assertValidTrigger), run by croner
      job = new CronJob(task.time, () => {
        if (this.executing.has(task)) return;
        this.action(task);
        if (task.count === -1 || String(task.count) === "") return;
        if (task.count === 1) {
          job.cancel();
          this.deleteTask(key, task.name);
        } else {
          task.count--;
          this.updateTaskConfig(key, task.name, task);
        }
      });
    }
    const newTask = new Task(task, job);
    this.taskMap.get(key)?.push(newTask);
    if (needStore) {
      StorageSubsystem.store("TaskConfig", `${key}_${newTask.config.name}`, newTask.config);
    }
    if (needStore)
      logger.info($t("TXT_CODE_system_instance_control.crateSuccess", { name: task.name }));
  }

  public listScheduleJob(instanceUuid: string) {
    const key = `${instanceUuid}`;
    const arr = this.taskMap.get(key) || [];
    const res: IScheduleTask[] = [];
    arr.forEach((v) => {
      res.push(v.config);
    });
    return res;
  }

  public async action(task: IScheduleTask) {
    // A backup can take longer than the interval. A second firing would start the
    // server in the middle of the "stop, backup, start" of the first one.
    if (hasBackupAction(task.actions)) this.executing.add(task);
    try {
      const actions = task.actions;
      const instanceUuid = task.instanceUuid;
      const instance = InstanceSubsystem.getInstance(instanceUuid);

      // If the instance has been deleted, it needs to be automatically destroyed
      if (!instance || !instance?.config) {
        return this.deleteScheduleTask(task.instanceUuid, task.name);
      }

      for (const action of actions) {
        const actionType = action.type;
        const payload = action.payload;
        const instanceStatus = instance.status();
        if (actionType === ScheduleActionTypeEnum.Delay) {
          const delayTime = parseInt(payload);
          await sleep(isNaN(delayTime) ? 0 : delayTime);
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Start) {
          if (instanceStatus === Instance.STATUS_STOP) {
            await instance.execPreset("start");
          }
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Stop) {
          if (instanceStatus === Instance.STATUS_RUNNING) {
            await instance.execPreset("stop");
          }
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Restart) {
          if (
            instanceStatus === Instance.STATUS_RUNNING ||
            instanceStatus === Instance.STATUS_STOP
          ) {
            await instance.execPreset("restart");
          }
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Command) {
          if (instanceStatus === Instance.STATUS_RUNNING) {
            await instance.execPreset("command", payload);
          }
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Kill) {
          await instance.execPreset("kill");
          continue;
        }
        if (actionType === ScheduleActionTypeEnum.Backup) {
          // Waits for the end and never throws; failures appear on the backup page.
          await backupService.runScheduledBackup(instanceUuid);
          // Nothing may start any more: the instances are about to be ended.
          if (backupService.isShutdown()) return;
          // The instance can be deleted in that time.
          if (InstanceSubsystem.getInstance(instanceUuid) !== instance) return;
          continue;
        }

        // Limit execution frequency to prevent user scheduled tasks from causing performance issues
        await sleep(100);
      }
    } catch {
      // ignore error
    } finally {
      this.executing.delete(task);
    }
  }

  public deleteInstanceAllTask(instanceUuid: string) {
    const tasks = this.listScheduleJob(instanceUuid);
    if (tasks)
      tasks.forEach((v) => {
        this.deleteScheduleTask(instanceUuid, v.name);
      });
  }

  public deleteScheduleTask(instanceUuid: string, name: string) {
    const key = `${instanceUuid}`;
    validateTaskName(key, name);
    this.deleteTask(key, name);
  }

  private deleteTask(key: string, name: string) {
    this.taskMap.get(key)?.forEach((v, index, arr) => {
      if (v?.config?.name === name) {
        v?.job?.cancel();
        arr.splice(index, 1);
      }
    });
    StorageSubsystem.delete("TaskConfig", `${key}_${name}`);
  }

  private checkTask(key: string, name: string) {
    let f = true;
    this.taskMap?.get(key)?.forEach((v) => {
      if (v.config.name === name) f = false;
    });
    return f;
  }

  private updateTaskConfig(key: string, name: string, data: IScheduleTask) {
    const list = this.taskMap.get(key);
    for (const index in list) {
      const t = list[index as any];
      if (t.config.name === name) {
        list[index as any].config = data;
        break;
      }
    }
  }
}

export default new InstanceControlSubsystem();
