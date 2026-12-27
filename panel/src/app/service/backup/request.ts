import RemoteRequest from "../remote_command";
import RemoteServiceSubsystem from "../remote_service";
import { GLOBAL_INSTANCE_UUID } from "../sftp/entitlements";
import { checkBackupOutdated } from "./support";

/** The daemon first asks the storage (3 s) and checks the files on disk. */
const ACTION_TIMEOUT_MS = 15 * 1000;

/** A request that was understood but not carried out; the browser holds the texts. */
export interface BackupRefusal {
  accepted: false;
  code: string;
  detail?: string;
}

export function isRefusal(answer: any): answer is BackupRefusal {
  return answer?.accepted === false;
}

/** Sends a backup event to the node of an instance, or says why that is impossible. */
export async function requestBackup<T = any>(
  daemonId: string,
  instanceUuid: string,
  event: string,
  data: object = {},
  timeout = ACTION_TIMEOUT_MS
): Promise<T | BackupRefusal> {
  if (instanceUuid === GLOBAL_INSTANCE_UUID) {
    return { accepted: false, code: "unsupportedInstance" };
  }
  const service = RemoteServiceSubsystem.getInstance(daemonId);
  if (!service?.available) return { accepted: false, code: "nodeOffline" };
  if (await checkBackupOutdated(service)) return { accepted: false, code: "nodeOutdated" };
  return new RemoteRequest(service).request<T>(
    `backup/${event}`,
    { ...data, instanceUuid },
    timeout
  );
}
