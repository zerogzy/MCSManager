// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { h, nextTick } from "vue";

const mocks = vi.hoisted(() => ({ summary: vi.fn() }));

vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/services/apis/backup", () => ({
  backupSummary: () => ({ execute: mocks.summary })
}));

import { message } from "ant-design-vue";
import DeleteBackupNotice from "../DeleteBackupNotice.vue";
import FilePicker, { type PickerPage } from "../FilePicker.vue";
import InstanceBackupTag from "../InstanceBackupTag.vue";
import ReasonButton from "../ReasonButton.vue";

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

let wrapper: VueWrapper<any>;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

describe("ReasonButton", () => {
  it("is a normal button without a reason", async () => {
    const onClick = vi.fn();
    wrapper = mount(ReasonButton, { attrs: { onClick }, slots: { default: "go" } });
    await wrapper.get("button").trigger("click");
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(wrapper.find("[data-reason]").exists()).toBe(false);
  });

  it("does not click with a reason, and says it on a tap", async () => {
    const info = vi.spyOn(message, "info").mockReturnValue(undefined as any);
    const onClick = vi.fn();
    wrapper = mount(ReasonButton, {
      props: { reason: "because" },
      attrs: { onClick },
      slots: { default: "go" }
    });
    const button = wrapper.get("button");
    expect(button.attributes("disabled")).toBeDefined();
    await button.trigger("click");
    expect(onClick).not.toHaveBeenCalled();

    const area = wrapper.get("[data-reason]").element;
    const pointerUp = (pointerType: string) => {
      const event = new Event("pointerup");
      Object.assign(event, { pointerType });
      area.dispatchEvent(event);
    };
    pointerUp("mouse");
    expect(info).not.toHaveBeenCalled();
    pointerUp("touch");
    expect(info).toHaveBeenCalledWith("because");
    info.mockRestore();
  });
});

describe("ReasonButton in a clickable card", () => {
  const onCard = vi.fn();
  const mountCard = (reason: string) => {
    wrapper = mount(
      { render: () => h("div", { onClick: onCard }, h(ReasonButton, { reason }, () => "go")) },
      { attachTo: document.body }
    );
  };

  it("keeps a click on the disabled button away from the card", () => {
    mountCard("because");
    // The browser sends the click to the area, the button takes no pointer events.
    wrapper.get<HTMLElement>("[data-reason]").element.click();
    expect(onCard).not.toHaveBeenCalled();
  });

  it("changes nothing for an enabled button", async () => {
    mountCard("");
    // Vue ignores an event from the millisecond in which its listener was attached.
    const mounted = Date.now();
    await vi.waitUntil(() => Date.now() > mounted, { interval: 1 });
    wrapper.get("button").element.click();
    expect(onCard).toHaveBeenCalledTimes(1);
  });
});

describe("InstanceBackupTag", () => {
  it("shows one tag for the most important state", () => {
    const text = (instance: Partial<IInstanceBackupFlags>) => {
      wrapper = mount(InstanceBackupTag, { props: { instance } });
      return wrapper.text();
    };
    expect(text({})).toBe("");
    expect(text({ restoring: true, restoreUnfinished: true })).toMatch(/restoring$/);
    expect(text({ restoreUnfinished: true })).toMatch(/unfinished$/);
    expect(text({ deleting: true })).toMatch(/deleting$/);
  });
});

const item = (name: string, isFolder = false) => ({ name, isFolder, size: 1, time: 1 });
const TREE: Record<string, PickerPage["items"]> = {
  "": [item("world", true), item("plugins", true), item("server.jar")],
  world: [item("level.dat")],
  plugins: [item("a.jar"), item("b.jar")]
};

