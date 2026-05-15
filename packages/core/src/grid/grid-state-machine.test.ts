import { describe, expect, it } from "vitest";
import { reduceQueryState, type GridQueryState } from "./grid-state-machine";

const idle: GridQueryState<unknown> = { kind: "idle" };

describe("reduceQueryState", () => {
  it("idle + start-query → loading", () => {
    const next = reduceQueryState(idle, { kind: "start-query", viewQueryKey: "v1" });
    expect(next).toEqual({ kind: "loading", viewQueryKey: "v1" });
  });

  it("loading + visible-range-success → success", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-success",
      viewQueryKey: "v1",
      fetchedAt: 1,
    });
    expect(next).toEqual({ kind: "success", viewQueryKey: "v1", fetchedAt: 1 });
  });

  it("success + start-query (new view) → refreshing with previousViewQueryKey", () => {
    const s: GridQueryState<unknown> = { kind: "success", viewQueryKey: "v1", fetchedAt: 1 };
    const next = reduceQueryState(s, {
      kind: "start-query",
      viewQueryKey: "v2",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    });
    expect(next.kind).toBe("refreshing");
    if (next.kind === "refreshing") {
      expect(next.viewQueryKey).toBe("v2");
      expect(next.previousViewQueryKey).toBe("v1");
    }
  });

  it("success + invalidate → refreshing same view", () => {
    const s: GridQueryState<unknown> = { kind: "success", viewQueryKey: "v1", fetchedAt: 1 };
    const next = reduceQueryState(s, {
      kind: "invalidate",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    });
    expect(next.kind).toBe("refreshing");
    if (next.kind === "refreshing") expect(next.viewQueryKey).toBe("v1");
  });

  it("refreshing + visible-range-success (current view) → success", () => {
    const s: GridQueryState<unknown> = {
      kind: "refreshing",
      viewQueryKey: "v2",
      previousViewQueryKey: "v1",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    };
    const next = reduceQueryState(s, {
      kind: "visible-range-success",
      viewQueryKey: "v2",
      fetchedAt: 5,
    });
    expect(next).toEqual({ kind: "success", viewQueryKey: "v2", fetchedAt: 5 });
  });

  it("loading + visible-range-error → error with no lastGood", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-error",
      viewQueryKey: "v1",
      error: { kind: "network", message: "boom" },
    });
    expect(next.kind).toBe("error");
  });

  it("refreshing + visible-range-error preserves lastGood", () => {
    const s: GridQueryState<unknown> = {
      kind: "refreshing",
      viewQueryKey: "v2",
      lastGood: { viewQueryKey: "v1", rows: [], fetchedAt: 1 },
    };
    const next = reduceQueryState(s, {
      kind: "visible-range-error",
      viewQueryKey: "v2",
      error: { kind: "network", message: "boom" },
    });
    expect(next.kind).toBe("error");
    if (next.kind === "error") {
      expect(next.lastGood?.viewQueryKey).toBe("v1");
    }
  });

  it("ignores cache events for a superseded view query", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v2" };
    const next = reduceQueryState(s, {
      kind: "visible-range-success",
      viewQueryKey: "v1",
      fetchedAt: 1,
    });
    expect(next).toBe(s);
  });

  it("ignores aborted-kind errors", () => {
    const s: GridQueryState<unknown> = { kind: "loading", viewQueryKey: "v1" };
    const next = reduceQueryState(s, {
      kind: "visible-range-error",
      viewQueryKey: "v1",
      error: { kind: "aborted", message: "superseded" },
    });
    expect(next).toBe(s);
  });

  it("destroyed event returns idle terminal", () => {
    const s: GridQueryState<unknown> = { kind: "success", viewQueryKey: "v1", fetchedAt: 1 };
    const next = reduceQueryState(s, { kind: "destroyed" });
    expect(next).toEqual({ kind: "idle" });
  });
});
