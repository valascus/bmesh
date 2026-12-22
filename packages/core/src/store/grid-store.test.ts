import { Sel } from "../selection/sel";
import { describe, expect, it, vi } from "vitest";
import type { GridSnapshot } from "../grid/grid-snapshot";
import { createGridStore, invalidateQueryState, startQueryState } from "./grid-store";

interface Row {
  id: string;
}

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
  selection: Sel.fromIds([]),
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

  it("startQueryState/invalidateQueryState carry the last good rows", () => {
    const store = createGridStore<Row>({ initial: initial() });
    store.queryState.dispatch({ kind: "visible-range-success", viewQueryKey: "k", fetchedAt: 5 });
    store.update((s) => ({ ...s, queryState: invalidateQueryState(s) }));
    const qs = store.getSnapshot().queryState;
    expect(qs.kind).toBe("refreshing");
    store.update((s) => ({ ...s, queryState: startQueryState(s, "k2") }));
    expect(store.getSnapshot().queryState).toMatchObject({ viewQueryKey: "k2" });
  });

  it("intent ids count up; destroy clears everything", () => {
    const store = createGridStore<Row>({ initial: initial() });
    expect(store.nextIntentId()).toBe(1);
    expect(store.nextIntentId()).toBe(2);
    const l = vi.fn();
    store.subscribe(l);
    store.destroy();
    store.update((s) => ({ ...s, rowsStartIndex: 9 }));
    expect(l).not.toHaveBeenCalled();
  });
});
