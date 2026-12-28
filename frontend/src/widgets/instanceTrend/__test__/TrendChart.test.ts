// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const HOUR = 3_600_000;

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  setOption: vi.fn(),
  dispatchAction: vi.fn(),
  labelWidth: 40,
  dark: undefined as any,
  resized: [] as (() => void)[],
  /** Listeners on the chart's own events. */
  handlers: new Map<string, Set<(e?: any) => void>>()
}));

vi.mock("@/stores/useAppConfigStore", async () => {
  const { ref } = await import("vue");
  mocks.dark = ref(false);
  return { useAppConfigStore: () => ({ isDarkTheme: mocks.dark }) };
});
vi.mock("echarts", () => {
  const on = (name: string, fn: () => void) => {
    if (!mocks.handlers.has(name)) mocks.handlers.set(name, new Set());
    mocks.handlers.get(name)!.add(fn);
  };
  const off = (name: string, fn: () => void) => mocks.handlers.get(name)?.delete(fn);
  const init = () => ({
    on,
    off,
    dispatchAction: mocks.dispatchAction,
    getZr: () => ({ on, off }),
    containPixel: (_: unknown, [x, y]: [number, number]) => x >= 0 && x <= 600 && y >= 0,
    convertFromPixel: (_: unknown, x: number) => {
      const { min, max } = lastOption().xAxis;
      return min + (x / 600) * (max - min);
    },
    setOption: mocks.setOption,
    // A 600 px wide plot starting at x = 0.
    convertToPixel: (_: unknown, time: number) => {
      const opt = mocks.setOption.mock.calls[mocks.setOption.mock.calls.length - 1]?.[0];
      const { min, max } = opt?.xAxis ?? { min: 0, max: 1 };
      return ((time - min) / (max - min)) * 600;
    },
    resize: vi.fn(),
    dispose: vi.fn()
  });
  return { init, format: { getTextRect: () => ({ width: mocks.labelWidth }) } };
});
vi.mock("@/services/apis/instanceTrend", () => ({
  instanceTrendHistory: () => ({ execute: mocks.execute })
}));
vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));

import { useTrendPreload } from "@/hooks/useTrendPreload";
import { fakeTrendNode } from "@/tools/__test__/fakeTrendNode";
import { pointer, stubPointerCapture } from "@/tools/__test__/pointer";
import TrendChart from "@/widgets/instanceTrend/TrendChart.vue";

