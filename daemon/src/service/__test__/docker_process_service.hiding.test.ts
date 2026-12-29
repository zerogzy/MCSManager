import { beforeEach, describe, expect, it, vi } from "vitest";

// Starting a container with hidden hardware, and what happens when a step fails.

vi.mock("../log", () => {
  const f: any = () => {};
  f.info = f.debug = f.warn = f.error = f;
  return { default: f };
});
vi.mock("../../entity/instance/instance", () => ({ default: class Instance {} }));
vi.mock("../../entity/commands/docker/docker_pull", () => ({ default: class {} }));
vi.mock("../system_instance", () => ({ default: {} }));
vi.mock("../network_limit_service", () => ({
  NetworkLimitService: { getInstance: () => ({ clearBandwidthLimit: async () => {} }) }
}));
vi.mock("../hide_hardware", () => ({ hideHardwareService: { release: vi.fn(async () => {}) } }));

import { SetupDockerContainer } from "../docker_process_service";
import { hideHardwareService } from "../hide_hardware";

const OPTIONS: any = { HostConfig: { Memory: 1 } };
let calls: string[];
let failing: Record<string, Error>;
let created: any[];
let instance: any;

const docker: any = {
  createContainer: async (options: any) => {
    const kind = options.hidden ? "hidden" : "plain";
    calls.push(`create ${kind}`);
    if (failing[`create ${kind}`]) throw failing[`create ${kind}`];
    created.push(options);
    return {
      id: `${kind}-id`,
      start: async () => {
        calls.push(`start ${kind}`);
        if (failing[`start ${kind}`]) throw failing[`start ${kind}`];
      },
      kill: async () => {},
      remove: async (how: any) => void calls.push(`remove ${kind} ${JSON.stringify(how)}`)
    };
  }
};

function attempt(possible = true): any {
  const step = (name: string) =>
    vi.fn(async (...args: any[]) => {
      calls.push([name, ...args.map((v) => v?.message ?? v)].join(" "));
      if (failing[name]) throw failing[name];
    });
  return {
    possible,
    applyTo: (options: any) => ({ ...options, hidden: true }),
    register: step("register"),
    started: () => void calls.push("started"),
    abandon: step("abandon"),
    startedWithout: step("without")
  };
}

function start(hiding: any) {
  const task: any = new SetupDockerContainer(instance);
  return { task, result: task.createAndStart(docker, OPTIONS, "name", hiding) };
}

beforeEach(() => {
  calls = [];
  failing = {};
  created = [];
  instance = { instanceUuid: "u", info: {}, println: vi.fn(), print: vi.fn() };
});

describe("starting a container", () => {
  it("registers between creation and start", async () => {
    expect((await start(attempt()).result).id).toBe("hidden-id");
    expect(calls).toEqual(["create hidden", "register hidden-id", "start hidden", "started"]);
  });

  it("changes nothing when hiding is not wanted", async () => {
    await start(undefined).result;
    expect(calls).toEqual(["create plain", "start plain"]);
    expect(created[0]).toBe(OPTIONS);
  });

  it("starts without hiding when the node cannot hide now, and says so to the service", async () => {
    await start(attempt(false)).result;
    expect(calls).toEqual(["create plain", "start plain", "without plain-id"]);
  });

  it.each([
    ["create hidden", []],
    ["register", ['remove hidden {"force":true,"v":true}']],
    ["start hidden", ['remove hidden {"force":true,"v":true}']]
  ])("repeats the start without hiding when '%s' fails", async (step, removal) => {
    failing[step] = new Error("broken");
    expect((await start(attempt()).result).id).toBe("plain-id");
    const after = calls.slice(calls.indexOf("abandon broken"));
    expect(after).toEqual([
      "abandon broken",
      ...removal,
      "create plain",
      "start plain",
      "without plain-id"
    ]);
    // Regular users read the terminal and the info of the instance.
    expect(instance.println).not.toHaveBeenCalled();
    expect(instance.print).not.toHaveBeenCalled();
    expect(instance.info).toEqual({});
  });

  it("does not start again when it was stopped meanwhile", async () => {
    let fail = (_: Error) => {};
    const hiding = attempt();
    hiding.register = () => new Promise((_, reject) => (fail = reject));
    const { task, result } = start(hiding);
    await vi.waitFor(() => expect(task.getContainer().id).toBe("hidden-id"));
    await task.onStop();
    expect(hideHardwareService.release).toHaveBeenCalledWith("hidden-id");
    fail(new Error("no such container"));
    await expect(result).rejects.toThrow("no such container");
    expect(calls).not.toContain("create plain");
  });

  it.each([true, false])(
    "keeps no container when stopped before it exists (%s)",
    async (hidden) => {
      const { createContainer } = docker;
      let go = () => {};
      docker.createContainer = async (options: any) => {
        await new Promise<void>((resolve) => (go = resolve));
        return createContainer(options);
      };
      try {
        const { task, result } = start(hidden ? attempt() : undefined);
        await task.onStop();
        go();
        await expect(result).rejects.toThrow("stopped before");
      } finally {
        docker.createContainer = createContainer;
      }
      const kind = hidden ? "hidden" : "plain";
      expect(calls).toContain(`remove ${kind} {"force":true,"v":true}`);
      expect(calls.some((v) => v.startsWith("start "))).toBe(false);
      expect(calls.filter((v) => v.startsWith("create"))).toHaveLength(1);
    }
  );

  it("creates nothing when it was stopped before", async () => {
    const task: any = new SetupDockerContainer(instance);
    await task.onStop();
    await expect(task.createAndStart(docker, OPTIONS, "name", undefined)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("reports an error that has another cause, and does not blame the hiding", async () => {
    failing["start hidden"] = new Error("port in use");
    failing["start plain"] = new Error("port in use, again");
    const { task, result } = start(attempt());
    await expect(result).rejects.toThrow("port in use, again");
    expect(calls.some((v) => v.startsWith("without"))).toBe(false);
    await task.onStop();
    expect(calls).toContain("remove plain undefined");
    expect(hideHardwareService.release).toHaveBeenCalledWith("plain-id");
  });
});
