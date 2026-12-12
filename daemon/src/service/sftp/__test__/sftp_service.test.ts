import { describe, expect, it, vi } from "vitest";
import { mockGlobalConfig, mockInstanceSystem } from "../../../../test/harness/mocks";

vi.mock("../../log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});
vi.mock("../../../entity/config", () => mockGlobalConfig({ sftpPort: 24446, ip: "" }));
vi.mock("../../system_instance", () => mockInstanceSystem([]));
vi.mock("../../file_router_service", () => ({ getFileManager: vi.fn() }));
vi.mock("../../../tools/file_ownership", () => ({ syncInstancePathOwnership: vi.fn() }));

import { sftpService } from "../index";

function fakeSocket(connected = true) {
  const handlers: Record<string, () => void> = {};
  return {
    connected,
    emit: vi.fn(),
    once: vi.fn((event: string, fn: () => void) => (handlers[event] = fn)),
    disconnect: () => handlers.disconnect?.()
  };
}

const summary: any = { userUuid: "u", instanceUuid: "i", uploads: 1 };

describe("sftp service: session summaries to panel sockets", () => {
  it("sends summaries to every remembered, connected panel socket", () => {
    const a = fakeSocket();
    const b = fakeSocket();
    sftpService.rememberPanelSocket(a as any);
    sftpService.rememberPanelSocket(a as any); // remembered once
    sftpService.rememberPanelSocket(b as any);
    (sftpService as any).emitSummary(summary);
    expect(a.emit).toHaveBeenCalledTimes(1);
    expect(a.emit.mock.calls[0][0]).toBe("sftp/session_summary");
    expect(a.emit.mock.calls[0][1]).toMatchObject({
      status: 200,
      event: "sftp/session_summary",
      data: summary
    });
    expect(b.emit).toHaveBeenCalledTimes(1);
  });

  it("forgets sockets on disconnect", () => {
    const c = fakeSocket();
    sftpService.rememberPanelSocket(c as any);
    c.disconnect();
    (sftpService as any).emitSummary(summary);
    expect(c.emit).not.toHaveBeenCalled();
  });

  it("skips sockets that are no longer connected", () => {
    const d = fakeSocket(false);
    sftpService.rememberPanelSocket(d as any);
    (sftpService as any).emitSummary(summary);
    expect(d.emit).not.toHaveBeenCalled();
  });
});
