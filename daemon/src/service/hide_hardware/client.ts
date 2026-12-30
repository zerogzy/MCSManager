import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import { createInterface } from "readline";

const FIRST_DELAY_MS = 1000;
const LONGEST_DELAY_MS = 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;
const LONGEST_LOG_LINE = 500;

/** The component answered a request with an error. */
export class RefusedError extends Error {
  constructor(
    message: string,
    public readonly reason?: string
  ) {
    super(message);
  }
}

interface PendingRequest {
  resolve(answer: any): void;
  reject(error: Error): void;
  child: ChildProcessWithoutNullStreams;
  op: string;
  timeoutMs: number;
  timer?: NodeJS.Timeout;
}

export interface HidingClientOptions {
  /** Program and arguments; checked anew before every launch. */
  command(): Promise<string[]>;
  log: { info(message: string): void; warn(message: string): void };
  firstDelayMs?: number;
  timeoutMs?: number;
}

/**
 * Talks to the component: one JSON object per line each way, answered in order.
 * The process is started by the first request. When it dies, later requests
 * start it again, after a delay that grows with every failure.
 */
export class HidingClient {
  private child?: ChildProcessWithoutNullStreams;
  private launching?: Promise<ChildProcessWithoutNullStreams>;
  private pending: PendingRequest[] = [];
  private delay: number;
  private notBefore = 0;
  private stopped = false;

  constructor(private readonly options: HidingClientOptions) {
    this.delay = options.firstDelayMs ?? FIRST_DELAY_MS;
  }

  async request<T = any>(op: string, fields: object = {}, timeoutMs?: number): Promise<T> {
    this.stopped = false;
    if (!this.child) {
      this.launching ??= this.launch().finally(() => (this.launching = undefined));
    }
    const child = this.child ?? (await this.launching!);
    return new Promise<T>((resolve, reject) => {
      const limit = timeoutMs ?? this.options.timeoutMs ?? REQUEST_TIMEOUT_MS;
      this.pending.push({ resolve, reject, child, op, timeoutMs: limit });
      if (this.pending.length === 1) this.startTimer();
      child.stdin.write(JSON.stringify({ op, ...fields }) + "\n");
    });
  }

  /** Only for the request that is being worked on: the ones behind a long one wait. */
  private startTimer() {
    const next = this.pending[0];
    if (!next) return;
    next.timer = setTimeout(() => {
      this.fail(next.child, new Error(`no answer to "${next.op}"`));
    }, next.timeoutMs);
  }

  /** Ends the process. What it put into the kernel stays. */
  stop() {
    this.stopped = true;
    this.child?.stdin.end();
    this.child = undefined;
    this.rejectPending(new Error("the hiding component was stopped"));
  }

  private async launch() {
    const wait = this.notBefore - Date.now();
    if (wait > 0) throw new Error(`the hiding component is started again in ${wait} ms`);
    const [file, ...args] = await this.options.command().catch((error) => {
      this.postpone();
      throw error;
    });
    const child = spawn(file, args, { stdio: "pipe", env: { PATH: process.env.PATH } });
    child.on("error", (error) => this.fail(child, error));
    child.on("exit", (code, signal) =>
      this.fail(child, new Error(`the hiding component ended (${signal ?? code})`))
    );
    // Writing to a process that just died; its exit is handled above.
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => this.receive(child, line));
    createInterface({ input: child.stderr }).on("line", (line) =>
      this.options.log.info(`Hiding component: ${line.slice(0, LONGEST_LOG_LINE)}`)
    );
    this.child = child;
    return child;
  }

  private receive(child: ChildProcessWithoutNullStreams, line: string) {
    if (child !== this.child) return;
    let answer: any;
    try {
      answer = JSON.parse(line);
    } catch {
      return this.fail(child, new Error("the hiding component sent something unreadable"));
    }
    const request = this.pending.shift();
    if (!request) return this.fail(child, new Error("the hiding component sent an extra answer"));
    clearTimeout(request.timer);
    this.startTimer();
    this.delay = this.options.firstDelayMs ?? FIRST_DELAY_MS;
    if (answer?.ok === true) request.resolve(answer);
    else request.reject(new RefusedError(String(answer?.error), answer?.reason));
  }

  private fail(child: ChildProcessWithoutNullStreams, error: Error) {
    if (child !== this.child) return;
    this.child = undefined;
    child.kill("SIGKILL");
    if (!this.stopped) {
      this.options.log.warn(`Hiding component: ${error.message}`);
      this.postpone();
    }
    this.rejectPending(error);
  }

  private rejectPending(error: Error) {
    for (const request of this.pending.splice(0)) {
      clearTimeout(request.timer);
      request.reject(error);
    }
  }

  private postpone() {
    this.notBefore = Date.now() + this.delay;
    this.delay = Math.min(this.delay * 2, LONGEST_DELAY_MS);
  }
}
