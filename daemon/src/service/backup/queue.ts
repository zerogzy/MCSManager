import { BackupFailure, BackupTaskError } from "./reasons";

/** Thrown into the owner of a task that was cancelled, queued or running. */
export class TaskCancelledError extends Error {
  constructor() {
    super("The task was cancelled");
  }
}

interface QueuedTask {
  instanceUuid: string;
  abort: AbortController;
  started: boolean;
  start(): Promise<void>;
  drop(error: Error): void;
}

/**
 * The node-wide queue (design D6): first come, first served, one task at a time
 * and at most one task per instance.
 */
export class BackupQueue {
  private readonly tasks: QueuedTask[] = [];
  private closed = false;

  isActive(instanceUuid: string) {
    return this.tasks.some((task) => task.instanceUuid === instanceUuid);
  }

  /** Number of tasks before this one: 0 when it runs, undefined when there is none. */
  position(instanceUuid: string) {
    const index = this.tasks.findIndex((task) => task.instanceUuid === instanceUuid);
    return index < 0 ? undefined : index;
  }

  isRunning(instanceUuid: string) {
    return this.tasks[0]?.instanceUuid === instanceUuid && this.tasks[0].started;
  }

  /**
   * Adds a task and settles with its result. A task that is cancelled before it
   * started is never run.
   */
  add<T>(
    instanceUuid: string,
    run: (signal: AbortSignal) => Promise<T>,
    options: { maxWaitMs?: number } = {}
  ): Promise<T> {
    if (this.closed) return Promise.reject(new TaskCancelledError());
    if (this.isActive(instanceUuid)) {
      return Promise.reject(new Error("The instance already has a backup task"));
    }
    return new Promise<T>((resolve, reject) => {
      let waitTimer: NodeJS.Timeout | undefined;
      const task: QueuedTask = {
        instanceUuid,
        abort: new AbortController(),
        started: false,
        start: async () => {
          clearTimeout(waitTimer);
          task.started = true;
          // The slot is free before the owner hears about the end of the task.
          const settle = await run(task.abort.signal).then(
            (value) => () => resolve(value),
            (error) => () => reject(error)
          );
          this.remove(task);
          settle();
        },
        drop: (error) => {
          clearTimeout(waitTimer);
          this.remove(task);
          reject(error);
        }
      };
      this.tasks.push(task);
      if (options.maxWaitMs !== undefined) {
        const reason: BackupFailure = "queueTimeout";
        waitTimer = setTimeout(() => task.drop(new BackupTaskError(reason)), options.maxWaitMs);
      }
      this.next();
    });
  }

  private remove(task: QueuedTask) {
    const index = this.tasks.indexOf(task);
    if (index >= 0) this.tasks.splice(index, 1);
    this.next();
  }

  private next() {
    const task = this.tasks[0];
    if (task && !task.started && !this.closed) void task.start();
  }

  /** Drops a queued task or signals a running one. Returns false without a task. */
  cancel(instanceUuid: string) {
    const task = this.tasks.find((v) => v.instanceUuid === instanceUuid);
    if (!task) return false;
    if (task.started) task.abort.abort();
    else task.drop(new TaskCancelledError());
    return true;
  }

  /** Accepts nothing new, drops what waits and signals what runs. */
  close() {
    this.closed = true;
    for (const task of [...this.tasks]) {
      if (task.started) task.abort.abort();
      else task.drop(new TaskCancelledError());
    }
  }
}

/** Lets at most `limit` functions run at once; the others wait in order. */
export class Limiter {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.limit)
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.running++;
    try {
      return await work();
    } finally {
      // A waiting call takes over the slot, so `running` stays the same.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
