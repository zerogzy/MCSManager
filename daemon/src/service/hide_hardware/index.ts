import { createHash } from "crypto";
import path from "path";
import { globalConfiguration } from "../../entity/config";
import { DefaultDocker } from "../docker_service";
import logger from "../log";
import { HidingClient } from "./client";
import { createHidingComponent } from "./component";
import { HideHardwareService } from "./service";
import { StateFolder } from "./state_folder";
import { currentEnvironment } from "./support";

// Several daemons on one machine must not touch each other's containers.
const installation = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12);
const component = createHidingComponent(logger);
const docker = new DefaultDocker();

let instanceName: (uuid: string) => string | undefined = () => undefined;

export const hideHardwareService = new HideHardwareService({
  state: new StateFolder(`/run/mcsmanager-${installation}`),
  client: new HidingClient({
    command: async () => [await component.verified(), "--pins", `/sys/fs/bpf/mcsm-${installation}`],
    log: logger
  }),
  component,
  environment: currentEnvironment(docker, DefaultDocker.defaultConfig.socketPath),
  docker,
  checkFile: path.join(process.cwd(), "data", "HideHardware", "check.json"),
  enabled: () => globalConfiguration.config.hideHostHardware === true,
  instanceName: (uuid) => instanceName(uuid),
  log: logger
});

/** The names shown to administrators; passed in to avoid a circular import. */
export function bindInstanceNames(find: typeof instanceName) {
  instanceName = find;
}

/** For info/overview: the panel offers the switch only for nodes that know it. */
export const HIDE_HARDWARE_FEATURE = "hide-hardware";
