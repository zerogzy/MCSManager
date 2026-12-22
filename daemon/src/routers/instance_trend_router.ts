import * as protocol from "../service/protocol";
import { routerApp } from "../service/router_app";
import InstanceSubsystem from "../service/system_instance";
import { instanceTrendService } from "../service/instance_trend";
import { queryTrend, TrendQueryError } from "../service/instance_trend/trend_query";

// One instance's resource history (design.md §3). The "instance" prefix makes the
// instance middleware reject unknown uuids; the handler checks again because that
// middleware lets requests carrying `instanceUuids` through.
routerApp.on("instance_trend/query", (ctx, data) => {
  try {
    const instanceUuid = String(data?.instanceUuid ?? "");
    const instance = InstanceSubsystem.getInstance(instanceUuid);
    if (!instance) throw new TrendQueryError(`instance ${instanceUuid} does not exist`);
    const store = instanceTrendService.trendStore;
    if (!store?.database) throw new Error("instance resource history is not available");

    const result = queryTrend(
      store.database,
      instanceUuid,
      { from: data.from, to: data.to, bucketMinutes: data.bucketMinutes },
      {
        now: Date.now(),
        recordingStartedAt: store.recordingStartedAt,
        createdAt: Number(instance.config.createDatetime) || 0
      }
    );
    protocol.response(ctx, {
      ...result,
      instanceUuid,
      nickname: instance.config.nickname,
      status: instance.status(),
      processType: instance.config.processType,
      networkMode: instance.config.docker?.networkMode ?? "",
      cpuLimit: Number(instance.config.docker?.cpuUsage) || 0
    });
  } catch (error: any) {
    protocol.responseError(ctx, error, { disablePrint: error instanceof TrendQueryError });
  }
});
