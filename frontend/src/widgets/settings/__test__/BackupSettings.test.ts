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

vi.mock("@/lang/i18n", () => ({ t: (key: string) => key }));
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
const RESULTS = [
  { daemonId: "a", name: "Node A", result: "ok" },
  { daemonId: "b", name: "Node B", result: "denied" },
  { daemonId: "c", name: "Node C", result: "offline" }
];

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
  mocks.save.mockResolvedValue({ value: RESULTS });
  mocks.test.mockResolvedValue({ value: RESULTS });
  mocks.clear.mockResolvedValue({ value: true });
  mocks.setting.mockResolvedValue({ value: "OK" });
  vi.spyOn(message, "success").mockReturnValue(undefined as any);
  vi.spyOn(message, "error").mockReturnValue(undefined as any);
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
  expect(secret.placeholder).toContain("secretKept");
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

it("shows the result of every node", async () => {
  await mountSettings();
  await press("storage-test");
  expect(mocks.save).not.toHaveBeenCalled();
  const text = byId("storage-results").text();
  expect(text).toMatch(/Node A.*connected.*Node B.*storageDenied.*Node C.*nodeOffline/);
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
