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
  readonly cancelQueued: (reason: unknown) => void;
  state: "queued" | "running" | "done";
}

/** Per-priority queue. `shift` picks the next entry; `remove*` never reorder the rest. */
interface PriorityQueue {
  push(entry: Entry): void;
  shift(): Entry | undefined;
  remove(entry: Entry): void;
  removeOwner(owner: object): Entry[];
}

const createFifoQueue = (): PriorityQueue => {
  let items: Entry[] = [];
  return {
    push: (entry) => {
      items.push(entry);
    },
    shift: () => items.shift(),
    remove: (entry) => {
      const index = items.indexOf(entry);
      if (index >= 0) {
        items.splice(index, 1);
      }
    },
    removeOwner: (owner) => {
      const removed = items.filter((entry) => entry.owner === owner);
      if (removed.length > 0) {
        items = items.filter((entry) => entry.owner !== owner);
      }
      return removed;
    },
  };
};

/** Owners keep arrival order; serving an owner moves it behind the others (round-robin). */
const createRoundRobinQueue = (): PriorityQueue => {
  const byOwner = new Map<object, Entry[]>();
  return {
    push: (entry) => {
      const list = byOwner.get(entry.owner);
      if (list) {
        list.push(entry);
      } else {
        byOwner.set(entry.owner, [entry]);
      }
    },
    shift: () => {
      const first = byOwner.entries().next();
      if (first.done) {
        return undefined;
      }
      const [owner, list] = first.value;
      const entry = list.shift();
      byOwner.delete(owner);
      if (list.length > 0) {
        byOwner.set(owner, list);
      }
      return entry;
    },
    remove: (entry) => {
      const list = byOwner.get(entry.owner);
      if (!list) {
        return;
      }
      const index = list.indexOf(entry);
      if (index >= 0) {
        list.splice(index, 1);
      }
      if (list.length === 0) {
        byOwner.delete(entry.owner);
      }
    },
    removeOwner: (owner) => {
      const list = byOwner.get(owner);
      byOwner.delete(owner);
      return list ?? [];
    },
  };
};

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
  const makeQueue = opts.fairness === "fifo" ? createFifoQueue : createRoundRobinQueue;
  const queues = new Map<FetchPriority, PriorityQueue>(
    PRIORITIES.map((priority) => [priority, makeQueue()]),
  );
  const runningByOwner = new Map<object, Set<Entry>>();
  let running = 0;
  let queued = 0;
  let pumpScheduled = false;

  const pump = (): void => {
    while (running < maxConcurrent && queued > 0) {
      let next: Entry | undefined;
      for (const priority of PRIORITIES) {
        next = queues.get(priority)?.shift();
        if (next) {
          break;
        }
      }
      if (!next) {
        return;
      }
      queued -= 1;
      running += 1;
      next.state = "running";
      let set = runningByOwner.get(next.owner);
      if (!set) {
        set = new Set();
        runningByOwner.set(next.owner, set);
      }
      set.add(next);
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
    entry.state = "done";
    running -= 1;
    const set = runningByOwner.get(entry.owner);
    if (set) {
      set.delete(entry);
      if (set.size === 0) {
        runningByOwner.delete(entry.owner);
      }
    }
    pump();
  };

  const dropQueued = (entry: Entry, reason: unknown): void => {
    queues.get(entry.priority)?.remove(entry);
    queued -= 1;
    entry.state = "done";
    entry.cancelQueued(reason);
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
          if (entry.state === "queued") {
            dropQueued(entry, signal.reason);
          } else if (entry.state === "running") {
            controller.abort(signal.reason);
          }
        };
        const cleanup = (): void => signal.removeEventListener("abort", onCallerAbort);
        const entry: Entry = {
          owner,
          priority,
          controller,
          state: "queued",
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
        queues.get(priority)?.push(entry);
        queued += 1;
        // Nothing waits and a slot is free: start now (no priority to honour, no added latency).
        if (startWhenIdle && queued === 1 && running < maxConcurrent && !pumpScheduled) pump();
        else schedulePump();
      }),

    cancelOwner: (owner) => {
      for (const priority of PRIORITIES) {
        for (const entry of queues.get(priority)?.removeOwner(owner) ?? []) {
          queued -= 1;
          entry.state = "done";
          entry.cancelQueued(undefined);
        }
      }
      const set = runningByOwner.get(owner);
      if (set) {
        const reason = new SchedulerCancelledError("Scheduled task was cancelled by its owner.");
        for (const entry of set) {
          entry.controller.abort(reason);
        }
      }
    },

    getMetrics: () => ({ running, queued, maxConcurrent }),
  };
};
