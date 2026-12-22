import { describe, expect, it } from "vitest";
import SystemConfig from "../../entity/setting";
import { ROLE } from "../../entity/user";
import { canViewInstanceTrend } from "../instance_trend_access";

describe("canViewInstanceTrend", () => {
  const off = { allowUserInstanceTrend: false };
  const on = { allowUserInstanceTrend: true };

  it("the setting defaults to off", () => {
    expect(new SystemConfig().allowUserInstanceTrend).toBe(false);
  });

  it("allows an administrator whatever the setting", () => {
    expect(canViewInstanceTrend({ permission: ROLE.ADMIN }, off)).toBe(true);
    expect(canViewInstanceTrend({ permission: ROLE.ADMIN }, on)).toBe(true);
    expect(canViewInstanceTrend({ permission: ROLE.ADMIN }, null)).toBe(true);
  });

  it("refuses a regular user while the setting is off", () => {
    expect(canViewInstanceTrend({ permission: ROLE.USER }, off)).toBe(false);
    expect(canViewInstanceTrend({ permission: ROLE.USER }, null)).toBe(false);
  });

  it("allows a regular user while the setting is on", () => {
    expect(canViewInstanceTrend({ permission: ROLE.USER }, on)).toBe(true);
  });

  it("refuses guests, banned users and missing users", () => {
    expect(canViewInstanceTrend({ permission: ROLE.GUEST }, on)).toBe(false);
    expect(canViewInstanceTrend({ permission: ROLE.BAN }, on)).toBe(false);
    expect(canViewInstanceTrend(undefined, on)).toBe(false);
  });
});
