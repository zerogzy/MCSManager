import { describe, expect, it } from "vitest";
import { Environment, findObstacle } from "../support";

function environment(changes: Record<string, any> = {}): Environment {
  const {
    info,
    version,
    files = ["/var/run/docker.sock"],
    ownNamespace = "mnt:[1]",
    ...rest
  } = changes;
  return {
    platform: "linux",
    arch: "x64",
    uid: 0,
    exists: async (file) => files.includes(file),
    readlink: async (file) => (file.includes("self") ? ownNamespace : "mnt:[1]"),
    dockerSocket: "/var/run/docker.sock",
    docker: {
      info: async () => ({
        CgroupVersion: "2",
        OperatingSystem: "Debian GNU/Linux 13",
        SecurityOptions: ["name=apparmor", "name=seccomp,profile=builtin", "name=cgroupns"],
        ...info
      }),
      version: async () => ({ Components: [{ Name: "Engine" }], ...version })
    } as any,
    ...rest
  };
}

describe("what makes hiding impossible", () => {
  it.each([
    [undefined, {}],
    ["platform", { platform: "win32" }],
    ["platform", { arch: "arm64" }],
    ["root", { uid: 1000 }],
    ["container", { files: ["/.dockerenv", "/var/run/docker.sock"] }],
    ["container", { ownNamespace: "mnt:[2]" }],
    ["docker", { dockerSocket: undefined }],
    ["docker", { files: [] }],
    ["docker", { version: { Components: [{ Name: "Podman Engine" }] } }],
    ["docker", { info: { OperatingSystem: "Docker Desktop" } }],
    ["docker", { info: { SecurityOptions: ["name=rootless"] } }],
    ["docker", { info: { SecurityOptions: ["name=userns"] } }],
    ["docker", { info: { SecurityOptions: ["name=selinux"] } }],
    [
      "docker",
      { docker: { info: () => Promise.reject(new Error("down")), version: async () => ({}) } }
    ],
    ["cgroup", { info: { CgroupVersion: "1" } }]
  ])("%s for %j", async (reason, changes) => {
    expect(await findObstacle(environment(changes))).toBe(reason);
  });

  it("names the first one in the documented order", async () => {
    const all = { arch: "arm64", uid: 5, files: ["/.dockerenv"], info: { CgroupVersion: "1" } };
    expect(await findObstacle(environment(all))).toBe("platform");
    expect(await findObstacle(environment({ ...all, arch: "x64" }))).toBe("root");
    expect(await findObstacle(environment({ ...all, arch: "x64", uid: 0 }))).toBe("container");
  });
});
