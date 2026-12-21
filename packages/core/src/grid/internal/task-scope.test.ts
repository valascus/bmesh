import { describe, expect, it } from "vitest";
import { createManualScheduler } from "../../testing/manual-scheduler";
import { createTaskScope } from "./task-scope";

describe("createTaskScope", () => {
  it("runs a frame task once on the next tick", () => {
    const scheduler = createManualScheduler();
    const scope = createTaskScope(scheduler);
    let runs = 0;
    scope.frame(() => (runs += 1));
    scheduler.tick();
    scheduler.tick();
    expect(runs).toBe(1);
  });

  it("runs a timer task when its delay elapses", () => {
    const scheduler = createManualScheduler();
    const scope = createTaskScope(scheduler);
    let runs = 0;
    scope.after(100, () => (runs += 1));
    scheduler.advance(99);
    expect(runs).toBe(0);
    scheduler.advance(1);
    expect(runs).toBe(1);
  });

  it("cancel() drops a single task and is idempotent", () => {
    const scheduler = createManualScheduler();
    const scope = createTaskScope(scheduler);
    let runs = 0;
    const cancel = scope.frame(() => (runs += 1));
    cancel();
    cancel();
    scheduler.tick();
    expect(runs).toBe(0);
    expect(scheduler.pendingFrameCount()).toBe(0);
  });

  it("cancelAll() drops every pending frame and timer", () => {
    const scheduler = createManualScheduler();
    const scope = createTaskScope(scheduler);
    let runs = 0;
    scope.frame(() => (runs += 1));
    scope.frame(() => (runs += 1));
    scope.after(10, () => (runs += 1));
    scope.cancelAll();
    scheduler.tick();
    scheduler.advance(10);
    expect(runs).toBe(0);
    expect(scheduler.pendingFrameCount()).toBe(0);
    expect(scheduler.pendingTimerCount()).toBe(0);
  });

  it("cancelAll() does not touch tasks that already ran, nor tasks of another scope", () => {
    const scheduler = createManualScheduler();
    const a = createTaskScope(scheduler);
    const b = createTaskScope(scheduler);
    const ran: string[] = [];
    const cancelRan = a.frame(() => ran.push("a1"));
    scheduler.tick();
    a.frame(() => ran.push("a2"));
    b.frame(() => ran.push("b1"));
    a.cancelAll();
    cancelRan();
    scheduler.tick();
    expect(ran).toEqual(["a1", "b1"]);
  });

  it("a task may schedule a follow-up in the same scope", () => {
    const scheduler = createManualScheduler();
    const scope = createTaskScope(scheduler);
    const ran: number[] = [];
    scope.frame(() => {
      ran.push(1);
      scope.frame(() => ran.push(2));
    });
    scheduler.tick();
    scheduler.tick();
    expect(ran).toEqual([1, 2]);
  });
});
