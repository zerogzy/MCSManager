import { describe, expect, it, vi } from "vitest";

// Only the storage and the remote-service modules are mocked (they touch the disk
// or open connections at import time); validateUserName is the real one.
vi.mock("../../common/storage/sys_storage", () => ({
  default: {
    getStorage: () => ({
      store: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
      list: vi.fn(async () => []),
      load: vi.fn(async () => null)
    })
  }
}));
vi.mock("../remote_command", () => ({ default: class {} }));
vi.mock("../remote_service", () => ({
  default: { services: new Map(), getInstance: () => undefined }
}));
vi.mock("../../setting", () => ({ systemConfig: {} }));

import userSystem from "../user_service";

describe("UserSubsystem.validateUserName", () => {
  it.each([
    ["NUL (\\u0000)", "bad\u0000name"],
    ["unit separator (\\u001f), the last C0 control", "bad\u001fname"],
    ["DEL (\\u007f)", "bad\u007fname"],
    ["a leading control character", "\u0001name"],
    ["a trailing newline", "name\n"],
    ["a tab", "na\tme"]
  ])("rejects a name with %s", (_, name) => {
    expect(userSystem.validateUserName(name)).toBe(false);
  });

  it.each([
    ["\\u0080, a C1 control the old regex did not cover", "ok\u0080name"],
    ["\\u009f, the last C1 control", "ok\u009fname"],
    ["a space (\\u0020), the first character after the C0 range", "ok name"],
    ["~ (\\u007e), the character before DEL", "ok~name"],
    ["a Chinese name", "管理员"],
    ["a mixed Chinese and ASCII name", "服务器admin_01"],
    ["an emoji (a surrogate pair)", "user😀"]
  ])("accepts a name with %s", (_, name) => {
    expect(userSystem.validateUserName(name)).toBe(true);
  });

  it("rejects exactly U+0000-U+001F and U+007F among all UTF-16 code units", () => {
    // The set the old /[\u0000-\u001f\u007f]/ check rejected.
    const expected = [...Array.from({ length: 0x20 }, (_, i) => i), 0x7f];
    const rejected: number[] = [];
    for (let code = 0; code <= 0xffff; code++) {
      if (!userSystem.validateUserName(`a${String.fromCharCode(code)}b`)) rejected.push(code);
    }
    expect(rejected).toEqual(expected);
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["too long", "a".repeat(65)],
    ["not a string", undefined]
  ])("still rejects a %s name", (_, name) => {
    expect(userSystem.validateUserName(name as any)).toBe(false);
  });
});
