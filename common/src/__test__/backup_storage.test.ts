import { describe, expect, it } from "vitest";
import {
  isBackupStorageEmpty,
  normalizeBackupStorage,
  validateBackupStorage
} from "../backup_storage";

const valid = {
  endpoint: "http://192.168.1.10:9000",
  bucket: "mcsm",
  prefix: "",
  accessKey: "key",
  secretKey: "secret"
};
const check = (change: object) =>
  validateBackupStorage(normalizeBackupStorage({ ...valid, ...change }));

describe("backup storage settings", () => {
  it("normalizes slashes and spaces", () => {
    expect(
      normalizeBackupStorage({ ...valid, endpoint: " https://s3.example.com/ ", prefix: "/a/b/" })
    ).toMatchObject({ endpoint: "https://s3.example.com", prefix: "a/b" });
  });

  it("treats missing or non-text fields as empty", () => {
    expect(isBackupStorageEmpty(normalizeBackupStorage(null))).toBe(true);
    expect(isBackupStorageEmpty(normalizeBackupStorage({ bucket: 5 }))).toBe(true);
    expect(isBackupStorageEmpty(normalizeBackupStorage(valid))).toBe(false);
  });

  it.each([
    [{}],
    [{ endpoint: "https://s3.example.com" }],
    [{ endpoint: "http://[::1]:9000" }],
    [{ prefix: "mcsm/node-1" }]
  ])("accepts %j", (change) => expect(check(change)).toBeNull());

  it.each([
    [{ endpoint: "" }, "invalidEndpoint"],
    [{ endpoint: "192.168.1.10:9000" }, "invalidEndpoint"],
    [{ endpoint: "ftp://host" }, "invalidEndpoint"],
    [{ endpoint: "http://user:pw@host" }, "invalidEndpoint"],
    [{ endpoint: "http://host/bucket" }, "invalidEndpoint"],
    [{ endpoint: "http://host?x=1" }, "invalidEndpoint"],
    [{ bucket: "" }, "invalidBucket"],
    [{ bucket: "a/b" }, "invalidBucket"],
    [{ prefix: "a/../b" }, "invalidPrefix"],
    [{ prefix: "a//b" }, "invalidPrefix"],
    [{ prefix: "a b" }, "invalidPrefix"],
    [{ accessKey: "" }, "invalidAccessKey"],
    [{ secretKey: "" }, "invalidSecretKey"],
    [{ secretKey: "a\nb" }, "invalidSecretKey"]
  ])("refuses %j", (change, key) => expect(check(change)).toBe(`TXT_CODE_backup.${key}`));
});
