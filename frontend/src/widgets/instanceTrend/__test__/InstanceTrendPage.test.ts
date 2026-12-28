// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import dayjs from "dayjs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";

const NOW = new Date(2026, 11, 11, 12, 30, 0).getTime(); // local time
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const mocks = vi.hoisted(() => ({ execute: vi.fn(), push: vi.fn(), chartProps: [] as any[] }));

vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendHistory: () => ({ execute: mocks.execute }),
  TREND_NODE_OFFLINE: "TREND_NODE_OFFLINE",
  TREND_NODE_OUTDATED: "TREND_NODE_OUTDATED"
}));
vi.mock("@/config/router", () => ({ router: { push: mocks.push } }));
vi.mock("@/hooks/useCardTools", () => ({
  useLayoutCardTools: () => ({
    getMetaOrRouteValue: (key: string) => (key === "daemonId" ? "d1" : "u1")
  })
}));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/types/const", () => ({
  INSTANCE_STATUS_CODE: { BUSY: -1, STOPPED: 0, RUNNING: 3 },
  INSTANCE_STATUS: { "-1": "busy", 0: "stopped", 3: "running" }
}));
vi.mock("@/components/CardPanel.vue", () => ({
  default: { name: "CardPanel", template: "<div><slot name='title' /><slot name='body' /></div>" }
}));
// Charts are covered by their own tests; here they only record what they receive.
vi.mock("@/widgets/instanceTrend/TrendChart.vue", () => ({
  default: defineComponent({
    name: "TrendChart",
    inheritAttrs: false,
    setup(_, { attrs, expose }) {
      const reset = vi.fn();
      mocks.chartProps.push({ attrs, reset });
      expose({ reset });
      return () => h("div", { class: `chart-${attrs.kind}` }, String(attrs.title ?? ""));
    }
  })
}));

import { fakeTrendNode } from "@/tools/__test__/fakeTrendNode";
import InstanceTrend from "@/widgets/instanceTrend/InstanceTrend.vue";
import TrendRangeControl from "@/widgets/instanceTrend/TrendRangeControl.vue";

function response(rx: number, partial: object = {}) {
  return {
    value: {
      from: 0,
      to: 0,
      bucketMinutes: 1,
      buckets: [
        {
          t: 0,
          minutes: 2,
          rx,
          tx: rx / 2,
          seconds: 120,
          cpu: 150,
          mem: 51,
          memBytes: 2.04 * GIB,
          memLimit: 4 * GIB
        }
      ],
      stoppedPeriods: [],
      recordingSince: 0,
      instanceUuid: "u1",
      nickname: "lobby",
      status: 3,
      processType: "docker",
      networkMode: "bridge",
      cpuLimit: 0,
      ...partial
    }
  };
}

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
  (window as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let wrapper: VueWrapper<any>;
const mountPage = async () => {
  wrapper = mount(InstanceTrend, {
    props: { card: { id: "c", type: "InstanceTrend", title: "", meta: {} } as any, now: () => NOW },
    attachTo: document.body
  });
  await flushPromises();
  return wrapper;
};
const lastParams = () => mocks.execute.mock.calls[mocks.execute.mock.calls.length - 1][0].params;
const tileValues = () => wrapper.findAll(".trend-tile-value").map((w) => w.text());

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chartProps.length = 0;
  mocks.execute.mockResolvedValue(response(1_000_000));
});
afterEach(() => wrapper?.unmount());

