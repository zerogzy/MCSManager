import zh from "@languages/zh_CN.json";
import { expect, it, vi } from "vitest";

vi.mock("@/lang/i18n", () => ({ t: (key: string) => (zh as Record<string, string>)[key] ?? key }));
vi.mock("@/services/apis/operationLog", () => ({ getOperationLog: vi.fn() }));

import { useOperationLog } from "../useOperationLog";

const base = {
  operation_id: "1",
  operation_time: "0",
  operation_level: "info" as const,
  operator_ip: "1.2.3.4",
  operator_name: "alice",
  daemon_id: "n1",
  instance_id: "i1",
  instance_name: "Lobby"
};
const backup_time = new Date(2026, 11, 24, 4, 0, 0).getTime();

it("a restore names the backup, the mode, and whether it was partial", () => {
  const { generateTextByItem } = useOperationLog();
  const item = { ...base, type: "instance_backup_restore", backup_time } as const;
  expect(generateTextByItem({ ...item, mode: "exact", partial: false })).toBe(
    "用户 alice 把 Lobby 实例恢复到 2026-12-24 04:00:00 的备份"
  );
  expect(generateTextByItem({ ...item, mode: "keep", partial: true }, "managementText")).toBe(
    "只恢复选中的文件  只放回备份里的文件"
  );
  expect(generateTextByItem({ ...item, mode: "exact", partial: false }, "managementText")).toBe(
    "恢复全部文件  还原成备份时的样子"
  );
});

it("every backup entry has a title and a complete text", () => {
  const { generateTextByItem, operationTypeNameMap } = useOperationLog();
  for (const type of ["create", "delete", "clear", "dismiss", "settings"] as const) {
    const item = { ...base, type: `instance_backup_${type}`, backup_time } as any;
    const text = generateTextByItem(item);
    expect(text).toContain("alice");
    expect(text).toContain("Lobby");
    expect(text).not.toMatch(/TXT_CODE|<<|--/);
    expect(operationTypeNameMap[item.type as keyof typeof operationTypeNameMap]).not.toMatch(
      /TXT_CODE/
    );
  }
});
