import { computed, getCurrentScope, onScopeDispose, ref, type Ref } from "vue";

export interface TimeWindow {
  from: number;
  to: number;
}

/** Which limit a zoom or drag ran into; drives the brief notice on the chart. */
export type ViewportLimit = "zoomIn" | "zoomOut" | "historyStart" | "now";

export const MIN_VIEW_SPAN_MS = 15 * 60_000;
export const HISTORY_SPAN_MS = 30 * 24 * 60 * 60_000;
const ZOOM_STEP = 0.75;
export const NOTICE_MS = 700;
const DRAG_ENDS = ["pointerup", "pointercancel", "lostpointercapture"] as const;

const span = (w: TimeWindow) => w.to - w.from;

/**
 * One wheel step around `anchor` (spec "Chart Zoom"). Returns the new view, or
 * null when the view becomes the whole range again, plus the limit when the
 * step could not change anything.
 */
export function zoomWindow(
  visible: TimeWindow,
  range: TimeWindow,
  anchor: number,
  direction: "in" | "out",
  minSpan = MIN_VIEW_SPAN_MS
): { view: TimeWindow | null; limit?: ViewportLimit } {
  const current = span(visible);
  const rangeSpan = span(range);
  if (direction === "in" && current <= minSpan) return { view: visible, limit: "zoomIn" };
  if (direction === "out" && current >= rangeSpan) return { view: null, limit: "zoomOut" };

  const next =
    direction === "in"
      ? Math.max(Math.min(minSpan, rangeSpan), current * ZOOM_STEP)
      : Math.min(rangeSpan, current / ZOOM_STEP);
  if (next >= rangeSpan) return { view: null };

  const a = Math.min(Math.max(anchor, visible.from), visible.to);
  let from = a - ((a - visible.from) / current) * next;
  // Keep the zoomed view inside the selected range.
  from = Math.min(Math.max(from, range.from), range.to - next);
  return { view: { from, to: from + next } };
}

/**
 * One drag step of `deltaMs` (positive = later) on a chart (spec "Chart
 * Panning"). The window never goes before `earliest` (30 days ago) or after
 * `latest` (now). An unzoomed chart drags the range itself; a zoomed chart
 * drags its own view and pushes the range along once it leaves it.
 */
export function panWindow(
  view: TimeWindow | null,
  range: TimeWindow,
  deltaMs: number,
  bounds: { earliest: number; latest: number }
): { view: TimeWindow | null; range: TimeWindow; limit?: ViewportLimit } {
  const visible = view ?? range;
  const width = span(visible);
  let from = visible.from + deltaMs;
  let limit: ViewportLimit | undefined;
  if (from < bounds.earliest) {
    from = bounds.earliest;
    limit = "historyStart";
  }
  if (from + width > bounds.latest) {
    from = bounds.latest - width;
    limit = "now";
  }
  const moved = { from, to: from + width };
  if (!view) return { view: null, range: moved, limit };

  const rangeWidth = span(range);
  let nextRange = range;
  if (moved.from < range.from) nextRange = { from: moved.from, to: moved.from + rangeWidth };
  else if (moved.to > range.to) nextRange = { from: moved.to - rangeWidth, to: moved.to };
  return { view: moved, range: nextRange, limit };
}

/**
 * The preset a range matches: same length as a preset and ending at the
 * current time (within `toleranceMs`). Null means a custom range.
 */
export function matchPreset<K extends string>(
  range: TimeWindow,
  now: number,
  presets: Record<K, number>,
  toleranceMs = 60_000
): K | null {
  if (Math.abs(range.to - now) > toleranceMs) return null;
  for (const key of Object.keys(presets) as K[]) {
    if (Math.abs(span(range) - presets[key]) <= toleranceMs) return key;
  }
  return null;
}

export interface TrendViewportOptions {
  /** The page's selected range; shared by every chart. */
  range: Ref<TimeWindow>;
  /** Called when a drag moves the selected range. */
  onRangeMove: (range: TimeWindow) => void;
  now?: () => number;
}

/**
 * Zoom and pan state of one chart (design.md §7). Each chart owns one, so
 * zooming is independent; the selected range is shared through `range`.
 */
