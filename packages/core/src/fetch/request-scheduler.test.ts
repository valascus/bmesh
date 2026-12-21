import { describe, expect, it } from "vitest";
import {
  createRequestScheduler,
  SchedulerCancelledError,
  type FetchPriority,
  type RequestScheduler,
} from "./request-scheduler";

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}
const deferred = <T = void>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve();
  }
};

interface Harness {
  readonly started: string[];
  readonly gates: Map<string, Deferred>;
  enqueue: (
    scheduler: RequestScheduler,
    name: string,
    owner: object,
    priority?: FetchPriority,
    signal?: AbortSignal,
  ) => Promise<string>;
  finish: (name: string) => Promise<void>;
}
const harness = (): Harness => {
  const started: string[] = [];
  const gates = new Map<string, Deferred>();
  return {
    started,
    gates,
    enqueue: (
      scheduler,
      name,
      owner,
      priority = "visible",
      signal = new AbortController().signal,
    ) =>
      scheduler.schedule(
        async () => {
          started.push(name);
          const gate = deferred();
          gates.set(name, gate);
          await gate.promise;
          return name;
        },
        { owner, priority, signal },
      ),
    finish: async (name) => {
      gates.get(name)?.resolve();
      await flush();
    },
  };
};

describe("RequestScheduler", () => {
  it("runs at most maxConcurrent tasks and starts queued ones as slots free", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 2 });
    const h = harness();
    const owner = {};
    const results = ["a", "b", "c"].map((n) => h.enqueue(scheduler, n, owner));
    await flush();
    expect(h.started).toEqual(["a", "b"]);
    expect(scheduler.getMetrics()).toEqual({ running: 2, queued: 1, maxConcurrent: 2 });
    await h.finish("a");
    expect(h.started).toEqual(["a", "b", "c"]);
    await h.finish("b");
    await h.finish("c");
    await expect(Promise.all(results)).resolves.toEqual(["a", "b", "c"]);
    expect(scheduler.getMetrics()).toEqual({ running: 0, queued: 0, maxConcurrent: 2 });
  });

  it("orders by priority across a synchronous burst, whatever the call order", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const h = harness();
    const owner = {};
    const priorities: FetchPriority[] = [
      "aux",
      "prefetch",
      "overscan",
      "group-expand",
      "interactive",
      "visible",
    ];
    for (const p of priorities) {
      void h.enqueue(scheduler, p, owner, p);
    }
    await flush();
    for (const p of [...priorities].reverse()) {
      await h.finish(p);
    }
    expect(h.started).toEqual([...priorities].reverse());
  });

  it("T-BC-10 a queued abort frees no slot and rejects with cancelled", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const h = harness();
    const owner = {};
    const controller = new AbortController();
    const first = h.enqueue(scheduler, "first", owner);
    const aborted = h.enqueue(scheduler, "aborted", owner, "visible", controller.signal);
    const third = h.enqueue(scheduler, "third", owner);
    await flush();
    expect(scheduler.getMetrics()).toMatchObject({ running: 1, queued: 2 });
    controller.abort();
    await expect(aborted).rejects.toBeInstanceOf(SchedulerCancelledError);
    await expect(aborted).rejects.toMatchObject({ name: "SchedulerCancelledError" });
    expect(scheduler.getMetrics()).toMatchObject({ running: 1, queued: 1 });
    await h.finish("first");
    expect(h.started).toEqual(["first", "third"]);
    await h.finish("third");
    await Promise.all([first, third]);
    expect(h.started).not.toContain("aborted");
    expect(scheduler.getMetrics()).toMatchObject({ running: 0, queued: 0 });
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const controller = new AbortController();
    controller.abort();
    await expect(
      scheduler.schedule(async () => 1, {
        owner: {},
        priority: "visible",
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(SchedulerCancelledError);
    expect(scheduler.getMetrics().queued).toBe(0);
  });

  it("aborts a running task through the caller signal, and frees the slot only when it settles", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const controller = new AbortController();
    const gate = deferred<string>();
    let seen: AbortSignal | undefined;
    const running = scheduler.schedule(
      (signal) => {
        seen = signal;
        return gate.promise; // ignores the abort
      },
      { owner: {}, priority: "visible", signal: controller.signal },
    );
    await flush();
    controller.abort();
    expect(seen?.aborted).toBe(true);
    expect(scheduler.getMetrics().running).toBe(1);
    gate.resolve("late");
    await expect(running).resolves.toBe("late");
    expect(scheduler.getMetrics().running).toBe(0);
  });

  it("T-BC-11 round-robin fairness alternates owners at cap 2", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 2 });
    const h = harness();
    const a = {};
    const b = {};
    const names: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      names.push(`a${i}`);
      void h.enqueue(scheduler, `a${i}`, a);
    }
    for (let i = 0; i < 10; i += 1) {
      names.push(`b${i}`);
      void h.enqueue(scheduler, `b${i}`, b);
    }
    await flush();
    // Finish in start order until everything has run.
    for (let i = 0; i < 20; i += 1) {
      await h.finish(h.started[i] as string);
    }
    expect(h.started).toHaveLength(20);
    expect(h.started.map((n) => n[0])).toEqual(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? "a" : "b")),
    );
  });

  it("T-BC-11 priority beats owner order: another owner's visible runs before queued group-expand", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 2 });
    const h = harness();
    const a = {};
    const b = {};
    for (let i = 0; i < 6; i += 1) {
      void h.enqueue(scheduler, `a-expand${i}`, a, "group-expand");
    }
    await flush();
    void h.enqueue(scheduler, "b-visible", b, "visible");
    await flush();
    await h.finish("a-expand0");
    expect(h.started).toEqual(["a-expand0", "a-expand1", "b-visible"]);
  });

  it('fairness "fifo" keeps arrival order within a priority', async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1, fairness: "fifo" });
    const h = harness();
    const a = {};
    const b = {};
    void h.enqueue(scheduler, "a0", a);
    void h.enqueue(scheduler, "a1", a);
    void h.enqueue(scheduler, "b0", b);
    await flush();
    for (const n of ["a0", "a1", "b0"]) {
      await h.finish(n);
    }
    expect(h.started).toEqual(["a0", "a1", "b0"]);
  });

  it("T-BC-12 cancelOwner drops queued tasks, aborts running ones, and leaves other owners alone", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 2 });
    const a = {};
    const b = {};
    const started: string[] = [];
    const aborted: string[] = [];
    const gates = new Map<string, Deferred>();
    const enqueue = (name: string, owner: object): Promise<string> =>
      scheduler.schedule(
        async (signal) => {
          started.push(name);
          signal.addEventListener("abort", () => aborted.push(name), { once: true });
          const gate = deferred();
          gates.set(name, gate);
          await gate.promise;
          return name;
        },
        { owner, priority: "visible", signal: new AbortController().signal },
      );
    const aRunning = enqueue("a0", a);
    const aQueued = [enqueue("a1", a), enqueue("a2", a)];
    const bQueued = [enqueue("b0", b), enqueue("b1", b)];
    await flush();
    expect(started).toEqual(["a0", "b0"]);
    const settled = Promise.allSettled(aQueued);
    scheduler.cancelOwner(a);
    const results = await settled;
    for (const r of results) {
      expect(r.status).toBe("rejected");
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(SchedulerCancelledError);
    }
    expect(aborted).toEqual(["a0"]);
    expect(scheduler.getMetrics()).toMatchObject({ running: 2, queued: 1 });
    // The running task that ignored the abort still frees its slot on settle.
    gates.get("a0")?.resolve();
    await expect(aRunning).resolves.toBe("a0");
    await flush();
    expect(started).toEqual(["a0", "b0", "b1"]);
    gates.get("b0")?.resolve();
    gates.get("b1")?.resolve();
    await expect(Promise.all(bQueued)).resolves.toEqual(["b0", "b1"]);
    expect(aborted).toEqual(["a0"]);
    expect(scheduler.getMetrics()).toMatchObject({ running: 0, queued: 0 });
  });

  it("propagates task rejections and synchronous throws, and frees the slot", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const o = { owner: {}, priority: "visible" as const, signal: new AbortController().signal };
    const boom = new Error("boom");
    await expect(scheduler.schedule(() => Promise.reject(boom), o)).rejects.toBe(boom);
    await expect(
      scheduler.schedule(() => {
        throw boom;
      }, o),
    ).rejects.toBe(boom);
    await expect(scheduler.schedule(async () => 7, o)).resolves.toBe(7);
    expect(scheduler.getMetrics().running).toBe(0);
  });

  it("removes its listener from the caller signal once the task settles", async () => {
    const scheduler = createRequestScheduler({ maxConcurrent: 1 });
    const controller = new AbortController();
    let adds = 0;
    let removes = 0;
    const add = controller.signal.addEventListener.bind(controller.signal);
    const remove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<typeof add>) => {
      adds += 1;
      add(...args);
    }) as typeof add;
    controller.signal.removeEventListener = ((...args: Parameters<typeof remove>) => {
      removes += 1;
      remove(...args);
    }) as typeof remove;
    for (let i = 0; i < 20; i += 1) {
      await scheduler.schedule(async () => i, {
        owner: {},
        priority: "visible",
        signal: controller.signal,
      });
    }
    expect(adds).toBe(20);
    expect(removes).toBe(20);
  });

  it("rejects an invalid maxConcurrent", () => {
    expect(() => createRequestScheduler({ maxConcurrent: 0 })).toThrow(RangeError);
    expect(() => createRequestScheduler({ maxConcurrent: Number.NaN })).toThrow(RangeError);
  });

  it("stress: 1000 random enqueue/abort/cancel operations keep the cap and settle every promise", async () => {
    let seed = 42;
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const max = 3;
    const scheduler = createRequestScheduler({ maxConcurrent: max });
    const owners = [{}, {}, {}, {}];
    const priorities: FetchPriority[] = [
      "visible",
      "interactive",
      "group-expand",
      "overscan",
      "prefetch",
      "aux",
    ];
    const controllers: AbortController[] = [];
    const promises: Promise<unknown>[] = [];
    const pendingGates: Deferred[] = [];
    let running = 0;
    let peak = 0;
    for (let i = 0; i < 1000; i += 1) {
      const roll = rand();
      if (roll < 0.55) {
        const controller = new AbortController();
        controllers.push(controller);
        promises.push(
          scheduler
            .schedule(
              async () => {
                running += 1;
                peak = Math.max(peak, running);
                const gate = deferred();
                pendingGates.push(gate);
                await gate.promise;
                running -= 1;
                return i;
              },
              {
                owner: owners[Math.floor(rand() * owners.length)] as object,
                priority: priorities[Math.floor(rand() * priorities.length)] as FetchPriority,
                signal: controller.signal,
              },
            )
            .catch((e: unknown) => e),
        );
      } else if (roll < 0.7 && controllers.length > 0) {
        controllers[Math.floor(rand() * controllers.length)]?.abort();
      } else if (roll < 0.78) {
        scheduler.cancelOwner(owners[Math.floor(rand() * owners.length)] as object);
      } else {
        const gate = pendingGates.shift();
        gate?.resolve();
        await flush();
      }
      expect(scheduler.getMetrics().running).toBeLessThanOrEqual(max);
      expect(running).toBeLessThanOrEqual(max);
    }
    // Drain: release every gate until nothing is running or queued.
    for (let guard = 0; guard < 5000; guard += 1) {
      const gate = pendingGates.shift();
      if (gate) {
        gate.resolve();
      }
      await flush();
      const m = scheduler.getMetrics();
      if (m.running === 0 && m.queued === 0 && pendingGates.length === 0) {
        break;
      }
    }
    await Promise.all(promises); // every promise settles
    expect(peak).toBeLessThanOrEqual(max);
    expect(scheduler.getMetrics()).toEqual({ running: 0, queued: 0, maxConcurrent: max });
  });
});
