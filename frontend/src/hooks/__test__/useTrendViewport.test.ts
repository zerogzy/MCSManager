// @vitest-environment jsdom
import { pointer, stubPointerCapture } from "@/tools/__test__/pointer";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import {
  HISTORY_SPAN_MS,
  matchPreset,
  MIN_VIEW_SPAN_MS,
  NOTICE_MS,
  panWindow,
  useTrendViewport,
  zoomWindow,
  type TimeWindow
} from "../useTrendViewport";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const SIX_HOURS: TimeWindow = { from: NOW - 6 * HOUR, to: NOW };
const bounds = { earliest: NOW - HISTORY_SPAN_MS, latest: NOW };
beforeAll(stubPointerCapture);

const spanOf = (w: TimeWindow) => w.to - w.from;

describe("zoomWindow", () => {
  it("zooms in around the anchor", () => {
    const anchor = NOW - 2 * HOUR;
    const r = zoomWindow(SIX_HOURS, SIX_HOURS, anchor, "in");
    expect(r.limit).toBeUndefined();
    const v = r.view!;
    expect(spanOf(v)).toBeLessThan(spanOf(SIX_HOURS));
    // The anchor keeps its relative position.
    const before = (anchor - SIX_HOURS.from) / spanOf(SIX_HOURS);
    const after = (anchor - v.from) / spanOf(v);
    expect(after).toBeCloseTo(before, 6);
  });

  it("stops at 15 minutes and reports the limit", () => {
    let view: TimeWindow = SIX_HOURS;
    for (let i = 0; i < 40; i++) {
      const r = zoomWindow(view, SIX_HOURS, NOW - HOUR, "in");
      if (r.limit) {
        expect(r.limit).toBe("zoomIn");
        expect(spanOf(view)).toBe(MIN_VIEW_SPAN_MS);
        return;
      }
      view = r.view!;
    }
    throw new Error("never reached the zoom limit");
  });

  it("zooms out back to the whole range, then reports the limit", () => {
    const zoomedIn = zoomWindow(SIX_HOURS, SIX_HOURS, NOW - HOUR, "in").view!;
    expect(zoomWindow(zoomedIn, SIX_HOURS, NOW - HOUR, "out").view).toBeNull();
    expect(zoomWindow(SIX_HOURS, SIX_HOURS, NOW - HOUR, "out")).toEqual({
      view: null,
      limit: "zoomOut"
    });
  });

  it("keeps a zoomed view inside the range near its edge", () => {
    const v = zoomWindow(SIX_HOURS, SIX_HOURS, NOW, "in").view!;
    expect(v.to).toBeLessThanOrEqual(NOW);
    expect(v.from).toBeGreaterThanOrEqual(SIX_HOURS.from);
  });
});

