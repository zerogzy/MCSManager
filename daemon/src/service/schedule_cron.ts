import type { CronOptions } from "croner";

/**
 * croner options for schedule triggers, chosen to keep the semantics the daemon
 * had with node-schedule / cron-parser (checked by schedule_next_runs.test.ts):
 * - sloppyRanges: accept a numeric start with a step, e.g. `5/20` = 5,25,45.
 * - domAndDow false: when both day-of-month and day-of-week are restricted,
 *   either one matching is enough (Vixie cron OR semantics).
 */
export const SCHEDULE_CRON_OPTIONS: Readonly<CronOptions> = Object.freeze({
  sloppyRanges: true,
  domAndDow: false
});
