import { describe, expect, it, vi } from "vitest";

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));
vi.mock("@/hooks/useInstance", () => ({ TYPE_UNIVERSAL: "universal" }));

import { INSTANCE_STATUS_CODE } from "@/types/const";
import { backupActionReason, GB, type BackupAction } from "../backupActions";
import {
  deleteBlockReason,
  isRootPath,
  killBlockReason,
  showStartButton,
  startBlockReason
} from "../instanceBackupState";
import { deselect, isCovered, isPartial, select } from "../pathSelection";

const { STOPPED, RUNNING, BUSY } = INSTANCE_STATUS_CODE;
const ALL: BackupAction[] = ["backup", "browse", "restore", "delete", "clear"];

const status = (overrides: Partial<IBackupStatus> = {}): IBackupStatus => ({
  storage: "ok",
  component: "ok",
  backups: [
    { id: "a", time: 1, trigger: "manual", size: 1, files: 1, scope: { mode: "all", items: [] } }
  ],
  usedBytes: GB,
  settings: { scope: { mode: "all", items: [] }, keep: 7, limitGb: 50 },
  leftover: false,
  diskLimitBytes: 0,
  ...overrides
});
const task = (overrides: Partial<IBackupTask> = {}): IBackupTask => ({
  kind: "backup",
  trigger: "manual",
  queued: false,
  ahead: 0,
  phase: "running",
  cancellable: true,
  ...overrides
});
const blocked = (value: IBackupStatus, instance = STOPPED) =>
  ALL.filter((action) => backupActionReason(action, value, instance));

describe("backupActionReason", () => {
  it("offers everything for a stopped instance", () => {
    expect(blocked(status())).toEqual([]);
  });

  it("only blocks restoring while the instance runs", () => {
    expect(blocked(status(), RUNNING)).toEqual(["restore"]);
    expect(backupActionReason("restore", status(), RUNNING)).toMatch(/instanceRunning/);
  });

  it("keeps browsing during a task", () => {
    expect(blocked(status({ task: task() }))).toEqual(["backup", "restore", "delete", "clear"]);
    expect(backupActionReason("delete", status({ task: task({ queued: true }) }), STOPPED)).toMatch(
      /backupQueued/
    );
  });

  it("blocks everything while the storage is unreachable", () => {
    expect(blocked(status({ storage: "unreachable" }))).toEqual(ALL);
  });

  it("without the component only clearing works", () => {
    expect(blocked(status({ component: "missing" }))).toEqual([
      "backup",
      "browse",
      "restore",
      "delete"
    ]);
  });

  it("blocks new backups at the limit and after an unfinished restore", () => {
    expect(blocked(status({ usedBytes: 50 * GB }))).toEqual(["backup"]);
    const unfinished = { time: 1, backupId: "a", backupTime: 1, mode: "exact", items: [] } as const;
    expect(blocked(status({ unfinished: { ...unfinished, items: [] } }))).toEqual(["backup"]);
  });

  it("allows a backup while the node reads whether the limit is still reached", () => {
    expect(blocked(status({ usedBytes: 50 * GB, reading: true }))).toEqual([]);
    expect(blocked(status({ usedBytes: 50 * GB, reading: false }))).toEqual(["backup"]);
  });

  it("blocks changes while the instance is busy", () => {
    expect(blocked(status(), BUSY)).toEqual(["backup", "restore", "delete", "clear"]);
  });
});

describe("instance marks", () => {
  it("shows the start button disabled while a restore runs", () => {
    expect(showStartButton({ status: STOPPED })).toBe(true);
    expect(showStartButton({ status: BUSY })).toBe(false);
    expect(showStartButton({ status: BUSY, restoring: true })).toBe(true);
    expect(startBlockReason({ restoring: true })).toMatch(/restoringReason/);
    expect(startBlockReason({ restoreUnfinished: true })).toMatch(/restoreUnfinished/);
    expect(startBlockReason({})).toBe("");
  });

  it("blocks killing and deleting only while a task runs", () => {
    expect(killBlockReason({ restoring: true })).toMatch(/killReason/);
    expect(killBlockReason({ restoreUnfinished: true })).toBe("");
    expect(deleteBlockReason({ restoring: true })).not.toBe("");
    expect(deleteBlockReason({ restoreUnfinished: true })).toBe("");
  });

  it("recognizes the root directory", () => {
    expect(["/", "//", "C:\\", "d:/"].every((path) => isRootPath(path))).toBe(true);
    expect(["", undefined, "/opt/mc", "C:\\mc", "data"].some((path) => isRootPath(path))).toBe(
      false
    );
  });
});

describe("path selection", () => {
  it("a folder replaces the selected items below it", () => {
    expect(select(["world/a", "worldly", "b"], ["world"])).toEqual(["worldly", "b", "world"]);
  });

  it("ignores items that a selected folder already covers", () => {
    expect(select(["world"], ["world/a", "world"])).toEqual(["world"]);
  });

  it("tells covered and partly selected folders apart", () => {
    expect(isCovered(["world"], "world/a")).toBe(true);
    expect(isCovered(["world"], "worldly")).toBe(false);
    expect(isPartial(["world/a"], "world")).toBe(true);
    expect(isPartial(["world"], "world")).toBe(false);
    expect(deselect(["a", "b"], ["a"])).toEqual(["b"]);
  });
});
