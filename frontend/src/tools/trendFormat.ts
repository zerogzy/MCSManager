// Units for the instance trend charts (spec "Chart Axes and Units").
// Traffic and speed are decimal: 1 KB = 1000 B. Deliberately separate from the terminal page's formatter.

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"];
const MEMORY_UNITS = ["B", "KB", "MB", "GB", "TB"];
const RATE_UNITS = ["B/s", "KB/s", "MB/s", "GB/s"];

function scale(value: number, units: string[]) {
  let v = Number.isFinite(value) && value > 0 ? value : 0;
  let i = 0;
  // Promote when the displayed value would read 1000 or more (999.999 KB -> 1.00 MB).
  while (i < units.length - 1 && Number(v.toFixed(i === 0 ? 0 : 2)) >= 1000) {
    v /= 1000;
    i++;
  }
  return { v, unit: units[i], base: i === 0 };
}

/** Fixed two decimals, except whole bytes: "500 B/s", "1.50 KB/s", "2.50 MB/s", "3.20 GB/s". */
export function formatRate(bytesPerSecond: number): string {
  const { v, unit, base } = scale(bytesPerSecond, RATE_UNITS);
  return `${base ? Math.round(v) : v.toFixed(2)} ${unit}`;
}

/** Fixed two decimals, except whole bytes: "999 B", "12.34 MB", "1.20 TB". */
export function formatBytes(bytes: number): string {
  const { v, unit, base } = scale(bytes, BYTE_UNITS);
  return `${base ? Math.round(v) : v.toFixed(2)} ${unit}`;
}

function compact(v: number) {
  return String(Number(v.toFixed(2)));
}

/** Axis tick label with its own unit, trailing zeros dropped: "0 B/s", "500 KB/s", "1.5 MB/s". */
export function formatRateTick(bytesPerSecond: number): string {
  const { v, unit } = scale(bytesPerSecond, RATE_UNITS);
  return `${compact(v)} ${unit}`;
}

/** Axis tick label with its own unit, trailing zeros dropped: "0 B", "750 MB", "1.25 GB". */
export function formatBytesTick(bytes: number): string {
  const { v, unit } = scale(bytes, BYTE_UNITS);
  return `${compact(v)} ${unit}`;
}

/**
 * Memory amounts, 1024-based: "4 GB", "2.04 GB", "506 MB". A 4 GiB limit is what
 * users configure as 4 GB, so it must not read "4.29 GB".
 */
export function formatMemory(bytes: number): string {
  let v = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let i = 0;
  while (i < MEMORY_UNITS.length - 1 && Number(v.toFixed(i === 0 ? 0 : 2)) >= 1024) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? Math.round(v) : compact(v)} ${MEMORY_UNITS[i]}`;
}

/** CPU and memory percentages: "230%", "12.5%". */
export function formatPercent(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "-";
  return `${Number(value.toFixed(digits))}%`;
}

/**
 * Upper bound of the CPU axis (100 = one core): the configured limit, or the
 * visible maximum rounded up to the next multiple of 100 (at least 100).
 */
export function cpuAxisMax(cpuLimit: number, visibleMax: number): number {
  if (cpuLimit > 0) return cpuLimit;
  const max = Number.isFinite(visibleMax) ? visibleMax : 0;
  return Math.max(100, Math.ceil(max / 100) * 100);
}
