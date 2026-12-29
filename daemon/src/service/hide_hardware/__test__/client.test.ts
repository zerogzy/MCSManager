import { afterEach, describe, expect, it, vi } from "vitest";
import { HidingClient, RefusedError } from "../client";

// Stands in for the component: every request says how to answer it.
const FAKE = `
  require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { op, n } = JSON.parse(line);
    if (op === "echo") console.log(JSON.stringify({ ok: true, n, pid: process.pid }));
    if (op === "refuse") console.log('{"ok":false,"reason":"kernel","error":"no"}');
    if (op === "crash") process.exit(3);
    if (op === "garbage") console.log("%$!");
    if (op === "slow") {
      const end = Date.now() + n;
      while (Date.now() < end);
      console.log('{"ok":true}');
    }
    if (op === "log") { console.error("hello"); console.log('{"ok":true}'); }
  });
`;

const clients: HidingClient[] = [];
function createClient(options: Partial<ConstructorParameters<typeof HidingClient>[0]> = {}) {
  const log = { info: vi.fn(), warn: vi.fn() };
  const client = new HidingClient({
    command: async () => [process.execPath, "-e", FAKE],
    log,
    firstDelayMs: 50,
    ...options
  });
  clients.push(client);
  return { client, log };
}

afterEach(() => clients.splice(0).forEach((client) => client.stop()));

describe("the client of the hiding component", () => {
  it("answers in order, over one process", async () => {
    const { client } = createClient();
    const answers = await Promise.all([1, 2, 3].map((n) => client.request("echo", { n })));
    expect(answers.map((v) => v.n)).toEqual([1, 2, 3]);
    expect(new Set(answers.map((v) => v.pid)).size).toBe(1);
  });

  it("passes on a refusal and goes on", async () => {
    const { client } = createClient();
    const error = await client.request("refuse").catch((v) => v);
    expect(error).toBeInstanceOf(RefusedError);
    expect(error).toMatchObject({ message: "no", reason: "kernel" });
    expect(await client.request("echo", { n: 1 })).toMatchObject({ n: 1 });
  });

  it.each(["crash", "garbage"])("starts again after a %s, not at once", async (op) => {
    const { client, log } = createClient({ firstDelayMs: 300 });
    const lost = client.request("echo", { n: 1 }).then(() => client.request(op));
    await expect(lost).rejects.toThrow(/hiding component/);
    expect(log.warn).toHaveBeenCalledTimes(1);
    await expect(client.request("echo", { n: 2 })).rejects.toThrow(/started again/);
    await vi.waitFor(() => client.request("echo", { n: 2 }), { timeout: 5000 });
  });

  it("gives up on a component that says nothing", async () => {
    const { client } = createClient();
    await client.request("echo", { n: 1 });
    await expect(client.request("silence", {}, 100)).rejects.toThrow(/no answer/);
  });

  it("does not count the time that an earlier request takes", async () => {
    const { client } = createClient({ timeoutMs: 300 });
    await client.request("echo", { n: 1 });
    const slow = client.request("slow", { n: 700 }, 5000);
    expect(await client.request("echo", { n: 2 })).toMatchObject({ n: 2 });
    await slow;
    await expect(client.request("silence")).rejects.toThrow(/no answer to "silence"/);
  });

  it("waits longer after each failed launch", async () => {
    const command = vi.fn(async () => Promise.reject(new Error("changed file")));
    const { client } = createClient({ command, firstDelayMs: 40 });
    const end = Date.now() + 500;
    while (Date.now() < end) {
      await client.request("echo").catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(command.mock.calls.length).toBeGreaterThan(1);
    expect(command.mock.calls.length).toBeLessThan(6);
  });

  it("logs what the component reports and ends without a complaint", async () => {
    const { client, log } = createClient();
    await client.request("log");
    await vi.waitFor(() => expect(log.info).toHaveBeenCalledWith("Hiding component: hello"));
    client.stop();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("does not leave a request open when it is stopped", async () => {
    const { client } = createClient();
    await client.request("echo", { n: 1 });
    const open = client.request("silence");
    client.stop();
    await expect(open).rejects.toThrow(/stopped/);
  });
});
