import { describe, expect, it, vi } from "vitest";
import { createChannel } from "./events";

describe("createChannel", () => {
  it("delivers events to all subscribers", () => {
    const ch = createChannel<number>();
    const a = vi.fn();
    const b = vi.fn();
    ch.observable.subscribe(a);
    ch.observable.subscribe(b);
    ch.emit(1);
    expect(a).toHaveBeenCalledWith(1);
    expect(b).toHaveBeenCalledWith(1);
  });

  it("unsubscribe stops further notifications", () => {
    const ch = createChannel<number>();
    const a = vi.fn();
    const unsubscribe = ch.observable.subscribe(a);
    ch.emit(1);
    unsubscribe();
    ch.emit(2);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("hasSubscribers reflects subscriber count", () => {
    const ch = createChannel<number>();
    expect(ch.hasSubscribers()).toBe(false);
    const off = ch.observable.subscribe(() => {});
    expect(ch.hasSubscribers()).toBe(true);
    off();
    expect(ch.hasSubscribers()).toBe(false);
  });

  it("does not crash if listener unsubscribes during emit", () => {
    const ch = createChannel<number>();
    let unsubscribe = () => {};
    const a = vi.fn(() => {
      unsubscribe();
    });
    const b = vi.fn();
    unsubscribe = ch.observable.subscribe(a);
    ch.observable.subscribe(b);
    ch.emit(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
