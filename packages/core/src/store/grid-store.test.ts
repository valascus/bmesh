import { describe, expect, it, vi } from "vitest";
import type { GridSnapshot } from "../grid/grid-snapshot";
import type { RenderRow } from "../grid/render-row";
import { createGridStore } from "./grid-store";

interface Row {
  id: string;
}

const dataRow = (id: string): RenderRow<Row> =>
  ({ kind: "data", rowId: id, row: { id } }) as RenderRow<Row>;

const initial = (): GridSnapshot<Row> => ({
  queryState: { kind: "loading", viewQueryKey: "k" },
  rows: [],
  rowsStartIndex: 0,
  rowsStartOffset: 0,
  rowIdByIndex: [],
  pinnedTop: [],
  pinnedBottom: [],
  viewport: { scrollTop: 0, scrollLeft: 0, containerHeight: 640, containerWidth: 0, rowHeight: 32 },
  columnLayout: { columns: [], pinnedLeft: [], center: [], pinnedRight: [] } as never,
  highlights: new Map(),
  selection: { kind: "explicit", rowIds: new Set<string>() },
});

describe("createGridStore", () => {
  it("subscribe/getSnapshot behave like the subscriptions store", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const l = vi.fn();
    const off = store.subscribe(l);
    const before = store.getSnapshot();
    store.update((s) => s);
    expect(l).not.toHaveBeenCalled();
    store.update((s) => ({ ...s, rowsStartIndex: 1 }));
    expect(l).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).not.toBe(before);
    off();
    store.update((s) => ({ ...s, rowsStartIndex: 2 }));
    expect(l).toHaveBeenCalledTimes(1);
  });

  it("batch notifies grid listeners at most once", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const l = vi.fn();
    store.subscribe(l);
    const result = store.batch(() => {
      store.update((s) => ({ ...s, rowsStartIndex: 1 }));
      store.batch(() => store.update((s) => ({ ...s, rowsStartIndex: 2 })));
      store.queryState.dispatch({ kind: "visible-range-success", viewQueryKey: "k", fetchedAt: 1 });
      expect(l).not.toHaveBeenCalled();
      return 42;
    });
    expect(result).toBe(42);
    expect(l).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().rowsStartIndex).toBe(2);
    expect(store.getSnapshot().queryState.kind).toBe("success");
  });

  it("batch without a snapshot change does not notify", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const l = vi.fn();
    store.subscribe(l);
    store.batch(() => store.update((s) => s));
    expect(l).not.toHaveBeenCalled();
  });

  it("structure identity is reused when the ids are unchanged", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const onStructure = vi.fn();
    store.structure.subscribe(onStructure);
    const rows = [dataRow("a"), dataRow("b")];
    store.update((s) => ({ ...s, rows, rowIdByIndex: ["a", "b"], scrollHeight: 64 }));
    const first = store.structure.get();
    expect(first.windowRowIds).toEqual(["a", "b"]);
    expect(onStructure).toHaveBeenCalledTimes(1);

    // Non-structural publication (selection, highlights, a new ids array with the same ids,
    // a replaced data row object): same identity, no structure notification.
    store.update((s) => ({
      ...s,
      rowIdByIndex: ["a", "b"],
      rows: [dataRow("a"), dataRow("b")],
      highlights: new Map([["a", new Set(["x"])]]),
    }));
    expect(store.structure.get()).toBe(first);
    expect(store.structure.version()).toBe(first.version);
    expect(onStructure).toHaveBeenCalledTimes(1);

    store.update((s) => ({ ...s, rows: [rows[1]!], rowIdByIndex: ["b"], rowsStartIndex: 1 }));
    const second = store.structure.get();
    expect(second).not.toBe(first);
    expect(second.version).toBeGreaterThan(first.version);
    expect(second.firstIndex).toBe(1);
    expect(onStructure).toHaveBeenCalledTimes(2);
  });

  it("structure bumps columnLayoutVersion when the layout changes", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const v0 = store.structure.get().columnLayoutVersion;
    store.update((s) => ({ ...s, columnLayout: { ...s.columnLayout } }));
    expect(store.structure.get().columnLayoutVersion).toBe(v0 + 1);
  });

  it("chrome tracks status, total and selection count", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const onChrome = vi.fn();
    store.chrome.subscribe(onChrome);
    expect(store.chrome.get()).toEqual({ status: "loading", selectionCount: 0 });
    const v = store.chrome.version();
    store.update((s) => ({ ...s, rowsStartIndex: 3 }));
    expect(onChrome).not.toHaveBeenCalled();
    store.update((s) => ({
      ...s,
      totalCount: 10,
      selection: { kind: "explicit", rowIds: new Set(["a"]) },
    }));
    expect(onChrome).toHaveBeenCalledTimes(1);
    expect(store.chrome.get()).toEqual({ status: "loading", totalCount: 10, selectionCount: 1 });
    expect(store.chrome.version()).toBe(v + 1);
  });

  it("queryState.start/invalidate carry the last good rows", () => {
    const store = createGridStore<Row>({ initial: initial() });
    store.queryState.dispatch({ kind: "visible-range-success", viewQueryKey: "k", fetchedAt: 5 });
    store.queryState.invalidate();
    const qs = store.getSnapshot().queryState;
    expect(qs.kind).toBe("refreshing");
    store.queryState.start("k2");
    expect(store.getSnapshot().queryState).toMatchObject({ viewQueryKey: "k2" });
  });

  it("group listeners fire per path key; destroy clears everything", () => {
    const store = createGridStore<Row>({ initial: initial() });
    const a = vi.fn();
    const b = vi.fn();
    const offA = store.subscribeGroup("g|a", a);
    store.subscribeGroup("g|b", b);
    store.notifyGroup("g|a");
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    offA();
    store.notifyGroup("g|a");
    expect(a).toHaveBeenCalledTimes(1);
    expect(store.nextIntentId()).toBe(1);
    expect(store.nextIntentId()).toBe(2);
    const l = vi.fn();
    store.subscribe(l);
    store.destroy();
    store.update((s) => ({ ...s, rowsStartIndex: 9 }));
    store.notifyGroup("g|b");
    expect(l).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();
  });
});
