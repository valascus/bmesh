import { describe, expect, it } from "vitest";
import type { Range } from "../adapter/query";
import { createRowCache } from "./row-cache";

interface Row {
  id: string;
}

const offsetRange = (offset: number, limit: number): Range => ({ kind: "offset", offset, limit });

describe("createRowCache (random-access)", () => {
  it("stores and retrieves a range", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [{ id: "a" }], fetchedAt: 0 });
    const entry = cache.get("v1", "r1");
    expect(entry?.state).toBe("success");
    expect(entry?.startIndex).toBe(0);
    expect(entry?.length).toBe(1);
    expect(entry?.rows?.map((r) => r.id)).toEqual(["a"]);
  });

  it("evicts least-recently-touched range when over capacity", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 2 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [], fetchedAt: 0 });
    cache.markLoading("v1", "r2", offsetRange(10, 10), 10);
    cache.commitSuccess("v1", "r2", { rows: [], fetchedAt: 0 });
    cache.touch("v1", "r1");
    cache.markLoading("v1", "r3", offsetRange(20, 10), 20);
    cache.commitSuccess("v1", "r3", { rows: [], fetchedAt: 0 });
    expect(cache.get("v1", "r2")).toBeUndefined();
    expect(cache.get("v1", "r1")?.state).toBe("success");
    expect(cache.get("v1", "r3")?.state).toBe("success");
  });

  it("never evicts the protected (visible) range", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 1 });
    cache.markLoading("v1", "visible", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "visible", { rows: [], fetchedAt: 0 });
    cache.protect("v1", "visible");
    cache.markLoading("v1", "other", offsetRange(10, 10), 10);
    cache.commitSuccess("v1", "other", { rows: [], fetchedAt: 0 });
    expect(cache.get("v1", "visible")?.state).toBe("success");
  });

  it("clear(viewKey) drops all entries for that view", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [], fetchedAt: 0 });
    cache.markLoading("v2", "r2", offsetRange(0, 10), 0);
    cache.commitSuccess("v2", "r2", { rows: [], fetchedAt: 0 });
    cache.clear("v1");
    expect(cache.get("v1", "r1")).toBeUndefined();
    expect(cache.get("v2", "r2")?.state).toBe("success");
  });

  it("findContaining returns the entry containing an absolute index", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", {
      rows: Array.from({ length: 10 }, (_, i) => ({ id: String(i) })),
      fetchedAt: 0,
    });
    expect(cache.findContaining("v1", 3)?.range.kind).toBe("offset");
    expect(cache.findContaining("v1", 50)).toBeUndefined();
  });

  it("entriesByStartIndex returns entries in startIndex order", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r2", offsetRange(20, 10), 20);
    cache.commitSuccess("v1", "r2", { rows: [], fetchedAt: 0 });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", { rows: [], fetchedAt: 0 });
    const list = cache.entriesByStartIndex("v1");
    expect(list.map((e) => e.startIndex)).toEqual([0, 20]);
  });

  it("findAbsoluteIndexByRowId maps a rowId to its projected absolute index", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 3), 0);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }],
      rowIdByIndex: ["a", "b", "c"],
      fetchedAt: 0,
    });
    cache.markLoading("v1", "r2", offsetRange(10, 2), 10);
    cache.commitSuccess("v1", "r2", {
      rows: [{ id: "k" }, { id: "l" }],
      rowIdByIndex: ["k", "l"],
      fetchedAt: 0,
    });

    expect(cache.findAbsoluteIndexByRowId("v1", "b")).toBe(1);
    expect(cache.findAbsoluteIndexByRowId("v1", "l")).toBe(11);
    expect(cache.findAbsoluteIndexByRowId("v1", "missing")).toBeUndefined();
    expect(cache.findAbsoluteIndexByRowId("unknown-view", "b")).toBeUndefined();
  });
});

describe("createRowCache (incremental-window)", () => {
  it("does not evict by default", () => {
    const cache = createRowCache<Row>({ mode: "incremental-window" });
    for (let i = 0; i < 100; i += 1) {
      cache.markLoading("v1", `r${i}`, offsetRange(i, 1), i);
      cache.commitSuccess("v1", `r${i}`, { rows: [{ id: String(i) }], fetchedAt: i });
    }
    expect(cache.get("v1", "r0")?.state).toBe("success");
  });

  it("respects maxLoadedRows by evicting the oldest entries", () => {
    const cache = createRowCache<Row>({ mode: "incremental-window", maxLoadedRows: 30 });
    for (let i = 0; i < 5; i += 1) {
      cache.markLoading("v1", `r${i}`, offsetRange(i * 10, 10), i * 10);
      cache.commitSuccess("v1", `r${i}`, {
        rows: Array.from({ length: 10 }, (_, j) => ({ id: `${i}-${j}` })),
        fetchedAt: i,
      });
    }
    expect(cache.get("v1", "r0")).toBeUndefined();
    expect(cache.get("v1", "r1")).toBeUndefined();
    expect(cache.get("v1", "r4")?.state).toBe("success");
  });
});

