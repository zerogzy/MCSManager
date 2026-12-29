// @vitest-environment jsdom
// The switch "Hide host hardware" in the node settings.
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import NodeDetailDialog from "@/widgets/node/NodeDetailDialog.vue";

const mocks = vi.hoisted(() => ({ updateNode: vi.fn() }));
vi.mock("@/hooks/useRemoteNode", () => ({
  useRemoteNode: () => ({ addNode: vi.fn(), deleteNode: vi.fn(), updateNode: mocks.updateNode })
}));
vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/components/NodeRemoteMappingEdit.vue", () => ({
  default: { name: "NodeRemoteMappingEdit", setup: () => () => null }
}));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const body = <T extends HTMLElement>(id: string) =>
  document.body.querySelector<T>(`[data-testid="${id}"]`);
const theSwitch = () => body<HTMLButtonElement>("node-hide-hardware")!;

let wrapper: VueWrapper<any>;
async function open(hideHardware?: object, hideHostHardware?: boolean, answered = true) {
  wrapper = mount(NodeDetailDialog, { attachTo: document.body });
  wrapper.vm.openDialog(
    {
      uuid: "node-1",
      ip: "1.2.3.4",
      port: 24444,
      prefix: "",
      remarks: "node",
      available: true,
      ...(answered && {
        version: "4.0.0",
        hideHardware,
        config: { port: 24444, sftpPort: 24445, hideHostHardware }
      })
    },
    "node-1"
  );
  await flushPromises();
  const tabs = [...document.body.querySelectorAll<HTMLElement>(".ant-tabs-tab-btn")];
  tabs.find((v) => v.textContent === "TXT_CODE_31a1d824")!.click();
  await flushPromises();
}
async function hover(element: HTMLElement) {
  // A disabled button gets no mouse events: the tooltip wraps it.
  const target = element.matches(":disabled") ? element.parentElement! : element;
  target.dispatchEvent(new MouseEvent("mouseenter"));
  await sleep(300);
  return [...document.body.querySelectorAll(".ant-tooltip")].map((v) => v.textContent).join();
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

describe("hide host hardware", () => {
  it("can be turned on and is saved with the settings", async () => {
    await open(status("off"), false);
    expect(theSwitch().disabled).toBe(false);
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    theSwitch().click();
    await flushPromises();
    document.body.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-primary")!.click();
    await vi.waitFor(() => expect(mocks.updateNode).toHaveBeenCalled());
    expect(mocks.updateNode.mock.calls[0][1].setting.hideHostHardware).toBe(true);
  });

  it.each([
    ["platform", "platform"],
    ["root", "root"],
    ["container", "container"],
    ["docker", "docker"],
    ["cgroup", "cgroup"],
    ["component_downloading", "downloading"],
    ["component_missing", "missing"],
    ["lockdown", "lockdown"],
    ["kernel", "kernel"],
    ["a_reason_of_a_newer_node", "kernel"]
  ])("is greyed out with the reason: %s", async (reason, text) => {
    await open(status("off", reason), false);
    expect(theSwitch().disabled).toBe(true);
    expect(body("node-hide-hardware-problem")).toBeNull();
    expect(await hover(theSwitch())).toBe(`TXT_CODE_hideHardware.${text}`);
  });

  it("asks to upgrade a node that does not know it", async () => {
    await open(undefined, undefined);
    expect(theSwitch().disabled).toBe(true);
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    expect(await hover(theSwitch())).toBe("TXT_CODE_hideHardware.outdated");
  });

  it("keeps the setting of a node that did not answer", async () => {
    await open(undefined, undefined, false);
    expect(theSwitch().disabled).toBe(true);
    expect(await hover(theSwitch())).toBe("TXT_CODE_hideHardware.unread");
    document.body.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-primary")!.click();
    await vi.waitFor(() => expect(mocks.updateNode).toHaveBeenCalled());
    expect(mocks.updateNode.mock.calls[0][1].setting.hideHostHardware).toBeUndefined();
  });

  it("can be turned off when it is on but not in effect", async () => {
    await open(status("unsupported", "kernel"), true);
    expect(theSwitch().disabled).toBe(false);
    const problem = body("node-hide-hardware-problem")!;
    expect(problem.textContent).toContain("TXT_CODE_hideHardware.notInEffect");
    expect(await hover(problem)).toBe("TXT_CODE_hideHardware.kernel");
    theSwitch().click();
    await flushPromises();
    expect(theSwitch().getAttribute("aria-checked")).toBe("false");
    expect(theSwitch().disabled).toBe(false);
  });

  it("shows no status while it works", async () => {
    await open(status("ready"), true);
    expect(theSwitch().getAttribute("aria-checked")).toBe("true");
    expect(body("node-hide-hardware-problem")).toBeNull();
  });
});
