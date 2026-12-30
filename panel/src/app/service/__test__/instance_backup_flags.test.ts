import { expect, it, vi } from "vitest";

const section = vi.hoisted(() => ({ value: {} as Record<string, any> }));
vi.mock("../remote_command", () => ({
  default: class {
    async request() {
      return [section.value];
    }
  }
}));
vi.mock("../remote_service", () => ({
  default: { getInstance: () => ({ uuid: "n1", available: true, config: {} }) }
}));
vi.mock("../user_service", () => ({
  default: {
    getInstance: () => ({ uuid: "u", instances: [{ daemonId: "n1", instanceUuid: "i1" }] })
  }
}));
vi.mock("../../setting", () => ({ systemConfig: {} }));

import { getInstancesByUuid } from "../instance_service";

it("the user's instance list carries the backup marks, false for an older node", async () => {
  section.value = { instanceUuid: "i1", config: {}, restoreUnfinished: true, deleting: false };
  expect((await getInstancesByUuid("u", undefined, true)).instances[0]).toMatchObject({
    restoring: false,
    restoreUnfinished: true,
    deleting: false
  });
  section.value = { instanceUuid: "i1", config: {} };
  expect((await getInstancesByUuid("u", undefined, true)).instances[0]).toMatchObject({
    restoring: false,
    restoreUnfinished: false,
    deleting: false
  });
});

it("the user's instance list holds only the public Docker settings", async () => {
  section.value = {
    instanceUuid: "i1",
    config: { docker: { image: "a", env: ["A=1"], cpuUsage: 200, capAdd: ["SYS_ADMIN"] } }
  };
  const { instances } = await getInstancesByUuid("u", undefined, true);
  expect((instances[0] as any).docker).toEqual({ image: "a", env: ["A=1"] });
});
