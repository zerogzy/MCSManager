import { Cron } from "croner";
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { SCHEDULE_CRON_OPTIONS } from "../schedule_cron";

// Checks croner against the next-run times the daemon's previous scheduler
// (node-schedule 2.0.0 -> cron-parser 3.5.0) produced, captured in
// test/fixtures/schedule_next_runs.json. The script that generated it,
// test/fixtures/schedule_next_runs.generate.cjs, was removed together with
// node-schedule; it is in the git history of this file's first commit.
//
// Every run must match exactly, with one documented exception: a fixed-time
// run whose local time does not exist that day because the clock springs
// forward. cron-parser shifted such a run by the length of the gap
// (02:30:30 -> 03:30:30); croner fires at the first valid instant after the
// gap (03:00:00), as Vixie cron does. Those runs are checked against that rule
// instead, and the test also asserts they are the only differences.

interface Fixture {
  generatedWith: string;
  runsPerCase: number;
  zones: string[];
  starts: string[];
  expressions: string[];
  results: Record<string, Record<string, Record<string, number[]>>>;
}

const fixture: Fixture = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../../test/fixtures/schedule_next_runs.json"), "utf8")
);

const formatters = new Map<string, Intl.DateTimeFormat>();
function wallClock(epochMs: number, timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(epochMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return {
    offsetMs: asUtc - epochMs,
    secondOfDay: +p.hour * 3600 + +p.minute * 60 + +p.second
  };
}

function cronerRuns(expression: string, start: string, timezone: string, count: number): number[] {
  const job = new Cron(expression, { ...SCHEDULE_CRON_OPTIONS, timezone, paused: true });
  const runs: number[] = [];
  let from: Date | null = new Date(start);
  for (let i = 0; i < count; i++) {
    from = job.nextRun(from);
    if (!from) break;
    runs.push(from.getTime() / 1000);
  }
  job.stop();
  return runs;
}

// The requested wall-clock time of a fixed-time expression ("s m h ...").
function requestedSecondOfDay(expression: string): number | null {
  const [s, m, h] = expression.split(" ");
  if (![s, m, h].every((x) => /^[0-9]+$/.test(x))) return null;
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

// Asserts that `cronerSec` / `legacySec` are the two libraries' answers for a run
// whose requested local time falls inside a spring-forward gap, and returns a
// description of the gap.
function expectSpringForwardGapRun(expression: string, zone: string, cronerSec: number, legacySec: number) {
  const requested = requestedSecondOfDay(expression);
  expect(requested, `${expression} is not a fixed-time expression`).not.toBeNull();

  const gapEnd = cronerSec * 1000;
  const before = wallClock(gapEnd - 1000, zone);
  const after = wallClock(gapEnd, zone);
  const gapLengthSec = (after.offsetMs - before.offsetMs) / 1000;
  // croner's run is exactly a forward offset transition in this zone ...
  expect(gapLengthSec, `${zone} has no forward transition at ${new Date(gapEnd).toISOString()}`).toBeGreaterThan(0);
  // ... the requested local time lies in the skipped interval that day ...
  const gapStartSecondOfDay = after.secondOfDay - gapLengthSec;
  expect(requested!).toBeGreaterThanOrEqual(gapStartSecondOfDay);
  expect(requested!).toBeLessThan(after.secondOfDay);
  // ... and cron-parser shifted the run by the requested time's distance into the gap.
  expect(legacySec).toBe(cronerSec + (requested! - gapStartSecondOfDay));
  return `${zone} ${new Date(gapEnd).toISOString()} gap ${gapLengthSec}s`;
}

describe("croner next runs match the previous scheduler", () => {
  it("fixture covers the expected scope", () => {
    expect(fixture.generatedWith).toBe("node-schedule 2.0.0 / cron-parser 3.5.0");
    expect(fixture.zones.length).toBe(5);
    expect(fixture.starts.length).toBe(4);
    // 127 weekday subsets x 2 daily times, extra daily, 12 x 31 specified dates, extras
    expect(fixture.expressions.length).toBeGreaterThanOrEqual(127 * 2 + 372);
  });

  const gapRuns: string[] = [];

  it.each(fixture.zones)("%s", (zone) => {
    let compared = 0;
    for (const start of fixture.starts) {
      for (const expression of fixture.expressions) {
        const legacy = fixture.results[zone][start][expression];
        const actual = cronerRuns(expression, start, zone, fixture.runsPerCase);
        const where = `${zone} | ${expression} | from ${start}`;

        // Same number of runs; both "never fires" (e.g. 31 February) as [].
        expect(actual.length, where).toBe(legacy.length);
        for (let i = 0; i < legacy.length; i++) {
          compared++;
          if (actual[i] === legacy[i]) continue;
          gapRuns.push(`${expectSpringForwardGapRun(expression, zone, actual[i], legacy[i])} | ${where} | run ${i}`);
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
  });

  it("differs only in spring-forward gaps of zones with daylight saving", () => {
    // 206 of the fixture's runs fall in a spring-forward gap; every other run is identical.
    expect(gapRuns.length).toBe(206);
    for (const run of gapRuns) {
      expect(run).toMatch(/^(America\/New_York|Europe\/Berlin|Australia\/Sydney) /);
    }
  });

  it("fires the documented example at 03:00:00 local", () => {
    // America/New_York springs forward at 02:00 on 2027-03-14.
    const [run] = cronerRuns("30 30 2 14 3 *", "2027-01-01T00:00:00.000Z", "America/New_York", 1);
    expect(new Date(run * 1000).toISOString()).toBe("2027-03-14T07:00:00.000Z"); // 03:00:00 EDT
    expect(fixture.results["America/New_York"]["2027-01-01T00:00:00.000Z"]["30 30 2 14 3 *"][0]).toBe(
      Date.parse("2027-03-14T07:30:30.000Z") / 1000 // 03:30:30 EDT
    );
  });
});
