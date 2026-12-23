import { describe, expect, it, vi } from "vitest";
import {
  Sel,
  createGrid,
  densityOf,
  interactionOf,
  scopedSelection,
  type GridApi,
} from "@bmesh/core";
import { createManualScheduler, type ManualScheduler } from "@bmesh/core/testing";
import { makeCountingAdapter, testGetRowId, type TestRow } from "../hooks/test-adapters";
import { gridSourceOf } from "./grid-source";

const drain = async (scheduler: ManualScheduler): Promise<void> => {
  for (let i = 0; i < 10; i += 1) {
    scheduler.tick();
    scheduler.advance(50);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
};

const startedGrid = async (): Promise<{ api: GridApi<TestRow>; scheduler: ManualScheduler }> => {
  const scheduler = createManualScheduler();
  const { adapter } = makeCountingAdapter();
  const api = createGrid<TestRow>({
    selection: scopedSelection(),
    adapter,
    getRowId: testGetRowId,
    rowHeight: 32,
    scheduler,
  });
  api.setViewport({ scrollTop: 0, containerHeight: 320, containerWidth: 600 });
  await drain(scheduler);
  return { api, scheduler };
};

describe("gridSourceOf (snapshot adapter)", () => {
  it("is cached per api", async () => {
    const { api } = await startedGrid();
    expect(gridSourceOf(api)).toBe(gridSourceOf(api));
  });

  it("uses one api.subscribe for every channel", async () => {
    const { api } = await startedGrid();
    const spy = vi.spyOn(api, "subscribe");
    const source = gridSourceOf(api);
    const offs = [
      source.subscribeStructure(() => {}),
      source.subscribeChrome(() => {}),
      source.subscribeRowState("1", () => {}),
      source.subscribeRowState("2", () => {}),
      source.subscribeScroll(() => {}),
      source.subscribeSnapshot(() => {}),
    ];
    expect(spy).toHaveBeenCalledTimes(1);
    for (const off of offs) off();
  });

  it("T-RN-24 tells of other words once, and never of a scroll", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const words = vi.fn();
    const all = vi.fn();
    const offs = [source.subscribeWords(words), source.subscribeSnapshot(all)];
    api.setViewport({ scrollLeft: 10 });
    await drain(scheduler);
    words.mockClear(); // the first publication says what the words are
    all.mockClear();

    api.setViewport({ scrollLeft: 40 });
    await drain(scheduler);
    api.setViewport({ scrollTop: 64 });
    await drain(scheduler);
    expect(all).toHaveBeenCalled();
    expect(words).not.toHaveBeenCalled();

    api.setMessages({ "grid.loading": "Wait" });
    api.setViewport({ scrollLeft: 0 });
    await drain(scheduler);
    expect(words).toHaveBeenCalledTimes(1);
    api.setLocale("de-DE");
    api.setViewport({ scrollLeft: 20 });
    await drain(scheduler);
    expect(words).toHaveBeenCalledTimes(2);
    for (const off of offs) off();
  });

  it("keeps StructureView identity while ids and layout are unchanged", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const structureCalls = vi.fn();
    const off = source.subscribeStructure(structureCalls);
    const before = source.getStructure();
    expect(before.windowRowIds.length).toBeGreaterThan(0);
    expect(before.windowRowIds[0]).toBe("0");

    // Selection and focus change the snapshot but not the structure.
    api.setSelection(Sel.fromIds(["1"]));
    await drain(scheduler);
    expect(source.getStructure()).toBe(before);
    expect(structureCalls).not.toHaveBeenCalled();

    // A column layout change publishes a new view with a bumped layout version.
    api.setColumnWidth("amount", 150);
    await drain(scheduler);
    const after = source.getStructure();
    expect(after).not.toBe(before);
    expect(after.columnLayoutVersion).toBe(before.columnLayoutVersion + 1);
    expect(structureCalls).toHaveBeenCalled();
    off();
  });

  it("a horizontal scroll reaches the scroll channel only, and hides no later change", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const calls = { structure: vi.fn(), chrome: vi.fn(), row: vi.fn(), scroll: vi.fn() };
    const offs = [
      source.subscribeStructure(calls.structure),
      source.subscribeChrome(calls.chrome),
      source.subscribeRowState("1", calls.row),
      source.subscribeScroll(calls.scroll),
    ];
    api.setViewport({ scrollLeft: 5 });
    await drain(scheduler);
    for (const call of Object.values(calls)) call.mockClear();
    const state = source.getSelectorState();

    api.setViewport({ scrollLeft: 40 });
    await drain(scheduler);
    expect(calls.scroll).toHaveBeenCalledTimes(1);
    expect(source.getScroll()).toEqual({ top: 0, left: 40 });
    expect(calls.structure).not.toHaveBeenCalled();
    expect(calls.chrome).not.toHaveBeenCalled();
    expect(calls.row).not.toHaveBeenCalled();

    // A selection and a horizontal scroll in one frame: both arrive.
    api.setViewport({ scrollLeft: 60 });
    api.setSelection(Sel.fromIds(["1"]));
    await drain(scheduler);
    expect(calls.row).toHaveBeenCalledTimes(1);
    expect(calls.chrome).toHaveBeenCalled();
    expect(source.getSelectorState()).not.toBe(state);
    expect(source.getScroll()).toEqual({ top: 0, left: 60 });
    for (const off of offs) off();
  });

  it("a vertical scroll reaches chrome only when a selector reads the window", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const calls = { structure: vi.fn(), chrome: vi.fn(), row: vi.fn() };
    const offs = [
      source.subscribeStructure(calls.structure),
      source.subscribeChrome(calls.chrome),
      source.subscribeRowState("20", calls.row),
    ];
    const scroll = async (scrollTop: number) => {
      for (const call of Object.values(calls)) call.mockClear();
      const before = source.getStructure().firstIndex;
      api.setViewport({ scrollTop });
      await drain(scheduler);
      expect(source.getStructure().firstIndex).toBeGreaterThan(before);
      expect(calls.structure).toHaveBeenCalledTimes(1);
    };
    await scroll(500);
    const state = source.getSelectorState();
    await scroll(560);
    expect(calls.chrome).not.toHaveBeenCalled();
    expect(source.getSelectorState()).toBe(state);

    // Any other change in the same frame arrives, also in the state of a row.
    api.setViewport({ scrollTop: 620 });
    api.setSelection(Sel.fromIds(["20"]));
    await drain(scheduler);
    expect(calls.chrome).toHaveBeenCalled();
    expect(calls.row).toHaveBeenCalledTimes(1);
    expect(source.getRowState("20").selected).toBe(true);

    expect(source.getSelectorState().windowRowIds).toBe(source.getStructure().windowRowIds);
    await scroll(700);
    expect(calls.chrome).toHaveBeenCalledTimes(1);
    expect(source.getSelectorState().windowRowIds).toBe(source.getStructure().windowRowIds);
    for (const off of offs) off();
  });

  it("notifies only the rows whose state changed", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const row1 = vi.fn();
    const row2 = vi.fn();
    const off1 = source.subscribeRowState("1", row1);
    const off2 = source.subscribeRowState("2", row2);
    const state2 = source.getRowState("2");

    api.setSelection(Sel.fromIds(["1"]));
    await drain(scheduler);
    expect(row1).toHaveBeenCalledTimes(1);
    expect(row2).not.toHaveBeenCalled();
    expect(source.getRowState("1").selected).toBe(true);
    expect(source.getRowState("2")).toBe(state2);

    api.focusCell("2", "amount");
    await drain(scheduler);
    expect(row2).toHaveBeenCalledTimes(1);
    expect(source.getRowState("2").focusedColumnId).toBe("amount");
    expect(source.getRowState("2")).toMatchObject({ open: false, editing: false, band: "data" });
    off1();
    off2();
  });

  it("a focus move tells its two rows and the chrome, and works nothing else out again", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const calls = { structure: vi.fn(), chrome: vi.fn(), scroll: vi.fn() };
    const rows = ["1", "2", "3"].map(() => vi.fn());
    const offs = [
      source.subscribeStructure(calls.structure),
      source.subscribeChrome(calls.chrome),
      source.subscribeScroll(calls.scroll),
      ...rows.map((call, i) => source.subscribeRowState(`${i + 1}`, call)),
    ];
    api.setSelection(Sel.fromIds(["3"]));
    api.focusCell("1", "amount", true);
    await drain(scheduler);
    for (const call of [...Object.values(calls), ...rows]) call.mockClear();
    const before = source.getSelectorState();
    const getState = vi.spyOn(api, "getState");
    const isSelected = vi.spyOn(api, "isRowSelected");

    api.focusCell("2", "amount", true);
    expect(rows.map((call) => call.mock.calls.length)).toEqual([1, 1, 0]);
    expect(source.getRowState("1").focusedColumnId).toBeUndefined();
    expect(source.getRowState("2").focusedColumnId).toBe("amount");
    expect(calls.structure).not.toHaveBeenCalled();
    expect(calls.chrome).toHaveBeenCalledTimes(1);
    expect(getState).not.toHaveBeenCalled();
    const after = source.getSelectorState();
    expect(after).toEqual({ ...before, focusedCell: { rowId: "2", columnId: "amount" } });
    expect(after.search).toBeUndefined();
    expect(before.focusedCell).toEqual({ rowId: "1", columnId: "amount" });
    isSelected.mockRestore();

    // What changes after it, or with it, is not missed.
    api.setSearch("x");
    api.setSelection(Sel.fromIds(["1"]));
    api.focusCell("3", "amount", true);
    await drain(scheduler);
    expect(source.getSelectorState().search).toEqual(api.getSearch());
    expect(source.getSelectorState().selectionCount.value).toBe(1);
    expect(source.getRowState("1").selected).toBe(true);
    expect(source.getRowState("3")).toMatchObject({ selected: false, focusedColumnId: "amount" });
    for (const off of offs) off();
  });

  it("a focus move after a change of language tells everyone, as any publication does", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const call = vi.fn();
    const off = source.subscribeSnapshot(call);
    api.focusCell("1", "amount", true);
    api.focusCell("2", "amount", true);
    await drain(scheduler);
    call.mockClear();
    api.focusCell("1", "amount", true);
    expect(call).not.toHaveBeenCalled();
    api.setLocale("pt-PT"); // written into the snapshot, not published
    expect(call).not.toHaveBeenCalled();
    api.focusCell("2", "amount", true);
    expect(call).toHaveBeenCalledTimes(1);
    api.focusCell("1", "amount", true);
    expect(call).toHaveBeenCalledTimes(1);
    off();
  });

  it("a focus move shows the row that was opened meanwhile", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const off = source.subscribeChrome(() => {});
    api.focusCell("1", "amount", true);
    await drain(scheduler);
    source.getSelectorState();
    interactionOf(api).setOpenRow("1");
    api.focusCell("2", "amount", true);
    expect(source.getSelectorState().openRowId).toBe("1");
    off();
  });

  it("tells the selectors when a row is opened or closed", async () => {
    const { api } = await startedGrid();
    const source = gridSourceOf(api);
    const seen: (string | undefined)[] = [];
    const off = source.subscribeChrome(() => seen.push(source.getSelectorState().openRowId));
    interactionOf(api).setOpenRow("1");
    interactionOf(api).setOpenRow("2");
    interactionOf(api).setOpenRow(undefined);
    expect(seen).toEqual(["1", "2", undefined]);
    off();
  });

  it("derives one GridSelectorState per snapshot, with documented defaults for later facets", async () => {
    const { api, scheduler } = await startedGrid();
    const source = gridSourceOf(api);
    const state = source.getSelectorState();
    expect(source.getSelectorState()).toBe(state);
    expect(state.status).toBe("success");
    expect(state.totalCount).toBe(50);
    expect(state.search).toBeUndefined();
    expect(state.filterSlots).toEqual({});
    expect(state.totals).toBeUndefined();
    expect(state.live).toMatchObject({ mode: "apply", stale: false, pendingCount: 0 });
    expect(state.openRowId).toBeUndefined();
    expect(state.windowRowIds).toBe(source.getStructure().windowRowIds);

    api.setSelection(Sel.fromIds(["3", "4"]));
    await drain(scheduler);
    const next = source.getSelectorState();
    expect(next).not.toBe(state);
    expect(next.selectionCount).toEqual({ value: 2, precision: "exact" });
    // Structurally equal facets keep their identity across snapshots.
    expect(next.sort).toBe(state.sort);
  });

  it("detaches from the api when the last listener leaves", async () => {
    const { api } = await startedGrid();
    const unsubscribe = vi.fn();
    const original = api.subscribe.bind(api);
    vi.spyOn(api, "subscribe").mockImplementation((listener) => {
      const off = original(listener);
      return () => {
        unsubscribe();
        off();
      };
    });
    const source = gridSourceOf(api);
    const a = source.subscribeChrome(() => {});
    const b = source.subscribeRowState("1", () => {});
    a();
    expect(unsubscribe).not.toHaveBeenCalled();
    b();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("T-CP-44 what a selector reads is what the grid has", () => {
  it("the look: the one that was set, and its listeners hear of it", async () => {
    const { api } = await startedGrid();
    const source = gridSourceOf(api);
    densityOf(api).setLook({ banded: false });
    expect(source.getSelectorState().look).toEqual({ banded: false, lines: "all" });
    const heard = vi.fn();
    const off = source.subscribeChrome(heard);
    densityOf(api).setLook({ lines: "none" });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(source.getSelectorState().look).toEqual({ banded: false, lines: "none" });
    const state = source.getSelectorState();
    densityOf(api).setLook({ lines: "none" });
    expect(source.getSelectorState()).toBe(state);
    off();
    densityOf(api).setLook({ lines: "all" });
    expect(heard).toHaveBeenCalledTimes(1);
    api.destroy();
  });

  it.each(["exact", "approximate"] as const)("a count that is %s says so", async (totalCount) => {
    const scheduler = createManualScheduler();
    const { adapter } = makeCountingAdapter();
    const api = createGrid<TestRow>({
      adapter: { ...adapter, capabilities: { ...adapter.capabilities, totalCount } },
      getRowId: testGetRowId,
      scheduler,
    });
    api.start();
    expect(gridSourceOf(api).getSelectorState().totalCountPrecision).toBe("none");
    await drain(scheduler);
    const { totalCount: total, totalCountPrecision } = gridSourceOf(api).getSelectorState();
    expect(total).toBeGreaterThan(0);
    expect(totalCountPrecision).toBe(totalCount);
    api.destroy();
  });
});
