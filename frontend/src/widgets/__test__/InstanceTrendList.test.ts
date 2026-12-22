// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listExecute: vi.fn(),
  nodesExecute: vi.fn(),
  push: vi.fn()
}));

vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendList: () => ({ execute: mocks.listExecute })
}));
vi.mock("@/services/apis", () => ({
  remoteNodeList: () => ({ execute: mocks.nodesExecute, state: { value: [] } })
}));
vi.mock("@/config/router", () => ({ router: { push: mocks.push } }));
vi.mock("@/tools/validator", () => ({ reportErrorMsg: vi.fn() }));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/types/const", () => ({
  INSTANCE_STATUS_CODE: { BUSY: -1, STOPPED: 0, STOPPING: 1, STARTING: 2, RUNNING: 3 },
  INSTANCE_STATUS: { "-1": "busy", 0: "stopped", 1: "stopping", 2: "starting", 3: "running" }
}));
vi.mock("@/components/CardPanel.vue", () => ({
  default: {
    name: "CardPanel",
    template: "<div><slot name='title' /><slot name='body' /></div>"
  }
}));

import InstanceTrendList from "@/widgets/InstanceTrendList.vue";

const LONG_NAME = "A very long instance name that certainly does not fit into its column at all";

const entry = (partial: object) => ({
  daemonId: "d1",
  nodeName: "Node One",
  supportsTrend: true,
  instanceUuid: "u1",
  nickname: "lobby",
  status: 3,
  type: "universal",
  processType: "docker",
  networkMode: "bridge",
  cpuUsage: 123,
  memoryUsage: 1024 ** 3,
  memoryLimit: 4 * 1024 ** 3,
  memoryUsagePercent: 25,
  rxRate: 2_500_000,
  txRate: 500,
  ...partial
});

const page = (data: object[], total = data.length) => ({
  value: { page: 1, pageSize: 10, total, maxPage: Math.ceil(total / 10) || 1, data }
});

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn()
    })
  });
  (window as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let wrapper: VueWrapper<any>;
const mountList = async () => {
  wrapper = mount(InstanceTrendList, {
    props: { card: { id: "c", type: "InstanceTrendList", title: "Trends" } as any },
    attachTo: document.body
  });
  await flushPromises();
  return wrapper;
};
const rows = () => wrapper.findAll("tbody tr.trend-row");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.nodesExecute.mockResolvedValue({ value: [] });
});
afterEach(() => wrapper?.unmount());

describe("InstanceTrendList.vue", () => {
  it("asks for all nodes, 10 per page, by default and shows the fixed columns", async () => {
    mocks.listExecute.mockResolvedValue(page([entry({})]));
    await mountList();
    expect(mocks.listExecute.mock.calls[0][0].params).toMatchObject({
      daemonId: "all",
      page: 1,
      page_size: 10
    });
    const headers = wrapper.findAll("thead th").map((th) => th.text());
    expect(headers.slice(0, 7)).toEqual([
      "TXT_CODE_instanceTrend.colName",
      "TXT_CODE_instanceTrend.colStatus",
      "TXT_CODE_instanceTrend.colType",
      "CPU",
      "TXT_CODE_instanceTrend.colMemory",
      "TXT_CODE_instanceTrend.colSpeed",
      "TXT_CODE_instanceTrend.colNode"
    ]);
    const cells = rows()[0]
      .findAll("td")
      .map((td) => td.text());
    expect(cells[1]).toContain("running");
    expect(cells[3]).toBe("123%");
    expect(cells[4]).toBe("25% / 4 GB");
    expect(cells[5]).toBe("↓ 2.50 MB/s  ↑ 500 B/s");
    expect(cells[6]).toBe("Node One");
  });

  it("cuts a long name with an ellipsis cell and keeps the full name for the tooltip", async () => {
    mocks.listExecute.mockResolvedValue(page([entry({ nickname: LONG_NAME })]));
    await mountList();
    const nameCell = rows()[0].findAll("td")[0];
    expect(nameCell.classes()).toContain("ant-table-cell-ellipsis");
    expect(nameCell.text()).toBe(LONG_NAME);
    // Column widths are fixed, so other columns stay aligned.
    expect(wrapper.find("table").attributes("style")).toContain("table-layout: fixed");
  });

  it("disables non-Docker rows and rows of outdated nodes", async () => {
    mocks.listExecute.mockResolvedValue(
      page([
        entry({ instanceUuid: "docker" }),
        entry({ instanceUuid: "host", processType: "general" }),
        entry({ instanceUuid: "old", supportsTrend: false })
      ])
    );
    await mountList();
    const [docker, host, old] = rows();
    expect(docker.classes()).toContain("clickable");
    expect(host.classes()).toContain("disabled");
    expect(host.text()).toContain("TXT_CODE_instanceTrend.notSupported");
    expect(host.findAll("td")[3].text()).toBe("—");
    expect(old.classes()).toContain("disabled");
    expect(old.text()).toContain("TXT_CODE_instanceTrend.nodeOutdated");

    await host.trigger("click");
    await old.trigger("click");
    expect(mocks.push).not.toHaveBeenCalled();
    await docker.trigger("click");
    expect(mocks.push).toHaveBeenCalledWith({
      path: "/overview/instance_trend",
      query: { daemonId: "d1", instanceId: "docker" }
    });
  });

  it("paginates with the panel's total and 10 / 20 / 50 per page", async () => {
    mocks.listExecute.mockResolvedValue(page([entry({})], 17));
    await mountList();
    expect(wrapper.text()).toContain('TXT_CODE_instanceTrend.total {"n":17}');
    const items = wrapper.findAll(".ant-pagination-item");
    expect(items.map((i) => i.text())).toEqual(["1", "2"]);
    await items[1].trigger("click");
    await flushPromises();
    expect(
      mocks.listExecute.mock.calls[mocks.listExecute.mock.calls.length - 1][0].params
    ).toMatchObject({ page: 2, page_size: 10 });
  });

  it("keeps the page size chosen in the size changer (v-model:pageSize)", async () => {
    mocks.listExecute.mockResolvedValue(page([entry({})], 57));
    await mountList();
    const pager = wrapper.findComponent({ name: "APagination" });
    // What the size changer emits when 20 / page is picked.
    pager.vm.$emit("update:pageSize", 20);
    pager.vm.$emit("change", 1, 20);
    await flushPromises();
    expect(pager.props("pageSize")).toBe(20);
    expect(
      mocks.listExecute.mock.calls[mocks.listExecute.mock.calls.length - 1][0].params
    ).toMatchObject({ page: 1, page_size: 20 });
  });

  it("refreshes every 5 seconds and pauses while the tab is hidden", async () => {
    vi.useFakeTimers();
    try {
      mocks.listExecute.mockResolvedValue(page([entry({})]));
      await mountList();
      const before = mocks.listExecute.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(mocks.listExecute.mock.calls.length).toBe(before + 1);
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      await vi.advanceTimersByTimeAsync(15000);
      expect(mocks.listExecute.mock.calls.length).toBe(before + 1);
    } finally {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      vi.useRealTimers();
    }
  });
});
