// @vitest-environment jsdom
// The switch "Do not hide host hardware" in the instance settings.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import _ from "lodash";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultInstanceInfo, defaultQuickStartPackages } from "@/types/const";
import InstanceDetail from "../InstanceDetail.vue";

const mocks = vi.hoisted(() => ({ overview: vi.fn(), save: vi.fn() }));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: object) => (params ? `${key} ${JSON.stringify(params)}` : key),
  isCN: () => true,
  getCurrentLang: () => "zh_cn"
}));
vi.mock("@/services/apis", () => ({ overviewInfo: () => ({ execute: mocks.overview }) }));
vi.mock("@/services/apis/envImage", () => ({
  getNetworkModeList: () => ({ execute: async () => ({ value: [] }) })
}));
vi.mock("@/services/apis/instance", () => ({
  updateAnyInstanceConfig: () => ({ execute: mocks.save, isLoading: false })
}));
vi.mock("@/components/fc", () => ({}));
vi.mock("@/hooks/useInstance", () => ({
  INSTANCE_TYPE_TRANSLATION: {},
  TYPE_UNIVERSAL: "universal"
}));
vi.mock("@/hooks/useMarketPackages", () => ({
  SEARCH_ALL_KEY: "all",
  useMarketPackages: () => ({ languageOptions: [] })
}));
vi.mock("@/hooks/useScreen", () => ({ useScreen: () => ({ isPhone: false }) }));
vi.mock("../components/DockerImageSelect.vue", () => ({
  default: { name: "DockerImageSelect", setup: () => () => null }
}));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const body = <T extends HTMLElement>(id: string) =>
  document.body.querySelector<T>(`[data-testid="${id}"]`);
const theSwitch = () => body<HTMLButtonElement>("instance-show-hardware");
const checked = () => theSwitch()!.getAttribute("aria-checked") === "true";

let wrapper: VueWrapper<any>;
async function openLimits(argument?: object) {
  await wrapper.vm.openDialog(argument);
  await flushPromises();
  const tabs = [...document.body.querySelectorAll<HTMLElement>(".ant-tabs-tab-btn")];
  tabs.find((v) => v.textContent === "TXT_CODE_604d8d63")?.click();
  await flushPromises();
}
async function open(
  docker: object,
  hideHardware: object | null | undefined,
  processType = "docker"
) {
  // null: the node cannot be reached
  const remote = [
    { uuid: "node-1", available: hideHardware !== null, version: "4.0.0", hideHardware }
  ];
  mocks.overview.mockResolvedValue({ value: { remote } });
  const config = {
    ..._.cloneDeep(defaultInstanceInfo),
    nickname: "n",
    startCommand: "a",
    cwd: "/a",
    processType
  };
  Object.assign(config.docker, { image: "a" }, docker);
  wrapper = mount(InstanceDetail, {
    attachTo: document.body,
    props: {
      instanceInfo: { instanceUuid: "i", config } as any,
      instanceId: "i",
      daemonId: "node-1"
    }
  });
  await openLimits();
}
async function hover(element: HTMLElement) {
  // A disabled button gets no mouse events: the tooltip wraps it.
  const target = element.matches(":disabled") ? element.parentElement! : element;
  target.dispatchEvent(new MouseEvent("mouseenter"));
  await sleep(300);
  return [...document.body.querySelectorAll(".ant-tooltip")].map((v) => v.textContent).join();
}
async function saved() {
  document.body.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-primary")!.click();
  await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
  return mocks.save.mock.calls[0][0].data.docker;
}
const status = (state: string, reason?: string) => ({
  state,
  reason,
  notHidden: { total: 0, instances: [] }
});

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() })
  });
  window.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as any;
});
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  wrapper.unmount();
  document.body.innerHTML = "";
});

describe("do not hide host hardware", () => {
  it("can be turned on and is saved", async () => {
    await open({}, status("ready"));
    expect(theSwitch()!.disabled).toBe(false);
    expect(checked()).toBe(false);
    theSwitch()!.click();
    await flushPromises();
    expect(checked()).toBe(true);
    expect((await saved()).showHostHardware).toBe(true);
  });

  it.each([
    ["the node is off", {}, status("off"), "nodeOff"],
    ["the node is unsupported", {}, status("unsupported", "container"), "container"],
    ["the node is too old", {}, undefined, "outdated"],
    ["privileged", { privileged: true }, status("ready"), "privileged"]
  ])("is greyed out with the reason: %s", async (_name, docker, hideHardware, text) => {
    await open(docker, hideHardware);
    expect(theSwitch()!.disabled).toBe(true);
    // It sees the real hardware, but the stored setting stays as it is.
    expect(checked()).toBe(true);
    expect(await hover(theSwitch()!)).toBe(`TXT_CODE_hideHardware.${text}`);
    expect((await saved()).showHostHardware).toBe(false);
  });

  it("stays usable when the node cannot be reached", async () => {
    await open({}, null);
    expect(theSwitch()!.disabled).toBe(false);
  });

  it("opens without waiting for the nodes", async () => {
    await open({}, status("off"));
    mocks.overview.mockReturnValue(new Promise(() => {}));
    await openLimits();
    expect(theSwitch()!.disabled).toBe(false);
  });

  it("warns about capabilities that can undo the hiding", async () => {
    await open({ capAdd: ["NET_ADMIN", "cap_sys_admin", "BPF", "PERFMON"] }, status("ready"));
    const text = await hover(body("instance-hiding-removable")!);
    expect(text).toContain("SYS_ADMIN, BPF + PERFMON");
    expect(text).not.toContain("NET_ADMIN");
    theSwitch()!.click();
    await flushPromises();
    expect(body("instance-hiding-removable")).toBeNull();
  });

  it("does not warn about other capabilities", async () => {
    await open({ capAdd: ["NET_ADMIN", "SYS_PTRACE", "BPF"] }, status("ready"));
    expect(theSwitch()).not.toBeNull();
    expect(body("instance-hiding-removable")).toBeNull();
  });

  it("is not offered for other instances and in the template editor", async () => {
    await open({}, status("ready"), "general");
    expect(theSwitch()).toBeNull();
    wrapper.unmount();
    document.body.innerHTML = "";

    wrapper = mount(InstanceDetail, { attachTo: document.body });
    const item = _.cloneDeep(defaultQuickStartPackages);
    item.setupInfo!.processType = "docker";
    await openLimits({ item, i: 0 });
    expect(document.body.textContent).toContain("TXT_CODE_9d2e6d5e");
    expect(theSwitch()).toBeNull();
  });
});
