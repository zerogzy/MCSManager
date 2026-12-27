// Stand-in for the restic binary in runner tests. The behaviour is the argument
// after the two fixed options.
const mode = process.argv[4];
const status = (bytes_done, seconds) =>
  console.log(
    JSON.stringify({
      message_type: "status",
      seconds_elapsed: seconds,
      percent_done: bytes_done / 100,
      total_files: 1,
      total_bytes: 100,
      files_done: 0,
      bytes_done
    })
  );

if (mode === "env") {
  console.log(JSON.stringify({ message_type: "env", env: process.env }));
} else if (mode === "exit") {
  console.error("Fatal: something with SECRET happened");
  process.exitCode = Number(process.argv[5]);
} else if (mode === "stderr") {
  process.stderr.write("a".repeat(200 * 1024) + "END");
} else if (mode === "counters") {
  const total = { message_type: "status", total_files: 4, total_bytes: 100 };
  for (const message of [
    { message_type: "status", percent_done: 0 },
    { ...total, percent_done: 0 },
    { ...total, percent_done: 0.5, files_done: 2, bytes_done: 50 },
    { ...total, percent_done: 0.75, files_restored: 3, bytes_restored: 75 }
  ]) {
    console.log(JSON.stringify(message));
  }
} else if (mode === "steady") {
  // Slower than the stall limit in total, but always moving.
  for (let i = 1; i <= 6; i++) {
    status(i, i);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} else if (mode === "prune-steady") {
  for (let i = 1; i <= 6; i++) {
    console.log(`[0:0${i}] ${((i / 6) * 100).toFixed(2)}%  ${i} / 6 packs repacked`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} else if (mode === "prune-stall") {
  // The storage hangs: the elapsed time moves, the counters do not.
  let seconds = 0;
  setInterval(() => {
    const time = `${Math.floor(seconds / 60)}:${String(seconds++ % 60).padStart(2, "0")}`;
    console.log(`[${time}] 45.00%  9 / 20 packs repacked`);
  }, 50);
} else {
  // "stall": the elapsed time moves, the counters do not. "deaf" ignores SIGINT.
  if (mode === "deaf") process.on("SIGINT", () => {});
  let seconds = 0;
  setInterval(() => status(5, seconds++), 50);
}
