import type { OperationLoggerItemPayload } from "../../../types/operation_logger";
import { logger } from "../log";
import { operationLogger } from "../operation_logger";
import RemoteRequest from "../remote_command";
import RemoteServiceSubsystem from "../remote_service";
import userSystem from "../user_service";

// Deleting instances in two steps (design D11). The node first deletes the
// backups of an instance, which can take long; the panel waits in the background
// and repeats the request. Assignments and the log follow the real removal.

export const POLL_INTERVAL_MS = 3000;
/** No usable answer for about 5 minutes: give up, the instance is kept. */
const MAX_FAILED_POLLS = 100;

interface Target {
  instanceUuid: string;
  nickname: string;
}

interface InstanceDeletionResult {
  instanceUuids: string[];
  instances: Target[];
  /** Being deleted; the instance disappears when its backups are gone. */
  purging: Target[];
  /** Kept, with the reason why. */
  refused: (Target & { reason: string })[];
}

type Operator = Pick<
  OperationLoggerItemPayload["instance_delete"],
  "operator_ip" | "operator_name" | "operator_source"
>;

interface Request {
  daemonId: string;
  deleteFile: boolean;
  operator: Operator;
}

const waiting = new Set<string>();

async function sendDeletion({ daemonId, deleteFile }: Request, instanceUuids: string[]) {
  const service = RemoteServiceSubsystem.getInstance(daemonId);
  // The node may ask the storage (3 s) before it answers.
  const answer = await new RemoteRequest(service).request(
    "instance/delete",
    { instanceUuids, deleteFile },
    15 * 1000
  );
  // Older nodes answer with the removed instances only.
  return { purging: [], refused: [], ...answer } as InstanceDeletionResult;
}

function finishRemoved({ daemonId, operator }: Request, instances: Target[]) {
  if (!instances.length) return;
  userSystem.deleteUserInstances(
    null,
    instances.map(({ instanceUuid }) => ({ instanceUuid, daemonId })),
    true
  );
  for (const { instanceUuid, nickname } of instances) {
    operationLogger.log(
      "instance_delete",
      {
        ...operator,
        daemon_id: daemonId,
        instance_id: instanceUuid,
        instance_name: nickname
      },
      "error"
    );
  }
}

function logKept({ instanceUuid }: Target, reason: string) {
  logger.warn(`The deletion of instance ${instanceUuid} was not completed: ${reason}`);
}

async function waitForPurge(request: Request, target: Target) {
  const { daemonId } = request;
  const { instanceUuid } = target;
  let failedPolls = 0;
  while (failedPolls < MAX_FAILED_POLLS) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS).unref?.());
    try {
      const service = RemoteServiceSubsystem.getInstance(daemonId);
      if (!service) return;
      const status = await new RemoteRequest(service).request("backup/purge_status", {
        instanceUuid
      });
      if (status.state === "running") {
        failedPolls = 0;
        continue;
      }
      if (status.state !== "done") {
        // "none": the node restarted or waited too long. The instance still exists.
        return logKept(target, status.reason ?? status.state);
      }
      const result = await sendDeletion(request, [instanceUuid]);
      finishRemoved(request, result.instances);
      // The storage was changed meanwhile, and there are backups in the new one too.
      if (result.purging.length) continue;
      if (!result.instances.length) logKept(target, result.refused[0]?.reason ?? "unknown");
      return;
    } catch {
      // Also when the second step fails. It must end some time: a deletion that is
      // repeated forever would remove the instance long after the request.
      failedPolls++;
    }
  }
  logKept(target, "the node did not answer");
}

function startWaiting(request: Request, target: Target) {
  const key = `${request.daemonId}/${target.instanceUuid}`;
  if (waiting.has(key)) return;
  waiting.add(key);
  void waitForPurge(request, target).finally(() => waiting.delete(key));
}

/** Deletes instances. Those with backups follow later, see `purging`. */
export async function deleteInstances(request: Request, instanceUuids: string[]) {
  const result = await sendDeletion(request, instanceUuids);
  finishRemoved(request, result.instances);
  for (const target of result.purging) startWaiting(request, target);
  return result;
}