describe("FilePicker", () => {
  const load = vi.fn();
  let selection: string[];

  const mountPicker = async (initial: string[] = []) => {
    load.mockImplementation(async (folder: string) => ({
      items: TREE[folder],
      total: folder === "plugins" ? 250 : TREE[folder].length,
      pageSize: 100
    }));
    selection = initial;
    wrapper = mount(FilePicker, {
      props: {
        load,
        selection,
        "onUpdate:selection": (value: string[]) => {
          selection = value;
          void wrapper.setProps({ selection: value });
        }
      },
      attachTo: document.body
    });
    await flushPromises();
  };
  const row = (path: string) => wrapper.get(`tr[data-row-key="${path}"]`);
  const toggle = async (path: string) => {
    const box = row(path).get("input[type=checkbox]");
    await box.setValue(!(box.element as HTMLInputElement).checked);
    await nextTick();
  };
  const enter = async (path: string) => {
    await row(path).get("a").trigger("click");
    await flushPromises();
  };

  it("keeps the selection across folders and lists it with full paths", async () => {
    await mountPicker();
    await enter("world");
    await toggle("world/level.dat");
    await wrapper.get('[data-testid="picker-root"]').trigger("click");
    await flushPromises();
    await enter("plugins");
    await toggle("plugins/a.jar");
    expect(selection).toEqual(["world/level.dat", "plugins/a.jar"]);

    await wrapper.get('[data-testid="picker-only-selected"]').trigger("click");
    const paths = wrapper.findAll("tr[data-row-key]").map((v) => v.attributes("data-row-key"));
    expect(paths).toEqual(["plugins/a.jar", "world/level.dat"]);
    await toggle("plugins/a.jar");
    expect(selection).toEqual(["world/level.dat"]);
  });

  it("shows the content of a selected folder as selected and locked", async () => {
    await mountPicker(["world"]);
    await enter("world");
    const box = row("world/level.dat").get("input").element as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.disabled).toBe(true);
  });

  it("marks a folder with selected content", async () => {
    await mountPicker(["world/level.dat"]);
    expect(row("world").find(".ant-checkbox-indeterminate").exists()).toBe(true);
  });

  it("reads further pages from the source", async () => {
    await mountPicker();
    await enter("plugins");
    await wrapper.get(".ant-pagination-item-2").trigger("click");
    await flushPromises();
    expect(load).toHaveBeenLastCalledWith("plugins", 2);
  });

  it("drops a slow answer of a folder that was left", async () => {
    await mountPicker();
    let answer!: (page: PickerPage) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await row("world").get("a").trigger("click");
    await enter("plugins");
    answer({ items: TREE.world, total: 1, pageSize: 100 });
    await flushPromises();
    expect(wrapper.find('tr[data-row-key="plugins/a.jar"]').exists()).toBe(true);
  });

  it("shows why a folder could not be read", async () => {
    await mountPicker();
    load.mockRejectedValueOnce(new Error("no access"));
    await enter("world");
    expect(wrapper.text()).toContain("no access");
  });
});

describe("DeleteBackupNotice", () => {
  const A = { instanceUuid: "a", name: "Alpha" };
  const B = { instanceUuid: "b", name: "Beta" };
  const entry = (instanceUuid: string, backups: number, overrides = {}) => ({
    instanceUuid,
    backups,
    inStorage: backups > 0,
    elsewhere: false,
    ...overrides
  });
  const mountNotice = async (summary: IBackupSummary, instances = [A]) => {
    mocks.summary.mockResolvedValue({ value: summary });
    wrapper = mount(DeleteBackupNotice, { props: { daemonId: "node", instances } });
    await flushPromises();
  };

  it("tells how many backups go along", async () => {
    await mountNotice({ storage: "ok", instances: [entry("a", 3), entry("b", 2)] }, [A, B]);
    expect(wrapper.text()).toContain('backupDelete.count {"n":5}');
    expect(wrapper.emitted("ready")).toEqual([[""]]);
  });

  it("names the instances that stay while the storage is unreachable", async () => {
    await mountNotice({ storage: "unreachable", instances: [entry("a", 3), entry("b", 0)] }, [
      A,
      B
    ]);
    expect(wrapper.text()).toContain("Alpha");
    expect(wrapper.text()).not.toContain("Beta");
    expect(wrapper.emitted("ready")).toEqual([[""]]);
  });

  it("blocks when nothing can be deleted", async () => {
    await mountNotice({ storage: "denied", instances: [entry("a", 3)] });
    expect(wrapper.emitted("ready")).toEqual([["TXT_CODE_backupReason.storageDenied"]]);
  });

  it("says what stays in the bucket without a storage", async () => {
    await mountNotice({
      storage: "notConfigured",
      instances: [entry("a", 0, { elsewhere: true })]
    });
    expect(wrapper.text()).toContain("backupDelete.elsewhere");
    expect(wrapper.emitted("ready")).toEqual([[""]]);
  });

  it("does not block when the question fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.summary.mockRejectedValue(new Error("offline"));
    wrapper = mount(DeleteBackupNotice, { props: { daemonId: "node", instances: [A] } });
    await flushPromises();
    expect(wrapper.emitted("ready")).toEqual([[""]]);
  });
});
