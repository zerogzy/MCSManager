import { beforeEach, describe, expect, it, vi } from "vitest";

const wrapper = vi.hoisted(() => ({
  fail: (_error: Error) => {},
  attached: false
}));

vi.mock("../docker_process_service", () => ({
  SetupDockerContainer: class {
    start() {
      return new Promise<void>((_resolve, reject) => (wrapper.fail = reject));
    }
    async stop() {}
    async attach() {
      wrapper.attached = true;
    }
    async wait() {}
  }
}));
vi.mock("../log", () => ({ default: { info() {}, warn() {}, error() {} } }));

import { InstanceUpdateAction } from "../instance_update_action";

const instance: any = {
  instanceUuid: "uuid",
  config: { updateCommand: "echo", processType: "docker", docker: { image: "image" } },
  parseTextParams: async (text: string) => text,
  print() {},
  println() {}
};

describe("an update command in a container that fails to start", () => {
  beforeEach(() => {
    wrapper.attached = false;
  });

  it("ends quietly when the user stopped it", async () => {
    const task = new InstanceUpdateAction(instance);
    const started = task.start();
    await vi.waitFor(() => expect((task as any).containerWrapper).toBeDefined());
    await task.stop();
    wrapper.fail(new Error("stopped before the container was started"));
    await started;
    await task.wait();
    expect(task.status()).toBe(InstanceUpdateAction.STATUS_STOP);
    expect(wrapper.attached).toBe(false);
  });

  it("reports every other failure", async () => {
    const task = new InstanceUpdateAction(instance);
    task.on("error", () => {});
    const started = task.start();
    await vi.waitFor(() => expect((task as any).containerWrapper).toBeDefined());
    wrapper.fail(new Error("no such image"));
    await expect(started).rejects.toThrow("no such image");
  });
});
