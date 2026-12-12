import { describe, expect, it } from "vitest";
import {
  buildWinscpLink,
  sftpAddressError,
  sftpPortError,
  winscpFingerprint,
  winscpSiteName
} from "../sftp";

describe("sftpAddressError", () => {
  it.each([
    "",
    "  ",
    "sftp.example.com",
    "43.123.211.12",
    "localhost",
    "2001:db8::1",
    "[2001:db8::1]"
  ])("accepts %j", (value) => {
    expect(sftpAddressError(value)).toBeUndefined();
  });

  it.each(["frp.example.com:35012", "1.2.3.4:22", "[::1]:22"])("flags a port in %j", (value) => {
    expect(sftpAddressError(value)).toBe("TXT_CODE_sftp.addressHasPort");
  });

  it.each([
    "sftp://node.example.com",
    "a.com/x",
    "a.com\\x",
    "a b",
    "u@a.com",
    "-a.com",
    "node_1.com"
  ])("rejects %j", (value) => {
    expect(sftpAddressError(value)).toBe("TXT_CODE_sftp.addressInvalid");
  });
});

describe("sftpPortError", () => {
  it.each([1, "22", 24446, 65535])("accepts %j", (value) => {
    expect(sftpPortError(value)).toBeUndefined();
  });
  it.each([0, 65536, 70000, "", "abc", "22.5", -1])("rejects %j", (value) => {
    expect(sftpPortError(value)).toBe("TXT_CODE_sftp.invalidPort");
  });
});

describe("winscpFingerprint", () => {
  it("turns the OpenSSH SHA256 fingerprint into WinSCP's base64url form", () => {
    expect(winscpFingerprint("SHA256:8l391R2yhe1Ttx4d4+QAZh9j5MjMgG3eQpSwr9P9nGs")).toBe(
      "ssh-ed25519-8l391R2yhe1Ttx4d4-QAZh9j5MjMgG3eQpSwr9P9nGs"
    );
    expect(winscpFingerprint("SHA256:ab/cd+ef==")).toBe("ssh-ed25519-ab_cd-ef");
    expect(winscpFingerprint("")).toBe("");
  });
});

describe("winscpSiteName", () => {
  it("replaces the WinSCP folder separator and drops control characters", () => {
    expect(winscpSiteName("生存服/测试")).toBe("生存服-测试");
    expect(winscpSiteName(" a\u0007b\n ")).toBe("ab");
    expect(winscpSiteName("生存 服 [1.20] #2")).toBe("生存 服 [1.20] #2");
  });
});

describe("WinSCP link", () => {
  const base = {
    host: "sftp.example.com",
    port: 24446,
    account: "a1b2c3d4",
    fingerprint: "SHA256:8l391R2yhe1Ttx4d4+QAZh9j5MjMgG3eQpSwr9P9nGs",
    instanceName: "生存服"
  };
  const FP = "ssh-ed25519-8l391R2yhe1Ttx4d4-QAZh9j5MjMgG3eQpSwr9P9nGs";
  const NAME = "%E7%94%9F%E5%AD%98%E6%9C%8D";
  const password = "Pw24charsAbcdefgh23456789";

  it("with the password: saves a site named after the instance", () => {
    expect(buildWinscpLink({ ...base, password })).toBe(
      `winscp-sftp:a1b2c3d4:${password};fingerprint=${FP};x-name=${NAME}@sftp.example.com:24446/;save`
    );
  });

  it("without the password: connects directly and never saves", () => {
    expect(buildWinscpLink(base)).toBe(
      `winscp-sftp:a1b2c3d4;fingerprint=${FP};x-name=${NAME}@sftp.example.com:24446/`
    );
  });

  it("omits the site name when the instance name is empty", () => {
    expect(buildWinscpLink({ ...base, instanceName: " " })).toBe(
      `winscp-sftp:a1b2c3d4;fingerprint=${FP}@sftp.example.com:24446/`
    );
  });

  it("brackets IPv6 hosts", () => {
    expect(buildWinscpLink({ ...base, host: "2001:db8::1" })).toContain("@[2001:db8::1]:24446/");
  });

  it("is not rewritten when a browser normalizes it (WHATWG URL rules)", () => {
    const links = [
      buildWinscpLink({ ...base, password }),
      buildWinscpLink(base),
      buildWinscpLink({ ...base, instanceName: "生存 服 [1.20] #2", password }),
      buildWinscpLink({ ...base, host: "2001:db8::1", instanceName: "a/b c" })
    ];
    for (const link of links) {
      expect(new URL(link).href).toBe(link);
    }
    // Why "//" is not used: browsers percent-encode ";" and "=" in the userinfo,
    // so WinSCP would read the parameters as part of the user name / password.
    const withSlashes = `winscp-sftp://a1b2c3d4:${password};x-name=${NAME}@sftp.example.com:24446/;save`;
    expect(new URL(withSlashes).href).not.toBe(withSlashes);
  });
});
