// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  details: vi.fn(),
  generate: vi.fn(),
  disable: vi.fn()
}));
const ui = vi.hoisted(() => ({
  warning: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  confirm: vi.fn(),
  reportErrorMsg: vi.fn()
}));

vi.mock("@/lang/i18n", () => ({
  t: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key
}));
vi.mock("ant-design-vue", () => ({
  message: { warning: ui.warning, success: ui.success, error: ui.error },
  Modal: { confirm: ui.confirm }
}));
vi.mock("@/tools/validator", () => ({ reportErrorMsg: ui.reportErrorMsg }));
vi.mock("@/services/apis/fileManager", () => ({
  getSftpDetails: () => ({ execute: api.details })
}));
vi.mock("@/services/apis/user", () => ({
  generateSftpPassword: () => ({ execute: api.generate }),
  disableSftpPassword: () => ({ execute: api.disable })
}));

import { canShowSftpButton, confirmOverDialog, useSftp } from "../useSftp";

const DETAILS = (password = { active: false, createdAt: 0 }, listenError = "") => ({
  host: "sftp.example.com",
  port: 24446,
  account: "a1b2c3d4",
  fingerprint: "SHA256:x",
  listenError,
  password
});

beforeEach(() => {
  vi.clearAllMocks();
  api.details.mockImplementation(async () => ({ value: DETAILS() }));
  api.generate.mockImplementation(async () => ({ value: { password: "Pw-1", createdAt: 123 } }));
  api.disable.mockImplementation(async () => ({ value: true }));
});

describe("canShowSftpButton", () => {
  it.each([
    [true, {}, "inst", true],
    [true, { canFileManager: false, canSftp: false }, "inst", true],
    [false, { canFileManager: true, canSftp: true }, "inst", true],
    [false, { canFileManager: true, canSftp: false }, "inst", false],
    [false, { canFileManager: false, canSftp: true }, "inst", false],
    [true, {}, "global0001", false],
    [true, {}, undefined, false]
  ])("admin=%s settings=%j instance=%s -> %s", (isAdmin, settings, instance, expected) => {
    expect(canShowSftpButton(isAdmin as boolean, settings as any, instance as any)).toBe(expected);
  });
});

