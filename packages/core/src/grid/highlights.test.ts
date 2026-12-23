import { describe, expect, it } from "vitest";
import { createHighlightStore } from "./highlights";

describe("createHighlightStore", () => {
  it("adds a class to multiple rows", () => {
    const store = createHighlightStore();
    store.add(["r1", "r2"], "paired");
    expect(store.snapshot().get("r1")?.has("paired")).toBe(true);
    expect(store.snapshot().get("r2")?.has("paired")).toBe(true);
  });

  it("clearHighlight(className) removes the class across all rows", () => {
    const store = createHighlightStore();
    store.add(["r1", "r2"], "paired");
    store.add(["r1"], "focus");
    store.clear("paired");
    expect(store.snapshot().get("r1")?.has("paired")).toBe(false);
    expect(store.snapshot().get("r1")?.has("focus")).toBe(true);
    expect(store.snapshot().get("r2")).toBeUndefined();
  });

  it("clearHighlight() with no argument clears everything", () => {
    const store = createHighlightStore();
    store.add(["r1"], "x");
    store.add(["r2"], "y");
    store.clear();
    expect(store.snapshot().size).toBe(0);
  });

  it("is another snapshot only when something changes (idempotent)", () => {
    const store = createHighlightStore();
    store.add(["r1", "r1"], "x");
    const before = store.snapshot();
    const { size } = before;
    store.add(["r1"], "x");
    store.clear("y");
    expect(store.snapshot()).toBe(before);
    store.add(["r2"], "y");
    expect([size, before.size, store.snapshot().size]).toEqual([1, 1, 2]);
  });

  it("snapshot returns a stable reference between mutations", () => {
    const store = createHighlightStore();
    store.add(["r1"], "x");
    const snap1 = store.snapshot();
    const snap2 = store.snapshot();
    expect(snap1).toBe(snap2);
  });

  it("snapshot returns a fresh reference after mutation", () => {
    const store = createHighlightStore();
    store.add(["r1"], "x");
    const snap1 = store.snapshot();
    store.add(["r2"], "y");
    expect(store.snapshot()).not.toBe(snap1);
  });
});
