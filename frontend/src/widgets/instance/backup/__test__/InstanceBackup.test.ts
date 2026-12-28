// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  files: vi.fn(),
  create: vi.fn(),
  cancel: vi.fn(),
  restore: vi.fn(),
  dismiss: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
  saveSettings: vi.fn(),
  download: vi.fn(),
  fileList: vi.fn(),
  toPage: vi.fn(),
  instance: { value: undefined as any },
  isAdmin: { value: true },
  settings: { canFileManager: true } as Record<string, unknown>
}));

vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/services/apis/backup", () => {
  const api = (execute: unknown) => () => ({ execute });
  return {
    backupStatus: api(mocks.status),
    backupFiles: api(mocks.files),
    createBackup: api(mocks.create),
    cancelBackup: api(mocks.cancel),
    restoreBackup: api(mocks.restore),
    dismissRestore: api(mocks.dismiss),
    deleteBackup: api(mocks.remove),
    clearBackups: api(mocks.clear),
    saveInstanceBackupSettings: api(mocks.saveSettings),
    downloadBackupComponent: api(mocks.download),
    isBackupRefusal: (answer: any) => answer?.accepted === false
  };
});
vi.mock("@/services/apis/fileManager", () => ({ fileList: () => ({ execute: mocks.fileList }) }));
vi.mock("@/hooks/useAppRouters", () => ({ useAppRouters: () => ({ toPage: mocks.toPage }) }));
vi.mock("@/hooks/useCardTools", () => ({
  useLayoutCardTools: () => ({
    getMetaOrRouteValue: (key: string) => ({ instanceId: "inst", daemonId: "node" })[key]
  })
}));
vi.mock("@/hooks/useInstance", async () => {
  const { computed, ref } = await import("vue");
  return {
    TYPE_UNIVERSAL: "universal",
    useInstanceInfo: () => ({
      instanceInfo: (mocks.instance = ref(mocks.instance.value)),
      statusText: ref("status"),
      isRunning: computed(() => mocks.instance.value.status === 3),
      isUnknown: ref(false),
      execute: vi.fn(async () => undefined)
    })
  };
});
vi.mock("@/stores/useAppStateStore", async () => {
  const { ref } = await import("vue");
  return {
    useAppStateStore: () => ({
      isAdmin: ref(mocks.isAdmin.value),
      state: { settings: mocks.settings }
    })
  };
});

import { message, Modal } from "ant-design-vue";
import type { LayoutCard } from "@/types";
import InstanceBackup from "../InstanceBackup.vue";

const GB = 1024 ** 3;
const backup = (id: string, overrides: Partial<IBackupEntry> = {}): IBackupEntry => ({
  id,
  time: 1_800_000_000_000,
  trigger: "manual",
  size: 2 * GB,
  files: 3,
  scope: { mode: "all", items: [] },
  ...overrides
});
const status = (overrides: Partial<IBackupStatus> = {}): IBackupStatus => ({
  storage: "ok",
  component: "ok",
  backups: [backup("new"), backup("old", { trigger: "schedule" })],
  usedBytes: 5 * GB,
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
const refuse = (code: string) => ({ accepted: false, code });

let wrapper: VueWrapper<any>;

const answer = (value: unknown) => mocks.status.mockResolvedValue({ value });
const mountPage = async (value: unknown) => {
  answer(value);
  wrapper = mount(InstanceBackup, {
    props: { card: { title: "Backup" } as LayoutCard },
    attachTo: document.body
  });
  await flushPromises();
};
/** Also finds what dialogs render outside of the page. */
const q = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
const reason = (testId: string) =>
  q(testId)?.closest("[data-reason]")?.getAttribute("data-reason") ?? "";
const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => (resolve = done));
  return { promise, resolve };
};
const barPercent = () =>
  q("backup-task-bar")!.querySelector<HTMLElement>(".ant-progress-bg")!.style.width;
