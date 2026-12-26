import { expect, it } from "vitest";
import { encodeTag, readSnapshots } from "../snapshots";

const scope = { mode: "exclude" as const, items: ["a,b", "中文 \n", "[x]"] };
const snapshot = (id: string, time: string, operation: string, extra = {}) => ({
  id,
  time,
  tags: [encodeTag({ operation, trigger: "schedule", scope })],
  summary: { total_bytes_processed: 5, total_files_processed: 2 },
  ...extra
});

it("reads the list from the tags, newest first", () => {
  const { entries, stale } = readSnapshots(
    [
      snapshot("1", "2026-01-01T00:00:00Z", "op1"),
      snapshot("2", "2026-01-02T00:00:00.123456789+08:00", "op2"),
      snapshot("3", "2026-01-03T00:00:00Z", "failed")
    ],
    ["failed"]
  );
  expect(stale).toEqual(["3"]);
  expect(entries.map((v) => v.id)).toEqual(["2", "1"]);
  expect(entries[1]).toEqual({
    id: "1",
    time: Date.UTC(2026, 0, 1),
    trigger: "schedule",
    size: 5,
    files: 2,
    scope
  });
});

it("ignores snapshots that were not made by a daemon", () => {
  const foreign = [{ id: "1" }, { id: "2", tags: ["x"] }, { id: "3", tags: ["mcsm:!!"] }, null];
  expect(readSnapshots(foreign, [])).toEqual({ entries: [], stale: [] });
});

it("writes a tag without a comma", () => {
  expect(encodeTag({ operation: "x", trigger: "manual", scope })).not.toContain(",");
});