const lastOption = () => mocks.setOption.mock.calls[mocks.setOption.mock.calls.length - 1]?.[0];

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
  stubPointerCapture();
  (window as any).ResizeObserver = class {
    constructor(callback: () => void) {
      mocks.resized.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const wrappers: VueWrapper<any>[] = [];
const newPreload = () =>
  useTrendPreload(
    () => "d1",
    () => "u1"
  );
const mountChart = (kind: string, props: object = {}) => {
  const w = mount(TrendChart, {
    props: {
      kind: kind as any,
      title: kind,
      daemonId: "d1",
      instanceUuid: "u1",
      range,
      rangeData,
      rangeLoaded: range,
      preload: newPreload(),
      ...props
    },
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
  mocks.handlers.clear();
  mocks.resized.length = 0;
  mocks.dark.value = false;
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
    mocks.execute.mockImplementationOnce(() => new Promise(() => {}));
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
    pointer(canvas(speed), "pointerdown", 300);
    await flushPromises();
    pointer(canvas(speed), "pointermove", 400);
    await flushPromises();
    pointer(canvas(speed), "pointerup", 400);
    await flushPromises();
    const moved = speed.emitted("range-move")![0][0] as { from: number; to: number };
    expect(moved).toEqual({ from: NOW - 7 * HOUR, to: NOW - HOUR });
    expect(speed.emitted("drag-change")!.map((e) => e[0])).toEqual([true, false]);
  });

  it("a chart removed while zoomed reports the end of the zoom, once", async () => {
    const onZoomChange = vi.fn();
    const cpu = mountChart("cpu", { onZoomChange });
    wheel(cpu, -100);
    await flushPromises();
    cpu.unmount();
    expect(onZoomChange.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.execute).not.toHaveBeenCalled(); // nothing is loaded for it any more

    const unzoomed = mountChart("cpu", { onZoomChange });
    unzoomed.unmount();
    expect(onZoomChange).toHaveBeenCalledTimes(2);
  });

  it("a chart removed in the middle of a drag reports the end of the drag", async () => {
    const onDragChange = vi.fn();
    const speed = mountChart("speed", { onDragChange });
    pointer(canvas(speed), "pointerdown", 300);
    await flushPromises();
    speed.unmount();
    expect(onDragChange.mock.calls).toEqual([[true], [false]]);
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

describe("TrendChart while its window moves", () => {
  const MIN = 60_000;
  const node = fakeTrendNode({ now: () => NOW });
  const never = () => new Promise(() => {});
  /** A chart whose range and two widths before it are loaded, as after opening the page. */
  const mountLoaded = async (kind: string) => {
    const preload = newPreload();
    for (const w of [range, { from: NOW - 18 * HOUR, to: NOW - 6 * HOUR + 5 * MIN }]) {
      preload.add(node({ ...w, bucket: 1 }), { ...w, at: NOW });
    }
    const w = mountChart(kind, { preload, rangeData: node({ ...range, bucket: 1 }) });
    await flushPromises();
    mocks.execute.mockImplementation(never); // no request ever answers
    return w;
  };
  const line = () => lastOption().series[0].data as [number, number | null, number][];
  const covers = () => {
    const { min, max } = lastOption().xAxis;
    expect(line()[0][0]).toBe(min);
    expect(line()[line().length - 1][0]).toBe(max);
  };
  const drag = async (w: VueWrapper<any>, dx: number) => {
    pointer(canvas(w), "pointerdown", 300);
    pointer(canvas(w), "pointermove", 300 + dx);
    await flushPromises();
  };
  const release = (w: VueWrapper<any>) => pointer(canvas(w), "pointerup", 0);

  it("the first frame of a drag already has the line in the part it uncovers", async () => {
    const w = await mountLoaded("traffic");
    await drag(w, 200);
    const moved = w.emitted("range-move")![0][0] as { from: number; to: number };
    const renders = mocks.setOption.mock.calls.length;
    await w.setProps({ range: moved });
    expect(mocks.setOption).toHaveBeenCalledTimes(renders + 1);
    const shown = { from: Math.floor(moved.from), to: Math.floor(moved.to) };
    expect(moved.from).toBeCloseTo(NOW - 8 * HOUR, 0);
    expect(lastOption().xAxis).toMatchObject({ min: shown.from, max: shown.to });
    covers();
    expect(line()[0][1]).toBe(0); // the total begins again at the new left edge
    const total = node({ ...shown, bucket: 1 }).buckets.reduce((n, b) => n + b.rx!, 0);
    expect(line()[line().length - 1][1]).toBe(total);
    expect(line().length).toBeLessThan(365);
    release(w);
  });

  it("the start of a drag does not move the line", async () => {
    const w = await mountLoaded("cpu");
    await w.setProps({ range: { ...range } });
    const before = line();
    await w.setProps({ range: { from: range.from - 1, to: range.to - 1 } });
    const after = line();
    expect(after.length - before.length).toBeLessThanOrEqual(1);
    // Every point but the two on the edges stays where it was.
    const inner = before.slice(2, -2).map((p) => p.slice(0, 2));
    expect(after.map((p) => p.slice(0, 2))).toEqual(expect.arrayContaining(inner));
  });

  it("goes back to the exact response once the window rests", async () => {
    const w = await mountLoaded("cpu");
    const moved = { from: NOW - 8 * HOUR, to: NOW - 2 * HOUR };
    await w.setProps({ range: moved });
    const exact = node({ ...moved, bucket: 1 });
    exact.buckets.forEach((b) => (b.cpu = 77));
    await w.setProps({ rangeData: exact, rangeLoaded: moved });
    expect(line().every((p) => p[1] === 77)).toBe(true);
  });

  it("fills a blank part the moment its data arrives, during the drag", async () => {
    const w = await mountLoaded("cpu");
    const moved = { from: NOW - 21 * HOUR, to: NOW - 15 * HOUR };
    await w.setProps({ range: moved });
    expect(line()[0][0]).toBe(NOW - 18 * HOUR);
    const late = { from: NOW - 27 * HOUR, to: NOW - 18 * HOUR + 5 * MIN };
    w.props("preload").add(node({ ...late, bucket: 1 }), { ...late, at: NOW });
    await flushPromises();
    covers();
  });

  it("a zoomed chart moves and zooms out over loaded data, without waiting", async () => {
    const w = await mountLoaded("traffic");
    for (let i = 0; i < 4; i++) wheel(w, -100);
    await flushPromises();
    covers();
    await drag(w, 550);
    covers();
    expect(line()[0][1]).toBe(0);
    release(w);
    wheel(w, 100);
    await flushPromises();
    covers();
    expect(w.vm.zoomed).toBe(true);
  });

  it("a zoomed chart shows its exact response once it rests", async () => {
    const w = await mountLoaded("cpu");
    mocks.execute.mockImplementation(async ({ params }: any) => {
      const value = node(params);
      value.buckets.forEach((b) => (b.cpu = 77));
      return { value };
    });
    wheel(w, -100);
    await flushPromises();
    expect(line().some((p) => p[1] !== 77)).toBe(true);
    await vi.advanceTimersByTimeAsync(300);
    expect(line().every((p) => p[1] === 77)).toBe(true);
  });
});

describe("TrendChart hover", () => {
  const MIN = 60_000;
  // A one-hour stop in a six-hour range on a 600 px plot: 100 px wide, from x = 300.
  const stop = { from: NOW - 3 * HOUR, to: NOW - 2 * HOUR };
  const bucket = (t: number) => ({
    t,
    minutes: 1,
    rx: 60,
    tx: 60,
    seconds: 60,
    cpu: 10,
    mem: 10,
    memBytes: 1,
    memLimit: 2
  });
  const stopped = () => ({
    ...rangeData,
    buckets: [bucket(range.from), bucket(NOW - MIN)],
    stoppedPeriods: [stop]
  });
  const mountStopped = async () => {
    const w = mountChart("cpu");
    await w.setProps({ rangeData: stopped() });
    mocks.dispatchAction.mockClear();
    return w;
  };
  const fire = (name: string, e?: object) => mocks.handlers.get(name)!.forEach((fn) => fn(e));
  const move = (x: number, y = 50) => fire("mousemove", { offsetX: x, offsetY: y });
  const lastAction = () => {
    const { calls } = mocks.dispatchAction.mock;
    return calls[calls.length - 1]?.[0];
  };

  it("near an edge of a stop it shows that edge, in the middle the pointer's own time", async () => {
    await mountStopped();
    move(310);
    expect(lastAction()).toEqual({ type: "showTip", x: 300, y: 50 });
    move(350);
    expect(lastAction()).toEqual({ type: "showTip", x: 350, y: 50 });
    move(390);
    expect(lastAction()).toEqual({ type: "showTip", x: 400, y: 50 });
    move(200);
    expect(lastAction()).toEqual({ type: "showTip", x: 200, y: 50 });
  });

  it("a tap shows the tooltip as well", async () => {
    await mountStopped();
    fire("click", { offsetX: 310, offsetY: 50 });
    expect(lastAction()).toEqual({ type: "showTip", x: 300, y: 50 });
  });

  it("leaving the plot or the chart hides the tooltip", async () => {
    await mountStopped();
    for (const leave of [() => move(200, -5), () => fire("globalout")]) {
      move(200);
      mocks.dispatchAction.mockClear();
      leave();
      expect(mocks.dispatchAction.mock.calls.map((c) => c[0])).toEqual([
        { type: "updateAxisPointer", currTrigger: "leave" },
        { type: "hideTip" }
      ]);
    }
  });

  it("shows the tooltip again after a data refresh under a resting pointer", async () => {
    const w = await mountStopped();
    move(310);
    mocks.dispatchAction.mockClear();
    await w.setProps({ rangeData: stopped() });
    expect(lastAction()).toEqual({ type: "showTip", x: 300, y: 50 });

    fire("globalout");
    mocks.dispatchAction.mockClear();
    await w.setProps({ rangeData: stopped() });
    expect(mocks.dispatchAction).not.toHaveBeenCalled();
  });

  it("shows no tooltip while every line is switched off in the legend", async () => {
    const w = await mountStopped();
    const hidden = { type: "hideTip" };
    move(200);
    fire("legendselectchanged", { selected: { down: false, up: true } });
    expect(lastAction()).toEqual({ type: "showTip", x: 200, y: 50 });
    fire("legendselectchanged", { selected: { down: false, up: false } });
    expect(lastAction()).toEqual(hidden);
    move(210);
    expect(lastAction()).toEqual(hidden);
    await w.setProps({ rangeData: stopped() }); // a render switches the lines on again
    expect(lastAction()).toEqual({ type: "showTip", x: 210, y: 50 });
  });

  it("renders again when the theme changes", async () => {
    await mountStopped();
    const light = lastOption().tooltip.backgroundColor;
    mocks.setOption.mockClear();
    mocks.dark.value = true;
    await flushPromises();
    expect(mocks.setOption).toHaveBeenCalledTimes(1);
    expect(lastOption().tooltip.backgroundColor).not.toBe(light);
  });

  it("renders again when the width changes, not for every resize", async () => {
    const w = await mountStopped();
    const label = () => lastOption().series[0].markArea.data[0][0].label.show;
    expect(label()).toBe(false);
    mocks.setOption.mockClear();
    Object.defineProperty(canvas(w), "clientWidth", { configurable: true, value: 680 });
    mocks.resized.forEach((resized) => resized());
    mocks.resized.forEach((resized) => resized());
    expect(mocks.setOption).toHaveBeenCalledTimes(1);
    expect(label()).toBe(true);
  });

  it("unmounting leaves no listener on the chart", async () => {
    const w = await mountStopped();
    expect([...mocks.handlers.values()].map((s) => s.size)).toEqual([1, 1, 1, 1]);
    w.unmount();
    expect([...mocks.handlers.values()].map((s) => s.size)).toEqual([0, 0, 0, 0]);
    mocks.setOption.mockClear();
    mocks.dark.value = true;
    await flushPromises();
    expect(mocks.setOption).not.toHaveBeenCalled();
  });
});
