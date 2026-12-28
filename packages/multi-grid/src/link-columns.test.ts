import {
  createGrid,
  diffViewState,
  InMemoryAdapter,
  viewState,
  type ColumnDef,
  type ColumnsChangeEvent,
  type CreateGridOptions,
  type GridApi,
  type ViewStateChange,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { linkColumns } from "./link-columns";

interface Row {
  id: string;
}

const grids: GridApi<Row>[] = [];
afterEach(() => {
  for (const api of grids.splice(0)) api.destroy();
});

const column = (id: string, extra: Partial<ColumnDef<Row>> = {}): ColumnDef<Row> =>
  ({ id, field: id, type: "string", ...extra }) as unknown as ColumnDef<Row>;

const makeGrid = (
  columns: readonly (string | ColumnDef<Row>)[],
  options: Partial<CreateGridOptions<Row>> = {},
) => {
  const adapter = new InMemoryAdapter<Row>({
    rows: [{ id: "1" }],
    columns: columns.map((c) => (typeof c === "string" ? column(c) : c)),
    getRowId: (row) => row.id,
  });
  const getRows = vi.spyOn(adapter, "getRows");
  const scheduler = createManualScheduler();
  const api = createGrid<Row>({ adapter, getRowId: (row) => row.id, scheduler, ...options });
  grids.push(api);
  const events: ColumnsChangeEvent[] = [];
  api.events.columnsChange.subscribe((event) => events.push(event));
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      scheduler.tick();
      await Promise.resolve();
      await Promise.resolve();
    }
  };
  return { api, events, getRows, settle, columns: () => api.getState().columns };
};

