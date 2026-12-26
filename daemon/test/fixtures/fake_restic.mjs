// Stand-in for the restic binary in runner tests. The behaviour is the argument
// after the fixed `--insecure-no-password`.
const mode = process.argv[3];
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
  process.exitCode = Number(process.argv[4]);
} else if (mode === "stderr") {
  process.stderr.write("a".repeat(200 * 1024) + "END");
} else if (mode === "steady") {
  // Slower than the stall limit in total, but always moving.
  for (let i = 1; i <= 6; i++) {
    status(i, i);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
} else {
  // "stall": the elapsed time moves, the counters do not. "deaf" ignores SIGINT.
  if (mode === "deaf") process.on("SIGINT", () => {});
  let seconds = 0;
  setInterval(() => status(5, seconds++), 50);
}
