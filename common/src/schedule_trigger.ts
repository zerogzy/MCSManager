// Shared validation of schedule triggers, used by both the panel (before it
// forwards a registration) and the daemon (before it registers, and when it
// loads stored tasks at boot). It returns an i18n catalog key plus params
// instead of a message because common has no i18n runtime; each side renders
// the key with its own $t.
//
// Every check below is bounded by MAX_CRON_LENGTH before any per-field work, so
// no input can make this function (or the scheduler behind it) allocate in
// proportion to the request size.

export const SCHEDULE_TYPE = {
  Interval: 1,
  Cycle: 2,
  Specify: 3
} as const;

export const MIN_INTERVAL_SECONDS = 3;
// setInterval clamps any delay above 2^31-1 ms to 1 ms, so this is the longest
// interval a timer can really wait.
export const MAX_INTERVAL_SECONDS = Math.floor(0x7fffffff / 1000);
export const MAX_CRON_LENGTH = 100;

/** Everything a schedule can do. */
const SCHEDULE_ACTIONS = [
  "delay",
  "command",
  "stop",
  "start",
  "restart",
  "kill",
  "backup"
] as const;

/** A schedule that makes a backup may fire this often at most. */
const MIN_BACKUP_INTERVAL_SECONDS = 600;

export interface ScheduleTriggerError {
  key: string;
  params?: Record<string, string | number>;
}

// second, minute, hour, day of month, month, day of week (0 and 7 = Sunday)
const CRON_FIELD_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 59],
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7]
];

const FIELD_CHARS = /^[0-9*,/-]+$/;
// One comma-separated item: "*", "a", "a-b", each optionally followed by "/n".
const ITEM = /^(\*|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/;

const cronError = (): ScheduleTriggerError => ({
  key: "TXT_CODE_schedule_trigger.invalidCron",
  params: { max: MAX_CRON_LENGTH }
});

function isValidCronItem(item: string, [min, max]: readonly [number, number]) {
  const m = ITEM.exec(item);
  if (!m) return false;
  const [, , from, to, step] = m;
  if (step !== undefined && Number(step) < 1) return false;
  if (from === undefined) return true; // "*" or "*/n"
  const a = Number(from);
  if (a < min || a > max) return false;
  if (to === undefined) return true;
  const b = Number(to);
  return b >= min && b <= max && a <= b;
}

/**
 * Validate a cron trigger (daily cycle / specified time). Returns null when valid.
 */
export function validateCronTrigger(time: unknown): ScheduleTriggerError | null {
  if (typeof time !== "string" || time.length === 0 || time.length > MAX_CRON_LENGTH) {
    return cronError();
  }
  const fields = time.split(" ");
  if (fields.length !== CRON_FIELD_RANGES.length) return cronError();
  if (!fields.every((field) => FIELD_CHARS.test(field))) return cronError();
  // Keep the long-standing rule (and its message): firing every second is too frequent.
  if (fields[0] === "*") return { key: "TXT_CODE_6b77cd52" };
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i].split(",").every((item) => isValidCronItem(item, CRON_FIELD_RANGES[i]))) {
      return cronError();
    }
  }
  return null;
}

/**
 * Validate an interval trigger given in seconds. Returns null when valid.
 */
export function validateIntervalTrigger(time: unknown): ScheduleTriggerError | null {
  const text = typeof time === "number" ? String(time) : time;
  if (typeof text === "string" && /^[0-9]{1,7}$/.test(text)) {
    const seconds = Number(text);
    if (seconds < MIN_INTERVAL_SECONDS) return { key: "TXT_CODE_ec96e2bf" };
    if (seconds <= MAX_INTERVAL_SECONDS) return null;
  }
  return {
    key: "TXT_CODE_schedule_trigger.invalidInterval",
    params: { min: MIN_INTERVAL_SECONDS, max: MAX_INTERVAL_SECONDS }
  };
}

/**
 * Validate a schedule trigger (type + time). Returns null when valid.
 */
export function validateScheduleTrigger(type: unknown, time: unknown): ScheduleTriggerError | null {
  const t = Number(type);
  if (t === SCHEDULE_TYPE.Interval) return validateIntervalTrigger(time);
  if (t === SCHEDULE_TYPE.Cycle || t === SCHEDULE_TYPE.Specify) return validateCronTrigger(time);
  return { key: "TXT_CODE_schedule_trigger.invalidType" };
}

export function hasBackupAction(actions: unknown): boolean {
  return Array.isArray(actions) && actions.some((action) => action?.type === "backup");
}

/**
 * Validate the actions of a new schedule whose trigger is valid. Not used for
 * stored tasks: one with an unknown action still loads and skips that action.
 */
export function validateScheduleActions(
  type: unknown,
  time: unknown,
  actions: unknown
): ScheduleTriggerError | null {
  const known: readonly unknown[] = SCHEDULE_ACTIONS;
  const types: unknown[] = Array.isArray(actions) ? actions.map((v) => v?.type) : [undefined];
  const unknown = types.findIndex((v) => !known.includes(v));
  if (unknown >= 0) {
    return {
      key: "TXT_CODE_schedule_trigger.invalidAction",
      params: { type: String(types[unknown] ?? "").slice(0, 50) }
    };
  }
  if (!types.includes("backup")) return null;
  // Single numbers for second and minute limit a cron trigger to once an hour.
  const seldom =
    Number(type) === SCHEDULE_TYPE.Interval
      ? Number(time) >= MIN_BACKUP_INTERVAL_SECONDS
      : /^\d+ \d+ /.test(String(time));
  if (seldom) return null;
  return {
    key: "TXT_CODE_schedule_trigger.backupTooOften",
    params: { minutes: MIN_BACKUP_INTERVAL_SECONDS / 60 }
  };
}
