import Instance from "../entity/instance/instance";
import * as protocol from "../service/protocol";
import { routerApp } from "../service/router_app";
import InstanceSubsystem from "../service/system_instance";

import fs from "fs-extra";
import i18next from "i18next";
import { normalizeLanguageCode, systemInfo, toBoolean, toNumber, toText } from "mcsmanager-common";
import { LOCAL_PRESET_LANG_PATH } from "../const";
import { globalConfiguration } from "../entity/config";
import { $t } from "../i18n";
import { DockerManager } from "../service/docker_service";
import { daemonFeatures } from "../service/instance_trend";
import { HIDE_HARDWARE_FEATURE, hideHardwareService } from "../service/hide_hardware";
import { sftpService } from "../service/sftp";
import logger from "../service/log";
import VisualDataSubsystem from "../service/system_visual_data";
import { getVersion } from "../service/version";

function isValidPort(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

// Get the basic information of the daemon system
routerApp.on("info/overview", async (ctx) => {
  const daemonVersion = getVersion();
  let total = 0;
  let running = 0;
  InstanceSubsystem.getInstances().forEach((v) => {
    total++;
    if (v.status() == Instance.STATUS_RUNNING) running++;
  });

  let dockerPlatforms: string[] | undefined;
  try {
    const dockerManager = new DockerManager();
    dockerPlatforms = await dockerManager.getSupportedPlatforms();
  } catch (error: any) {
    logger.debug("Failed to get Docker platforms:", error);
  }

  const info = {
    version: daemonVersion,
    process: {
      cpu: process.cpuUsage().system,
      memory: process.memoryUsage().heapUsed,
      cwd: process.cwd()
    },
    instance: {
      running,
      total
    },
    system: systemInfo(),
    cpuMemChart: VisualDataSubsystem.getSystemChartArray(),
    config: {
      language: globalConfiguration.config.language,
      uploadSpeedRate: globalConfiguration.config.uploadSpeedRate,
      downloadSpeedRate: globalConfiguration.config.downloadSpeedRate,
      maxDownloadFromUrlFileCount: globalConfiguration.config.maxDownloadFromUrlFileCount,
      portRangeStart: globalConfiguration.config.allocatablePortRange[0],
      portRangeEnd: globalConfiguration.config.allocatablePortRange[1],
      portAssignInterval: globalConfiguration.config.portAssignInterval,
      port: globalConfiguration.config.port,
      sftpPort: globalConfiguration.config.sftpPort,
      outputBufferSize: globalConfiguration.config.outputBufferSize,
      enableSoftShutdown: globalConfiguration.config.enableSoftShutdown,
      softShutdownSkipDocker: globalConfiguration.config.softShutdownSkipDocker,
      softShutdownWaitSeconds: globalConfiguration.config.softShutdownWaitSeconds,
      hideHostHardware: globalConfiguration.config.hideHostHardware
    },
    dockerPlatforms,
    hideHardware: hideHardwareService.status(),
    features: [...daemonFeatures(), "instance-backup", HIDE_HARDWARE_FEATURE]
  };
  protocol.response(ctx, info);
});

routerApp.on("info/setting", async (ctx, data) => {
  const language = toText(data.language);
  const uploadSpeedRate = toNumber(data.uploadSpeedRate);
  const downloadSpeedRate = toNumber(data.downloadSpeedRate);
  const maxDownloadFromUrlFileCount = toNumber(data.maxDownloadFromUrlFileCount);
  const portRangeStart = toNumber(data.portRangeStart);
  const portRangeEnd = toNumber(data.portRangeEnd);
  const portAssignInterval = toNumber(data.portAssignInterval);
  const port = toNumber(data.port);
  const outputBufferSize = toNumber(data.outputBufferSize);
  const enableSoftShutdown = toBoolean(data.enableSoftShutdown);
  const softShutdownSkipDocker = toBoolean(data.softShutdownSkipDocker);
  const softShutdownWaitSeconds = toNumber(data.softShutdownWaitSeconds);
  const hideHostHardware = toBoolean(data.hideHostHardware);
  const sftpPort = data.sftpPort == null || data.sftpPort === "" ? null : Number(data.sftpPort);
  // Reject before touching anything so an invalid SFTP port leaves the stored config unchanged.
  if (sftpPort != null && !isValidPort(sftpPort)) {
    return protocol.responseError(ctx, new Error($t("TXT_CODE_sftp.invalidPort")));
  }
  if (language) {
    logger.warn($t("TXT_CODE_66e32091"), language);
    const code = normalizeLanguageCode(language);
    i18next.changeLanguage(code);
    fs.remove(LOCAL_PRESET_LANG_PATH, () => {});
    globalConfiguration.config.language = code;
  }
  if (uploadSpeedRate != null && uploadSpeedRate >= 0) {
    globalConfiguration.config.uploadSpeedRate = uploadSpeedRate;
  }
  if (downloadSpeedRate != null && downloadSpeedRate >= 0) {
    globalConfiguration.config.downloadSpeedRate = downloadSpeedRate;
  }
  if (maxDownloadFromUrlFileCount != null && maxDownloadFromUrlFileCount >= 0) {
    globalConfiguration.config.maxDownloadFromUrlFileCount = maxDownloadFromUrlFileCount;
  }
  if (portRangeStart != null && portRangeEnd != null && portRangeStart < portRangeEnd) {
    globalConfiguration.config.allocatablePortRange = [portRangeStart, portRangeEnd];
    globalConfiguration.config.currentAllocatablePort = portRangeStart;
  }
  if (portAssignInterval != null && portAssignInterval > 0) {
    globalConfiguration.config.portAssignInterval = portAssignInterval;
  }
  if (port && port > 0 && port < 65535) {
    globalConfiguration.config.port = port;
  }
  if (outputBufferSize != null && outputBufferSize >= 16 && outputBufferSize <= 4096) {
    globalConfiguration.config.outputBufferSize = outputBufferSize;
  }
  if (enableSoftShutdown != null) {
    globalConfiguration.config.enableSoftShutdown = enableSoftShutdown;
  }
  if (softShutdownSkipDocker != null) {
    globalConfiguration.config.softShutdownSkipDocker = softShutdownSkipDocker;
  }
  if (
    softShutdownWaitSeconds != null &&
    softShutdownWaitSeconds >= 1 &&
    softShutdownWaitSeconds <= 600
  ) {
    globalConfiguration.config.softShutdownWaitSeconds = softShutdownWaitSeconds;
  }
  const hidingChanged =
    hideHostHardware != null &&
    hideHostHardware !== Boolean(globalConfiguration.config.hideHostHardware);
  if (hidingChanged) {
    globalConfiguration.config.hideHostHardware = hideHostHardware;
  }
  const sftpPortChanged = sftpPort != null && sftpPort !== globalConfiguration.config.sftpPort;
  if (sftpPort != null) {
    globalConfiguration.config.sftpPort = sftpPort;
  }
  globalConfiguration.store();
  // In the background: the result is part of info/overview.
  if (hidingChanged) void hideHardwareService.switched();
  if (sftpPortChanged) {
    // Rebind a running SFTP listener; a bind failure is logged and shown by sftp/info.
    sftpService.reconcile().catch(() => {});
  }
  protocol.response(ctx, true);
});
