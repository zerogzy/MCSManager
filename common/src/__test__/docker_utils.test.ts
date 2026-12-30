import { expect, it } from "vitest";
import { publicDockerSettings } from "../docker_utils";

it("keeps exactly six settings, whatever is added later", () => {
  const docker: any = {
    image: "a",
    containerName: "b",
    memory: 0,
    networkMode: "bridge",
    ports: ["1:1/tcp"],
    env: ["A=1"],
    cpuUsage: 100,
    cpusetCpus: "2,3",
    memorySwap: 9,
    extraVolumes: ["/host|/data"],
    capAdd: ["SYS_ADMIN"],
    privileged: true,
    showHostHardware: true,
    addedNextYear: "secret"
  };
  expect(publicDockerSettings(docker)).toEqual({
    image: "a",
    containerName: "b",
    memory: 0,
    networkMode: "bridge",
    ports: ["1:1/tcp"],
    env: ["A=1"]
  });
  // The original is the stored configuration.
  expect(docker.privileged).toBe(true);
});

it("copes with missing settings", () => {
  expect(publicDockerSettings(undefined)).toEqual({});
  expect(publicDockerSettings(null)).toEqual({});
  expect(publicDockerSettings({ image: "a" })).toEqual({ image: "a" });
});
