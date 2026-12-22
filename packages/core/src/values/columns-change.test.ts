import { afterEach, describe, expect, it } from "vitest";
import type { ColumnsChangeEvent } from "../grid/events";
import { createGrid } from "../grid/create-grid";
import { viewState } from "../view-state/view-state-controller";
import type { GridApi } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

interface Row {
  id: string;
  a: string;
  b: string;
}
let api: GridApi<Row>;
afterEach(() => api.destroy());

const setup = (): ColumnsChangeEvent[] => {
  const getRowId = (row: Row): string => row.id;
  api = createGrid<Row>({
    adapter: new InMemoryAdapter<Row>({
      rows: [],
      columns: (["id", "a", "b"] as const).map((id) => ({ id, field: id, type: "string" })),
      getRowId,
    }),
    getRowId,
    viewState: viewState(),
  });
  const events: ColumnsChangeEvent[] = [];
  api.events.columnsChange.subscribe((event) => events.push(event));
  return events;
};

describe("columnsChange (§7.7)", () => {
  it("each setter emits its own facet once, with the snapshot already updated", () => {
    const events = setup();
    let widthSeen: number | undefined;
    api.events.columnsChange.subscribe(() => {
      widthSeen = api.getSnapshot().columnLayout.widths.a;
    });
    api.setColumnWidth("a", 80);
    expect(widthSeen).toBe(80);
    api.setColumnOrder(["id", "b", "a"]);
    api.setColumnVisibility("b", false);
    api.setColumnPinning("a", "end");
    expect(events).toEqual([
      { columnIds: ["a"], kind: "width", origin: "user" },
      { columnIds: ["a", "b"], kind: "order", origin: "user" },
      { columnIds: ["b"], kind: "hidden", origin: "user" },
      { columnIds: ["a"], kind: "pinned", origin: "user" },
    ]);
  });

  it("a change to the same value, a rejected change and a sort emit nothing", () => {
    const events = setup();
    api.setColumnWidth("a", 80);
    events.length = 0;
    api.setColumnWidth("a", 80);
    api.setColumnVisibility("a", true);
    expect(api.applyColumnState({ hidden: ["id", "a", "b"], widths: { b: 1 } }).ok).toBe(false);
    api.setSort([{ field: "a", direction: "asc" }]);
    expect(events).toEqual([]);
    expect(api.getState().columns.widths).toEqual({ a: 80 });
  });

  it("applyColumnState publishes once and carries its origin; view applies are `api`", () => {
    const events = setup();
    let publications = 0;
    const unsubscribe = api.subscribe(() => (publications += 1));
    api.applyColumnState({ hidden: ["b"], widths: { a: 70 } }, { origin: "link" });
    expect(publications).toBe(1);
    unsubscribe();
    expect(events).toEqual([
      { columnIds: ["a"], kind: "width", origin: "link" },
      { columnIds: ["b"], kind: "hidden", origin: "link" },
    ]);
    events.length = 0;
    api.resetViewState();
    expect(events.map((event) => [event.kind, event.origin])).toEqual([
      ["width", "api"],
      ["hidden", "api"],
    ]);
  });
});
