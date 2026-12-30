import { spawn } from "child_process";
import { once } from "events";
import fs from "fs-extra";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { StateFolder, writeInPlace } from "../../src/service/hide_hardware/state_folder";
import { buildProbeImage, command, HOST, Lab, MB } from "./harness";

const READS = 500000;
const PREEMPT = "/sys/kernel/debug/sched/preempt";
const modes = () => fs.readFileSync(PREEMPT, "utf8").trim().split(/\s+/);

let lab: Lab;
beforeAll(async () => {
  buildProbeImage();
  lab = new Lab();
  await lab.startDaemon();
});
afterAll(() => lab?.close());

it("shows the limits from the first instruction on, over many starts", async () => {
  // The unluckiest moment for a refresh: again and again while containers are created.
  const service: any = lab.service;
  const refreshing = setInterval(() => service.refresh([...service.boxes], 0), 3);
  try {
    for (let round = 0; round < 6; round++) {
      await Promise.all(
        [1, 2, 3, 4].map(async () => {
          const instance = await lab.run({
            command: "python3 /t/first.py",
            docker: { memory: 512, cpuUsage: 200 }
          });
          const text = await vi.waitUntil(
            async () => /SEEN (.*)/.exec(await instance.logs())?.[1],
            { timeout: 15000, interval: 200 }
          );
          expect(JSON.parse(text)).toEqual({
            meminfo: ["524288"],
            sysinfo: [512 * MB + 4096],
            cores: [2],
            online: ["0-1"]
          });
          await instance.stop();
        })
      );
    }
  } finally {
    clearInterval(refreshing);
  }
  expect(service.status().notHidden.total).toBe(0);
}, 90000);

describe("many readers at once", () => {
  const before = fs.existsSync(PREEMPT) ? /\((\w+)\)/.exec(modes().join(" "))?.[1] : undefined;
  afterAll(() => {
    if (before) fs.writeFileSync(PREEMPT, before);
  });
  const names = before ? modes().map((v) => v.replace(/[()]/g, "")) : [undefined];

  it.each(names)(
    "read no real value with preemption %s",
    async (mode) => {
      if (mode) fs.writeFileSync(PREEMPT, mode);
      // The number of copies in the kernel is chosen when the daemon prepares the hiding.
      lab.stopDaemon();
      await lab.startDaemon();
      const instance = await lab.run({ docker: { memory: 1536, cpuUsage: 200 } });
      // 200% would make this take minutes, and leave the readers waiting instead of colliding.
      command(`docker update --cpu-quota ${HOST.cores * 1000000} ${instance.id}`);
      const answer = instance.exec("python3", "/t/race.py", String(READS), String(HOST.cores * 4));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      lab.stopDaemon();
      await lab.startDaemon();
      lab.service.options.client.child.kill("SIGKILL");
      const result = JSON.parse(await answer);
      for (const [place, [reads, real]] of Object.entries<any>(result)) {
        expect(reads, place).toBeGreaterThanOrEqual(READS);
        expect(real, place).toBe(0);
      }
      await instance.stop();
    },
    200000
  );
});

it("never shows a file cut off or with moved lines while it is written", async () => {
  const folder = new StateFolder(`${lab.root}/mixed`);
  await folder.open();
  try {
    const file = `${folder.root}/file`;
    const text = (i: number) => {
      const number = String(i % 10).repeat((i % 9) + 1);
      return Array.from({ length: 40 }, (_, n) => `line${n} ${number}`.padEnd(120) + "\n").join("");
    };
    writeInPlace(file, text(0));
    const reader = spawn("python3", ["-u", `${lab.tools}/mixed.py`, file]);
    let answer = "";
    reader.stdout.on("data", (v) => (answer += v));
    await vi.waitUntil(() => answer.includes("started"), 5000);
    for (let i = 0; i < 10000; i++) writeInPlace(file, text(i));
    fs.writeFileSync(`${file}.done`, "");
    await once(reader, "close");
    const [reads, broken] = answer.match(/\d+/g)!.map(Number);
    expect(reads).toBeGreaterThan(1000);
    expect(broken).toBe(0);
  } finally {
    await folder.close();
  }
});
