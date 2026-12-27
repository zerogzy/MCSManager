// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  test: vi.fn(),
  clear: vi.fn(),
  setting: vi.fn()
}));

vi.mock("@/lang/i18n", async () => {
  const { default: texts } = await import("../../../../../languages/zh_CN.json");
  return {
    t: (key: string, params: Record<string, unknown> = {}) =>
      (texts as Record<string, string>)[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
  };
});
vi.mock("@/services/apis", () => ({ setSettingInfo: () => ({ execute: mocks.setting }) }));
vi.mock("@/services/apis/backup", () => ({
  backupStorage: () => ({ execute: mocks.read }),
  saveBackupStorage: () => ({ execute: mocks.save }),
  testBackupStorage: () => ({ execute: mocks.test }),
  clearBackupStorage: () => ({ execute: mocks.clear })
}));

import { message, Modal } from "ant-design-vue";
import BackupSettings from "../BackupSettings.vue";

const STORED = {
  endpoint: "https://s3.example.com",
  bucket: "backups",
  prefix: "mcsm",
  accessKey: "key",
  secretSet: true
};
const node = (name: string, result: string) => ({ daemonId: name, name, result });
const OK = node("主节点", "ok");
const FAILED = node("香港节点", "unreachable");
const OFFLINE = node("备用节点", "offline");
const FIVE = ["A", "B", "C", "D", "E"];

const TYPES = ["success", "warning", "error", "loading"] as const;
/** All messages so far, in order. */
const shown = () =>
  TYPES.flatMap((type) =>
    vi.mocked(message[type]).mock.calls.map((call, i) => ({
      type,
      order: vi.mocked(message[type]).mock.invocationCallOrder[i],
      ...(call[0] as unknown as { content: string; key: string; duration: number })
    }))
  ).sort((a, b) => a.order - b.order);

let wrapper: VueWrapper<any>;
const byId = (id: string) => wrapper.get(`[data-testid="${id}"]`);
const press = async (id: string) => {
  await byId(id).trigger("click");
  await flushPromises();
};
const mountSettings = async (stored: object = STORED) => {
  mocks.read.mockResolvedValue({ value: stored });
  wrapper = mount(BackupSettings, { props: { allowUserBackup: false } });
  await flushPromises();
};

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: () => ({ matches: false, addListener: vi.fn(), removeListener: vi.fn() })
  });
});
beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({ value: [OK] });
  mocks.test.mockResolvedValue({ value: [OK] });
  mocks.clear.mockResolvedValue({ value: true });
  mocks.setting.mockResolvedValue({ value: "OK" });
  for (const type of TYPES) vi.spyOn(message, type).mockReturnValue(undefined as any);
  vi.spyOn(message, "destroy").mockReturnValue(undefined as any);
  vi.spyOn(Modal, "confirm").mockReturnValue(undefined as any);
});
afterEach(() => {
  wrapper?.unmount();
  vi.restoreAllMocks();
});

it("never shows the stored key and says that empty keeps it", async () => {
  await mountSettings();
  const secret = byId("storage-secret-key").element as HTMLInputElement;
  expect(secret.value).toBe("");
  expect(secret.placeholder).toContain("留空表示不修改");
  await press("storage-save");
  expect(Modal.confirm).not.toHaveBeenCalled();
  expect(mocks.save.mock.calls[0][0].data).toEqual({
    endpoint: STORED.endpoint,
    bucket: "backups",
    prefix: "mcsm",
    accessKey: "key",
    secretKey: ""
  });
});

