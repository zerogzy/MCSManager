import type Instance from "../entity/instance/instance";
import { $t } from "../i18n";
import { backupService, backupStorage } from "../service/backup";
import { BackupRefusedError } from "../service/backup/reasons";
import type RouterContext from "../entity/ctx";
import * as protocol from "../service/protocol";
import { routerApp } from "../service/router_app";
import InstanceSubsystem from "../service/system_instance";

/** Answers with the result, or with the code of a refusal (design D13). */
async function answer(ctx: RouterContext, work: () => unknown) {
  try {
    protocol.response(ctx, await work());
  } catch (error: any) {
    if (error instanceof BackupRefusedError) {
      protocol.response(ctx, { accepted: false, code: error.code, detail: error.detail });
    } else {
      protocol.responseError(ctx, error);
    }
  }
}

/** Registers an event about one instance. */
function onInstance(event: string, work: (instance: Instance, data: any) => unknown) {
  routerApp.on(`backup/${event}`, (ctx, data) =>
    answer(ctx, () => {
      const instance = InstanceSubsystem.getInstance(data?.instanceUuid);
      if (!instance) throw new Error($t("TXT_CODE_3bfb9e04"));
      return work(instance, data);
    })
  );
}

/** For events that change something: they answer before the task ends. */
function onInstanceAction(event: string, work: (instance: Instance, data: any) => unknown) {
  onInstance(event, async (instance, data) => {
    const result = await work(instance, data);
    return { accepted: true, ...(result as object | undefined) };
  });
}

onInstance("status", (instance, data) => backupService.status(instance, data.refresh === true));
onInstance("list_files", (instance, data) =>
  backupService.listFiles(instance, data.backupId, data.folder ?? "", Number(data.page) || 1)
);
onInstance("purge_status", (instance) => backupService.purgeStatus(instance.instanceUuid));

onInstanceAction("settings", (instance, { scope, keep, limitGb }) =>
  backupService.changeSettings(instance, { scope, keep, limitGb })
);
onInstanceAction("create", (instance) => backupService.startBackup(instance));
onInstanceAction("cancel", (instance) => backupService.cancel(instance));
onInstanceAction("restore", (instance, { backupId, mode, items }) =>
  backupService.startRestore(instance, { backupId, mode, items })
);
onInstanceAction("delete", (instance, data) => backupService.startDelete(instance, data.backupId));
onInstanceAction("clear", (instance) => backupService.startClear(instance));
onInstanceAction("dismiss", (instance) => backupService.dismissUnfinished(instance));

// What the confirmation of an instance deletion shows.
routerApp.on("backup/summary", (ctx, data) =>
  answer(ctx, () => {
    const uuids: unknown[] = Array.isArray(data?.instanceUuids) ? data.instanceUuids : [];
    const instances = uuids.map((uuid) => InstanceSubsystem.getInstance(String(uuid)));
    return backupService.summary(instances.filter((v) => v !== undefined));
  })
);

routerApp.on("backup/component_download", (ctx) =>
  answer(ctx, () => {
    backupService.retryComponentDownload();
    return { accepted: true };
  })
);

// Replaces the storage settings of this node. Neither answer nor log may hold a key.
routerApp.on("backup/storage", (ctx, data) =>
  answer(ctx, () => {
    backupStorage.replace(data);
    return true;
  })
);

// Tests the settings of the form, or the stored ones without data.
routerApp.on("backup/storage_test", (ctx, data) =>
  answer(ctx, async () => ({ result: await backupStorage.test(data?.settings) }))
);
