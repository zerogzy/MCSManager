// Compares what a hidden instance could read on virtual machines that differ in one
// thing only. Usage: node compare.mjs <folder with the results of compare.sh>
//
// What is the same on all equal machines has to be the same on the others, down to the
// single number. There are at least four, because two agree by chance too often.
import fs from "fs";
import path from "path";

const folder = process.argv[2];
/** All machines of one kind: four equal ones and two of each other, or twice as many. */
const machinesOf = (kind) =>
  fs
    .readdirSync(folder)
    .filter((file) => new RegExp(`^${kind}-\\d+\\.json$`).test(file))
    .map((file) => path.basename(file, ".json"));
const EQUAL = machinesOf("equal");
/** Machine → the hole that has to be found there, see collect.itest.ts */
const HOLES = {
  memory: "/sys/devices/system/memory",
  cores: "/proc/stat",
  swap: "/proc/swaps"
};
/** Different on every machine, whatever its hardware: names, numbers of processes and mounts. */
const UNRELATED = [
  /^\/proc\/sys\/kernel\/(hostname|ns_last_pid|random\/.*)$/,
  /^\/sys\/fs\/cgroup\/cgroup\.(procs|threads)$/,
  /^\/proc\/1\/(maps|mountinfo|mounts|mountstats|net\/.*)$/,
  /^\/proc\/(mounts|net)/
];

/** Parts that depend on the moment, not on the machine. */
const MOMENT = {
  "/proc/driver/rtc": (text) => text.replace(/^rtc_(time|date).*$/gm, ""),
  // Which disks there are counts, not how much they did until now.
  "/proc/diskstats": (text) => text.replace(/^(\s*\d+\s+\d+ \S+).*$/gm, "$1"),
  // Modules add their variants (names with "__") in the order they happen to load.
  "/proc/crypto": (text) =>
    [...new Set(text.match(/^name\s*: (?!__).*$/gm))]
      .map((v) => v.replace(/\s+/g, " "))
      .sort()
      .join("\n"),
  "commands: ps aux": (text) => text.replace(/\b\d\d:\d\d\b/g, "(start)"),
  "commands: top -b -n1": (text) => text.replace(/^top - \d\d:\d\d:\d\d/, "top - (now)")
};

const load = (name) => {
  const file = JSON.parse(fs.readFileSync(path.join(folder, `${name}.json`), "utf8"));
  // Every place under one name: files, folders, calls and commands
  const flatten = (scan) =>
    new Map(
      ["files", "folders", "calls", "commands"].flatMap((kind) =>
        Object.entries(scan[kind]).map(([entry, value]) => {
          const place = kind === "files" || kind === "folders" ? entry : `${kind}: ${entry}`;
          const text = typeof value === "string" ? value : JSON.stringify(value);
          return [place, MOMENT[place]?.(text) ?? text];
        })
      )
    );
  return { hidden: file.hidden.map(flatten), holes: file.holes.map(flatten) };
};

const NUMBER = /-?\d+(\.\d+)?/g;
const layout = (text) => text?.replace(/[ \t]+/g, " ").replace(NUMBER, "#");
const numbers = (text) => text?.match(NUMBER) ?? [];
const allEqual = (values) => values.every((v) => v === values[0]);
const machines = Object.fromEntries(
  [...EQUAL, ...Object.keys(HOLES).flatMap(machinesOf)].map((v) => [v, load(v)])
);

/**
 * What the equal machines have in common at one place, as a list of facts: functions
 * that tell whether another text has it too. Counters and times change from one read
 * to the next, but a fixed number next to them must not hide behind them.
 */
function commonFacts(texts) {
  if (allEqual(texts)) return [(text) => text === texts[0]];
  if (allEqual(texts.map(layout))) {
    const all = texts.map(numbers);
    const fixed = all[0].map((_, i) => i).filter((i) => allEqual(all.map((v) => v[i])));
    return [
      (text) => layout(text) === layout(texts[0]),
      ...fixed.map((i) => (text) => numbers(text)[i] === all[0][i])
    ];
  }
  const lines = texts.map((v) => new Set((v ?? "").split("\n")));
  const fixed = [...lines[0]].filter((line) => lines.every((v) => v.has(line)));
  if (!fixed.some((line) => line.trim())) return undefined;
  return fixed.map((line) => (text) => (text ?? "").split("\n").includes(line));
}

function differences(kind, name) {
  const base = EQUAL.flatMap((v) => machines[v][kind]);
  const other = machinesOf(name).flatMap((v) => machines[v][kind]);
  const places = new Set([...base, ...other].flatMap((v) => [...v.keys()]));
  const found = [];
  const skipped = [];
  for (const place of [...places].sort()) {
    if (UNRELATED.some((v) => v.test(place))) continue;
    const texts = base.map((v) => v.get(place));
    const facts = commonFacts(texts);
    if (!facts) skipped.push(place);
    // One and the same fact is wrong in every read on every such machine. What the
    // hardware decides always does that, chance hardly ever.
    else if (facts.some((holds) => !other.some((v) => holds(v.get(place))))) {
      found.push({ place, expected: texts[0], got: other[0].get(place) });
    }
  }
  return { found, skipped, compared: places.size - skipped.length };
}

/** The first line that is not the same, for the log. */
function show({ place, expected = "(absent)", got = "(absent)" }) {
  const [a, b] = [expected.split("\n"), got.split("\n")];
  const line = Math.max(
    0,
    b.findIndex((v, i) => v !== a[i])
  );
  console.log(`  ${place}\n    - ${a[line]?.slice(0, 200)}\n    + ${b[line]?.slice(0, 200)}`);
}

if (EQUAL.length < 4 || Object.keys(HOLES).some((name) => machinesOf(name).length < 2)) {
  throw new Error("results of machines are missing");
}
let failed = false;
for (const [name, hole] of Object.entries(HOLES)) {
  const { found, skipped, compared } = differences("hidden", name);
  console.log(`${name}: ${found.length} differences in a hidden instance`);
  found.forEach(show);
  console.log(`${name}: ${compared} places compared, nothing in common at: ${skipped.join(", ")}`);
  const proof = differences("holes", name).found.some(({ place }) => place.startsWith(hole));
  console.log(`${name}: the hole ${hole} was ${proof ? "found" : "NOT found"}`);
  failed ||= found.length > 0 || !proof;
}
if (machines[EQUAL[0]].hidden[0].size < 500) throw new Error("the scan is incomplete");
process.exitCode = failed ? 1 : 0;
