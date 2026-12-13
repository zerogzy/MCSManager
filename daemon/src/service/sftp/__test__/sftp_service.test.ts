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

describe("sftp service: no panel for the grace period (harden-sftp-server D6)", () => {
  it("stops SFTP 3 minutes after the last panel socket is gone, unless a panel syncs", async () => {
    vi.useFakeTimers();
    try {
      const { SftpPanelPresence, SFTP_PANEL_GRACE_MS } = await import("../panel_presence");
      expect(SFTP_PANEL_GRACE_MS).toBe(3 * 60 * 1000);
      const lost = vi.fn();
      const presence = new SftpPanelPresence(lost);
      const a = fakeSocket();
      const b = fakeSocket();
      presence.synced(a as any);
      presence.synced(b as any);
      a.disconnect();
      vi.advanceTimersByTime(SFTP_PANEL_GRACE_MS + 1);
      expect(lost).not.toHaveBeenCalled(); // b is still there
      b.disconnect();
      vi.advanceTimersByTime(SFTP_PANEL_GRACE_MS - 1000);
      // A panel reconnects and syncs within the grace period: nothing happens.
      const c = fakeSocket();
      presence.synced(c as any);
      vi.advanceTimersByTime(SFTP_PANEL_GRACE_MS * 2);
      expect(lost).not.toHaveBeenCalled();
      c.disconnect();
      expect(presence.waiting()).toBe(true);
      vi.advanceTimersByTime(SFTP_PANEL_GRACE_MS);
      expect(lost).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("disables the store and closes sessions when the grace period ends", () => {
    sftpService.store.applySync({
      enabled: true,
      entitlements: [{ userUuid: "u1", userName: "a", allInstances: true, instanceUuids: [] }]
    });
    const close = vi.fn();
    sftpService.store.registerSession({
      identity: {
        userUuid: "u1",
        userName: "a",
        instanceUuid: "x",
        passwordHash: Buffer.alloc(32)
      },
      close
    });
    (sftpService as any).stopWithoutPanel();
    expect(sftpService.store.isEnabled()).toBe(false);
    expect(close).toHaveBeenCalled();
  });
});
