import { createHash } from "crypto";
import fs from "fs-extra";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { command, HOST, Lab, MB, Running } from "./harness";

/**
 * Real software has to start, to work, and to believe what it is shown. Downloads
 * the images and the Minecraft servers; the servers are kept in MCSM_TEST_CACHE.
 */

const MEMORY = 1536;
const CACHE = process.env.MCSM_TEST_CACHE ?? "/var/tmp/mcsm-test-cache";
/** With the same number of cores, once anywhere and once on certain ones */
const VARIANTS = [{ cpuUsage: 200 }, { cpusetCpus: "2,3" }];

let lab: Lab;
beforeAll(async () => {
  if (HOST.cores < 4) throw new Error("needs four cores");
  lab = new Lab();
  fs.chmodSync(lab.root, 0o755);
  // A JDK is part of the full image only; the class runs on every version.
  command(
    `docker run --rm -v ${lab.tools}:/t eclipse-temurin:21 javac -nowarn -source 8 -target 8 -d /t /t/Shown.java`
  );
  await lab.startDaemon();
});
afterAll(() => lab?.close());

async function both(
  image: string,
  line: string,
  check: (instance: Running) => Promise<void>,
  { env = [], files = {} }: { env?: string[]; files?: Record<string, string> } = {}
) {
  if (!command(`docker image inspect ${image} >/dev/null 2>&1 && echo yes`, false)) {
    command(`docker pull -q ${image}`);
  }
  await Promise.all(
    VARIANTS.map(async (cores) => {
      const instance = await lab.run({
        image,
        command: line,
        files,
        docker: { memory: MEMORY, env, ...cores }
      });
      expect(instance.hostConfig.MaskedPaths).toContain("/proc/zoneinfo");
      try {
        await check(instance);
      } catch (error: any) {
        throw new Error(`${error.message}\n${(await instance.logs()).slice(-3000)}`, {
          cause: error
        });
      }
      await instance.stop();
    })
  );
}

const output = (instance: Running, pattern: RegExp, timeout = 60000) =>
  vi.waitUntil(async () => pattern.exec(await instance.logs()), { timeout, interval: 500 });
/** Some programs work until they are ready to answer. */
const answer = (instance: Running, ...args: string[]) =>
  vi.waitFor(() => instance.exec(...args), { timeout: 60000, interval: 500 });
/** The system call shows one page more, see harness.ts. */
const isShownTotal = (bytes: number) => expect([MEMORY * MB, MEMORY * MB + 4096]).toContain(bytes);

it.each([8, 11, 17, 21, 25])(
  "Java %i",
  async (version) => {
    await both(
      `eclipse-temurin:${version}-jre`,
      "sh /t/wait.sh java -cp /t Shown",
      async (instance) => {
        const [, ...shown] = (await output(instance, /SHOWN (\d+) (\d+) (\d+) (\d+)/))!;
        const [cores, total, swap, heap] = shown.map(Number);
        expect(cores).toBe(2);
        isShownTotal(total);
        expect(swap).toBe(0);
        // A quarter of the memory, unless told otherwise
        expect(heap / MB).toBeGreaterThan(MEMORY / 4 - 32);
        expect(heap / MB).toBeLessThanOrEqual(MEMORY / 4);
      }
    );
  },
  300000
);