export function useTrendViewport(opts: TrendViewportOptions) {
  const now = opts.now ?? (() => Date.now());
  const view = ref<TimeWindow | null>(null);
  const dragging = ref(false);
  const notice = ref<ViewportLimit | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  const visible = computed<TimeWindow>(() => view.value ?? opts.range.value);
  const zoomed = computed(() => view.value !== null);

  const showNotice = (limit: ViewportLimit) => {
    notice.value = limit;
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (notice.value = null), NOTICE_MS);
  };

  const zoom = (anchor: number, direction: "in" | "out") => {
    const r = zoomWindow(visible.value, opts.range.value, anchor, direction);
    if (r.limit) showNotice(r.limit);
    view.value = r.view;
  };

  const pan = (deltaMs: number) => {
    if (deltaMs === 0) return;
    const t = now();
    const r = panWindow(view.value, opts.range.value, deltaMs, {
      earliest: t - HISTORY_SPAN_MS,
      latest: t
    });
    if (r.limit) showNotice(r.limit);
    view.value = r.view;
    const old = opts.range.value;
    if (r.range.from !== old.from || r.range.to !== old.to) opts.onRangeMove(r.range);
  };

  const reset = () => {
    view.value = null;
  };

  /**
   * Wires wheel, drag and double-click on the chart element. `plotArea`
   * returns the plot's left edge and width in client pixels.
   *
   * The chart moves only while the primary button is down. The browser does not
   * always report its release (a native drag and drop, a context menu, a window
   * that lost the focus), so every move checks the button itself.
   */
  const bind = (el: HTMLElement, plotArea: () => { left: number; width: number }) => {
    const timeAt = (clientX: number) => {
      const { left, width } = plotArea();
      const w = visible.value;
      const ratio = width > 0 ? (clientX - left) / width : 0.5;
      return w.from + Math.min(Math.max(ratio, 0), 1) * span(w);
    };
    let lastX = 0;
    let drag: { pointerId: number; target: Element } | undefined;

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      zoom(timeAt(e.clientX), e.deltaY < 0 ? "in" : "out");
    };
    const endDrag = () => {
      if (!drag) return;
      const { pointerId, target } = drag;
      drag = undefined;
      dragging.value = false;
      window.removeEventListener("blur", endDrag);
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
    };
    const onEnd = (e: PointerEvent) => {
      if (e.pointerId === drag?.pointerId) endDrag();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== drag?.pointerId) return;
      if (!(e.buttons & 1)) return endDrag();
      const { width } = plotArea();
      const dx = e.clientX - lastX;
      lastX = e.clientX;
      if (width > 0 && dx !== 0) pan((-dx / width) * span(visible.value));
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      endDrag();
      const target = e.target as Element;
      drag = { pointerId: e.pointerId, target };
      lastX = e.clientX;
      dragging.value = true;
      window.addEventListener("blur", endDrag);
      try {
        // On the canvas under the pointer, not on `el`: ECharts listens in between.
        target.setPointerCapture(e.pointerId);
      } catch {
        // The pointer is gone already. Capture only brings the events from outside the
        // chart; the button check in onMove ends the drag without it.
      }
    };
    // Selected text must not be dragged away from a chart. In design mode the whole
    // card is what gets dragged, and that event does not pass through here.
    const onDragStart = (e: DragEvent) => e.preventDefault();
    const onDblClick = () => reset();

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    for (const end of DRAG_ENDS) el.addEventListener(end, onEnd);
    el.addEventListener("dragstart", onDragStart);
    el.addEventListener("dblclick", onDblClick);
    return () => {
      endDrag();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      for (const end of DRAG_ENDS) el.removeEventListener(end, onEnd);
      el.removeEventListener("dragstart", onDragStart);
      el.removeEventListener("dblclick", onDblClick);
    };
  };

  if (getCurrentScope())
    onScopeDispose(() => {
      if (noticeTimer) clearTimeout(noticeTimer);
    });

  return { view, visible, zoomed, dragging, notice, zoom, pan, reset, bind };
}