it.each([
  ["success", "连接成功", [OK, node("B", "ok")]],
  ["error", "连接失败：香港节点（无法连接备份存储）", [OK, FAILED]],
  [
    "error",
    "连接失败：香港节点（无法连接备份存储）、备用节点（节点离线）",
    [OK, OFFLINE, FAILED]
  ],
  [
    "error",
    "连接失败：A（备份存储拒绝访问）、B（备份存储拒绝访问）、C（备份存储拒绝访问）等 5 个节点",
    FIVE.map((name) => node(name, "denied"))
  ],
  ["warning", "连接成功，备用节点离线，没有测试", [OK, OFFLINE]],
  [
    "warning",
    "连接成功，A、B、C等 5 个节点离线，没有测试",
    [OK, ...FIVE.map((name) => node(name, "offline"))]
  ],
  ["warning", "节点全部离线，没有可以测试的节点", [OFFLINE]],
  ["warning", "没有可以测试的节点", []]
])("a test ends with one message: %s %s", async (type, content, results) => {
  mocks.test.mockResolvedValue({ value: results });
  await mountSettings();
  const before = wrapper.text();
  await press("storage-test");
  const [loading, result, ...others] = shown();
  expect(loading).toMatchObject({ type: "loading", content: "正在测试连接…", duration: 0 });
  // The same key replaces the first message.
  expect(result).toMatchObject({ type, content, key: loading.key });
  expect(result.duration).toBeGreaterThan(type === "success" ? 0 : 5);
  expect(others).toEqual([]);
  expect(mocks.save).not.toHaveBeenCalled();
  expect(wrapper.text()).toBe(before);
});

it.each([
  ["success", "保存成功", [OK]],
  ["warning", "已保存，但香港节点连不上（无法连接备份存储）", [OK, FAILED]],
  [
    "warning",
    "已保存，但A（存储桶不存在）、B（检查失败）连不上",
    [node("A", "noBucket"), node("B", "failed")]
  ],
  ["warning", "已保存，但备用节点离线，没有测试", [OK, OFFLINE]],
  ["warning", "已保存，但没有可以测试的节点", []]
])("saving ends with one message: %s %s", async (type, content, results) => {
  mocks.save.mockResolvedValue({ value: results });
  await mountSettings();
  await press("storage-save");
  expect(shown()).toHaveLength(1);
  expect(shown()[0]).toMatchObject({ type, content });
});

it("removes the waiting message when the request itself fails", async () => {
  mocks.test.mockRejectedValue(new Error("no"));
  await mountSettings();
  await press("storage-test");
  expect(message.destroy).toHaveBeenCalledWith(shown()[0].key);
});

it("asks before the bucket or folder changes, not for the address or keys", async () => {
  await mountSettings();
  await byId("storage-endpoint").setValue("http://192.168.1.10:9000");
  await press("storage-save");
  expect(mocks.save).toHaveBeenCalledTimes(1);

  await byId("storage-bucket").setValue("other");
  await press("storage-save");
  expect(mocks.save).toHaveBeenCalledTimes(1);
  const { onOk } = vi.mocked(Modal.confirm).mock.calls[0][0] as { onOk: () => void };
  onOk();
  await flushPromises();
  expect(mocks.save).toHaveBeenCalledTimes(2);
});

it("needs all fields and a key for a first configuration", async () => {
  await mountSettings({ endpoint: "", bucket: "", prefix: "", accessKey: "", secretSet: false });
  expect(wrapper.find('[data-testid="storage-clear"]').exists()).toBe(false);
  await byId("storage-endpoint").setValue("https://s3");
  await byId("storage-bucket").setValue("b");
  await byId("storage-access-key").setValue("k");
  expect(byId("storage-save").attributes("disabled")).toBeDefined();
  await byId("storage-secret-key").setValue("s");
  expect(byId("storage-save").attributes("disabled")).toBeUndefined();
  await byId("storage-bucket").setValue("c");
  await press("storage-save");
  expect(Modal.confirm).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalled();
});

it("clears after a confirmation", async () => {
  await mountSettings();
  await press("storage-clear");
  expect(mocks.clear).not.toHaveBeenCalled();
  (vi.mocked(Modal.confirm).mock.calls[0][0] as { onOk: () => void }).onOk();
  await flushPromises();
  expect(mocks.clear).toHaveBeenCalled();
});

it("saves the switch alone and only shows it when saved", async () => {
  await mountSettings();
  await press("allow-user-backup");
  expect(mocks.setting).toHaveBeenCalledWith(
    expect.objectContaining({ data: { allowUserBackup: true } })
  );
  expect(wrapper.emitted("update:allowUserBackup")).toEqual([[true]]);

  mocks.setting.mockRejectedValue(new Error("no"));
  await press("allow-user-backup");
  expect(wrapper.emitted("update:allowUserBackup")).toHaveLength(1);
});