describe("createRowCache.applyStructuralPatch", () => {
  it("invalidates row-insert inside a cached range and shifts later entries", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 5), 0);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      rowIdByIndex: ["a", "b", "c", "d", "e"],
      fetchedAt: 0,
    });
    cache.markLoading("v1", "r2", offsetRange(5, 5), 5);
    cache.commitSuccess("v1", "r2", {
      rows: [{ id: "f" }, { id: "g" }, { id: "h" }, { id: "i" }, { id: "j" }],
      rowIdByIndex: ["f", "g", "h", "i", "j"],
      fetchedAt: 0,
    });
    const result = cache.applyStructuralPatch("v1", {
      kind: "row-insert",
      rowId: "x",
      row: { id: "x" },
      index: 2,
    });
    expect(result.applied).toBe(false);
    expect(result.invalidatedRangeKeys).toEqual(["r1"]);
    expect(cache.get("v1", "r1")).toBeUndefined();
    expect(cache.get("v1", "r2")?.startIndex).toBe(6);
    expect(cache.get("v1", "r2")?.rowIdByIndex).toEqual(["f", "g", "h", "i", "j"]);
  });

  it("row-insert before a cached range shifts its startIndex by +1", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(10, 5), 10);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      fetchedAt: 0,
    });
    const result = cache.applyStructuralPatch("v1", {
      kind: "row-insert",
      rowId: "x",
      row: { id: "x" },
      index: 0,
    });
    expect(result.applied).toBe(true);
    expect(cache.get("v1", "r1")?.startIndex).toBe(11);
  });

  it("invalidates the affected range on row-delete within the entry (boundary unknown)", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 5), 0);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      fetchedAt: 0,
    });
    const result = cache.applyStructuralPatch("v1", {
      kind: "row-delete",
      rowId: "c",
      row: { id: "c" },
      index: 2,
    });
    expect(result.invalidatedRangeKeys).toEqual(["r1"]);
    expect(cache.get("v1", "r1")).toBeUndefined();
  });

  it("row-delete before a cached range shifts its startIndex by -1", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(10, 5), 10);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      fetchedAt: 0,
    });
    cache.applyStructuralPatch("v1", {
      kind: "row-delete",
      rowId: "x",
      row: { id: "x" },
      index: 0,
    });
    expect(cache.get("v1", "r1")?.startIndex).toBe(9);
  });

  it("invalidates all row-move ranges between source and destination", () => {
    const cache = createRowCache<Row>({ mode: "random-access", maxCachedRanges: 4 });
    cache.markLoading("v1", "r1", offsetRange(0, 5), 0);
    cache.commitSuccess("v1", "r1", {
      rows: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }, { id: "e" }],
      fetchedAt: 0,
    });
    cache.markLoading("v1", "r2", offsetRange(5, 5), 5);
    cache.commitSuccess("v1", "r2", {
      rows: [{ id: "f" }, { id: "g" }, { id: "h" }, { id: "i" }, { id: "j" }],
      fetchedAt: 0,
    });
    cache.markLoading("v1", "r3", offsetRange(10, 5), 10);
    cache.commitSuccess("v1", "r3", {
      rows: [{ id: "k" }, { id: "l" }, { id: "m" }, { id: "n" }, { id: "o" }],
      fetchedAt: 0,
    });
    const result = cache.applyStructuralPatch("v1", {
      kind: "row-move",
      rowId: "a",
      fromIndex: 0,
      toIndex: 12,
    });
    expect(result.invalidatedRangeKeys).toEqual(["r1", "r2", "r3"]);
    expect(cache.entriesByStartIndex("v1")).toEqual([]);
  });
});

describe("createRowCache.loadedRowCount", () => {
  it("sums entry lengths", () => {
    const cache = createRowCache<Row>({ mode: "incremental-window" });
    cache.markLoading("v1", "r1", offsetRange(0, 10), 0);
    cache.commitSuccess("v1", "r1", {
      rows: Array.from({ length: 10 }, (_, i) => ({ id: String(i) })),
      fetchedAt: 0,
    });
    cache.markLoading("v1", "r2", offsetRange(10, 5), 10);
    cache.commitSuccess("v1", "r2", {
      rows: Array.from({ length: 5 }, (_, i) => ({ id: String(i + 10) })),
      fetchedAt: 0,
    });
    expect(cache.loadedRowCount("v1")).toBe(15);
  });
});
