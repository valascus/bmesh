import { describe, expect, it, vi } from "vitest";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { createManualScheduler } from "../testing/manual-scheduler";
import { createGrid } from "./create-grid";
import { createChannel } from "./events";
import type { GridScrollEvent, RowContextMenuEvent, SelectionChangeEvent } from "./events";
import type { PatchObserver } from "../live/patch";

interface Row {
  id: string;
  amount: number;
  name: string;
}

const rows: Row[] = [
  { id: "1", amount: 10, name: "a" },
  { id: "2", amount: 20, name: "b" },
];

const makeAdapter = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [
      { id: "amount", field: "amount", type: "number" },
      { id: "name", field: "name", type: "string" },
    ],
    getRowId: (row) => row.id,
  });

const drain = async (scheduler: ReturnType<typeof createManualScheduler>): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    scheduler.tick();
    await Promise.resolve();
    await Promise.resolve();
  }
};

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

  it("carries an anchor rect, target ids, and a preventDefault flag on a row context-menu event", () => {
    const channel = createChannel<RowContextMenuEvent>();
    const received: RowContextMenuEvent[] = [];
    channel.observable.subscribe((event) => received.push(event));
    channel.emit({
      rowId: "a",
      anchor: { x: 10, y: 20, width: 0, height: 0 },
      preventDefault: false,
    });
    expect(received[0]?.rowId).toBe("a");
    expect(received[0]?.anchor.x).toBe(10);
  });

  it("GridScrollEvent carries a source discriminator", () => {
    const channel = createChannel<GridScrollEvent>();
    const received: GridScrollEvent[] = [];
    channel.observable.subscribe((event) => received.push(event));
    channel.emit({
      scrollTop: 0,
      scrollLeft: 0,
      viewportRows: { firstIndex: 0, lastIndex: 0 },
      source: "api",
    });
    expect(received[0]?.source).toBe("api");
  });
});

describe("SelectionChangeEvent.source", () => {
  it("accepts api | state | patch | view-change", () => {
    const sources: SelectionChangeEvent<unknown>["source"][] = [
      "api",
      "state",
      "patch",
      "view-change",
    ];
    expect(sources).toHaveLength(4);
  });
});

describe("semantic grid events", () => {
  it("emits selectionChange from setSelection and stops after unsubscribe", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    const unsubscribe = grid.events.selectionChange.subscribe((event) => events.push(event));

    const r = grid.setSelection({ kind: "explicit", rowIds: new Set(["1"]), rowAnchorId: "1" });
    unsubscribe();
    grid.setSelection({ kind: "explicit", rowIds: new Set(["2"]) });

    expect(r.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      selection: { kind: "explicit", rowAnchorId: "1" },
      previousSelection: { kind: "explicit" },
      source: "api",
    });
    grid.destroy();
  });

  it("emits selectionChange from full applyState when effective selection changes", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.selectionChange.subscribe((event) => events.push(event));

    const r = grid.applyState({
      version: 1,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      sort: undefined,
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: ["1"], rowAnchorId: "1" },
    });

    expect(r.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: "state" });
    grid.destroy();
  });

  it("emits selectionChange when only rowAnchorId changes", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.setSelection({ kind: "explicit", rowIds: new Set(["1"]), rowAnchorId: "1" });
    grid.events.selectionChange.subscribe((event) => events.push(event));

    const r = grid.setSelection({ kind: "explicit", rowIds: new Set(["1"]), rowAnchorId: "2" });

    expect(r.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      selection: { kind: "explicit", rowAnchorId: "2" },
      previousSelection: { kind: "explicit", rowAnchorId: "1" },
      source: "api",
    });
    grid.destroy();
  });

  it("emits sortChange from setSort when the effective sort changes", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.sortChange.subscribe((event) => events.push(event));

    const first = grid.setSort([{ field: "amount", direction: "asc" }]);

    expect(first.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      sort: [{ field: "amount", direction: "asc" }],
      previousSort: undefined,
      source: "api",
    });
    grid.destroy();
  });

  it("does not emit sortChange for a fresh but equal sort array", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.setSort([{ field: "amount", direction: "asc" }]);
    grid.events.sortChange.subscribe((event) => events.push(event));

    const noOp = grid.setSort([{ field: "amount", direction: "asc" }]);

    expect(noOp.ok).toBe(true);
    expect(events).toHaveLength(0);
    grid.destroy();
  });

  it("stops emitting sortChange after unsubscribe", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    const unsubscribe = grid.events.sortChange.subscribe((event) => events.push(event));

    unsubscribe();
    const r = grid.setSort([{ field: "amount", direction: "desc" }]);

    expect(r.ok).toBe(true);
    expect(events).toHaveLength(0);
    grid.destroy();
  });

  it("emits sortChange from applyState when effective sort changes", () => {
    const grid = createGrid({
      adapter: makeAdapter(),
      getRowId: (row) => row.id,
      scheduler: createManualScheduler(),
      enabled: false,
    });
    const events: unknown[] = [];
    grid.events.sortChange.subscribe((event) => events.push(event));

    const r = grid.applyState({
      version: 1,
      columns: { order: ["amount", "name"], widths: {}, hidden: [], pinned: {} },
      sort: [{ field: "name", direction: "desc" }],
      expandedGroups: [],
      expandedDetail: [],
      selection: { kind: "explicit", rowIds: [] },
    });

    expect(r.ok).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ source: "state" });
    grid.destroy();
  });
});

describe("createGrid liveBackpressure event", () => {
  it("liveBackpressure emits then can be unsubscribed", async () => {
    const scheduler = createManualScheduler();
    const adapter = makeAdapter();
    let observer: PatchObserver<Row> | undefined;
    const original = adapter.subscribe?.bind(adapter);
    if (!original) throw new Error("expected adapter.subscribe");
    adapter.subscribe = (next) => {
      observer = next;
      return original(next);
    };
    const grid = createGrid({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      patchQueue: { maxStructuralPerTick: 1 },
    });
    const events: unknown[] = [];
    const unsubscribe = grid.events.liveBackpressure.subscribe((event) => events.push(event));
    await drain(scheduler);

    observer?.onPatches?.([
      { kind: "row-insert", rowId: "a", row: { id: "a", amount: 1, name: "a" }, index: 0 },
      { kind: "row-insert", rowId: "b", row: { id: "b", amount: 2, name: "b" }, index: 1 },
    ]);
    await drain(scheduler);
    expect(events).toHaveLength(1);

    unsubscribe();
    observer?.onPatches?.([
      { kind: "row-insert", rowId: "c", row: { id: "c", amount: 3, name: "c" }, index: 0 },
      { kind: "row-insert", rowId: "d", row: { id: "d", amount: 4, name: "d" }, index: 1 },
    ]);
    await drain(scheduler);
    expect(events).toHaveLength(1);
    grid.destroy();
  });
});
