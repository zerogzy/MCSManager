import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_CRON_LENGTH,
  MAX_INTERVAL_SECONDS,
  validateCronTrigger,
  validateIntervalTrigger,
  validateScheduleActions,
  validateScheduleTrigger
} from "../schedule_trigger";

const INVALID_CRON = "TXT_CODE_schedule_trigger.invalidCron";
const INVALID_INTERVAL = "TXT_CODE_schedule_trigger.invalidInterval";

// Mirrors frontend/src/hooks/useSchedule.ts: createTaskTypeCycle / createTaskTypeSpecify.
const cycle = (s: number, m: number, h: number, days: number[]) => `${s} ${m} ${h} * * ${days.join(",")}`;
const specify = (s: number, m: number, h: number, dd: number, mm: number) => `${s} ${m} ${h} ${dd} ${mm} *`;

describe("validateCronTrigger: every shape the frontend can generate is accepted", () => {
  it("daily cycle: every non-empty weekday subset (1..7) at boundary times", () => {
    for (let mask = 1; mask < 128; mask++) {
      const days = [1, 2, 3, 4, 5, 6, 7].filter((_, i) => mask & (1 << i));
      for (const [s, m, h] of [
        [0, 0, 0],
        [59, 59, 23],
        [8, 19, 14]
      ]) {
        expect(validateCronTrigger(cycle(s, m, h, days))).toBeNull();
      }
    }
  });

  it("specified time: every day 1..31 of every month 1..12", () => {
    for (let mm = 1; mm <= 12; mm++) {
      for (let dd = 1; dd <= 31; dd++) {
        expect(validateCronTrigger(specify(5, 4, 13, dd, mm))).toBeNull();
      }
    }
  });

  it("standard cron items: ranges, steps and Sunday as 0", () => {
    for (const expr of ["0 0 */2 * * 1-5", "0 0,30 8-18 * * 0", "*/15 * * * * *", "5/10 0 0 1 1 *"]) {
      expect(validateCronTrigger(expr)).toBeNull();
    }
  });
});

describe("validateCronTrigger: rejections", () => {
  it.each([
    ["five fields", "0 0 12 * *"],
    ["seven fields", "0 0 12 * * * 2027"],
    ["letters", "0 0 12 * * MON"],
    ["question mark", "0 0 12 ? * 1"],
    ["L/W/#", "0 0 12 L * *"],
    ["double space", "0 0  12 * * 1"],
    ["leading space", " 0 0 12 * * 1"],
    ["tab separator", "0\t0 12 * * 1"],
    ["newline", "0 0 12 * * 1\n"],
    ["empty item", "0 0 12 * * 1,,2"],
    ["second 60", "60 0 0 * * *"],
    ["minute 61", "0 61 0 * * *"],
    ["hour 24", "0 0 24 * * *"],
    ["day 0", "0 0 0 0 * *"],
    ["day 32", "0 0 0 32 * *"],
    ["month 13", "0 0 0 1 13 *"],
    ["weekday 8", "0 0 0 * * 8"],
    ["reversed range", "0 0 10-2 * * *"],
    ["zero step", "0 */0 * * * *"],
    ["three-digit number", "0 0 0 001 * *"],
    ["dangling dash", "0 0 1- * * *"],
    ["empty", ""]
  ])("%s", (_, expr) => {
    expect(validateCronTrigger(expr)).toEqual({ key: INVALID_CRON, params: { max: MAX_CRON_LENGTH } });
  });

  it("keeps the wildcard-seconds rule and its message", () => {
    expect(validateCronTrigger("* 0 12 * * 1")).toEqual({ key: "TXT_CODE_6b77cd52" });
  });

  it.each([undefined, null, 123, {}, ["0 0 0 * * *"]])("non-string %j", (value) => {
    expect(validateCronTrigger(value)?.key).toBe(INVALID_CRON);
  });

  it("rejects anything longer than the length limit", () => {
    const longButWellFormed = `0 ${Array(60).fill("1").join(",")} 0 * * *`;
    expect(longButWellFormed.length).toBeGreaterThan(MAX_CRON_LENGTH);
    expect(validateCronTrigger(longButWellFormed)?.key).toBe(INVALID_CRON);
  });

  it("rejects the cron-parser expansion attack (GHSA-r9w7-75q6-r884) in constant time", () => {
    // ~400 KB; cron-parser 3.5.0 expands 200 KB of this into ~6 million array elements.
    const attack = `0 ${"*,".repeat(200_000)}* * * * *`;
    const started = performance.now();
    expect(validateCronTrigger(attack)?.key).toBe(INVALID_CRON);
    expect(performance.now() - started).toBeLessThan(50);
  });
});

