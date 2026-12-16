import { describe, expect, it } from "vitest";
import { normalizeSftpAddress } from "../address";

describe("normalizeSftpAddress", () => {
  it.each([
    [undefined, ""],
    ["", ""],
    ["   ", ""],
    ["sftp.example.com", "sftp.example.com"],
    [" node-1.example.com ", "node-1.example.com"],
    ["mcsmanager.com.", "mcsmanager.com."],
    ["43.123.211.12", "43.123.211.12"],
    ["localhost", "localhost"],
    ["2001:db8::1", "2001:db8::1"],
    ["[2001:db8::1]", "2001:db8::1"]
  ])("accepts %j -> %j", (input, expected) => {
    expect(normalizeSftpAddress(input)).toBe(expected);
  });

  it.each(["frp.example.com:35012", "1.2.3.4:22", "[2001:db8::1]:22"])(
    "rejects %s as having a port",
    (input) => {
      expect(() => normalizeSftpAddress(input)).toThrow(/TXT_CODE_sftp.addressHasPort|port/i);
    }
  );

  it.each([
    "sftp://node.example.com",
    "node.example.com/path",
    "node.example.com\\path",
    "node example.com",
    "user@node.example.com",
    "-bad.example.com",
    "a".repeat(254),
    "node_1.example.com",
    123
  ])("rejects %j", (input) => {
    expect(() => normalizeSftpAddress(input)).toThrow();
  });
});
