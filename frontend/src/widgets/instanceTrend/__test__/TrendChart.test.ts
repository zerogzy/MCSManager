// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const HOUR = 3_600_000;

const mocks = vi.hoisted(() => ({ execute: vi.fn(), setOption: vi.fn() }));

vi.mock("echarts", () => ({
  init: () => ({
    setOption: mocks.setOption,
    // A 600 px wide plot starting at x = 0.
    convertToPixel: (_: unknown, time: number) => {
      const opt = mocks.setOption.mock.calls[mocks.setOption.mock.calls.length - 1]?.[0];
      const { min, max } = opt?.xAxis ?? { min: 0, max: 1 };
      return ((time - min) / (max - min)) * 600;
    },
    resize: vi.fn(),
    dispose: vi.fn()
  })
}));
vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendHistory: () => ({ execute: mocks.execute })
}));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));

import TrendChart from "@/widgets/instanceTrend/TrendChart.vue";

const range = { from: NOW - 6 * HOUR, to: NOW };
const rangeData = {
  from: range.from,
  to: range.to,
  bucketMinutes: 1,
  buckets: [],
  stoppedPeriods: [],
  recordingSince: 0,
  instanceUuid: "u1",
  nickname: "n",
  status: 3,
  processType: "docker",
  networkMode: "bridge",
  cpuLimit: 0
};

beforeAll(() => {
  (window as any).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const wrappers: VueWrapper<any>[] = [];
const mountChart = (kind: string) => {
  const w = mount(TrendChart, {
    props: { kind: kind as any, title: kind, daemonId: "d1", instanceUuid: "u1", range, rangeData },
    attachTo: document.body
  });
  wrappers.push(w);
  return w;
};
const canvas = (w: VueWrapper<any>) => w.find(".trend-chart-canvas").element;
const wheel = (w: VueWrapper<any>, deltaY: number) =>
  canvas(w).dispatchEvent(new WheelEvent("wheel", { deltaY, clientX: 300, cancelable: true }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.execute.mockResolvedValue({ value: { ...rangeData, bucketMinutes: 1 } });
});
afterEach(() => {
  wrappers.splice(0).forEach((w) => w.unmount());
  vi.useRealTimers();
});

describe("TrendChart zoom and pan", () => {
  it("zooming one chart leaves the others unchanged and loads finer data for it", async () => {
    const cpu = mountChart("cpu");
    const mem = mountChart("mem");
    wheel(cpu, -100);
    await flushPromises();
    expect(cpu.vm.zoomed).toBe(true);
    expect(mem.vm.zoomed).toBe(false);
    expect(cpu.text()).toContain("TXT_CODE_instanceTrend.showing");
    expect(mem.text()).not.toContain("TXT_CODE_instanceTrend.showing");
    expect(cpu.emitted("zoom-change")![0]).toEqual([true]);

    expect(mocks.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(250);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const params = mocks.execute.mock.calls[0][0].params;
    expect(params.to - params.from).toBeLessThan(6 * HOUR);
    expect(params.bucket).toBe(1);
  });

  it("shows the notice at a limit, near the top of that chart only, and hides it again", async () => {
    const cpu = mountChart("cpu");
    const mem = mountChart("mem");
    wheel(cpu, 100);
    await flushPromises();
    expect(cpu.find(".trend-notice").text()).toBe("TXT_CODE_instanceTrend.zoomOutLimit");
    expect(mem.find(".trend-notice").exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(800);
    expect(cpu.find(".trend-notice").exists()).toBe(false);
  });

  it("dragging an unzoomed chart moves the selected range", async () => {
    const speed = mountChart("speed");
    canvas(speed).dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 300 }));
    await flushPromises();
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 }));
    await flushPromises();
    window.dispatchEvent(new MouseEvent("mouseup"));
    await flushPromises();
    const moved = speed.emitted("range-move")![0][0] as { from: number; to: number };
    expect(moved).toEqual({ from: NOW - 7 * HOUR, to: NOW - HOUR });
    expect(speed.emitted("drag-change")!.map((e) => e[0])).toEqual([true, false]);
  });

  it("double-click resets the zoom", async () => {
    const cpu = mountChart("cpu");
    wheel(cpu, -100);
    await flushPromises();
    canvas(cpu).dispatchEvent(new MouseEvent("dblclick"));
    await flushPromises();
    expect(cpu.vm.zoomed).toBe(false);
  });
});
