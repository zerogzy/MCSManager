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
  it("is account@host:port, with IPv6 hosts bracketed", () => {
    expect(winscpSiteName({ account: "a1b2c3d4", host: "sftp.example.com", port: 24446 })).toBe(
      "a1b2c3d4@sftp.example.com:24446"
    );
    expect(winscpSiteName({ account: "a1b2c3d4", host: "2001:db8::1", port: 24446 })).toBe(
      "a1b2c3d4@[2001:db8::1]:24446"
    );
  });
});

describe("WinSCP link", () => {
  const base = {
    host: "sftp.example.com",
    port: 24446,
    account: "a1b2c3d4",
    fingerprint: "SHA256:8l391R2yhe1Ttx4d4+QAZh9j5MjMgG3eQpSwr9P9nGs"
  };
  const v6 = { ...base, host: "2001:db8::1" };
  const FP = "ssh-ed25519-8l391R2yhe1Ttx4d4-QAZh9j5MjMgG3eQpSwr9P9nGs";
  const password = "Pw24charsAbcdefgh23456789";

  it("with the password: saves the site account@host:port", () => {
    expect(buildWinscpLink({ ...base, password })).toBe(
      `winscp-sftp:a1b2c3d4:${password};fingerprint=${FP};x-name=a1b2c3d4%40sftp.example.com%3A24446@sftp.example.com:24446/;save`
    );
    expect(buildWinscpLink({ ...v6, password })).toBe(
      `winscp-sftp:a1b2c3d4:${password};fingerprint=${FP};x-name=a1b2c3d4%40%5B2001%3Adb8%3A%3A1%5D%3A24446@[2001:db8::1]:24446/;save`
    );
  });

  it("without the password: names the saved site and carries no parameters", () => {
    expect(buildWinscpLink(base)).toBe("winscp-sftp:a1b2c3d4@sftp.example.com:24446/");
    expect(buildWinscpLink(v6)).toBe("winscp-sftp:a1b2c3d4@[2001:db8::1]:24446/");
    expect(buildWinscpLink(base)).not.toMatch(/[;?#]/);
  });

  it("names the site the saving link saved", () => {
    const saving = buildWinscpLink({ ...base, password });
    const name = decodeURIComponent(saving.match(/;x-name=([^@;]+)/)![1]);
    expect(buildWinscpLink(base)).toBe(`winscp-sftp:${name}/`);
  });

  it("is not rewritten when a browser normalizes it (WHATWG URL rules)", () => {
    const links = [
      buildWinscpLink({ ...base, password }),
      buildWinscpLink(base),
      buildWinscpLink({ ...v6, password }),
      buildWinscpLink(v6)
    ];
    for (const link of links) {
      expect(new URL(link).href).toBe(link);
    }
    // Why "//" is not used: browsers percent-encode ";" and "=" in the userinfo,
    // so WinSCP would read the parameters as part of the user name / password.
    const withSlashes = `winscp-sftp://a1b2c3d4:${password};x-name=a@sftp.example.com:24446/;save`;
    expect(new URL(withSlashes).href).not.toBe(withSlashes);
  });
});
