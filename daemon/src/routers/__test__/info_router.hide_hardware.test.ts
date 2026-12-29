import { beforeEach, expect, it, vi } from "vitest";
import { flush, invoke, packetsFor } from "../../../test/harness/router";
import { mockGlobalConfig, mockInstanceSystem } from "../../../test/harness/mocks";

// The node setting "Hide host hardware" and what administrators are told about it.

vi.mock("../../service/log", () => {
  const f: any = () => {};
  f.info = f.debug = f.warn = f.error = f;
  return { default: f };
});
vi.mock("../../entity/config", () =>
  mockGlobalConfig({ hideHostHardware: false, port: 24444, allocatablePortRange: [10010, 65500] })
);
vi.mock("../../service/system_instance", () => mockInstanceSystem([]));
vi.mock("../../entity/instance/instance", () => ({
  default: class {
    static STATUS_RUNNING = 3;
  }
}));
vi.mock("../../service/docker_service", () => ({
  DockerManager: class {
    getSupportedPlatforms = async () => [];
  }
}));
vi.mock("../../service/system_visual_data", () => ({
  default: { getSystemChartArray: () => [] }
}));
vi.mock("../../service/version", () => ({ getVersion: () => "test" }));
vi.mock("../../service/sftp", () => ({ sftpService: { reconcile: vi.fn(async () => {}) } }));
const STATUS = { state: "off", reason: "docker", notHidden: { total: 0, instances: [] } };
vi.mock("../../service/hide_hardware", () => ({
  HIDE_HARDWARE_FEATURE: "hide-hardware",
  hideHardwareService: { status: () => STATUS, switched: vi.fn(async () => {}) }
}));

import "../info_router";
import { globalConfiguration } from "../../entity/config";
import { hideHardwareService } from "../../service/hide_hardware";

async function call(event: string, data: any) {
  const { socket } = invoke(event, data, { session: { login: true } });
  for (let i = 0; i < 50 && packetsFor(socket, event).length === 0; i++) await flush();
  return packetsFor(socket, event)[0];
}

beforeEach(() => {
  globalConfiguration.config.hideHostHardware = false;
  (hideHardwareService.switched as any).mockClear();
});

it("info/overview tells the setting, the state and the feature", async () => {
  const { data } = await call("info/overview", {});
  expect(data.config.hideHostHardware).toBe(false);
  expect(data.hideHardware).toEqual(STATUS);
  expect(data.features).toContain("hide-hardware");
});

it("info/setting stores a change and acts on it once", async () => {
  await call("info/setting", { hideHostHardware: true });
  expect(globalConfiguration.config.hideHostHardware).toBe(true);
  await call("info/setting", { hideHostHardware: true });
  expect(hideHardwareService.switched).toHaveBeenCalledTimes(1);
  await call("info/setting", { hideHostHardware: false });
  expect(globalConfiguration.config.hideHostHardware).toBe(false);
  expect(hideHardwareService.switched).toHaveBeenCalledTimes(2);
});

it("a panel that does not know the setting leaves it alone", async () => {
  globalConfiguration.config.hideHostHardware = true;
  await call("info/setting", { uploadSpeedRate: 3 });
  expect(globalConfiguration.config.hideHostHardware).toBe(true);
  expect(hideHardwareService.switched).not.toHaveBeenCalled();
});