describe("linkColumns (§7.12, §8.8)", () => {
  it("T-LK-01 on enable the winner's order, hidden, pins and widths are copied to the others", () => {
    const a = makeGrid(["x", "y", "z"]);
    const b = makeGrid(["x", "y", "z"]);
    const c = makeGrid(["z", "y", "x"]);
    a.api.setColumnOrder(["z", "x", "y"]);
    a.api.setColumnWidth("x", 222);
    a.api.setColumnVisibility("y", false);
    a.api.setColumnPinning("z", "start");
    b.api.setColumnWidth("y", 333);
    b.api.setColumnPinning("y", "end");
    const expected = a.columns();

    const unlink = linkColumns([a.api, b.api, c.api]);
    for (const grid of [a, b, c]) expect(grid.columns()).toEqual(expected);
    unlink();
  });

  it("T-LK-01 `winner` and `keys` narrow what is copied", () => {
    const a = makeGrid(["x", "y"]);
    const b = makeGrid(["x", "y"]);
    b.api.setColumnOrder(["y", "x"]);
    b.api.setColumnWidth("x", 200);
    linkColumns([a.api, b.api], { winner: 1, keys: ["widths"] });
    expect(a.columns().widths).toEqual({ x: 200 });
    expect(a.columns().order).toEqual(["x", "y"]);
    b.api.setColumnVisibility("y", false);
    expect(a.columns().hidden).toEqual([]);
  });

  it("T-LK-02 side-only columns are never synced and go after the shared ones (E-141)", () => {
    const a = makeGrid(["onlyA", "x", "y"]);
    const b = makeGrid(["x", "onlyB", "y"]);
    b.api.setColumnWidth("onlyB", 77);
    linkColumns([a.api, b.api]);
    expect(a.columns().order).toEqual(["x", "y", "onlyA"]);
    expect(b.columns().order).toEqual(["x", "y", "onlyB"]);

    a.api.setColumnWidth("onlyA", 300);
    a.api.setColumnVisibility("onlyA", false);
    expect(b.columns().widths).toEqual({ onlyB: 77 });
    expect(b.columns().hidden).toEqual([]);
  });

  it('T-LK-02 `unsharedPlacement: "keep"` leaves side-only columns where they are', () => {
    const a = makeGrid(["y", "x", "onlyA"]);
    const b = makeGrid(["x", "onlyB", "y"]);
    linkColumns([a.api, b.api], { unsharedPlacement: "keep" });
    expect(b.columns().order).toEqual(["y", "onlyB", "x"]);
    expect(a.columns().order).toEqual(["y", "x", "onlyA"]);
  });

  it("T-LK-02 system columns are not linked and keep their edge", () => {
    const system = { system: true } as Partial<ColumnDef<Row>>;
    const a = makeGrid([column("sel", system), "onlyA", "x", column("act", system)]);
    const b = makeGrid([column("sel", system), "x"]);
    linkColumns([a.api, b.api]);
    expect(a.columns().order).toEqual(["sel", "x", "onlyA", "act"]);
    a.api.setColumnWidth("sel", 99);
    expect(b.columns().widths).toEqual({});
  });

  it("T-LK-02 the checkbox column stays first and is not linked", () => {
    const boxes = [{ id: "boxes", type: "selection", pinned: "start" }] as const;
    const a = makeGrid(["x", "y"]);
    const b = makeGrid(["x", "y"]);
    for (const { api } of [a, b]) api.setColumnOverlays(boxes);
    linkColumns([a.api, b.api]);
    a.api.setColumnWidth("boxes", 60);
    a.api.setColumnOrder(["y", "x", "boxes"]);
    expect(b.columns().widths).toEqual({});
    expect(b.columns().order.filter((id) => id !== "boxes")).toEqual(["y", "x"]);
    expect(b.api.getSnapshot().columnLayout.visibleStart[0]?.id).toBe("boxes");
  });

  it("T-LK-03 committed changes go both ways, the last editor wins, and nothing fetches", async () => {
    const a = makeGrid(["x", "y", "z"]);
    const b = makeGrid(["x", "y", "z"]);
    linkColumns([a.api, b.api]);
    await a.settle();
    await b.settle();
    const fetches = [a.getRows.mock.calls.length, b.getRows.mock.calls.length];

    a.api.setColumnWidth("x", 200);
    expect(b.columns().widths).toEqual({ x: 200 });
    b.api.setColumnWidth("x", 140);
    expect(a.columns().widths).toEqual({ x: 140 });
    b.api.setColumnOrder(["y", "z", "x"]);
    expect(a.columns().order).toEqual(["y", "z", "x"]);
    a.api.setColumnVisibility("y", false);
    expect(b.columns().hidden).toEqual(["y"]);
    b.api.setColumnVisibility("y", true);
    expect(a.columns().hidden).toEqual([]);
    a.api.setColumnPinning("z", "start");
    expect(b.columns().pinned).toEqual({ z: "start" });

    // A width cleared to its default, and an unpin, are cleared on the other side too.
    a.api.applyColumnState({ widths: {}, pinned: {} });
    expect(b.columns().widths).toEqual({});
    expect(b.columns().pinned).toEqual({});

    await a.settle();
    await b.settle();
    expect([a.getRows.mock.calls.length, b.getRows.mock.calls.length]).toEqual(fetches);
  });

  it("T-LK-03 a whole-view apply on one grid reaches the other; sort and filters do not", () => {
    const a = makeGrid(["x", "y"]);
    const b = makeGrid(["x", "y"]);
    linkColumns([a.api, b.api]);
    a.api.applyState(
      {
        columns: { order: ["y", "x"], widths: { x: 90 }, hidden: [], pinned: {} },
        sort: [{ field: "id", direction: "desc" }],
      },
      { partial: true, onUnknownRef: "drop" },
    );
    expect(b.columns()).toEqual(a.columns());
    expect(b.api.getState().sort ?? []).toEqual([]);
  });

  it("T-LK-04 a linked change is applied once per grid and never echoes (E-142)", () => {
    const [a, b, c] = [makeGrid(["x", "y"]), makeGrid(["x", "y"]), makeGrid(["x", "y"])];
    linkColumns([a.api, b.api, c.api]);
    a.api.setColumnWidth("x", 200);
    expect(a.events).toEqual([{ columnIds: ["x"], kind: "width", origin: "user" }]);
    const linked = [{ columnIds: ["x"], kind: "width", origin: "link" }];
    expect(b.events).toEqual(linked);
    expect(c.events).toEqual(linked);
  });

  it("T-LK-04 1,000 scripted changes stay echo-free and convergent", () => {
    const ids = ["p", "q", "r", "s"];
    const pair = [makeGrid(ids), makeGrid(ids)] as const;
    linkColumns([pair[0].api, pair[1].api]);
    let seed = 1;
    const random = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let i = 0; i < 1000; i += 1) {
      const { api } = pair[random(2)]!;
      const id = ids[random(ids.length)]!;
      const kind = random(4);
      if (kind === 0) api.setColumnWidth(id, 60 + random(300));
      else if (kind === 1) {
        const order = [...api.getState().columns.order];
        order.push(...order.splice(random(order.length), 1));
        api.setColumnOrder(order);
      } else if (kind === 2) api.setColumnVisibility(id, random(2) === 0);
      else api.setColumnPinning(id, ([null, "start", "end"] as const)[random(3)]!);
      const [left, right] = [pair[0].columns(), pair[1].columns()];
      expect({ ...right, hidden: new Set(right.hidden) }).toEqual({
        ...left,
        hidden: new Set(left.hidden),
      });
    }
    const count = (origin: string): number =>
      pair.flatMap((grid) => grid.events).filter((event) => event.origin === origin).length;
    expect(count("user")).toBeGreaterThan(500);
    expect(count("link")).toBe(count("user"));
  });

  it("T-LK-04 unlink stops the sync and keeps both states", () => {
    const a = makeGrid(["x", "y"]);
    const b = makeGrid(["x", "y"]);
    const unlink = linkColumns([a.api, b.api]);
    a.api.setColumnWidth("x", 200);
    unlink();
    unlink();
    a.api.setColumnWidth("x", 300);
    b.api.setColumnWidth("y", 90);
    expect(a.columns().widths).toEqual({ x: 300 });
    expect(b.columns().widths).toEqual({ x: 200, y: 90 });
  });

  it("T-LK-07 a column locked visible on the receiver is not hidden there (E-144)", () => {
    const a = makeGrid(["x", "y", "z"]);
    const b = makeGrid(["x", column("y", { lockVisible: true }), "z"]);
    linkColumns([a.api, b.api]);
    a.api.setColumnVisibility("y", false);
    expect(b.columns().hidden).toEqual([]);
    // The difference is not sent back by a later change on the locked side.
    b.api.setColumnWidth("y", 90);
    b.api.setColumnVisibility("z", false);
    expect(a.columns().hidden).toEqual(["y", "z"]);
    expect(b.columns().hidden).toEqual(["z"]);
  });

  it("T-LK-07 a grid never loses its last visible column to the link", () => {
    const a = makeGrid(["x", "onlyA"]);
    const b = makeGrid(["x"]);
    linkColumns([a.api, b.api]);
    expect(a.api.setColumnVisibility("x", false).ok).toBe(true);
    expect(b.columns().hidden).toEqual([]);
  });

  it("T-LK-08 an unshared column dragged in among the shared ones goes back after them (E-165)", () => {
    const a = makeGrid(["x", "y", "onlyA"]);
    const b = makeGrid(["x", "y", "onlyB"]);
    linkColumns([a.api, b.api]);
    b.events.length = 0;
    a.api.setColumnOrder(["x", "onlyA", "y"]);
    expect(a.columns().order).toEqual(["x", "y", "onlyA"]);
    expect(b.columns().order).toEqual(["x", "y", "onlyB"]);
    expect(b.events).toEqual([]);
  });

  it("fewer than two grids is a no-op", () => {
    const a = makeGrid(["onlyA", "x"]);
    linkColumns([a.api])();
    linkColumns([a.api, a.api])();
    expect(a.events).toEqual([]);
  });

  it("T-VS-05 a view of one grid is one change of the linked one, and no echo", async () => {
    const a = makeGrid(["x", "y", "z"], { viewState: viewState() });
    const b = makeGrid(["x", "y", "z"], { viewState: viewState() });
    await Promise.all([a.settle(), b.settle()]);
    linkColumns([a.api, b.api]);
    a.getRows.mockClear();
    b.getRows.mockClear();
    const changes: Record<"a" | "b", ViewStateChange[]> = { a: [], b: [] };
    a.api.subscribeViewState((_, change) => changes.a.push(change));
    b.api.subscribeViewState((_, change) => changes.b.push(change));
    const published = { a: 0, b: 0 };
    a.api.subscribe(() => (published.a += 1));
    b.api.subscribe(() => (published.b += 1));

    const result = a.api.applyViewState({
      version: 1,
      columns: {
        order: ["z", "x", "y"],
        widths: { x: 222, y: "auto" },
        hidden: ["y"],
        pinned: { z: "start" },
      },
      sort: [{ columnId: "x", direction: "desc" }],
    });
    const facets = ["order", "widths", "hidden", "pinned"];
    expect(result.ok).toBe(true);
    expect(changes).toEqual({
      a: [{ facets: [...facets, "sort"], origin: "api" }],
      b: [{ facets, origin: "link" }],
    });
    expect(published).toEqual({ a: 1, b: 1 });
    expect(b.columns()).toEqual(a.columns());
    expect(result.ok && diffViewState(result.value.applied, a.api.getViewState()!)).toEqual([]);
    await Promise.all([a.settle(), b.settle()]);
    expect([a.getRows.mock.calls.length, b.getRows.mock.calls.length]).toEqual([1, 0]);
  });

  it("T-LK-09 what a link copied is not taken for a change of that grid later", () => {
    const a = makeGrid(["x", "y"]);
    const b = makeGrid(["x", "y"]);
    linkColumns([a.api, b.api]);
    a.api.setColumnWidth("x", 200);
    // Set aside from the link, as another link would.
    a.api.applyColumnState({ widths: { x: 300 } }, { origin: "link" });
    b.api.setColumnWidth("y", 90);
    expect(a.columns().widths).toEqual({ x: 300, y: 90 });
    expect(b.columns().widths).toEqual({ x: 200, y: 90 });
  });
});
