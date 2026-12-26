import { GlobalVariable } from "mcsmanager-common";
import { beforeEach, describe, expect, it, vi } from "vitest";

// In-memory stand-in for panel/data, so the real layout files are never touched.
const files = vi.hoisted(() => new Map<string, string>());
const writes = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../common/system_storage", () => ({
  default: {
    fileExists: (name: string) => files.has(name),
    readFile: (name: string) => {
      if (!files.has(name)) throw new Error(`ENOENT ${name}`);
      return files.get(name)!;
    },
    writeFile: (name: string, data: string) => {
      writes.count++;
      files.set(name, data);
    },
    deleteFile: (name: string) => void files.delete(name)
  }
}));

import {
  getFrontendLayoutConfig,
  resetFrontendLayoutConfig,
  setFrontendLayoutConfig
} from "../frontend_layout";

const layout = () => JSON.parse(getFrontendLayoutConfig()) as IPageLayoutConfig[];
const overviewTypes = (l: IPageLayoutConfig[]) =>
  l.find((p) => p.page === "/overview")!.items.map((c) => c.type);
const hasTrendPage = (l: IPageLayoutConfig[]) => l.some((p) => p.page === "/overview/instance_trend");

/** A layout saved by an older version: no trend card, no trend page, no migration file. */
function saveOldLayout() {
  const old = layout()
    .filter((p) => p.page !== "/overview/instance_trend")
    .map((p) =>
      p.page === "/overview"
        ? { ...p, items: p.items.filter((c) => c.type !== "InstanceTrendList") }
        : p
    );
  files.clear();
  files.set("layout.json", JSON.stringify(old));
  return old;
}

describe("instance trend layout migrations", () => {
  beforeEach(() => {
    files.clear();
    GlobalVariable.set("versionChange", null);
  });

  it("a fresh default layout ends the Data Monitor page with the card and has the trend page", () => {
    const l = layout();
    expect(overviewTypes(l).at(-1)).toBe("InstanceTrendList");
    expect(hasTrendPage(l)).toBe(true);
    expect(l.find((p) => p.page === "/overview/instance_trend")!.items[0].type).toBe(
      "InstanceTrend"
    );
  });

  it("a saved older layout gains the card once, at the end, other cards unchanged", () => {
    const old = saveOldLayout();
    const oldTypes = overviewTypes(old);
    const first = layout();
    expect(overviewTypes(first)).toEqual([...oldTypes, "InstanceTrendList"]);
    expect(hasTrendPage(first)).toBe(true);
    // Persisted, and later reads do not add it again.
    expect(overviewTypes(JSON.parse(files.get("layout.json")!))).toEqual(overviewTypes(first));
    expect(JSON.parse(files.get("layout_migrations.json")!)).toEqual([
      "overview-instance-trend-card",
      "overview-instance-trend-page",
      "instance-backup-page"
    ]);
    expect(overviewTypes(layout())).toEqual(overviewTypes(first));
  });

  it("a removed card is not added back", () => {
    saveOldLayout();
    const withCard = layout();
    const removed = withCard.map((p) =>
      p.page === "/overview"
        ? { ...p, items: p.items.filter((c) => c.type !== "InstanceTrendList") }
        : p
    );
    setFrontendLayoutConfig(removed); // the administrator saves the layout without it
    expect(overviewTypes(layout())).not.toContain("InstanceTrendList");
    GlobalVariable.set("versionChange", true); // even across an upgrade
    expect(overviewTypes(layout())).not.toContain("InstanceTrendList");
  });

  it("a layout saved by this version is never migrated", () => {
    const current = layout().map((p) =>
      p.page === "/overview"
        ? { ...p, items: p.items.filter((c) => c.type !== "InstanceTrendList") }
        : p
    );
    setFrontendLayoutConfig(current);
    expect(overviewTypes(layout())).not.toContain("InstanceTrendList");
  });

  it("a reset layout contains the card", () => {
    saveOldLayout();
    resetFrontendLayoutConfig();
    expect(overviewTypes(layout())).toContain("InstanceTrendList");
    expect(hasTrendPage(layout())).toBe(true);
  });

  it("does not rewrite a saved layout that needs no change", () => {
    saveOldLayout();
    layout();
    const before = writes.count;
    layout();
    layout();
    expect(writes.count).toBe(before);
  });
});

describe("instance backup page migration", () => {
  const PAGE = "/instances/terminal/backup";
  const pages = () => layout().filter((p) => p.page === PAGE);

  beforeEach(() => {
    files.clear();
    GlobalVariable.set("versionChange", null);
  });

  it("a fresh default layout has the page", () => {
    expect(pages()).toHaveLength(1);
    expect(pages()[0].items[0].type).toBe("InstanceBackup");
  });

  it("a saved layout gains the page once, and nothing else changes", () => {
    const old = layout().filter((p) => p.page !== PAGE);
    files.set("layout.json", JSON.stringify(old));
    files.set(
      "layout_migrations.json",
      JSON.stringify(["overview-instance-trend-card", "overview-instance-trend-page"])
    );
    const first = layout();
    expect(first.slice(0, -1)).toEqual(old);
    expect(first.at(-1)!.page).toBe(PAGE);
    expect(layout()).toEqual(first);
  });
});
