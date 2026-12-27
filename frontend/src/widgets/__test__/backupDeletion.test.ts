// @vitest-environment jsdom
// Batch start and deletion of instances with backups.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  summary: vi.fn(),
  remove: vi.fn(),
  start: vi.fn(),
  info: vi.fn(),
  getInstances: vi.fn(async () => {}),
  instances: [] as any[],
  nodes: [{ uuid: "node-1", ip: "localhost", available: true }],
  /** The state of the list, a ref. */
  listed: undefined as any
}));

vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/services/apis", async () => {
  const { ref } = await import("vue");
  return {
    remoteNodeList: () => {
      const state = ref(mocks.nodes);
      return { execute: async () => state, state, isLoading: ref(false) };
    },
    remoteInstances: () => ({
      execute: mocks.getInstances,
      state: (mocks.listed = ref({ data: mocks.instances, maxPage: 1, allTags: [] })),
      isLoading: ref(false)
    })
  };
});
vi.mock("@/services/apis/instance", async () => {
  const { ref } = await import("vue");
  return {
    batchStart: () => ({ execute: mocks.start }),
    batchDelete: () => {
      const state = ref();
      return { state, execute: async (v: any) => ((state.value = await mocks.remove(v)), state) };
    },
    getInstanceInfo: () => ({ execute: mocks.info })
  };
});
vi.mock("@/services/apis/backup", () => ({
  backupSummary: () => ({ execute: mocks.summary })
}));
vi.mock("@/hooks/useInstance", () => ({
  TYPE_UNIVERSAL: "universal",
  useInstanceMoreDetail: (v: unknown) => v
}));
vi.mock("@/hooks/useScreen", () => ({ useScreen: () => ({ isPhone: false }) }));
vi.mock("@/components/fc", () => ({ openMarketDialog: vi.fn() }));
vi.mock("@/config/router", () => ({ router: { push: vi.fn() } }));
vi.mock("@/tools/validator", () => ({ reportErrorMsg: vi.fn() }));
vi.mock("@/widgets/instance/InstanceLine.vue", () => ({ default: { render: () => null } }));
vi.mock("@/widgets/instance/Shortcut.vue", () => ({ default: { render: () => null } }));

import { message, notification } from "ant-design-vue";
import { reportErrorMsg } from "@/tools/validator";
import InstanceList from "@/widgets/InstanceList.vue";
import DeleteInstanceDialog from "@/widgets/instance/dialogs/DeleteInstanceDialog.vue";

const instance = (instanceUuid: string, marks = {}) => ({
  instanceUuid,
  status: 0,
  config: { nickname: `name-${instanceUuid}`, cwd: `/data/${instanceUuid}` },
  ...marks
});
const summary = (storage: IBackupSummary["storage"], stored: Record<string, number>) => ({
  value: {
    storage,
    instances: Object.entries(stored).map(([instanceUuid, backups]) => ({
      instanceUuid,
      backups,
      inStorage: backups > 0,
      elsewhere: false
    }))
  }
});
const target = (instanceUuid: string) => ({ instanceUuid, nickname: `name-${instanceUuid}` });
/** Renders the description of a notification. */
const describeOf = (spy: any) => mount({ render: () => spy.mock.calls[0][0].description }).text();

let wrapper: VueWrapper<any>;
beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn()
    })
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.nodes[0].available = true;
  mocks.getInstances.mockImplementation(async () => {});
  mocks.remove.mockResolvedValue({ instances: [], purging: [], refused: [] });
  mocks.start.mockResolvedValue({ value: true });
  for (const type of ["success", "info", "error"] as const) {
    vi.spyOn(message, type).mockReturnValue(undefined as any);
  }
  for (const type of ["success", "warning", "error"] as const) {
    vi.spyOn(notification, type).mockReturnValue(undefined as any);
  }
});
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("delete dialog of one instance", () => {
  const emitResult = vi.fn();
  const mountDialog = async () => {
    wrapper = mount(DeleteInstanceDialog, {
      props: { emitResult, destroyComponent: vi.fn(), instanceId: "a", daemonId: "node-1" },
      attachTo: document.body
    });
    await flushPromises();
  };
  const okButton = () =>
    document.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-primary")!;

  it("tells the number of backups and that they are being deleted", async () => {
    mocks.summary.mockResolvedValue(summary("ok", { a: 4 }));
    await mountDialog();
    expect(document.body.textContent).toContain('backupDelete.count {"n":4}');
    mocks.remove.mockResolvedValue({ instances: [], purging: [target("a")], refused: [] });
    okButton().click();
    await flushPromises();
    expect(message.info).toHaveBeenCalledWith("TXT_CODE_backupDelete.purging", 6);
    expect(message.success).not.toHaveBeenCalled();
    expect(emitResult).toHaveBeenCalledWith(true);
  });

  it("cannot delete while the backups cannot be deleted", async () => {
    mocks.summary.mockResolvedValue(summary("unreachable", { a: 4 }));
    await mountDialog();
    expect(okButton().disabled).toBe(true);
    expect(okButton().closest("[data-reason]")?.getAttribute("data-reason")).toContain(
      "storageUnreachable"
    );
  });

  it("deletes an instance without backups regardless of the storage", async () => {
    mocks.summary.mockResolvedValue(summary("unreachable", { a: 0 }));
    await mountDialog();
    expect(okButton().disabled).toBe(false);
  });
});

