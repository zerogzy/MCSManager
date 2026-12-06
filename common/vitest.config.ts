import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    // system_storage.test.ts calls process.chdir(), which Node does not
    // support inside worker_threads. The "forks" pool runs each test file in a
    // child process, where chdir is supported. Never switch this to "threads".
    pool: "forks"
  }
});
