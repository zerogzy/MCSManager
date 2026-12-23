import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatch, flush, packetsFor } from "../../../test/harness/router";
import { mockGlobalConfig, mockInstanceSystem } from "../../../test/harness/mocks";

// java_manager/download: name and version become a directory under JavaData and a
// storage key, so a value that could leave JavaData must be refused before
// anything is recorded, created or downloaded.

const state = vi.hoisted(() => ({ dataDir: "" }));

vi.mock("../../service/log", () => {
  const f: any = () => {};
  f.info = f;
  f.debug = f;
  f.warn = f;
  f.error = f;
  return { default: f };
});
vi.mock("../../entity/config", () => mockGlobalConfig());
vi.mock("../../service/system_instance", () => mockInstanceSystem([]));
vi.mock("../../service/download_manager", () => ({
  default: { downloadFromUrl: vi.fn(async () => {}) }
}));
vi.mock("../../service/java_manager", () => ({
  default: {
    getJavaDataDir: vi.fn(() => state.dataDir),
    exists: vi.fn(() => false),
    addJava: vi.fn(),
    getJavaDownloadUrl: vi.fn(async () => ""),
    removeJava: vi.fn(async () => {}),
    getJava: vi.fn(),
    updateJavaInfo: vi.fn(),
    list: vi.fn(() => [])
  }
}));

import "../auth_router";
import "../java_manager_router";
import javaManager from "../../service/java_manager";
import downloadManager from "../../service/download_manager";

const AUTHED = { key: "test-key", login: true, id: "s1", type: "TOP_LEVEL" };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcsm-java-router-"));
state.dataDir = path.join(root, "data", "JavaData");
fs.mkdirSync(state.dataDir, { recursive: true });

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

async function download(data: any) {
  const { socket } = dispatch("java_manager/download", data, { session: AUTHED });
  for (let i = 0; i < 50 && packetsFor(socket, "java_manager/download").length === 0; i++) await flush();
  return packetsFor(socket, "java_manager/download")[0];
}

function listTree(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String).sort();
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("java_manager/download parameter validation", () => {
  it.each([
    ["../../evil", "TXT_CODE_java_manager.invalidVersion"],
    ["..", "TXT_CODE_java_manager.invalidVersion"],
    ["21/../../../x", "TXT_CODE_java_manager.invalidVersion"],
    ["21\\..\\..\\x", "TXT_CODE_java_manager.invalidVersion"],
    [path.resolve(root, "outside"), "TXT_CODE_java_manager.invalidVersion"],
    ["21a", "TXT_CODE_java_manager.invalidVersion"],
    ["", "TXT_CODE_java_manager.invalidVersion"]
  ])("refuses version %j before touching anything", async (version) => {
    const before = listTree(root);
    const pkt = await download({ name: "zulu", version });

    expect(pkt.status).toBe(500);
    expect(String(pkt.data)).not.toContain("TXT_CODE_");
    expect(javaManager.exists).not.toHaveBeenCalled();
    expect(javaManager.addJava).not.toHaveBeenCalled();
    expect(javaManager.getJavaDownloadUrl).not.toHaveBeenCalled();
    expect(downloadManager.downloadFromUrl).not.toHaveBeenCalled();
    expect(listTree(root)).toEqual(before);
  });

  it.each(["../zulu", "zulu/../..", "..", "temurin", "", 42, null])("refuses name %j", async (name) => {
    const pkt = await download({ name, version: "21" });
    expect(pkt.status).toBe(500);
    expect(javaManager.addJava).not.toHaveBeenCalled();
    expect(javaManager.getJavaDownloadUrl).not.toHaveBeenCalled();
  });

  it("refuses a request without a payload", async () => {
    const pkt = await download(undefined);
    expect(pkt.status).toBe(500);
    expect(javaManager.addJava).not.toHaveBeenCalled();
  });

  it.each(["8", "11", "17", "21", "25"])("accepts zulu %s and records zulu_<version>", async (version) => {
    const pkt = await download({ name: "zulu", version });
    expect(pkt.status).toBe(200);
    expect(pkt.data).toBe(true);
    expect(javaManager.addJava).toHaveBeenCalledTimes(1);
    expect(vi.mocked(javaManager.addJava).mock.calls[0][0].fullname).toBe(`zulu_${version}`);
  });
});
