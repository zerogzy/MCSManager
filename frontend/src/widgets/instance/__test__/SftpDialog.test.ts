// @vitest-environment jsdom
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  details: vi.fn(),
  generate: vi.fn(),
  disable: vi.fn()
}));

vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("@/tools/validator", () => ({ reportErrorMsg: vi.fn() }));
vi.mock("@/services/apis/fileManager", () => ({
  getSftpDetails: () => ({ execute: api.details })
}));
vi.mock("@/services/apis/user", () => ({
  generateSftpPassword: () => ({ execute: api.generate }),
  disableSftpPassword: () => ({ execute: api.disable })
}));

import { Modal } from "ant-design-vue";
import SftpDialog from "../dialogs/SftpDialog.vue";

const FINGERPRINT = "SHA256:8l391R2yhe1Ttx4d4+QAZh9j5MjMgG3eQpSwr9P9nGs";
const WINSCP_FP = "ssh-ed25519-8l391R2yhe1Ttx4d4-QAZh9j5MjMgG3eQpSwr9P9nGs";
const SITE = "a1b2c3d4%40sftp.example.com%3A24446";

const details = (overrides: Record<string, unknown> = {}) => ({
  host: "sftp.example.com",
  port: 24446,
  account: "a1b2c3d4",
  fingerprint: FINGERPRINT,
  listenError: "",
  password: { active: false, createdAt: 0 },
  ...overrides
});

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

let wrapper: VueWrapper<any>;

async function mountAndOpen() {
  wrapper = mount(SftpDialog, {
    props: { instanceId: "a1b2c3d4000000000000000000000001", daemonId: "node-1" },
    attachTo: document.body
  });
  await wrapper.vm.open();
  await flushPromises();
}

const q = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;

beforeEach(() => {
  vi.clearAllMocks();
  api.details.mockResolvedValue({ value: details() });
  api.generate.mockResolvedValue({
    value: { password: "Abcdefghijkmnpqrstuvwxyz", createdAt: 1_900_000_000_000 }
  });
});

afterEach(() => {
  wrapper?.unmount();
  document.body.innerHTML = "";
});

describe("SftpDialog", () => {
  it("shows host, port and account but not the host key fingerprint", async () => {
    await mountAndOpen();
    expect(q("sftp-host")?.textContent).toBe("sftp.example.com");
    expect(q("sftp-port")?.textContent).toBe("24446");
    expect(q("sftp-account")?.textContent).toBe("a1b2c3d4");
    expect(document.body.textContent).not.toContain(FINGERPRINT);
  });

  it("without a password offers only generation, no WinSCP button", async () => {
    await mountAndOpen();
    expect(q("sftp-generate")).not.toBeNull();
    expect(q("sftp-winscp")).toBeNull();
    expect(q("sftp-reset")).toBeNull();
    expect(q("sftp-disable")).toBeNull();
  });

  it("shows a freshly generated password and a WinSCP link that saves the site", async () => {
    await mountAndOpen();
    api.details.mockResolvedValue({
      value: details({ password: { active: true, createdAt: 1_900_000_000_000 } })
    });
    q("sftp-generate")!.click();
    await flushPromises();
    expect(q("sftp-password")?.textContent).toBe("Abcdefghijkmnpqrstuvwxyz");
    expect(q("sftp-created-at")?.textContent).toContain("TXT_CODE_sftp.createdAt");
    expect((q("sftp-winscp") as HTMLAnchorElement).getAttribute("href")).toBe(
      `winscp-sftp:a1b2c3d4:Abcdefghijkmnpqrstuvwxyz;fingerprint=${WINSCP_FP};x-name=${SITE}@sftp.example.com:24446/;save`
    );
  });

  it("after reopening hides the password and the WinSCP link opens the saved site", async () => {
    api.details.mockResolvedValue({
      value: details({ password: { active: true, createdAt: 1_900_000_000_000 } })
    });
    await mountAndOpen();
    expect(q("sftp-password")).toBeNull();
    expect(q("sftp-password-hidden")).not.toBeNull();
    expect((q("sftp-winscp") as HTMLAnchorElement).getAttribute("href")).toBe(
      "winscp-sftp:a1b2c3d4@sftp.example.com:24446/"
    );
    expect(q("sftp-reset")).not.toBeNull();
    expect(q("sftp-disable")).not.toBeNull();
    expect(q("sftp-generate")).toBeNull();
  });

  it("puts no text next to the WinSCP button", async () => {
    api.details.mockResolvedValue({
      value: details({ password: { active: true, createdAt: 1_900_000_000_000 } })
    });
    await mountAndOpen();
    const launch = q("sftp-winscp")!.parentElement!;
    expect(launch.children.length).toBe(1);
    expect(launch.textContent?.trim()).toBe("TXT_CODE_sftp.openWinscp");
  });

  it("opens the reset and disable confirmations over the dialog body", async () => {
    api.details.mockResolvedValue({
      value: details({ password: { active: true, createdAt: 1_900_000_000_000 } })
    });
    const confirm = vi.spyOn(Modal, "confirm").mockReturnValue({} as any);
    await mountAndOpen();
    const body = document.querySelector(".sftp-dialog") as HTMLElement;
    body.getBoundingClientRect = () => ({ top: 150 }) as DOMRect;
    (q("sftp-reset") as HTMLElement).click();
    (q("sftp-disable") as HTMLElement).click();
    expect(confirm.mock.calls.map((c) => (c[0] as any).style)).toEqual([
      { top: "150px" },
      { top: "150px" }
    ]);
    confirm.mockRestore();
  });
});
