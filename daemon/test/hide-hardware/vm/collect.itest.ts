import fs from "fs-extra";
import { afterAll, beforeAll, it } from "vitest";
import { Lab, scan } from "../harness";

// Runs inside each virtual machine, see compare.sh: writes down everything a hidden
// instance can read, and the same with three holes, so the comparison can prove that
// it finds one.
const LIMITS = { memory: 1024, cpuUsage: 200 };
const HOLES = ["/sys/devices/system/memory", "/proc/stat", "/proc/swaps"];

let lab: Lab;
beforeAll(async () => {
  lab = new Lab();
  await lab.startDaemon();
});
afterAll(() => lab?.close());

it("writes down what an instance can read", async () => {
  const collect = async (extraVolumes: string[]) => {
    const instance = await lab.run({ docker: { ...LIMITS, extraVolumes } });
    const scans = [await scan(instance), await scan(instance)];
    await instance.stop();
    return scans;
  };
  const hidden = await collect([]);
  const holes = await collect(HOLES.map((v) => `${v}|${v}`));
  fs.outputJsonSync(process.env.MCSM_SCAN_OUT!, { hidden, holes });
}, 300000);