describe("useSftp", () => {
  it("shows the missing-address warning toast and opens no dialog", async () => {
    api.details.mockRejectedValue(new Error("SFTP_ADDRESS_NOT_SET: ..."));
    const { state, openDialog } = useSftp("inst", "node");
    await openDialog();
    expect(ui.warning).toHaveBeenCalledWith("TXT_CODE_sftp.addressNotSet");
    expect(state.open).toBe(false);
    expect(ui.reportErrorMsg).not.toHaveBeenCalled();
  });

  it("reports other errors without opening the dialog", async () => {
    api.details.mockRejectedValue(new Error("node offline"));
    const { state, openDialog } = useSftp("inst", "node");
    await openDialog();
    expect(ui.reportErrorMsg).toHaveBeenCalledWith("node offline");
    expect(state.open).toBe(false);
  });

  it("opens the dialog and reports a listener error naming the port", async () => {
    api.details.mockImplementation(async () => ({
      value: DETAILS({ active: true, createdAt: 1 }, "SFTP port 24446 is already in use")
    }));
    const { state, openDialog } = useSftp("inst", "node");
    await openDialog();
    expect(state.open).toBe(true);
    expect(ui.error).toHaveBeenCalledWith('TXT_CODE_sftp.listenError {"port":24446}');
  });

  it("shows the generated password once: closing and reopening hides it", async () => {
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    expect(sftp.state.open).toBe(true);
    api.details.mockImplementation(async () => ({
      value: DETAILS({ active: true, createdAt: 123 })
    }));
    await sftp.generatePassword();
    expect(sftp.state.password).toBe("Pw-1");
    expect(sftp.state.details?.password).toEqual({ active: true, createdAt: 123 });
    expect(ui.success).toHaveBeenCalledWith("TXT_CODE_sftp.passwordGenerated");
    expect(ui.error).not.toHaveBeenCalled();
    sftp.closeDialog();
    expect(sftp.state.password).toBe("");
    await sftp.openDialog();
    expect(sftp.state.password).toBe("");
    expect(sftp.state.details?.password.active).toBe(true);
  });

  it("reports a listener error right after the first password is generated", async () => {
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    api.details.mockImplementation(async () => ({
      value: DETAILS({ active: true, createdAt: 123 }, "SFTP port 24446 is already in use")
    }));
    await sftp.generatePassword();
    expect(sftp.state.password).toBe("Pw-1");
    expect(ui.error).toHaveBeenCalledWith('TXT_CODE_sftp.listenError {"port":24446}');
  });

  it("reset asks first and changes nothing unless confirmed", async () => {
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    sftp.resetPassword();
    expect(ui.confirm).toHaveBeenCalledTimes(1);
    expect(ui.confirm.mock.calls[0][0].content).toBe("TXT_CODE_sftp.resetContent");
    expect(api.generate).not.toHaveBeenCalled();
    await ui.confirm.mock.calls[0][0].onOk();
    expect(api.generate).toHaveBeenCalledTimes(1);
    expect(ui.success).toHaveBeenCalledWith("TXT_CODE_sftp.passwordReset");
  });

  it("warns about nodes the change has not reached yet", async () => {
    api.generate.mockImplementation(async () => ({
      value: { password: "Pw-1", createdAt: 123, unsyncedNodes: ["Survival", "10.0.0.2:24444"] }
    }));
    api.disable.mockImplementation(async () => ({ value: { unsyncedNodes: ["Survival"] } }));
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    await sftp.generatePassword();
    expect(ui.warning).toHaveBeenCalledWith(
      'TXT_CODE_sftp.unsyncedNodes {"nodes":"Survival, 10.0.0.2:24444"}',
      8
    );
    sftp.disablePassword();
    await ui.confirm.mock.calls[0][0].onOk();
    expect(ui.warning).toHaveBeenLastCalledWith(
      'TXT_CODE_sftp.unsyncedNodes {"nodes":"Survival"}',
      8
    );
  });

  it("shows no warning when every node was reached", async () => {
    api.generate.mockImplementation(async () => ({
      value: { password: "Pw-1", createdAt: 123, unsyncedNodes: [] }
    }));
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    await sftp.generatePassword();
    expect(ui.warning).not.toHaveBeenCalled();
  });

  it("disable asks first, then clears the password", async () => {
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    await sftp.generatePassword();
    sftp.disablePassword();
    expect(api.disable).not.toHaveBeenCalled();
    await ui.confirm.mock.calls[0][0].onOk();
    expect(api.disable).toHaveBeenCalled();
    expect(sftp.state.password).toBe("");
    expect(sftp.state.details?.password).toEqual({ active: false, createdAt: 0 });
    expect(ui.success).toHaveBeenCalledWith("TXT_CODE_sftp.passwordDisabled");
  });
});

describe("confirmation position", () => {
  const anchorAt = (top: number) => {
    const el = document.createElement("div");
    el.getBoundingClientRect = () => ({ top }) as DOMRect;
    return el;
  };

  it("opens at the top of the dialog body", () => {
    expect(confirmOverDialog(anchorAt(212.6))).toEqual({ style: { top: "213px" } });
    expect(confirmOverDialog(anchorAt(-5))).toEqual({ style: { top: "0px" } });
  });

  it("keeps the default position without the element", () => {
    expect(confirmOverDialog(null)).toEqual({});
    expect(confirmOverDialog()).toEqual({});
  });

  it("reset and disable pass the offset and keep their texts and buttons", async () => {
    const sftp = useSftp("inst", "node");
    await sftp.openDialog();
    sftp.resetPassword(anchorAt(180));
    sftp.disablePassword(anchorAt(180));
    const [reset, disable] = ui.confirm.mock.calls.map((c) => c[0]);
    expect(reset).toMatchObject({
      style: { top: "180px" },
      title: "TXT_CODE_sftp.resetTitle",
      okText: "TXT_CODE_sftp.reset"
    });
    expect(disable).toMatchObject({
      style: { top: "180px" },
      title: "TXT_CODE_sftp.disableTitle",
      okText: "TXT_CODE_sftp.disable",
      okType: "danger"
    });
    sftp.resetPassword();
    expect(ui.confirm.mock.calls[2][0].style).toBeUndefined();
  });
});