describe("validateIntervalTrigger", () => {
  it.each(["3", "60", "3600", String(MAX_INTERVAL_SECONDS), 3600])("accepts %j", (value) => {
    expect(validateIntervalTrigger(value)).toBeNull();
  });

  it("keeps the minimum-interval message for values below 3 seconds", () => {
    expect(validateIntervalTrigger("2")).toEqual({ key: "TXT_CODE_ec96e2bf" });
    expect(validateIntervalTrigger("0")).toEqual({ key: "TXT_CODE_ec96e2bf" });
  });

  it.each([String(MAX_INTERVAL_SECONDS + 1), "99999999", "1e3", "3.5", "-5", " 5", "", "abc", null, undefined, 1.5])(
    "rejects %j",
    (value) => {
      expect(validateIntervalTrigger(value)?.key).toBe(INVALID_INTERVAL);
    }
  );

  it("caps intervals at the longest delay setInterval honours", () => {
    expect(MAX_INTERVAL_SECONDS * 1000).toBeLessThanOrEqual(0x7fffffff);
    expect((MAX_INTERVAL_SECONDS + 1) * 1000).toBeGreaterThan(0x7fffffff);
  });
});

describe("validateScheduleTrigger", () => {
  it("dispatches on the trigger type", () => {
    expect(validateScheduleTrigger(1, "3600")).toBeNull();
    expect(validateScheduleTrigger(2, cycle(8, 19, 14, [1, 2, 3]))).toBeNull();
    expect(validateScheduleTrigger(3, specify(5, 4, 13, 25, 12))).toBeNull();
    expect(validateScheduleTrigger(1, "8 19 14 * * 1")?.key).toBe(INVALID_INTERVAL);
    expect(validateScheduleTrigger(2, "3600")?.key).toBe(INVALID_CRON);
  });

  it.each([0, 4, -1, "x", undefined])("rejects unknown type %j", (type) => {
    expect(validateScheduleTrigger(type, "3600")).toEqual({ key: "TXT_CODE_schedule_trigger.invalidType" });
  });
});

describe("schedule trigger messages exist in every language catalog", () => {
  const languagesDir = path.join(__dirname, "../../../languages");
  const files = fs.readdirSync(languagesDir).filter((f) => f.endsWith(".json"));
  const placeholders = (text: string) => (text.match(/{{\w+}}/g) ?? []).sort();
  const keys = [
    "TXT_CODE_schedule_trigger.invalidCron",
    "TXT_CODE_schedule_trigger.invalidInterval",
    "TXT_CODE_schedule_trigger.invalidType",
    "TXT_CODE_schedule_trigger.skipStored",
    "TXT_CODE_6b77cd52",
    "TXT_CODE_ec96e2bf"
  ];

  it("has all 12 catalogs", () => {
    expect(files).toHaveLength(12);
  });

  it.each(files)("%s", (file) => {
    const catalog = JSON.parse(fs.readFileSync(path.join(languagesDir, file), "utf8"));
    const english = JSON.parse(fs.readFileSync(path.join(languagesDir, "en_US.json"), "utf8"));
    for (const key of keys) {
      expect(typeof catalog[key], `${file} ${key}`).toBe("string");
      expect(catalog[key].trim(), `${file} ${key}`).not.toBe("");
      expect(placeholders(catalog[key]), `${file} ${key}`).toEqual(placeholders(english[key]));
    }
  });
});

describe("validateScheduleActions", () => {
  const actions = (...types: unknown[]) => types.map((type) => ({ type, payload: "" }));
  const TOO_OFTEN = "TXT_CODE_schedule_trigger.backupTooOften";

  it("accepts every known action, and none", () => {
    const all = actions("delay", "command", "stop", "start", "restart", "kill", "backup");
    expect(validateScheduleActions(1, "600", all)).toBeNull();
    expect(validateScheduleActions(1, "5", actions("command"))).toBeNull();
    expect(validateScheduleActions(1, "5", [])).toBeNull();
  });

  it("rejects unknown actions", () => {
    for (const bad of [actions("start", "foo"), actions(undefined), [null], "backup", undefined]) {
      expect(validateScheduleActions(1, "600", bad)?.key).toBe(
        "TXT_CODE_schedule_trigger.invalidAction"
      );
    }
    expect(validateScheduleActions(1, "600", actions("foo"))?.params).toEqual({ type: "foo" });
  });

  it.each([
    [1, "599", TOO_OFTEN],
    [1, 300, TOO_OFTEN],
    [1, "600", undefined],
    [2, "0 30 4 * * 1,2", undefined],
    [3, "5 4 13 25 12 *", undefined],
    [2, "0 */10 * * * *", TOO_OFTEN],
    [2, "0 * 4 * * *", TOO_OFTEN],
    [2, "0 0,30 4 * * *", TOO_OFTEN],
    [2, "0,30 0 4 * * *", TOO_OFTEN],
    [2, "0 0-5 4 * * *", TOO_OFTEN]
  ])("limits a backup to every 10 minutes: %i %s", (type, time, key) => {
    expect(validateScheduleTrigger(type, time)).toBeNull();
    expect(validateScheduleActions(type, time, actions("stop", "backup", "start"))?.key).toBe(key);
  });
});
