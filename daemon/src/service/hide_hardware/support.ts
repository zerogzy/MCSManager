import Docker from "dockerode";
import fs from "fs-extra";

/**
 * Why a node cannot hide its hardware. Each code has a text in the frontend:
 * see REASONS in frontend/src/tools/hideHardware.ts.
 */
export type UnsupportedReason =
  | "platform"
  | "root"
  | "container"
  | "docker"
  | "cgroup"
  | "component_downloading"
  | "component_missing"
  | "lockdown"
  | "kernel";

export interface Environment {
  platform: string;
  arch: string;
  uid: number | undefined;
  exists(file: string): Promise<boolean>;
  readlink(file: string): Promise<string>;
  /** Path of the socket, undefined when Docker is used over the network. */
  dockerSocket: string | undefined;
  docker: Pick<Docker, "version" | "info">;
}

const CONTAINER_MARKERS = ["/.dockerenv", "/run/.containerenv"];

async function runsInContainer(env: Environment) {
  for (const file of CONTAINER_MARKERS) if (await env.exists(file)) return true;
  // Mounts made in another mount namespace are not seen by Docker either.
  const [own, init] = await Promise.all([
    env.readlink("/proc/self/ns/mnt"),
    env.readlink("/proc/1/ns/mnt")
  ]);
  return own !== init;
}

/**
 * The checks that need nothing but a look at the system (design D8). What the
 * kernel accepts is found out by the component. Returns the first reason why
 * hiding is impossible.
 */
export async function findObstacle(env: Environment): Promise<UnsupportedReason | undefined> {
  if (env.platform !== "linux" || env.arch !== "x64") return "platform";
  if (env.uid !== 0) return "root";
  if (await runsInContainer(env)) return "container";
  if (!env.dockerSocket || !(await env.exists(env.dockerSocket))) return "docker";
  let info: any;
  let version: any;
  try {
    [info, version] = await Promise.all([env.docker.info(), env.docker.version()]);
  } catch {
    return "docker";
  }
  const engine = (version.Components ?? []).map((v: any) => String(v?.Name)).join(" ");
  const security = (info.SecurityOptions ?? []).join(" ");
  if (/podman/i.test(engine) || /docker desktop/i.test(info.OperatingSystem ?? "")) return "docker";
  if (/name=(rootless|userns|selinux)/.test(security)) return "docker";
  if (String(info.CgroupVersion) !== "2") return "cgroup";
  return undefined;
}

export function currentEnvironment(docker: Docker, dockerSocket: string | undefined): Environment {
  return {
    platform: process.platform,
    arch: process.arch,
    uid: process.geteuid?.(),
    exists: (file) => fs.pathExists(file),
    readlink: (file) => fs.readlink(file),
    dockerSocket,
    docker
  };
}
