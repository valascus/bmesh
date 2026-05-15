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

  it("uses requestAnimationFrame when available", () => {
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;
    const task = vi.fn();
    const cancelRaf = vi.fn();
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(1);
      return 123;
    }) as typeof globalThis.requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      if (id === 123) cancelRaf();
    }) as typeof globalThis.cancelAnimationFrame;

    try {
      const scheduler = createDefaultScheduler();
      const cancel = scheduler.scheduleFrame(task);
      cancel();
      expect(task).toHaveBeenCalledTimes(1);
      expect(cancelRaf).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancel;
    }
  });

  it("falls back to Date.now when performance.now is unavailable", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "performance");
    Object.defineProperty(globalThis, "performance", { configurable: true, value: undefined });
    try {
      const scheduler = createDefaultScheduler();
      expect(scheduler.now()).toBeGreaterThan(0);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "performance", descriptor);
    }
  });
});
