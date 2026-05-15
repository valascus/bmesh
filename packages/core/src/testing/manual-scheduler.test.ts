import { describe, expect, it, vi } from "vitest";
import { createManualScheduler } from "./manual-scheduler";

describe("createManualScheduler", () => {
  it("tick() runs queued frame tasks", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    scheduler.scheduleFrame(task);
    expect(task).not.toHaveBeenCalled();
    scheduler.tick();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("tick() does not re-run already-fired frame tasks", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    scheduler.scheduleFrame(task);
    scheduler.tick();
    scheduler.tick();
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("cancel removes the frame task before tick", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleFrame(task);
    cancel();
    scheduler.tick();
    expect(task).not.toHaveBeenCalled();
  });

  it("advance(ms) fires expired timer tasks in order", () => {
    const scheduler = createManualScheduler();
    const calls: string[] = [];
    scheduler.scheduleAfter(50, () => calls.push("b"));
    scheduler.scheduleAfter(10, () => calls.push("a"));
    scheduler.advance(60);
    expect(calls).toEqual(["a", "b"]);
  });

  it("advance(ms) does not re-run already-fired timer tasks", () => {
    const scheduler = createManualScheduler();
    const task = vi.fn();
    scheduler.scheduleAfter(10, task);
    scheduler.advance(20);
    scheduler.advance(20);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("now() reflects accumulated advance()", () => {
    const scheduler = createManualScheduler();
    const start = scheduler.now();
    scheduler.advance(100);
    expect(scheduler.now() - start).toBe(100);
  });

  it("pendingFrameCount and pendingTimerCount reflect outstanding tasks", () => {
    const scheduler = createManualScheduler();
    scheduler.scheduleFrame(() => {});
    scheduler.scheduleFrame(() => {});
    scheduler.scheduleAfter(10, () => {});
    expect(scheduler.pendingFrameCount()).toBe(2);
    expect(scheduler.pendingTimerCount()).toBe(1);
    scheduler.tick();
    expect(scheduler.pendingFrameCount()).toBe(0);
    scheduler.advance(20);
    expect(scheduler.pendingTimerCount()).toBe(0);
  });
});
