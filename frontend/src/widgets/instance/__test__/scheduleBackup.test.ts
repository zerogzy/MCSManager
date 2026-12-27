// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  create: vi.fn(),
  remove: vi.fn(),
  list: vi.fn(),
  report: vi.fn(),
  schedules: [] as any[],
  isAdmin: true,
  settings: {} as Record<string, unknown>
}));

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key, $t: (key: string) => key }));
vi.mock("@/tools/validator", () => ({ reportErrorMsg: mocks.report }));
vi.mock("@/hooks/useInstance", () => ({ TYPE_UNIVERSAL: "universal" }));
vi.mock("@/hooks/useAppRouters", () => ({ useAppRouters: () => ({ toPage: vi.fn() }) }));
vi.mock("@/hooks/useCardTools", () => ({
  useLayoutCardTools: () => ({ getMetaOrRouteValue: (key: string) => key })
}));
vi.mock("@/services/apis/instance", async () => {
  const { ref } = await import("vue");
  return {
    scheduleCreate: () => ({ execute: mocks.create, state: ref(true) }),
    scheduleDelete: () => ({ execute: mocks.remove, state: ref(true) }),
    scheduleList: () => ({
      execute: mocks.list,
      state: ref(mocks.schedules),
      isLoading: ref(false)
    })
  };
});
vi.mock("@/services/apis/backup", () => ({
  backupStatus: () => ({ execute: mocks.status }),
  isBackupRefusal: (answer: any) => answer?.accepted === false
}));
vi.mock("@/stores/useAppStateStore", async () => {
  const { ref } = await import("vue");
  return {
    useAppStateStore: () => ({
      isAdmin: ref(mocks.isAdmin),
      state: { settings: mocks.settings }
    })
  };
});

import { RequestError } from "@/services/apiService";
import NewSchedule from "../dialogs/NewSchedule.vue";
import Schedule from "../Schedule.vue";

const task = (overrides = {}) => ({
  instanceUuid: "inst",
  name: "nightly",
  count: -1,
  time: "600",
  type: 1,
  actions: [
    { type: "stop", payload: "" },
    { type: "backup", payload: "" },
    { type: "start", payload: "" }
  ],
  ...overrides
});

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
  mocks.isAdmin = true;
  mocks.settings = {};
  mocks.status.mockResolvedValue({ value: { storage: "ok" } });
  mocks.create.mockResolvedValue({});
  mocks.remove.mockResolvedValue({});
});
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

describe("schedule editor", () => {
  const edit = async (schedule?: object) => {
    wrapper = mount(NewSchedule, {
      props: { daemonId: "node", instanceId: "inst" },
      global: { mocks: { $t: (key: string) => key } },
      attachTo: document.body
    });
    wrapper.vm.openDialog(schedule);
    await flushPromises();
  };
  const save = async () => {
    document.querySelector<HTMLElement>(".ant-modal-footer .ant-btn-primary")!.click();
    await flushPromises();
  };
  const backupOption = async () => {
    const selector = document.querySelectorAll<HTMLElement>(".ant-modal .ant-select-selector");
    selector[selector.length - 1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await flushPromises();
    return [...document.querySelectorAll<HTMLElement>(".ant-select-item-option")].find((v) =>
      v.textContent!.includes("backupSchedule.action")
    )!;
  };

  it("saves a schedule with a backup every 10 minutes", async () => {
    await edit(task());
    expect(document.querySelector('[data-testid="backup-interval-hint"]')).not.toBeNull();
    await save();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data.time).toBe("600");
    // The panel replaces the old schedule. Deleted here, it would be lost with a failure.
    expect(mocks.create.mock.calls[0][0].method).toBe("PUT");
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("refuses a shorter interval before the old schedule is deleted", async () => {
    await edit(task({ time: "599" }));
    await save();
    expect(mocks.report).toHaveBeenCalledWith("TXT_CODE_backupSchedule.minInterval");
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("does not limit schedules without a backup", async () => {
    await edit(task({ time: "5", actions: [{ type: "command", payload: "say" }] }));
    expect(document.querySelector('[data-testid="backup-interval-hint"]')).toBeNull();
    await save();
    expect(mocks.create).toHaveBeenCalled();
  });

  it("disables the action without permission and keeps the old schedule", async () => {
    mocks.isAdmin = false;
    await edit(task());
    const option = await backupOption();
    expect(option.className).toContain("ant-select-item-option-disabled");
    expect(option.textContent).toContain("backupSchedule.noPermission");
    expect(mocks.status).not.toHaveBeenCalled();
    await save();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("keeps the old schedule when the permission was withdrawn after the login", async () => {
    mocks.isAdmin = false;
    mocks.settings = { allowUserBackup: true };
    mocks.status.mockRejectedValue(new RequestError("forbidden", 403));
    await edit(task());
    await save();
    expect(mocks.report).toHaveBeenCalledWith("TXT_CODE_backupSchedule.noPermission");
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("disables the action when the permission was withdrawn after the login", async () => {
    mocks.isAdmin = false;
    mocks.settings = { allowUserBackup: true };
    mocks.status.mockRejectedValue(new RequestError("forbidden", 403));
    await edit(task());
    const option = await backupOption();
    expect(option.className).toContain("ant-select-item-option-disabled");
    expect(option.textContent).toContain("backupSchedule.noPermission");
  });

  it("stays open with the input when saving fails, also after a success", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await edit(task());
    await save();
    expect(wrapper.emitted("getScheduleList")).toHaveLength(1);
    wrapper.vm.openDialog(task());
    await flushPromises();
    mocks.create.mockRejectedValue(new Error("offline"));
    await save();
    expect(mocks.report).toHaveBeenCalledWith("offline");
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(wrapper.emitted("getScheduleList")).toHaveLength(1);
  });

  it("creates a new schedule with POST", async () => {
    await edit(undefined);
    await save();
    expect(mocks.create.mock.calls[0][0].method).toBe("POST");
  });

  it("gives the reason of the node", async () => {
    mocks.status.mockResolvedValue({ value: { accepted: false, code: "nodeOutdated" } });
    await edit(task());
    expect((await backupOption()).textContent).toContain("backup.nodeOutdated");
    await save();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("without a storage the action cannot be chosen, but a schedule that has it can be saved", async () => {
    mocks.status.mockResolvedValue({ value: { storage: "notConfigured" } });
    await edit(task());
    expect((await backupOption()).className).toContain("disabled");
    await save();
    expect(mocks.create).toHaveBeenCalled();
  });
});

it("the list shows the actions in order", async () => {
  mocks.schedules = [task()];
  wrapper = mount(Schedule, {
    props: { card: { title: "", meta: {} } as any },
    global: { stubs: { NewSchedule: true } }
  });
  await flushPromises();
  expect(wrapper.text()).toContain(
    "TXT_CODE_148d6467 → TXT_CODE_backupSchedule.action → TXT_CODE_8c7318b3"
  );
});