describe("batch operations", () => {
  const mountList = async (instances: any[]) => {
    mocks.instances = instances;
    wrapper = mount(InstanceList, {
      props: { card: { title: "Instances" } as any },
      attachTo: document.body
    });
    await flushPromises();
  };
  const press = async (text: string) => {
    wrapper
      .findAll("button")
      .find((v) => v.text() === text)!
      .trigger("click");
    await flushPromises();
  };
  const batch = async (text: string) => {
    await press("TXT_CODE_5cb656b9");
    await press("TXT_CODE_f466d7a");
    const menu = wrapper
      .findAll(".ant-dropdown-trigger")
      .find((v) => v.text().includes("TXT_CODE_8fd8bfd3"))!;
    await menu.trigger("mouseenter");
    let entry: HTMLElement | undefined;
    await vi.waitFor(() => {
      entry = [...document.querySelectorAll<HTMLElement>(".ant-dropdown-menu-item")].find(
        (v) => v.textContent!.trim() === text
      );
      expect(entry).toBeTruthy();
    });
    entry!.click();
    await flushPromises();
  };

  it("skips marked instances when starting and names them", async () => {
    await mountList([instance("a"), instance("b", { restoreUnfinished: true })]);
    await batch("TXT_CODE_57245e94");
    expect(mocks.start).toHaveBeenCalledWith({
      data: [{ instanceUuid: "a", daemonId: "node-1" }]
    });
    expect(describeOf(vi.mocked(notification.warning))).toContain("name-b");
  });

  it("names what stays and shows what was refused", async () => {
    mocks.summary.mockResolvedValue(summary("unreachable", { a: 2, b: 0 }));
    mocks.remove.mockResolvedValue({
      instances: [target("b")],
      purging: [],
      refused: [{ ...target("a"), reason: "storageUnreachable" }]
    });
    await mountList([instance("a"), instance("b")]);
    await batch("TXT_CODE_ecbd7449");
    await vi.waitFor(() => expect(document.body.textContent).toContain("name-a"));
    const ok = document.querySelector<HTMLButtonElement>(".ant-modal-confirm .ant-btn-primary")!;
    await vi.waitFor(() => expect(ok.disabled).toBe(false));
    ok.click();
    await flushPromises();
    expect(message.success).toHaveBeenCalled();
    const text = describeOf(vi.mocked(notification.error));
    expect(text).toContain("name-a");
    expect(text).toContain("storageUnreachable");
  });

  it("follows an instance that is being deleted until it is gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.info.mockResolvedValue({ value: { deleting: true } });
    await mountList([instance("a", { deleting: true })]);
    const loads = mocks.getInstances.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.info).toHaveBeenCalledTimes(1);
    expect(mocks.getInstances).toHaveBeenCalledTimes(loads);

    mocks.info.mockRejectedValue(new Error("not found"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.getInstances).toHaveBeenCalledTimes(loads + 1);
    expect(notification.error).not.toHaveBeenCalled();
  });

  it("waits quietly while the node is offline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.info.mockRejectedValue(new Error("offline"));
    await mountList([instance("a", { deleting: true })]);
    const loads = mocks.getInstances.mock.calls.length;
    mocks.nodes[0].available = false;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(mocks.info).toHaveBeenCalledTimes(3);
    expect(mocks.getInstances).toHaveBeenCalledTimes(loads);

    // Back again, but the connection breaks once more before the list arrives.
    mocks.nodes[0].available = true;
    mocks.getInstances.mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.getInstances).toHaveBeenCalledTimes(loads + 2);
    expect(reportErrorMsg).not.toHaveBeenCalled();
    expect(notification.error).not.toHaveBeenCalled();
  });

  it("reports a kept instance once while the list cannot be read", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.info.mockResolvedValue({ value: { deleting: false } });
    await mountList([instance("a", { deleting: true })]);
    mocks.getInstances.mockRejectedValue(new Error("timeout"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(notification.error).toHaveBeenCalledTimes(1);
    expect(reportErrorMsg).not.toHaveBeenCalled();
  });

  it("keeps the selection when it refreshes by itself, without instances that are gone", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await mountList([instance("a", { deleting: true }), instance("b"), instance("c")]);
    await press("TXT_CODE_5cb656b9");
    await press("TXT_CODE_f466d7a");
    const selected = () => wrapper.vm.selectedInstance.map((v: any) => v.instanceUuid);
    expect(selected()).toEqual(["a", "b", "c"]);
    mocks.info.mockRejectedValue(new Error("not found"));
    mocks.getInstances.mockImplementation(async () => {
      mocks.listed.value.data = [instance("b"), instance("c")];
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(selected()).toEqual(["b", "c"]);
    // The entries are the new ones, so a click takes the right one out again.
    wrapper.vm.selectInstance(wrapper.vm.instancesMoreInfo[0]);
    expect(selected()).toEqual(["c"]);
  });

  it("says when an instance was kept after all", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    mocks.info.mockResolvedValue({ value: { deleting: false } });
    await mountList([instance("a", { deleting: true })]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(notification.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("name-a") })
    );
  });
});
