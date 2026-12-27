import type RemoteService from "../../entity/remote_service";

/** The browser waits for these questions, so they end like every other request. */
const REQUEST_TIMEOUT_MS = 6000;

/** The node said what it can do, and backups are not part of it. */
export function isBackupOutdated(service: RemoteService) {
  return !service.supportsBackup && !service.featuresUnknown;
}

/**
 * The same, after another try when the features of the node could not be read
 * yet. Without an answer the node does not count as outdated.
 */
export async function checkBackupOutdated(service: RemoteService) {
  if (service.featuresUnknown && !service.supportsBackup) {
    await service.refreshFeatures(REQUEST_TIMEOUT_MS);
  }
  return isBackupOutdated(service);
}