describe("InstanceTrend page", () => {
  it("opens with the 6-hour preset and loads the last 6 hours", async () => {
    await mountPage();
    expect(wrapper.vm.rangeKey).toBe("6h");
    expect(lastParams()).toEqual({
      daemonId: "d1",
      uuid: "u1",
      from: NOW - 6 * HOUR,
      to: NOW,
      bucket: 1
    });
    expect(wrapper.text()).toContain("lobby");
    expect(wrapper.findAll("[class^='chart-']").map((c) => c.classes()[0])).toEqual([
      "chart-traffic",
      "chart-speed",
      "chart-cpu",
      "chart-mem"
    ]);
  });

  it("shows the four summary numbers and recomputes them for a new range", async () => {
    await mountPage();
    expect(tileValues()).toEqual(["1.00 MB", "500.00 KB", "150%", "51%"]);
    mocks.execute.mockResolvedValue(response(4_000_000));
    wrapper.vm.onRangeChange("24h", { from: NOW - DAY, to: NOW });
    await flushPromises();
    expect(lastParams()).toMatchObject({ from: NOW - DAY, to: NOW, bucket: 5 });
    expect(tileValues()[0]).toBe("4.00 MB");
  });

  it("replaces traffic and speed with the host network message", async () => {
    mocks.execute.mockResolvedValue(response(0, { networkMode: "host" }));
    await mountPage();
    expect(wrapper.text()).toContain("TXT_CODE_instanceTrend.hostNetwork");
    expect(wrapper.find(".chart-traffic").exists()).toBe(false);
    expect(wrapper.find(".chart-cpu").exists()).toBe(true);
  });

  it("shows node offline in place of the charts", async () => {
    mocks.execute.mockRejectedValue(new Error("TREND_NODE_OFFLINE"));
    await mountPage();
    expect(wrapper.text()).toContain("TXT_CODE_instanceTrend.nodeOffline");
    expect(wrapper.find(".trend-charts").exists()).toBe(false);
  });

  it("a drag past the range switches to custom, and back to the preset at the current time", async () => {
    await mountPage();
    wrapper.vm.onRangeMove({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
    expect(wrapper.vm.rangeKey).toBe("custom");
    wrapper.vm.onRangeMove({ from: NOW - 6 * HOUR, to: NOW });
    expect(wrapper.vm.rangeKey).toBe("6h");
  });

  it("the summary follows a dragged range", async () => {
    vi.useFakeTimers();
    try {
      await mountPage();
      mocks.execute.mockResolvedValue(response(9_000_000));
      wrapper.vm.onRangeMove({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();
      expect(lastParams()).toMatchObject({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
      expect(tileValues()[0]).toBe("9.00 MB");
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-refreshes a preset once a minute, but not while zoomed or for a custom range", async () => {
    vi.useFakeTimers();
    try {
      await mountPage();
      const calls = () => mocks.execute.mock.calls.length;
      const start = calls();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls()).toBe(start + 1);

      wrapper.vm.onZoomChange("cpu", true);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(calls()).toBe(start + 1);
      wrapper.vm.onZoomChange("cpu", false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls()).toBe(start + 2);

      wrapper.vm.onRangeChange("custom", { from: NOW - 3 * DAY, to: NOW - 2 * DAY });
      const afterCustom = calls();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(calls()).toBe(afterCustom);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requests: two when the page opens, one per refresh, and the exact range after a drag", async () => {
    vi.useFakeTimers();
    try {
      let now = NOW;
      const node = fakeTrendNode({ now: () => now });
      mocks.execute.mockImplementation(async ({ params }) => ({ value: node(params) }));
      wrapper = mount(InstanceTrend, {
        props: {
          card: { id: "c", type: "InstanceTrend", title: "", meta: {} } as any,
          now: () => now
        }
      });
      await flushPromises();
      const calls = () => mocks.execute.mock.calls.map((c) => c[0].params);
      expect(calls()).toHaveLength(2);
      expect(calls()[0]).toMatchObject({ from: NOW - 6 * HOUR, to: NOW });
      expect(calls()[1].from).toBeLessThanOrEqual(NOW - 18 * HOUR);
      expect(calls()[1].to).toBeLessThan(NOW - 5 * HOUR);

      now += 60_000;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(calls()).toHaveLength(3);
      expect(calls()[2]).toMatchObject({ from: now - 6 * HOUR, to: now });

      for (let i = 1; i <= 20; i++) {
        const shift = (i / 20) * 5 * HOUR;
        wrapper.vm.onRangeMove({ from: now - 6 * HOUR - shift, to: now - shift });
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(calls()).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(250);
      expect(calls()).toHaveLength(4);
      const exact = { from: now - 11 * HOUR, to: now - 5 * HOUR };
      expect(calls()[3]).toMatchObject(exact);
      const total = node({ ...exact, bucket: 1 }).buckets.reduce((n, b) => n + b.rx!, 0);
      expect(wrapper.vm.summary.download).toBe(total);
    } finally {
      vi.useRealTimers();
    }
  });

  it("choosing a range resets every chart's zoom", async () => {
    await mountPage();
    expect(mocks.chartProps).toHaveLength(4);
    wrapper.vm.onRangeChange("1h", { from: NOW - HOUR, to: NOW });
    for (const chart of mocks.chartProps) expect(chart.reset).toHaveBeenCalled();
  });

  it("the status tag is green only while the instance runs", async () => {
    const tag = async (status: number) => {
      mocks.execute.mockResolvedValue(response(0, { status }));
      await mountPage();
      const found = wrapper.find(".trend-status");
      const result = [found.text(), found.classes().includes("ant-tag-green")];
      wrapper.unmount();
      return result;
    };
    expect(await tag(3)).toEqual(["running", true]);
    expect(await tag(0)).toEqual(["stopped", false]);
    expect(await tag(-1)).toEqual(["busy", false]);
  });

  it("the header shows the name in full on hover, and a Docker tag", async () => {
    await mountPage();
    expect(wrapper.find("h4").attributes("title")).toBe("lobby");
    expect(wrapper.find(".trend-bar .ant-tag-purple").text()).toBe("Docker");
  });

  it("explains the charts in a card that opens on focus, not permanently", async () => {
    const texts = ["helpWheelText", "helpDragText", "helpDblClickText", "notRunningTip"];
    await mountPage();
    for (const text of texts) expect(document.body.textContent).not.toContain(text);
    const button = wrapper.find(".trend-help-button");
    expect(button.attributes("aria-label")).toBe("TXT_CODE_instanceTrend.helpTitle");
    vi.useFakeTimers();
    try {
      await button.trigger("focus");
      await vi.advanceTimersByTimeAsync(500);
    } finally {
      vi.useRealTimers();
    }
    for (const text of texts) expect(document.body.textContent).toContain(text);
  });

  it("without data every summary number is a dash", async () => {
    mocks.execute.mockResolvedValue(response(0, { buckets: [] }));
    await mountPage();
    expect(tileValues()).toEqual(["—", "—", "—", "—"]);
  });

  it("the memory card shows no amount, the memory chart says what 100% means", async () => {
    await mountPage();
    expect(wrapper.find(".trend-tiles").text()).not.toContain("GB");
    const subtitle = () => mocks.chartProps.find((c) => c.attrs.kind === "mem").attrs.subtitle;
    expect(subtitle()).toBe("100% = 4 GB");
    wrapper.unmount();

    mocks.chartProps.length = 0;
    const unlimited = response(0);
    unlimited.value.buckets[0].memLimit = 0;
    mocks.execute.mockResolvedValue(unlimited);
    await mountPage();
    expect(subtitle()).toBeUndefined();
  });

  it("opens at its top, not at the scroll position of the page before", async () => {
    // The app scrolls inside a container, which keeps its position across pages.
    const scroller = document.createElement("div");
    let top = 1275;
    Object.defineProperty(scroller, "scrollTop", { get: () => top, set: (v) => (top = v) });
    document.body.appendChild(scroller);
    wrapper = mount(InstanceTrend, {
      props: {
        card: { id: "c", type: "InstanceTrend", title: "", meta: {} } as any,
        now: () => NOW
      },
      attachTo: scroller
    });
    await flushPromises();
    expect(top).toBe(0);
    wrapper.unmount();
    scroller.remove();
  });

  it("goes back to the Data Monitor page", async () => {
    await mountPage();
    const back = wrapper.find(".trend-bar button");
    expect(back.attributes("aria-label")).toBe("TXT_CODE_instanceTrend.back");
    await back.trigger("click");
    expect(mocks.push).toHaveBeenCalledWith({ path: "/overview" });
  });
});

describe("TrendRangeControl", () => {
  const range = { from: NOW - 6 * HOUR, to: NOW };
  const mountControl = () =>
    mount(TrendRangeControl, { props: { rangeKey: "6h", range, now: () => NOW } });

  it("greys out dates older than 30 days and future dates", () => {
    const vm = mountControl().vm as any;
    expect(vm.disabledDate(dayjs(NOW - 31 * DAY))).toBe(true);
    expect(vm.disabledDate(dayjs(NOW - 30 * DAY))).toBe(false);
    expect(vm.disabledDate(dayjs(NOW))).toBe(false);
    expect(vm.disabledDate(dayjs(NOW + DAY))).toBe(true);
  });

  it("on the earliest day, times before 30 days ago cannot be picked; today, no future times", () => {
    const vm = mountControl().vm as any;
    const earliest = dayjs(NOW - 30 * DAY);
    const first = vm.disabledTime(earliest);
    expect(first.disabledHours()).toEqual(Array.from({ length: earliest.hour() }, (_, i) => i));
    expect(first.disabledMinutes(earliest.hour())).toEqual(
      Array.from({ length: earliest.minute() }, (_, i) => i)
    );
    const today = vm.disabledTime(dayjs(NOW));
    expect(today.disabledHours()).toEqual([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(today.disabledMinutes(12)).toEqual(Array.from({ length: 29 }, (_, i) => 31 + i));
    expect(vm.disabledTime(dayjs(NOW - 5 * DAY))).toEqual({});
  });

  it("cancel changes nothing; confirm applies the picked range", async () => {
    const w = mountControl();
    const vm = w.vm as any;
    vm.openCustom();
    vm.draft = [dayjs(NOW - 3 * DAY), dayjs(NOW - 2 * DAY)];
    vm.onOpenChange(false); // closed without confirming
    expect(w.emitted("change")).toBeUndefined();
    expect(vm.draft[0].valueOf()).toBe(range.from);

    vm.openCustom();
    vm.onOk([dayjs(NOW - 3 * DAY), dayjs(NOW - 2 * DAY)]);
    expect(w.emitted("change")![0]).toEqual(["custom", { from: NOW - 3 * DAY, to: NOW - 2 * DAY }]);
  });

  it("a preset button emits its range ending now", async () => {
    const w = mountControl();
    const buttons = w.findAll(".ant-radio-button-wrapper");
    await buttons[0].trigger("click");
    expect(w.emitted("change")![0]).toEqual(["1h", { from: NOW - HOUR, to: NOW }]);
  });
});
