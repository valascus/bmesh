/** Which columns can be sorted, and what a sort by them is called (R-PRO-03, INV-23). */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import { applied, changed, schema, setup, type Harness, type Row } from "./view.harness";
import { internalOf } from "../grid/internal-grid-api";

const custom = (id: string, more: object): ColumnDef<Row> =>
  ({ id, type: "custom", valueGetter: () => "", ...more }) as ColumnDef<Row>;
const columnDefs: readonly ColumnDef<Row>[] = [
  ...schema,
  custom("tens", { sortValue: (row: Row) => -row.amount }),
  custom("server", { serverKey: "amount_total" }),
  custom("both", { serverKey: "name_key", sortValue: (row: Row) => row.name }),
  custom("shown", {}),
];
const ids = ["state", "tens", "server", "both", "shown", "gone"];
const fieldsOf = ({ grid }: Harness) => ids.map((id) => internalOf(grid)._sortField(id));

/** The same columns on a server: what an adapter is that does not say `local`. */
const remote = (h: Harness, sorting = true): Adapter<Row> => ({
  columns: columnDefs,
  capabilities: { ...h.source.capabilities, sorting: { enabled: sorting, multi: true } },
  getRows: async () => ({ ok: true, value: { kind: "flat", rows: [], totalCount: 0 } }),
});

describe("T-CP-36 what can be sorted", () => {
  it("in memory: a column with a field, or with `sortValue`", async () => {
    const h = await setup({ columnDefs });
    // The harness gives the grid the adapter as a server; this one is `local`.
    h.grid.setAdapter(h.source);
    expect(fieldsOf(h)).toEqual(["status", "tens", undefined, "both", undefined, undefined]);
  });

  it("on a server: a column with a field or a `serverKey`, if the adapter sorts at all", async () => {
    const h = await setup({ columnDefs });
    h.grid.setAdapter(remote(h));
    const byServer = ["status", undefined, "amount_total", "name_key", undefined, undefined];
    expect(fieldsOf(h)).toEqual(byServer);
    h.grid.setAdapter(remote(h, false));
    expect(fieldsOf(h)).toEqual(ids.map(() => undefined));
  });

  it("sorts the rows by the callback, and a view has the sort under the id of the column", async () => {
    const h = await setup({ columnDefs });
    h.grid.setAdapter(h.source);
    expect(
      h.grid.setSort([{ field: internalOf(h.grid)._sortField("tens")!, direction: "asc" }]).ok,
    ).toBe(true);
    await h.settle();
    const [first] = h.grid.getLoadedRows();
    expect(first!.amount).toBe(110);
    const view = h.grid.getViewState()!;
    expect(view.sort).toEqual([{ columnId: "tens", direction: "asc" }]);
    h.grid.setSort();
    expect(applied(h, view).dropped).toEqual([]);
    expect(h.grid.getState().sort).toEqual([{ field: "tens", direction: "asc" }]);
  });

  it("saves and restores a sort by a server key, as a view and as a state", async () => {
    const h = await setup({ columnDefs });
    h.grid.setAdapter(remote(h));
    applied(h, changed(h, { sort: [{ columnId: "server", direction: "desc" }] }));
    const state = h.grid.getState();
    expect(state.sort).toEqual([{ field: "amount_total", direction: "desc" }]);
    expect(h.grid.getViewState()!.sort).toEqual([{ columnId: "server", direction: "desc" }]);
    h.grid.setSort();
    expect(h.grid.applyState(state).ok).toBe(true);
    expect(h.grid.getState().sort).toEqual(state.sort);
  });

  it("drops the sort of a view that this adapter cannot have, and says so", async () => {
    const h = await setup({ columnDefs });
    h.grid.setAdapter(h.source);
    const { dropped } = applied(
      h,
      changed(h, {
        sort: ["shown", "server", "tens"].map((columnId) => ({ columnId, direction: "asc" })),
      }),
    );
    expect(dropped.map(({ facet, ref }) => [facet, ref])).toEqual([
      ["sort", "shown"],
      ["sort", "server"],
    ]);
    expect(h.grid.getState().sort).toEqual([{ field: "tens", direction: "asc" }]);
  });
});