describe("panWindow", () => {
  it("an unzoomed chart drags the range itself", () => {
    const r = panWindow(null, SIX_HOURS, -2 * HOUR, bounds);
    expect(r.view).toBeNull();
    expect(r.range).toEqual({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
  });

  it("a zoomed chart moves inside the range without moving it", () => {
    const view = { from: NOW - 3 * HOUR, to: NOW - 2 * HOUR };
    const r = panWindow(view, SIX_HOURS, -HOUR, bounds);
    expect(r.view).toEqual({ from: NOW - 4 * HOUR, to: NOW - 3 * HOUR });
    expect(r.range).toBe(SIX_HOURS);
  });

  it("a zoomed chart pushes the range once it leaves it", () => {
    const view = { from: NOW - 6 * HOUR, to: NOW - 5 * HOUR };
    const r = panWindow(view, SIX_HOURS, -2 * HOUR, bounds);
    expect(r.view).toEqual({ from: NOW - 8 * HOUR, to: NOW - 7 * HOUR });
    expect(r.range).toEqual({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
  });

  it("never passes the current time", () => {
    const r = panWindow(null, SIX_HOURS, HOUR, bounds);
    expect(r.range).toEqual(SIX_HOURS);
    expect(r.limit).toBe("now");
  });

  it("stops at the start of the 30-day history", () => {
    const old = { from: bounds.earliest + HOUR, to: bounds.earliest + 7 * HOUR };
    const r = panWindow(null, old, -5 * HOUR, bounds);
    expect(r.range.from).toBe(bounds.earliest);
    expect(spanOf(r.range)).toBe(6 * HOUR);
    expect(r.limit).toBe("historyStart");
  });
});

describe("matchPreset", () => {
  const presets = { "1h": HOUR, "6h": 6 * HOUR, "24h": 24 * HOUR };
  it("matches a preset that ends now", () => {
    expect(matchPreset(SIX_HOURS, NOW + 10_000, presets)).toBe("6h");
  });
  it("is custom when the range does not end now or has another length", () => {
    expect(matchPreset({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR }, NOW, presets)).toBeNull();
    expect(matchPreset({ from: NOW - 5 * HOUR, to: NOW }, NOW, presets)).toBeNull();
  });
});

describe("useTrendViewport", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  function setup() {
    const range = ref<TimeWindow>({ ...SIX_HOURS });
    const moves: TimeWindow[] = [];
    const scope = effectScope();
    const vp = scope.run(() =>
      useTrendViewport({
        range,
        onRangeMove: (r) => {
          moves.push(r);
          range.value = r;
        }
      })
    )!;
    return { range, moves, vp, scope };
  }

  it("zooming one viewport leaves another untouched", () => {
    const a = setup();
    const b = setup();
    a.vp.zoom(NOW - HOUR, "in");
    expect(a.vp.zoomed.value).toBe(true);
    expect(b.vp.zoomed.value).toBe(false);
    expect(b.vp.visible.value).toEqual(SIX_HOURS);
  });

  it("shows a brief notice at a limit and leaves the view unchanged", () => {
    const { vp } = setup();
    vp.zoom(NOW - HOUR, "out");
    expect(vp.notice.value).toBe("zoomOut");
    expect(vp.visible.value).toEqual(SIX_HOURS);
    vi.advanceTimersByTime(NOTICE_MS);
    expect(vp.notice.value).toBeNull();
  });

  it("dragging past the range moves the selected range; dragging back to now restores it", () => {
    const { vp, moves, range } = setup();
    vp.pan(-2 * HOUR);
    expect(moves[moves.length - 1]).toEqual({ from: NOW - 8 * HOUR, to: NOW - 2 * HOUR });
    vp.pan(3 * HOUR);
    expect(range.value).toEqual(SIX_HOURS);
    expect(vp.notice.value).toBe("now");
    expect(matchPreset(range.value, NOW, { "6h": 6 * HOUR })).toBe("6h");
  });

  it("a zoomed chart stays put when another chart moves the range", () => {
    const { vp, range } = setup();
    vp.zoom(NOW - 3 * HOUR, "in");
    const before = vp.visible.value;
    range.value = { from: NOW - 10 * HOUR, to: NOW - 4 * HOUR };
    expect(vp.visible.value).toEqual(before);
  });

  it("double-click resets the zoom", () => {
    const { vp } = setup();
    const el = document.createElement("div");
    const unbind = vp.bind(el, () => ({ left: 0, width: 600 }));
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: 300, cancelable: true }));
    expect(vp.zoomed.value).toBe(true);
    el.dispatchEvent(new MouseEvent("dblclick"));
    expect(vp.zoomed.value).toBe(false);
    unbind();
  });

  it("wheel down zooms out and a mouse drag pans", () => {
    const { vp, moves } = setup();
    const el = document.createElement("div");
    const unbind = vp.bind(el, () => ({ left: 0, width: 600 }));
    el.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, clientX: 300, cancelable: true }));
    expect(vp.notice.value).toBe("zoomOut");

    pointer(el, "pointerdown", 300);
    expect(vp.dragging.value).toBe(true);
    // 100 px of 600 px over 6 hours = 1 hour; dragging right shows earlier time.
    pointer(el, "pointermove", 400);
    pointer(el, "pointerup", 400);
    expect(vp.dragging.value).toBe(false);
    expect(moves[moves.length - 1]).toEqual({ from: NOW - 7 * HOUR, to: NOW - HOUR });
    unbind();
  });

  describe("a drag ends with the button", () => {
    /** A chart with a canvas inside, pressed at x = 300 and moved by 100 px. */
    function pressed() {
      const { vp, moves, scope } = setup();
      const el = document.createElement("div");
      const canvas = el.appendChild(document.createElement("canvas"));
      const unbind = vp.bind(el, () => ({ left: 0, width: 600 }));
      pointer(canvas, "pointerdown", 300);
      pointer(canvas, "pointermove", 400);
      expect(moves).toHaveLength(1);
      return { vp, moves, scope, el, canvas, unbind };
    }

    it("a move without the button ends the drag and moves nothing, however the release got lost", () => {
      const { vp, moves, canvas } = pressed();
      pointer(canvas, "pointermove", 500, { buttons: 0 });
      expect(vp.dragging.value).toBe(false);
      pointer(canvas, "pointermove", 550, { buttons: 0 });
      pointer(canvas, "pointermove", 550, { buttons: 1 });
      expect(moves).toHaveLength(1);
    });

    it("another button alone does not keep it going", () => {
      const { vp, moves, canvas } = pressed();
      pointer(canvas, "pointermove", 450, { buttons: 3 });
      expect(moves).toHaveLength(2);
      pointer(canvas, "pointermove", 500, { buttons: 2 });
      expect(vp.dragging.value).toBe(false);
      expect(moves).toHaveLength(2);
    });

    it.each(["pointerup", "pointercancel", "lostpointercapture"])("%s ends it", (type) => {
      const { vp, moves, canvas } = pressed();
      pointer(canvas, type, 400);
      expect(vp.dragging.value).toBe(false);
      expect(canvas.hasPointerCapture(1)).toBe(false);
      pointer(canvas, "pointermove", 500);
      expect(moves).toHaveLength(1);
    });

    it("the window losing the focus ends it", () => {
      const { vp, moves, canvas } = pressed();
      window.dispatchEvent(new Event("blur"));
      expect(vp.dragging.value).toBe(false);
      pointer(canvas, "pointermove", 500);
      expect(moves).toHaveLength(1);
    });

    it("goes on outside the chart: the pointer is captured, past the plot's edge too", () => {
      const { vp, moves, canvas } = pressed();
      expect(canvas.hasPointerCapture(1)).toBe(true);
      pointer(canvas, "pointermove", 900);
      expect(vp.dragging.value).toBe(true);
      expect(moves[1].from).toBe(NOW - 12 * HOUR);
    });

    it("a capture that fails leaves a whole drag, which still ends with the button", () => {
      const { vp, moves } = setup();
      const el = document.createElement("div");
      const unbind = vp.bind(el, () => ({ left: 0, width: 600 }));
      el.setPointerCapture = () => {
        throw new DOMException("No active pointer with the given id", "NotFoundError");
      };
      const blur = vi.spyOn(window, "addEventListener");
      pointer(el, "pointerdown", 300);
      expect(vp.dragging.value).toBe(true);
      expect(blur.mock.calls.map((c) => c[0])).toContain("blur");
      pointer(el, "pointermove", 400);
      expect(moves).toEqual([{ from: NOW - 7 * HOUR, to: NOW - HOUR }]);
      pointer(el, "pointermove", 500, { buttons: 0 });
      expect(vp.dragging.value).toBe(false);
      expect(moves).toHaveLength(1);
      unbind();
    });

    it("ignores other pointers and other buttons", () => {
      const { vp, moves, canvas } = pressed();
      pointer(canvas, "pointermove", 500, { pointerId: 2 });
      pointer(canvas, "pointerup", 500, { pointerId: 2 });
      expect(vp.dragging.value).toBe(true);
      expect(moves).toHaveLength(1);
      pointer(canvas, "pointerup", 400);
      pointer(canvas, "pointerdown", 300, { button: 2, buttons: 2 });
      expect(vp.dragging.value).toBe(false);
    });

    it("a chart under the pointer that was not pressed does not move", () => {
      const other = setup();
      const el = document.createElement("div");
      other.vp.bind(el, () => ({ left: 0, width: 600 }));
      pressed();
      pointer(el, "pointermove", 500);
      expect(other.moves).toHaveLength(0);
    });

    it("unbinding ends the drag and leaves no listener", () => {
      const { vp, moves, el, canvas, unbind } = pressed();
      const removed = vi.spyOn(window, "removeEventListener");
      unbind();
      expect(vp.dragging.value).toBe(false);
      expect(removed.mock.calls.map((c) => c[0])).toContain("blur");
      expect(canvas.hasPointerCapture(1)).toBe(false);
      pointer(canvas, "pointerdown", 300);
      pointer(canvas, "pointermove", 500);
      expect(vp.dragging.value).toBe(false);
      expect(moves).toHaveLength(1);
      const drag = new Event("dragstart", { cancelable: true });
      el.dispatchEvent(drag);
      expect(drag.defaultPrevented).toBe(false);
    });

    it("keeps selected text from being dragged, but not the card around the chart", () => {
      const { el, canvas } = pressed();
      const card = document.createElement("div");
      card.appendChild(el);
      const start = (target: Element) => {
        const e = new Event("dragstart", { cancelable: true, bubbles: true });
        target.dispatchEvent(e);
        return e.defaultPrevented;
      };
      expect(start(canvas)).toBe(true);
      expect(start(card)).toBe(false);
    });
  });
});
