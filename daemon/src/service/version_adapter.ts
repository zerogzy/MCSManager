import StorageSubsystem from "../common/system_storage";
import logger from "./log";
import { t } from "i18next";
import {
  migrateLegacyUpdateSourceUrl,
  migrateLegacyUpdateSourceUrlFallback
} from "mcsmanager-common";
import { globalConfiguration } from "../entity/config";

function readCategoryConfig(configCategory: string, callback: (config: any) => boolean) {
  const configPaths = StorageSubsystem.readDir(configCategory);
  for (const configPath of configPaths) {
    try {
      const config = JSON.parse(StorageSubsystem.readFile(configPath));
      if (callback(config)) {
        logger.info(t("TXT_CODE_6b2a9cab"), configPath);
        StorageSubsystem.writeFile(configPath, JSON.stringify(config, null, 4));
      }
    } catch (error: any) {
      logger.error(t("TXT_CODE_fb75aba9"), error);
    }
  }
}

function refactorInstanceConfig(config: any) {
  if (isNaN(config.passWordType)) config.passWordType = 0;
  if (typeof config.endTime === "string") {
    config.endTime = new Date(config.endTime).getTime();
    return true;
  }
  return false;
}

/**
 * The update sources moved to this fork: the primary default is now the fork's
 * GitHub Release manifest and the backup default is empty (no backup source).
 * A persisted primary `updateSourceUrl` still holding a previous default (the
 * official GitHub Release manifest or the legacy mcsmanager.com hosting) is
 * rewritten to the fork default, and a persisted backup
 * `updateSourceUrlFallback` still holding the legacy mcsmanager.com hosting is
 * cleared. Any operator-customized URL is left untouched. Idempotent: after one
 * rewrite neither value matches a previous default.
 */
function upgradeUpdateSourceUrl() {
  const config = globalConfiguration?.config;
  if (!config) return;
  let changed = false;
  const migrated = migrateLegacyUpdateSourceUrl(config.updateSourceUrl);
  if (migrated !== config.updateSourceUrl) {
    logger.warn(`Upgrading update source addr from ${config.updateSourceUrl} to ${migrated}`);
    config.updateSourceUrl = migrated;
    changed = true;
  }
  const migratedFallback = migrateLegacyUpdateSourceUrlFallback(config.updateSourceUrlFallback);
  if (migratedFallback !== config.updateSourceUrlFallback) {
    logger.warn(
      `Upgrading backup update source addr from ${config.updateSourceUrlFallback} to "${migratedFallback}"`
    );
    config.updateSourceUrlFallback = migratedFallback;
    changed = true;
  }
  if (changed) globalConfiguration.store();
}

function detectConfig() {
  upgradeUpdateSourceUrl();
  readCategoryConfig("InstanceConfig", refactorInstanceConfig);
}

export default { detectConfig };
