import Router from "@koa/router";
import { diffConfig } from "../common/config_diff";
import { ROLE } from "../entity/user";
import permission from "../middleware/permission";
import validator from "../middleware/validator";
import { getOperationLoggerOperator, operationLogger } from "../service/operation_logger";
import RemoteRequest from "../service/remote_command";
import RemoteServiceSubsystem from "../service/remote_service";
import {
  listInstanceTrends,
  normalizeTrendListPage,
  TrendListNode
} from "../service/instance_trend_service";
import { normalizeSftpAddress } from "../service/sftp/address";
import { syncSftpNow } from "../service/sftp/sync";

const router = new Router({ prefix: "/service" });

// A node slower than this is left out of one instance trend list response.
const TREND_LIST_NODE_TIMEOUT = 5000;

// [Top-level Permission]
// Get the list of remote services
// Contains only service information, not a list of instance information
router.get("/remote_services_list", permission({ level: ROLE.ADMIN }), async (ctx) => {
  const result = new Array();
  for (const iterator of RemoteServiceSubsystem.services.entries()) {
    const remoteService = iterator[1];
    result.push({
      uuid: remoteService.uuid,
      ip: remoteService.config.ip,
      port: remoteService.config.port,
      prefix: remoteService.config.prefix,
      available: remoteService.available,
      remarks: remoteService.config.remarks,
      sftpAddress: remoteService.config.sftpAddress
    });
  }
  ctx.body = result;
});

// [Top-level Permission]
// Query the daemon for the specified instance
router.get(
  "/remote_service_instances",
  permission({ level: ROLE.ADMIN }),
  validator({ query: { daemonId: String, page: Number, page_size: Number } }),
  async (ctx) => {
    const daemonId = String(ctx.query.daemonId);
    const page = Math.max(1, Number(ctx.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(ctx.query.page_size) || 10));
    const instanceName = ctx.query.instance_name;
    const status = ctx.query.status;
    const tag = String(ctx.query.tag);
    const remoteService = RemoteServiceSubsystem.getInstance(daemonId);
    let tagList: string[] = [];
    try {
      tagList = JSON.parse(tag);
    } catch (error) {
      // ignore
    }
    const result = await new RemoteRequest(remoteService).request("instance/select", {
      page,
      pageSize,
      condition: {
        instanceName,
        status,
        tag: tagList.length > 0 ? tagList : null
      }
    });
    ctx.body = result;
  }
);

// [Top-level Permission]
// Query global instances from multiple daemons
router.get(
  "/remote_services_instances_global",
  permission({ level: ROLE.ADMIN }),
  validator({ query: { page: Number, page_size: Number } }),
  async (ctx) => {
    const page = Math.max(1, Number(ctx.query.page) || 1);
    const pageSize = Math.min(50, Math.max(1, Number(ctx.query.page_size) || 10));
    const instanceName = ctx.query.instance_name;
    const status = ctx.query.status;

    const result: Record<string, any> = {};

    const promises = Array.from(RemoteServiceSubsystem.services.values()).map(
      async (remoteService) => {
        try {
          const instanceResult = await new RemoteRequest(remoteService).request("instance/select", {
            page: page,
            pageSize: pageSize,
            condition: {
              instanceName,
              status
            }
          });
          result[remoteService.uuid] = {
            instances: instanceResult.data || [],
            maxPage: instanceResult.maxPage || 1,
            page: instanceResult.page || 1
          };
        } catch (err: any) {
          result[remoteService.uuid] = {
            instances: [],
            maxPage: 1,
            page: 1
          };
        }
      }
    );

    await Promise.all(promises);
    ctx.body = result;
  }
);

// [Top-level Permission]
// Instance trend list: instances of all online nodes (or one node) merged into one
// list ordered by node, then status, then name, and paginated globally.
router.get("/instance_trend_list", permission({ level: ROLE.ADMIN }), async (ctx) => {
  const { page, pageSize } = normalizeTrendListPage(ctx.query.page, ctx.query.page_size);
  const daemonId = String(ctx.query.daemonId ?? "all");
  const instanceName = ctx.query.instance_name ? String(ctx.query.instance_name) : undefined;
  const status = ctx.query.status ? String(ctx.query.status) : undefined;

  const nodes: TrendListNode[] = [];
  for (const remoteService of RemoteServiceSubsystem.services.values()) {
    if (daemonId !== "all" && remoteService.uuid !== daemonId) continue;
    nodes.push({
      uuid: remoteService.uuid,
      name:
        remoteService.config.remarks || `${remoteService.config.ip}:${remoteService.config.port}`,
      available: remoteService.available,
      supportsTrend: remoteService.supportsTrend,
      select: (p, size, condition) =>
        new RemoteRequest(remoteService).request(
          "instance/select",
          { page: p, pageSize: size, condition },
          TREND_LIST_NODE_TIMEOUT
        )
    });
  }
  ctx.body = await listInstanceTrends(nodes, {
    page,
    pageSize,
    condition: { instanceName, status }
  });
});

// [Top-level Permission]
// Get remote server system information
router.get("/remote_services_system", permission({ level: ROLE.ADMIN }), async (ctx) => {
  const result = new Array();
  for (const iterator of RemoteServiceSubsystem.services.entries()) {
    const remoteService = iterator[1];
    let instancesInfo = null;
    try {
      instancesInfo = await new RemoteRequest(remoteService).request("info/overview");
    } catch (err) {
      continue;
    }
    result.push(instancesInfo);
  }
  ctx.body = result;
});