describe("Minecraft server", () => {
  it.each([
    [8, "1.16.5", "1b557e7b033b583cd9f66746b7a9ab1ec1673ced"],
    [17, "1.20.1", "84194a2f286ef7c14ed7ce0090dba59902951553"],
    [21, "1.21.4", "4707d00eb834b446575d89a61a11b5d548d8c001"],
    [25, "26.4.1", "20079a472e74225dc17f924ae69eb7710b372f58"]
  ])(
    "on Java %i: %s",
    async (java, version, sha1) => {
      const hash = (file: string) => createHash("sha1").update(fs.readFileSync(file)).digest("hex");
      const cached = path.join(CACHE, `minecraft-${version}.jar`);
      if (!fs.existsSync(cached) || hash(cached) !== sha1) {
        fs.mkdirpSync(CACHE);
        command(
          `curl -fsSL --retry 3 -o ${cached} https://piston-data.mojang.com/v1/objects/${sha1}/server.jar`
        );
        expect(hash(cached)).toBe(sha1);
      }
      fs.copySync(cached, `${lab.tools}/minecraft-${version}.jar`);
      await both(
        `eclipse-temurin:${java}-jre`,
        `java -Xms512M -Xmx1G -jar /t/minecraft-${version}.jar nogui`,
        async (instance) => {
          await output(instance, /Done \([\d.]+s\)!/, 200000);
          expect(await instance.logs()).not.toMatch(/Exception|OutOfMemory/);
        },
        {
          files: {
            "eula.txt": "eula=true\n",
            "server.properties": "level-type=minecraft\\:flat\nonline-mode=false\nview-distance=4\n"
          }
        }
      );
    },
    300000
  );
});

it("SteamCMD, a 32 bit program", async () => {
  await both("steamcmd/steamcmd:latest", "sh /t/wait.sh steamcmd +quit", async (instance) => {
    const [text] = (await output(instance, /[^]*ENDED \d+/, 200000))!;
    // Other messages may come between the two.
    expect(text).toMatch(/Loading Steam API\.\.\.[^]*?OK/);
    expect(text).toMatch(/ENDED 0/);
  });
}, 400000);

it("MongoDB 8", async () => {
  await both("mongo:8", "docker-entrypoint.sh mongod", async (instance) => {
    await output(instance, /Waiting for connections/);
    const script =
      "const {memSizeMB,numCores}=db.hostInfo().system;db.a.insertOne({a:1});print(Number(memSizeMB),numCores,db.a.countDocuments())";
    const text = await answer(instance, "mongosh", "--quiet", "--eval", script);
    expect(text.trim().split(/\s+/).map(Number)).toEqual([MEMORY, 2, 1]);
  });
}, 400000);

it("MySQL 8", async () => {
  await both(
    "mysql:8.4",
    "docker-entrypoint.sh mysqld",
    async (instance) => {
      // The first server only prepares the files and listens on port 0.
      await output(instance, /ready for connections.*port: 3306/, 120000);
      const query =
        "create database x; create table x.t(a int); insert into x.t values(7); select a from x.t";
      expect((await answer(instance, "mysql", "-N", "-e", query)).trim()).toMatch(/7$/);
    },
    { env: ["MYSQL_ALLOW_EMPTY_PASSWORD=1"] }
  );
}, 400000);

it("Redis", async () => {
  await both("redis:7-alpine", "redis-server", async (instance) => {
    await output(instance, /Ready to accept connections/);
    expect((await answer(instance, "redis-cli", "set", "a", "7")).trim()).toBe("OK");
    expect((await answer(instance, "redis-cli", "get", "a")).trim()).toBe("7");
    const info = await answer(instance, "redis-cli", "info", "memory");
    isShownTotal(Number(/total_system_memory:(\d+)/.exec(info)![1]));
  });
}, 200000);

it(".NET 8", async () => {
  // PowerShell 7.4 is a .NET 8 program that can run a line of code.
  await both(
    "mcr.microsoft.com/powershell:7.4-debian-12",
    "sh /t/wait.sh pwsh -NoProfile -File /t/shown.ps1",
    async (instance) => {
      const [, version, cores, memory] = (await output(instance, /SHOWN (\d+)\S* (\d+) (\d+)/))!;
      expect([Number(version), Number(cores)]).toEqual([8, 2]);
      // By default the runtime uses three quarters of a memory limit.
      expect(Number(memory)).toBe(MEMORY * MB * 0.75);
    }
  );
}, 400000);

it("Node.js 26", async () => {
  await both("node:26-alpine", "sh /t/wait.sh node /t/shown.mjs", async (instance) => {
    const [, ...shown] = (await output(instance, /SHOWN (\d+) (\d+) (\d+) (\w+)/))!;
    expect(shown.slice(0, 2)).toEqual(["2", "2"]);
    isShownTotal(Number(shown[2]));
    expect(shown[3]).toBe("answered");
  });
}, 200000);
