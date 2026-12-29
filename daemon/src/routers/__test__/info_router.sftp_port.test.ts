import { beforeEach, describe, expect, it, vi } from "vitest";
import { flush, invoke, packetsFor } from "../../../test/harness/router";
import { mockGlobalConfig, mockInstanceSystem } from "../../../test/harness/mocks";

// info/overview and info/setting carry the node SFTP port (default 24446, 1-65535).

vi.mock("../../service/log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});
vi.mock("../../entity/config", () =>
  mockGlobalConfig({ sftpPort: 24446, port: 24444, allocatablePortRange: [10010, 65500] })
);
vi.mock("../../service/system_instance", () => mockInstanceSystem([]));
vi.mock("../../entity/instance/instance", () => ({
  default: class Instance {
    static readonly STATUS_RUNNING = 3;
  }
}));
vi.mock("../../service/hide_hardware", () => ({
  HIDE_HARDWARE_FEATURE: "hide-hardware",
  hideHardwareService: { status: () => undefined }
}));
vi.mock("../../service/docker_service", () => ({
  DockerManager: class {
    async getSupportedPlatforms() {
      return [];
    }
  }
}));
vi.mock("../../service/system_visual_data", () => ({
  default: { getSystemChartArray: () => [] }
}));
vi.mock("../../service/version", () => ({ getVersion: () => "test" }));
vi.mock("../../service/sftp", () => ({
  sftpService: { reconcile: vi.fn(async () => undefined) }
}));

import "../info_router";
import { globalConfiguration } from "../../entity/config";
import { sftpService } from "../../service/sftp";

async function call(event: string, data: any) {
  const { socket } = invoke(event, data, { session: { login: true } });
  for (let i = 0; i < 50 && packetsFor(socket, event).length === 0; i++) await flush();
  return packetsFor(socket, event)[0];
}

beforeEach(() => {
  globalConfiguration.config.sftpPort = 24446;
  (globalConfiguration.store as any).mockClear();
  (sftpService.reconcile as any).mockClear();
});

describe("info router: SFTP port", () => {
  it("info/overview returns the SFTP port", async () => {
    const pkt = await call("info/overview", {});
    expect(pkt.status).toBe(200);
    expect(pkt.data.config.sftpPort).toBe(24446);
  });

  it.each([1, 2222, "2223", 65535])("info/setting accepts %s", async (value) => {
    const pkt = await call("info/setting", { sftpPort: value });
    expect(pkt.status).toBe(200);
    expect(globalConfiguration.config.sftpPort).toBe(Number(value));
    expect(globalConfiguration.store).toHaveBeenCalled();
  });

  it.each([0, -1, 65536, 70000, 22.5, "abc"])(
    "info/setting rejects %s and leaves the config unchanged",
    async (value) => {
      const pkt = await call("info/setting", { sftpPort: value, uploadSpeedRate: 9 });
      expect(pkt.status).toBe(500);
      expect(globalConfiguration.config.sftpPort).toBe(24446);
      expect((globalConfiguration.config as any).uploadSpeedRate).not.toBe(9);
      expect(globalConfiguration.store).not.toHaveBeenCalled();
    }
  );

  it("a changed SFTP port rebinds the listener; an unchanged one does not", async () => {
    await call("info/setting", { sftpPort: 24446 });
    expect(sftpService.reconcile).not.toHaveBeenCalled();
    await call("info/setting", { sftpPort: 2222 });
    expect(sftpService.reconcile).toHaveBeenCalledTimes(1);
  });

  it("info/setting without sftpPort keeps the current port", async () => {
    const pkt = await call("info/setting", { uploadSpeedRate: 0 });
    expect(pkt.status).toBe(200);
    expect(globalConfiguration.config.sftpPort).toBe(24446);
  });
});
