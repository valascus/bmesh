/** `ColumnDef.hidden` and `ColumnOverlay.hidden`: how a column starts, not what the user did (R-PRO-44). */
import { describe, expect, it } from "vitest";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import type { GridState } from "../grid/grid-state";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { viewToStore } from "./view-state";
import { decodeViewToken, encodeViewToken } from "./view-token";
import { applied, changed, rows, schema, setup, type Harness, type Row } from "./view.harness";

const hide = (id: string, more: Partial<ColumnDef<Row>> = {}): readonly ColumnDef<Row>[] =>
  schema.map((column) =>
    column.id === id ? ({ ...column, ...more, hidden: true } as ColumnDef<Row>) : column,
  );
const adapterOf = (columns: readonly ColumnDef<Row>[]) =>
  new InMemoryAdapter<Row>({ rows, columns, getRowId: (row) => row.id });
const hiddenOf = (h: Harness) => h.grid.getState().columns.hidden;
const shownOf = (h: Harness) =>
  h.grid.getSnapshot().columnLayout.visibleMain.map((column) => column.id);

describe("T-VS-36 a column that is defined as hidden", () => {
  it("starts hidden, and the state says so", () => {
    const grid = createGrid<Row>({ adapter: adapterOf(hide("due")), getRowId: (row) => row.id });
    expect(grid.getState().columns.hidden).toEqual(["due"]);
    expect(grid.getDefaultState().columns.hidden).toEqual(["due"]);
    expect(grid.getSnapshot().columnLayout.hidden.map(({ id }) => id)).toEqual(["due"]);
    grid.destroy();
  });

  it("has its overlay before its definition, both ways", async () => {
    const h = await setup({
      columnDefs: hide("due"),
      columns: [
        { id: "due", hidden: false },
        { id: "amount", hidden: true },
      ],
    });
    expect(hiddenOf(h)).toEqual(["amount"]);
  });

  it("is as the initial state says when that knows it, and as defined when it does not", async () => {
    const columns = { widths: {}, pinned: {}, hidden: [] };
    const withOrder = async (order: readonly string[]) => {
      const initialState = { columns: { ...columns, order } } as unknown as GridState<Row>;
      return hiddenOf(await setup({ columnDefs: hide("due"), initialState }));
    };
    expect(await withOrder(["name", "due"])).toEqual([]);
    expect(await withOrder(["name", "amount"])).toEqual(["due"]);
    expect(await withOrder([])).toEqual(["due"]);
  });

  it("stays shown once the user shows it, whatever happens to the order or the adapter", async () => {
    const h = await setup({ columnDefs: hide("due") });
    h.grid.setColumnVisibility("due", true);
    h.grid.setColumnOrder(["amount", "name"]);
    expect(shownOf(h)).toContain("due");
    h.grid.setAdapter(adapterOf(hide("due")));
    expect(shownOf(h)).toContain("due");
    expect(h.adapter.calls).toHaveLength(0);
  });

  it("is hidden when another adapter brings it, and shown for good once the user shows it", async () => {
    const h = await setup();
    const more = [
      ...schema,
      { id: "extra", field: "name", type: "string", hidden: true } as ColumnDef<Row>,
    ];
    expect(h.grid.setAdapter(adapterOf(more)).ok).toBe(true);
    expect(hiddenOf(h)).toEqual(["extra"]);
    h.grid.setColumnVisibility("extra", true);
    h.grid.setAdapter(adapterOf(schema));
    h.grid.setAdapter(adapterOf(more));
    expect(hiddenOf(h)).toEqual([]);
  });

  it("refuses an adapter whose columns are all hidden, and stays as it was", async () => {
    const h = await setup();
    const before = h.grid.getState();
    const other = [{ id: "other", field: "name", type: "string", hidden: true } as ColumnDef<Row>];
    expect(h.grid.setAdapter(adapterOf(other)).ok).toBe(false);
    expect(h.grid.getState()).toEqual(before);
  });

  it("is hidden again by Reset, of the view and of the state", async () => {
    const h = await setup({ columnDefs: hide("due") });
    h.grid.setColumnVisibility("due", true);
    expect(h.grid.getDefaultViewState()!.columns.hidden).toEqual(["due"]);
    const reset = h.grid.resetViewState();
    expect(reset.ok && reset.value.dropped).toEqual([]);
    expect(hiddenOf(h)).toEqual(["due"]);
    h.grid.setColumnVisibility("due", true);
    h.grid.applyState({ columns: undefined }, { partial: true });
    expect(hiddenOf(h)).toEqual(["due"]);
  });

  it("is hidden by a view that was saved without it, and shown by one that knows it", async () => {
    const h = await setup({ columnDefs: hide("due") });
    const { columns, ...rest } = h.grid.getViewState()!;
    const order = columns.order.filter((id) => id !== "due");
    const old = { ...rest, columns: { ...columns, order, hidden: ["name"] } };
    expect(applied(h, old).applied.columns.hidden).toEqual(["name", "due"]);
    applied(h, changed(h, { columns: { hidden: [] } }));
    expect(hiddenOf(h)).toEqual([]);
    applied(h, old);
    expect(hiddenOf(h)).toEqual(["name", "due"]);
    // The same for a saved state of the grid.
    h.grid.setColumnVisibility("due", true);
    const state = h.grid.getState();
    h.grid.applyState({ ...state, columns: { ...state.columns, order, hidden: [] } });
    expect(hiddenOf(h)).toEqual(["due"]);
  });

  it("can start hidden although it is `lockVisible`, and Reset loses nothing", async () => {
    const h = await setup({ columnDefs: hide("due", { lockVisible: true }) });
    h.grid.setColumnVisibility("due", true);
    const reset = h.grid.resetViewState();
    expect(reset.ok && reset.value.dropped).toEqual([]);
    expect(hiddenOf(h)).toEqual(["due"]);
  });

  it("is no change of the user when an adapter brings it: the stored view stays", async () => {
    const h = await setup();
    const own = applied(h, changed(h, { columns: { widths: { name: 90 } } })).applied;
    h.reset();
    const extra = { id: "extra", field: "name", type: "string", hidden: true } as ColumnDef<Row>;
    h.grid.setAdapter(adapterOf([...schema, extra]));
    expect(h.seen.changes).toEqual([{ facets: ["order", "hidden"], origin: "columns" }]);
    expect(viewToStore(h.grid.getViewState()!)).toBe(own);
  });

  it("stays hidden for a view token that does not name it", async () => {
    const h = await setup({ columnDefs: hide("due") });
    const view = h.grid.getViewState()!;
    const context = {
      knownColumns: schema.map(({ id }) => id),
      lockVisible: new Set<string>(),
      minWidth: 40,
      hidden: ["due"],
    };
    const hiddenBy = (order: readonly string[], hidden: readonly string[]) => {
      const { token } = encodeViewToken({ ...view, columns: { ...view.columns, order, hidden } });
      const decoded = decodeViewToken(token, context);
      return decoded.ok && decoded.value.state.columns.hidden;
    };
    expect(hiddenBy(["name", "amount"], ["amount"])).toEqual(["due", "amount"]);
    expect(hiddenBy(["name", "due"], [])).toEqual([]);
    expect(hiddenBy(["name"], ["due"])).toEqual(["due"]);
  });
});
