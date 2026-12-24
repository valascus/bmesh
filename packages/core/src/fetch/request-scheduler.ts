// RequestScheduler (master plan §7.3, D-8, INV-13, INV-14). Pure: no timers, no DOM, no grid
// dependency. One instance is owned by the app and shared by every grid on a route.

/**
 * Order: visible > interactive > group-expand > overscan > prefetch > aux.
 * interactive: resolve-range and materialise; totals run at group-expand level; selection-summary,
 * count-selection, matches, resolve-paths, resolve-row and export are aux, except the gap prefetch of
 * a copy range (a user gesture), which uses aux "export" at interactive priority (§8.13.1).
 */
export type FetchPriority =
  | "visible"
  | "interactive"
  | "group-expand"
  | "overscan"
  | "prefetch"
  | "aux";

export interface ScheduleOptions {
  /** Cancellation and fairness unit; a grid passes its own owner token. */
  readonly owner: object;
  readonly priority: FetchPriority;
  readonly signal: AbortSignal;
  /** Diagnostics only. */
  readonly label?: string;
}

/**
 * App-owned, shared by every grid on a route and by the app's grid-adjacent fetches.
 * Invariants:
 *  - at most maxConcurrent tasks run; queued tasks start in priority order, then round-robin by owner;
 *  - a queued task whose signal aborts is removed without taking a slot;
 *  - cancelOwner drops the owner's queued tasks and aborts its running ones;
 *  - never call schedule() recursively inside a task (deadlock at the cap).
 */
export interface RequestScheduler {
  /** Rejects with SchedulerCancelledError if the task is dropped before it starts. */
  schedule<T>(task: (signal: AbortSignal) => Promise<T>, opts: ScheduleOptions): Promise<T>;
  cancelOwner(owner: object): void;
  getMetrics(): {
    readonly running: number;
    readonly queued: number;
    readonly maxConcurrent: number;
  };
}

export class SchedulerCancelledError extends Error {
  override readonly name = "SchedulerCancelledError" as const;
  constructor(message = "Scheduled task was cancelled before it started.") {
    super(message);
  }
}

const PRIORITIES: readonly FetchPriority[] = [
  "visible",
  "interactive",
  "group-expand",
  "overscan",
  "prefetch",
  "aux",
];

interface Entry {
  readonly owner: object;
  readonly priority: FetchPriority;
  readonly controller: AbortController;
  readonly start: () => void;
  readonly cancelQueued: () => void;
}

/**
 * Starts are coalesced into one microtask after the first enqueue, so a burst scheduled in one
 * synchronous turn is ordered by priority and fairness rather than by call order. Completions
 * refill free slots synchronously. There are no timers.
 */
export const createRequestScheduler = (opts: {
  readonly maxConcurrent: number;
  readonly fairness?: "round-robin-by-owner" | "fifo";
  /**
   * Start a task synchronously when nothing is queued and a slot is free (default false: every
   * task waits one microtask so a synchronous burst starts in priority order). A grid's private
   * scheduler sets it: its plans already issue in priority order.
   */
  readonly startWhenIdle?: boolean;
}): RequestScheduler => {
  const { maxConcurrent } = opts;
  const startWhenIdle = opts.startWhenIdle === true;
  if (!(maxConcurrent >= 1)) {
    throw new RangeError("createRequestScheduler: maxConcurrent must be >= 1.");
  }
  /**
   * The waiting entries of each priority, by owner. Owners keep arrival order; serving one moves it
   * behind the others (round-robin). With `fifo` all entries are in one list, as if they had one owner.
   */
  const queues = new Map(PRIORITIES.map((priority) => [priority, new Map<object, Entry[]>()]));
  const keyOf = (owner: object): object => (opts.fairness === "fifo" ? queues : owner);
  const running = new Set<Entry>();
  let queued = 0;
  let pumpScheduled = false;

  /** Takes the next entry of the first priority that has one. */
  const take = (): Entry | undefined => {
    for (const queue of queues.values()) {
      for (const [key, list] of queue) {
        const entry = list.shift()!;
        queue.delete(key);
        if (list.length > 0) queue.set(key, list);
        return entry;
      }
    }
    return undefined;
  };

  const pump = (): void => {
    while (running.size < maxConcurrent) {
      const next = take();
      if (!next) return;
      queued -= 1;
      running.add(next);
      next.start();
    }
  };

  const schedulePump = (): void => {
    if (pumpScheduled) {
      return;
    }
    pumpScheduled = true;
    queueMicrotask(() => {
      pumpScheduled = false;
      pump();
    });
  };

  const release = (entry: Entry): void => {
    running.delete(entry);
    pump();
  };

  /** Removes a waiting entry; the others keep their order. */
  const dropQueued = (entry: Entry): void => {
    const queue = queues.get(entry.priority)!;
    const key = keyOf(entry.owner);
    const others = queue.get(key)!.filter((other) => other !== entry);
    if (others.length > 0) queue.set(key, others);
    else queue.delete(key);
    queued -= 1;
    entry.cancelQueued();
  };

  return {
    schedule: <T>(
      task: (signal: AbortSignal) => Promise<T>,
      options: ScheduleOptions,
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const { owner, priority, signal } = options;
        if (signal.aborted) {
          reject(new SchedulerCancelledError("Scheduled task was aborted before it was queued."));
          return;
        }
        const controller = new AbortController();
        const onCallerAbort = (): void => {
          if (running.has(entry)) controller.abort(signal.reason);
          else dropQueued(entry);
        };
        const cleanup = (): void => signal.removeEventListener("abort", onCallerAbort);
        const entry: Entry = {
          owner,
          priority,
          controller,
          start: () => {
            let promise: Promise<T>;
            try {
              promise = Promise.resolve(task(controller.signal));
            } catch (error) {
              promise = Promise.reject(error);
            }
            // Free the slot only when the task settles, even if it ignored its abort.
            promise.then(
              (value) => {
                cleanup();
                release(entry);
                resolve(value);
              },
              (error: unknown) => {
                cleanup();
                release(entry);
                reject(error);
              },
            );
          },
          cancelQueued: () => {
            cleanup();
            reject(new SchedulerCancelledError());
          },
        };
        signal.addEventListener("abort", onCallerAbort, { once: true });
        const queue = queues.get(priority)!;
        const key = keyOf(owner);
        const list = queue.get(key);
        if (list) list.push(entry);
        else queue.set(key, [entry]);
        queued += 1;
        // Nothing waits and a slot is free: start now (no priority to honour, no added latency).
        if (startWhenIdle && queued === 1 && running.size < maxConcurrent && !pumpScheduled) pump();
        else schedulePump();
      }),

    cancelOwner: (owner) => {
      for (const queue of queues.values()) {
        const waiting = queue.get(keyOf(owner)) ?? [];
        for (const entry of waiting) if (entry.owner === owner) dropQueued(entry);
      }
      const reason = new SchedulerCancelledError("Scheduled task was cancelled by its owner.");
      for (const entry of running) if (entry.owner === owner) entry.controller.abort(reason);
    },

    getMetrics: () => ({ running: running.size, queued, maxConcurrent }),
  };
};