// [Top-level Permission]
// Get remote server instance information (browse too large)
router.get("/remote_services", permission({ level: ROLE.ADMIN }), async (ctx) => {
  const result = new Array();
  for (const iterator of RemoteServiceSubsystem.services.entries()) {
    const remoteService = iterator[1];
    let instancesInfo = [];
    try {
      instancesInfo = await new RemoteRequest(remoteService).request("instance/overview");
    } catch (err) {
      // ignore request errors
    }
    // send remote command if connection is available
    result.push({
      uuid: remoteService.uuid,
      ip: remoteService.config.ip,
      port: remoteService.config.port,
      prefix: remoteService.config.prefix,
      available: remoteService.available,
      remarks: remoteService.config.remarks,
      sftpAddress: remoteService.config.sftpAddress,
      instances: instancesInfo
    });
  }
  ctx.body = result;
});

// [Top-level Permission]
// add remote service
router.post(
  "/remote_service",
  permission({ level: ROLE.ADMIN }),
  validator({ body: { apiKey: String, port: Number, ip: String, remarks: String } }),
  async (ctx) => {
    const parameter = ctx.request.body;
    // do asynchronous registration
    const instance = await RemoteServiceSubsystem.registerRemoteService({
      apiKey: parameter.apiKey,
      port: parameter.port,
      ip: parameter.ip,
      prefix: parameter.prefix ?? "",
      remarks: parameter.remarks ?? ""
    });

    operationLogger.log("daemon_create", {
      ...getOperationLoggerOperator(ctx),
      daemon_id: instance.uuid
    });

    ctx.body = instance.uuid;
  }
);

// [Top-level Permission]
// Modify remote service parameters
router.put(
  "/remote_service",
  permission({ level: ROLE.ADMIN }),
  validator({ query: { uuid: String } }),
  async (ctx) => {
    const uuid = String(ctx.request.query.uuid);
    const parameter = ctx.request.body || {};
    const daemonSetting = parameter?.setting || {};
    const daemon = RemoteServiceSubsystem.getInstance(uuid);
    // Validate before anything is changed on the daemon or the panel.
    const sftpAddress =
      parameter.sftpAddress === undefined ? undefined : normalizeSftpAddress(parameter.sftpAddress);

    if (daemonSetting && daemon?.available) {
      await new RemoteRequest(daemon).request("info/setting", {
        ...daemonSetting,
        port: parameter.daemonPort
      });
    }

    if (!RemoteServiceSubsystem.services.has(uuid)) throw new Error("Instance does not exist");

    const snapshotDaemonConfig = (daemonId: string) => {
      const config = RemoteServiceSubsystem.getInstance(daemonId)?.config;
      if (!config) return null;
      return {
        port: config.port,
        ip: config.ip,
        prefix: config.prefix,
        remarks: config.remarks,
        sftpAddress: config.sftpAddress,
        remoteMappings: JSON.parse(JSON.stringify(config.remoteMappings ?? []))
      };
    };

    const configBefore = snapshotDaemonConfig(uuid);
    await RemoteServiceSubsystem.edit(uuid, {
      port: parameter.port,
      ip: parameter.ip,
      prefix: parameter.prefix ?? "",
      apiKey: parameter.apiKey,
      remarks: parameter.remarks,
      remoteMappings: parameter.remoteMappings ?? [],
      sftpAddress
    });
    const configAfter = snapshotDaemonConfig(uuid);
    // The SFTP address decides whether this node offers SFTP at all.
    if (configBefore?.sftpAddress !== configAfter?.sftpAddress) await syncSftpNow(uuid);

    const diff = diffConfig(configBefore, configAfter);
    if (diff) {
      operationLogger.log(
        "daemon_config_change",
        {
          ...getOperationLoggerOperator(ctx),
          daemon_id: uuid,
          config_before: diff.before,
          config_after: diff.after
        },
        "warning"
      );
    }

    ctx.body = true;
  }
);

// [Top-level Permission]
// delete remote service
router.delete(
  "/remote_service",
  permission({ level: ROLE.ADMIN }),
  validator({ query: { uuid: String } }),
  async (ctx) => {
    const uuid = String(ctx.request.query.uuid);
    if (!RemoteServiceSubsystem.services.has(uuid)) throw new Error("Instance does not exist");
    const daemonName = RemoteServiceSubsystem.getInstance(uuid)?.config?.remarks;
    await RemoteServiceSubsystem.deleteRemoteService(uuid);
    operationLogger.log(
      "daemon_remove",
      {
        ...getOperationLoggerOperator(ctx),
        daemon_id: uuid,
        daemon_name: daemonName
      },
      "error"
    );
    ctx.body = true;
  }
);

// [Top-level Permission]
// connect to remote instance
router.get(
  "/link_remote_service",
  permission({ level: ROLE.ADMIN }),
  validator({ query: { uuid: String } }),
  async (ctx) => {
    const uuid = String(ctx.request.query.uuid);
    if (!RemoteServiceSubsystem.services.has(uuid)) throw new Error("Instance does not exist");
    try {
      RemoteServiceSubsystem.getInstance(uuid)?.connect();
      ctx.body = true;
    } catch (error: any) {
      ctx.body = error;
    }
  }
);

export default router;