const click = async (testId: string) => {
  q(testId)!.click();
  await flushPromises();
};
const refresh = async (value: unknown) => {
  answer(value);
  await vi.advanceTimersByTimeAsync(3000);
  await flushPromises();
};

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn()
    })
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.instance = { value: { status: 0, config: { nickname: "Survival" } } };
  mocks.isAdmin.value = true;
  mocks.settings.canFileManager = true;
  for (const send of ["create", "cancel", "restore", "dismiss", "remove", "clear"] as const) {
    mocks[send].mockResolvedValue({ value: { accepted: true } });
  }
  mocks.saveSettings.mockResolvedValue({ value: { accepted: true } });
  mocks.download.mockResolvedValue({ value: { accepted: true } });
  mocks.files.mockResolvedValue({
    value: {
      total: 2,
      pageSize: 100,
      items: [
        { name: "world", type: "dir", size: 0, time: 1 },
        { name: "eula.txt", type: "file", size: 9, time: 1 }
      ]
    }
  });
  mocks.fileList.mockResolvedValue({
    value: { total: 1, items: [{ name: "plugins", size: 0, time: "", type: 0, mode: 0 }] }
  });
  vi.spyOn(message, "success").mockReturnValue(undefined as any);
  vi.spyOn(message, "error").mockReturnValue(undefined as any);
  vi.spyOn(message, "info").mockReturnValue(undefined as any);
  vi.spyOn(Modal, "confirm").mockImplementation((options: any) => {
    void options.onOk();
    return undefined as any;
  });
});

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("list and unavailable states", () => {
  it("lists the backups with the used space", async () => {
    await mountPage(status());
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(2);
    expect(q("backup-usage")?.textContent).toContain("/ 50 GB");
    expect(reason("backup-now")).toBe("");
  });

  it("shows eight backups per page and stays on an existing page", async () => {
    const backups = Array.from({ length: 12 }, (_, i) => backup(`b${i}`));
    await mountPage(status({ backups }));
    const rows = () => wrapper.findAll("[data-testid='backup-delete']").length;
    expect(rows()).toBe(8);
    await wrapper.find(".ant-pagination-item-2").trigger("click");
    expect(rows()).toBe(4);
    await refresh(status({ backups: backups.slice(0, 8) }));
    expect(rows()).toBe(8);
  });

  it("without a storage administrators get a link, users are sent to them", async () => {
    await mountPage(status({ storage: "notConfigured", backups: [] }));
    await click("backup-to-settings");
    expect(mocks.toPage).toHaveBeenCalledWith({ path: "/settings", query: { tab: "backup" } });
    wrapper.unmount();

    mocks.isAdmin.value = false;
    await mountPage(status({ storage: "notConfigured", backups: [] }));
    expect(q("backup-to-settings")).toBeNull();
    expect(wrapper.text()).toContain("backupPage.askAdmin");
  });

  it.each(["nodeOffline", "nodeOutdated", "unsupportedInstance"])(
    "explains %s instead of failing",
    async (code) => {
      await mountPage(refuse(code));
      expect(wrapper.text()).toContain(code);
      expect(q("backup-now")).toBeNull();
    }
  );

  it("keeps the list while the storage is unreachable, with every button disabled", async () => {
    await mountPage(status({ storage: "unreachable" }));
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(2);
    expect(q("backup-storage-problem")).not.toBeNull();
    for (const id of ["backup-now", "backup-browse", "backup-delete"]) {
      expect(reason(id), id).toBe("TXT_CODE_backupReason.storageUnreachable");
    }
  });

  it("offers the download of a missing component to administrators only", async () => {
    await mountPage(status({ component: "missing" }));
    await click("backup-download");
    expect(mocks.download).toHaveBeenCalled();
    expect(reason("backup-now")).toContain("componentMissing");
    wrapper.unmount();

    mocks.isAdmin.value = false;
    await mountPage(status({ component: "missing" }));
    expect(q("backup-download")).toBeNull();
    expect(q("backup-component")?.textContent).toContain("componentAskAdmin");
  });

  it("says that the list is being read instead of that it is empty", async () => {
    await mountPage(status({ backups: [], reading: true }));
    expect(q("backup-reading-empty")?.textContent).toContain("backupPage.reading");
    expect(q("backup-reading")).toBeNull();
    expect(wrapper.text()).not.toContain("backupPage.empty");
    await refresh(status({ backups: [], reading: false }));
    expect(q("backup-reading-empty")).toBeNull();
    expect(wrapper.text()).toContain("backupPage.empty");
  });

  it("keeps the known list while it is being read", async () => {
    await mountPage(status({ reading: true }));
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(2);
    expect(q("backup-reading")?.textContent).toContain("backupPage.reading");
    expect(q("backup-reading-empty")).toBeNull();
    // An older node does not send the mark.
    await refresh(status());
    expect(q("backup-reading")).toBeNull();
  });

  it("keeps the last state when one poll is lost", async () => {
    await mountPage(status());
    mocks.status.mockRejectedValue(new Error("timeout"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(2);
    expect(wrapper.text()).not.toContain("timeout");
  });
});

describe("the first row", () => {
  const firstRow = () => wrapper.find("tr[data-row-key]");
  const text = () => q("backup-task-text")!.textContent!;

  it("appears with an empty bar as soon as a backup is requested", async () => {
    await mountPage(status());
    const sent = deferred();
    mocks.create.mockReturnValue(sent.promise);
    await click("backup-now");
    expect(firstRow().text()).toContain("backupPage.backingUp");
    expect(text()).toBe("TXT_CODE_backupPage.checking");
    expect(barPercent()).toBe("0%");
    expect(q("backup-cancel")).toBeNull();
    expect(reason("backup-now")).toContain("backupActive");
    sent.resolve({ value: refuse("shuttingDown") });
    await flushPromises();
    expect(q("backup-task")).toBeNull();
  });

  it.each([
    [
      "files and bytes of a backup",
      { filesDone: 1780, totalFiles: 5934, bytesDone: 6.3 * GB, totalBytes: 21 * GB, percent: 0.3 },
      'checkedFiles {"done":"6.3 GB","total":"21 GB","files":"1,780","totalFiles":"5,934"}',
      "30%"
    ],
    [
      "zero files, which restic does not report",
      { filesDone: 0, totalFiles: 5, bytesDone: 0, totalBytes: 100, percent: 0 },
      'checkedFiles {"done":"0 B","total":"100 B","files":"0","totalFiles":"5"}',
      "0%"
    ],
    [
      "bytes of a restore",
      { kind: "restore" as const, bytesDone: 6.3 * GB, totalBytes: 21 * GB, percent: 0.3 },
      'restoredBytes {"done":"6.3 GB","total":"21 GB"}',
      "30%"
    ],
    ["an unknown total", { percent: 0.8 }, "checking", "0%"],
    [
      "the cleanup with a full bar",
      { phase: "cleanup" as const, percent: 0.2, cancellable: false },
      "cleaning",
      "100%"
    ]
  ])("shows %s", async (_, overrides, expected, percent) => {
    await mountPage(status({ task: task(overrides) }));
    expect(text()).toBe(`TXT_CODE_backupPage.${expected}`);
    expect(barPercent()).toBe(percent);
    expect(firstRow().findAll("td")).toHaveLength(3);
    expect(q("backup-cancel") === null).toBe("cancellable" in overrides);
  });

  it.each([
    ["backup", "TXT_CODE_backupPage.backup"],
    ["restore", "TXT_CODE_backupPage.restore"],
    ["delete", "TXT_CODE_ecbd7449"]
  ] as const)("shows a queued %s without a bar", async (kind, title) => {
    await mountPage(status({ task: task({ kind, queued: true, ahead: 2 }) }));
    expect(q("backup-task")?.textContent).toBe(title);
    expect(text()).toContain('queuedBehind {"n":2}');
    expect(q("backup-task-bar")).toBeNull();
    expect(q("backup-cancel")).not.toBeNull();
  });

  it("is on every page, does not count, and shows without any backup", async () => {
    const backups = Array.from({ length: 9 }, (_, i) => backup(`b${i}`));
    await mountPage(status({ backups, task: task() }));
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(9);
    expect(q("backup-pages")?.textContent).toContain('{"n":9}');
    await wrapper.find(".ant-pagination-item-2").trigger("click");
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(2);
    expect(q("backup-task")).not.toBeNull();
    await refresh(status({ backups: [], task: task() }));
    expect(q("backup-task")).not.toBeNull();
    expect(wrapper.text()).not.toContain("backupPage.empty");
  });
});

describe("running deletions", () => {
  const labels = () => wrapper.findAll("[data-testid='backup-delete']").map((v) => v.text());
  const deleting = "TXT_CODE_backupPage.deleting";
  const idle = "TXT_CODE_ecbd7449";

  it("are shown at the backup that is deleted, from the click on", async () => {
    await mountPage(status());
    const sent = deferred();
    mocks.remove.mockReturnValue(sent.promise);
    await click("backup-delete");
    expect(labels()).toEqual([deleting, idle]);
    expect(q("backup-task")).toBeNull();
    answer(status({ task: task({ kind: "delete", backupId: "old", cancellable: false }) }));
    sent.resolve({ value: { accepted: true } });
    await flushPromises();
    expect(labels()).toEqual([idle, deleting]);
    expect(q("backup-task")).toBeNull();
  });

  it("are shown at every backup when all are deleted", async () => {
    await mountPage(status({ task: task({ kind: "clear", cancellable: false }) }));
    expect(labels()).toEqual([deleting, deleting]);
  });

  it("still show that the storage is unreachable", async () => {
    await mountPage(status({ storage: "unreachable", task: task({ kind: "clear" }) }));
    expect(q("backup-storage-problem")).not.toBeNull();
  });
});

describe("tasks and failures", () => {
  it("reports the end of a backup that was started here", async () => {
    await mountPage(status());
    answer(status({ task: task({ percent: 0.42, bytesDone: 42, totalBytes: 100 }) }));
    await click("backup-now");
    expect(barPercent()).toBe("42%");
    expect(reason("backup-now")).toContain("backupActive");
    expect(reason("backup-browse")).toBe("");

    await refresh(status({ backups: [backup("newest"), backup("new")] }));
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
    expect(q("backup-task")).toBeNull();
  });

  it("reports the first backup although the node still has to read the list", async () => {
    await mountPage(status({ backups: [] }));
    answer(status({ backups: [], task: task() }));
    await click("backup-now");
    const made = { backups: [backup("newest")] };
    await refresh(status({ ...made, task: task({ phase: "cleanup", cancellable: false }) }));
    expect(message.success).not.toHaveBeenCalled();
    await refresh(status({ ...made, reading: true }));
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  /** What nodes send that show a new backup only once its task has ended. */
  const closing = (backups: IBackupEntry[]) =>
    status({ backups, task: task({ phase: "cleanup", cancellable: false }) });

  it("replaces the row of the task by the new backup in one step", async () => {
    const old = [backup("new"), backup("old")];
    await mountPage(status({ backups: old }));
    answer(status({ backups: old, task: task() }));
    await click("backup-now");
    await refresh(closing(old));
    const ids = () => wrapper.findAll("tr[data-row-key]").map((v) => v.attributes("data-row-key"));
    expect(ids()).toEqual(["task", "new", "old"]);
    expect(q("backup-pages")?.textContent).toContain('{"n":2}');
    expect(message.success).not.toHaveBeenCalled();
    await refresh(status({ backups: [backup("newest"), ...old] }));
    expect(ids()).toEqual(["newest", "new", "old"]);
    expect(q("backup-pages")?.textContent).toContain('{"n":3}');
    expect(message.success).toHaveBeenCalledExactlyOnceWith("TXT_CODE_backupPage.backupDone");
  });

  it("reports a hidden new backup when the page was opened during its last step", async () => {
    await mountPage(closing([]));
    expect(wrapper.findAll("tr[data-row-key]")).toHaveLength(1);
    expect(q("backup-pages")?.textContent).toContain('{"n":0}');
    await refresh(status({ backups: [backup("newest")] }));
    expect(message.success).toHaveBeenCalledExactlyOnceWith("TXT_CODE_backupPage.backupDone");
  });

  it("reports a hidden new backup when its cancellation came too late", async () => {
    await mountPage(status({ task: task() }));
    const sent = deferred();
    mocks.cancel.mockReturnValue(sent.promise);
    await click("backup-cancel");
    await refresh(closing([backup("new"), backup("old")]));
    answer(status({ backups: [backup("newest"), backup("new"), backup("old")] }));
    sent.resolve({ value: { accepted: true } });
    await flushPromises();
    expect(message.info).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledExactlyOnceWith("TXT_CODE_backupPage.backupDone");
  });

  it("reports a backup that was in its last step when the page was opened", async () => {
    await mountPage(status({ task: task({ phase: "cleanup", cancellable: false }) }));
    await refresh(status());
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
  });

  it("reports a backup that ended while its cancellation was on the way", async () => {
    await mountPage(status({ task: task() }));
    const sent = deferred();
    mocks.cancel.mockReturnValue(sent.promise);
    await click("backup-cancel");
    const made = { backups: [backup("newest"), backup("new")] };
    await refresh(status({ ...made, task: task({ phase: "cleanup", cancellable: false }) }));
    answer(status(made));
    sent.resolve({ value: { accepted: true } });
    await flushPromises();
    expect(message.info).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
  });

  it("shows why the last backup failed, without raw errors", async () => {
    await mountPage(status());
    answer(status({ task: task() }));
    await click("backup-now");
    const lastFailure = { time: 5, reason: "fileUnreadable", file: "world/level.dat" };
    await refresh(status({ lastFailure }));
    expect(message.error).toHaveBeenCalled();
    expect(q("backup-last-failure")?.textContent).toContain("world/level.dat");
  });

  it.each(["backup", "restore", "delete"] as const)(
    "cancels a waiting %s without a question and says so",
    async (kind) => {
      await mountPage(status({ task: task({ kind, queued: true, ahead: 2 }) }));
      answer(status());
      await click("backup-cancel");
      expect(Modal.confirm).not.toHaveBeenCalled();
      expect(mocks.cancel).toHaveBeenCalled();
      expect(message.info).toHaveBeenCalledWith("TXT_CODE_backupPage.cancelled");
      expect(message.success).not.toHaveBeenCalled();
      expect(message.error).not.toHaveBeenCalled();

      // The next task is reported again.
      answer(status({ task: task() }));
      await click("backup-now");
      await refresh(status({ backups: [backup("newest")] }));
      expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
    }
  );

  it("asks before it cancels a running restore", async () => {
    let confirmed: () => void = () => {};
    vi.mocked(Modal.confirm).mockImplementation((options: any) => {
      confirmed = options.onOk;
      return undefined as any;
    });
    await mountPage(status({ task: task({ kind: "restore" }) }));
    await click("backup-cancel");
    expect(mocks.cancel).not.toHaveBeenCalled();
    // The restore needs a moment to end.
    confirmed();
    await flushPromises();
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
    expect(message.info).not.toHaveBeenCalled();
    const unfinished = { time: 1, backupId: "new", backupTime: 1, mode: "exact", items: [] } as const;
    await refresh(status({ unfinished: { ...unfinished, items: [] } }));
    expect(message.info).toHaveBeenCalledWith("TXT_CODE_backupPage.cancelled");
  });

  it("does not cancel anything when the restore ended behind the question", async () => {
    let confirmed: () => void = () => {};
    vi.mocked(Modal.confirm).mockImplementation((options: any) => {
      confirmed = options.onOk;
      return undefined as any;
    });
    await mountPage(status({ task: task({ kind: "restore" }) }));
    await click("backup-cancel");
    await refresh(status());
    confirmed();
    await flushPromises();
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.restoreDone");
  });

  it("reports success when the backup was done before it could be cancelled", async () => {
    await mountPage(status({ task: task() }));
    answer(status({ backups: [backup("newest"), backup("new")] }));
    await click("backup-cancel");
    expect(message.info).not.toHaveBeenCalled();
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.backupDone");
  });

  it("answers the refresh button", async () => {
    await mountPage(status());
    await click("backup-refresh");
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_fbde647e");
    answer(status({ storage: "unreachable" }));
    await click("backup-refresh");
    expect(message.error).toHaveBeenCalledWith("TXT_CODE_backupReason.storageUnreachable");
    mocks.status.mockRejectedValue(new Error("offline"));
    await click("backup-refresh");
    expect(message.error).toHaveBeenLastCalledWith(expect.stringContaining("offline"));
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  it("still reports the end when the cancel request is refused", async () => {
    await mountPage(status({ task: task({ kind: "restore" }) }));
    mocks.cancel.mockResolvedValue({ value: refuse("cannotCancel") });
    await click("backup-cancel");
    await refresh(status());
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_backupPage.restoreDone");
  });

  it("allows a backup at the limit only while leftovers can be freed", async () => {
    await mountPage(status({ usedBytes: 50 * GB }));
    expect(reason("backup-now")).toContain("limitReached");
    await refresh(status({ usedBytes: 50 * GB, leftover: true }));
    expect(reason("backup-now")).toBe("");
  });

  it("says that a task waits for the storage", async () => {
    await mountPage(status({ storage: "unreachable", task: task() }));
    expect(q("backup-task-text")?.textContent).toContain("backupPage.retrying");
  });

  it("shows a refusal and starts nothing", async () => {
    await mountPage(status());
    mocks.create.mockResolvedValue({ value: refuse("shuttingDown") });
    await click("backup-now");
    expect(message.error).toHaveBeenCalledWith("TXT_CODE_backupReason.shuttingDown");
  });

  it("reports a deletion although the node still has to read the list", async () => {
    await mountPage(status());
    answer(status({ task: task({ kind: "delete", backupId: "new", cancellable: false }) }));
    await click("backup-delete");
    expect(reason("backup-now")).toContain("deleteActive");
    await refresh(status({ backups: [backup("old")], usedBytes: 50 * GB, reading: true }));
    expect(message.success).toHaveBeenCalledWith("TXT_CODE_28190dbc");
    // Nothing waits for the reading, not even a backup at the old value of the space.
    for (const id of ["backup-now", "backup-browse", "backup-delete"]) {
      expect(reason(id), id).toBe("");
    }
    expect(q("backup-reading")).not.toBeNull();
    expect(message.error).not.toHaveBeenCalled();
    expect(q("backup-task-error")).toBeNull();
  });

  it("deletes one backup after a confirmation", async () => {
    await mountPage(status());
    await click("backup-delete");
    expect(Modal.confirm).toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledWith(
      expect.objectContaining({ params: { daemonId: "node", uuid: "inst", backupId: "new" } })
    );
  });
});

describe("unfinished restore", () => {
  const unfinished = {
    time: 1,
    backupId: "old",
    backupTime: 1,
    mode: "keep" as const,
    items: ["world"]
  };

  it("offers to restore the same again or to dismiss", async () => {
    await mountPage(status({ unfinished }));
    expect(q("backup-unfinished")).not.toBeNull();
    expect(reason("backup-now")).toContain("restoreUnfinished");
    await click("backup-dismiss");
    expect(mocks.dismiss).toHaveBeenCalled();

    await click("backup-retry");
    await click("restore-start");
    expect(mocks.restore).toHaveBeenCalledWith(
      expect.objectContaining({ data: { backupId: "old", mode: "keep", items: ["world"] } })
    );
  });

  it("can be dismissed without a storage, and says when the backup is gone", async () => {
    await mountPage(status({ unfinished, storage: "notConfigured" }));
    expect(q("backup-dismiss")).not.toBeNull();
    wrapper.unmount();
    await mountPage(status({ unfinished, backups: [backup("new")] }));
    expect(reason("backup-retry")).toContain("retryGone");
  });
});

describe("restoring", () => {
  it("can browse but not restore while the instance runs", async () => {
    mocks.instance.value.status = 3;
    await mountPage(status());
    expect(reason("backup-browse")).toBe("");
    await click("backup-browse");
    expect(q("picker-count")).not.toBeNull();
    expect(reason("restore-all")).toBe("TXT_CODE_backupReason.instanceRunning");
  });

  it("restores the selected items in the default mode", async () => {
    await mountPage(status({ diskLimitBytes: GB }));
    await click("backup-browse");
    expect(reason("restore-picked")).toContain("noItems");
    const box = document.querySelector<HTMLInputElement>('tr[data-row-key="world"] input')!;
    box.click();
    await flushPromises();
    await click("restore-picked");
    expect(q("restore-confirm")?.textContent).toContain("backupRestore.notSaved");
    expect(q("restore-what")?.textContent).toContain("backupRestore.some");
    expect(q("restore-what")?.textContent).toContain("world/");
    // The size of a selection is not known.
    expect(q("restore-disk-limit")).toBeNull();
    await click("restore-start");
    expect(mocks.restore).toHaveBeenCalledWith(
      expect.objectContaining({ data: { backupId: "new", mode: "exact", items: ["world"] } })
    );
  });

  it("warns about the disk limit without preventing the restore", async () => {
    await mountPage(status({ diskLimitBytes: GB }));
    await click("backup-browse");
    await click("restore-all");
    expect(q("restore-disk-limit")).not.toBeNull();
    await click("restore-start");
    expect(mocks.restore).toHaveBeenCalledWith(
      expect.objectContaining({ data: { backupId: "new", mode: "exact", items: [] } })
    );
  });

  it("without file management only the whole backup can be restored", async () => {
    mocks.isAdmin.value = false;
    mocks.settings.canFileManager = false;
    await mountPage(status());
    expect(q("backup-browse")).toBeNull();
    await click("backup-restore");
    expect(q("picker-count")).toBeNull();
    await click("restore-start");
    expect(mocks.files).not.toHaveBeenCalled();
    expect(mocks.restore).toHaveBeenCalled();
  });
});

describe("settings", () => {
  const saved = () => mocks.saveSettings.mock.calls[0][0].data;

  it("administrators change the limit and clear everything", async () => {
    await mountPage(status());
    await click("backup-settings");
    await click("backup-settings-save");
    expect(saved()).toEqual({ keep: 7, limitGb: 50, scope: { mode: "all", items: [] } });
    await click("backup-settings");
    await click("backup-clear");
    expect(mocks.clear).toHaveBeenCalled();
    const { content } = vi.mocked(Modal.confirm).mock.lastCall![0] as { content: string };
    expect(content).toContain("Survival");
    expect(content).toContain("2");
  });

  it("regular users send no limit and cannot clear", async () => {
    mocks.isAdmin.value = false;
    await mountPage(status());
    await click("backup-settings");
    expect(q("backup-clear")).toBeNull();
    await click("backup-settings-save");
    expect(saved()).not.toHaveProperty("limitGb");
    expect(saved()).toHaveProperty("scope");
  });

  it("the scope is locked and not sent while file management is disabled", async () => {
    mocks.isAdmin.value = false;
    mocks.settings.canFileManager = false;
    await mountPage(status());
    await click("backup-settings");
    expect(q("backup-scope-locked")).not.toBeNull();
    await click("backup-settings-save");
    expect(saved()).toEqual({ keep: 7 });
  });

  it("needs at least one item for a selection", async () => {
    await mountPage(status());
    await click("backup-settings");
    document
      .querySelector<HTMLInputElement>('[data-testid="backup-scope"] [value=include]')!
      .click();
    await flushPromises();
    expect(mocks.fileList).toHaveBeenCalledWith({
      params: expect.objectContaining({ target: "/", page: 0 })
    });
    await click("backup-settings-save");
    expect(mocks.saveSettings).not.toHaveBeenCalled();

    document.querySelector<HTMLInputElement>('tr[data-row-key="plugins"] input')!.click();
    await flushPromises();
    await click("backup-settings-save");
    expect(saved().scope).toEqual({ mode: "include", items: ["plugins"] });
  });

  it("says how many backups a lower number deletes", async () => {
    const settings = { scope: { mode: "all" as const, items: [] }, keep: 1, limitGb: 50 };
    await mountPage(status({ settings }));
    await click("backup-settings");
    expect(q("backup-surplus")?.textContent).toContain('{"n":2}');
  });
});
