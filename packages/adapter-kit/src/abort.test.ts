import { afterEach, describe, expect, it, vi } from "vitest";
import { composeSignals, releaseSignal } from "./abort";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("composeSignals", () => {
  it("returns undefined when given no signals and no timeout", () => {
    expect(composeSignals([])).toBeUndefined();
  });

  it("returns the lone signal when only one is provided and no timeout", () => {
    const controller = new AbortController();
    expect(composeSignals([controller.signal])).toBe(controller.signal);
  });

  it("aborts when any composed signal aborts", () => {
    const a = new AbortController();
    const b = new AbortController();
    const composed = composeSignals([a.signal, b.signal]);
    expect(composed?.aborted).toBe(false);
    b.abort();
    expect(composed?.aborted).toBe(true);
  });

  it("includes a timeout signal when timeoutMs is provided", () => {
    const composed = composeSignals([], 5);
    expect(composed).toBeInstanceOf(AbortSignal);
    expect(composed?.aborted).toBe(false);
  });

  it("ignores undefined signals", () => {
    const a = new AbortController();
    const composed = composeSignals([undefined, a.signal, undefined]);
    expect(composed).toBe(a.signal);
  });

  it("ignores a non-positive timeout", () => {
    const a = new AbortController();
    expect(composeSignals([a.signal], 0)).toBe(a.signal);
    expect(composeSignals([], 0)).toBeUndefined();
  });

  it("clears the timeout timer once the composed signal aborts via a caller signal", () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const a = new AbortController();
    const composed = composeSignals([a.signal], 1000);
    expect(composed).toBeInstanceOf(AbortSignal);

    // Caller aborts before the timeout fires: the dangling timer must be cleared.
    a.abort();
    expect(composed?.aborted).toBe(true);
    expect(clearSpy).toHaveBeenCalled();

    // No timer remains to fire later.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still aborts on timeout when no caller signal aborts first", () => {
    vi.useFakeTimers();
    const composed = composeSignals([], 1000);
    expect(composed?.aborted).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(composed?.aborted).toBe(true);
  });

  it("INV-13 leaves no timer behind once the request is over", () => {
    vi.useFakeTimers();
    const signal = composeSignals([new AbortController().signal], 60_000);
    expect(vi.getTimerCount()).toBe(1);
    releaseSignal(signal);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(signal?.aborted).toBe(false);
    // Twice, and for a signal without a timeout: nothing happens.
    releaseSignal(signal);
    releaseSignal(new AbortController().signal);
    releaseSignal(undefined);
  });

  it("starts no timer for a request that is aborted already", () => {
    vi.useFakeTimers();
    expect(composeSignals([AbortSignal.abort()], 60_000)?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
