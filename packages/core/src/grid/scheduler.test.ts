import { describe, expect, it, vi } from "vitest";
import { createDefaultScheduler } from "./scheduler";

describe("createDefaultScheduler", () => {
  it("schedules a frame task and runs it", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    scheduler.scheduleFrame(task);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("cancels a scheduled frame", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleFrame(task);
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(task).not.toHaveBeenCalled();
  });

  it("schedules a delayed task and cancels it", async () => {
    const scheduler = createDefaultScheduler();
    const task = vi.fn();
    const cancel = scheduler.scheduleAfter(50, task);
    cancel();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(task).not.toHaveBeenCalled();
  });

  it("returns monotonic now()", () => {
    const scheduler = createDefaultScheduler();
    const a = scheduler.now();
    const b = scheduler.now();
    expect(b).toBeGreaterThanOrEqual(a);
  });
});
