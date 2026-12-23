/** T-LV-91: which part of a query names a field: by whole names, worked out from the query itself. */
import { describe, expect, it } from "vitest";
import type { FilterExpr, Query, SortClause } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { LivePatch } from "./patch";
import { namedBy, queryNames } from "./names-field";

interface Row {
  id: string;
  side: string;
  sideNote: string;
  price: number;
  at: Date;
}
type View = Omit<Query<Row>, "range">;

const columns = [
  { id: "side", field: "side", type: "string" },
  { id: "note", field: "sideNote", serverKey: "Side.Note", type: "string" },
  { id: "net", serverKey: "abs_net", type: "custom" },
] as readonly ColumnDef<Row>[];
const row: Row = { id: "r1", side: "buy", sideNote: "", price: 1, at: new Date(5) };
const cell = (field: keyof Row): LivePatch<Row> => ({
  kind: "cell-update",
  rowId: "r1",
  field,
  value: "new",
  previousValue: "old",
});
const update = (next: Partial<Row>, previousRow = row): LivePatch<Row> => ({
  kind: "row-update",
  rowId: "r1",
  row: { ...row, ...next },
  previousRow,
});
const why = (view: View, patch: LivePatch<Row>, loaded?: Row, counts = false) =>
  namedBy(patch, queryNames(view, columns), () => loaded, counts);

const bySide: View = { groupBy: [{ field: "side" }] };
const only = (field: string, value: unknown): FilterExpr<Row> => ({
  kind: "predicate",
  predicate: { field: field as "side", op: "eq", value },
});

describe("T-LV-91 the fields that a query names", () => {
  it("are whole names: `id` is no part of `side`, and `side` none of `sideNote`", () => {
    expect(why(bySide, cell("side"))).toBe("side (groupBy)");
    expect(why(bySide, cell("id"))).toBeUndefined();
    expect(why(bySide, cell("sideNote"))).toBeUndefined();
    expect(why({ groupBy: [{ field: "sideNote" }] }, cell("side"))).toBeUndefined();
  });

  it("are names, not values", () => {
    const view: View = { ...bySide, filter: only("side", "price") };
    expect(why(view, cell("price"))).toBeUndefined();
    expect(why(view, cell("side"))).toBe("side (filter)");
  });

  it("come from every part, also from inside a filter and from the dimensions of a sum", () => {
    const filter: FilterExpr<Row> = {
      kind: "or",
      children: [
        { kind: "not", child: only("price", 1) },
        { kind: "id-in", ids: ["side"] },
      ],
    };
    expect(why({ filter }, cell("price"))).toBe("price (filter)");
    expect(why({ filter }, cell("side"))).toBeUndefined();
    expect(why({ sort: [{ field: "at", direction: "asc" }] }, cell("at"))).toBe("at (sort)");
    const view: View = {
      ...bySide,
      aggregations: [{ function: "sum", field: "price", as: "sideNote", by: ["at"] }],
    };
    expect(why(view, cell("price"))).toBe("price (aggregations)");
    expect(why(view, cell("at"))).toBe("at (aggregations)");
    expect(why(view, cell("sideNote"))).toBeUndefined();
  });

  it("leave out the sums of a flat view: its rows do not depend on them", () => {
    expect(
      why({ aggregations: [{ function: "sum", field: "price", as: "p" }] }, cell("price")),
    ).toBeUndefined();
  });

  it("are the fields of a column that the query calls by its id or by the key of the server", () => {
    for (const name of ["note", "Side.Note"]) {
      const field = name as "side";
      expect(why({ filter: only(name, "x") }, cell("sideNote")), name).toBe("sideNote (filter)");
      const sort: readonly SortClause<Row>[] = [{ field, direction: "asc" }];
      expect(why({ sort }, cell("sideNote")), name).toBe("sideNote (sort)");
      expect(why({ groupBy: [{ field }] }, cell("sideNote")), name).toBe("sideNote (groupBy)");
      const aggregations = [
        { function: "sum" as const, field: "price" as const, as: "p", by: name },
      ];
      expect(why({ ...bySide, aggregations }, cell("sideNote")), name).toBe(
        "sideNote (aggregations)",
      );
      expect(why({ sort }, cell("price")), name).toBeUndefined();
    }
  });

  it("are all of them for a column without a field: nothing tells what it reads", () => {
    const sort = [{ field: "abs_net" as "side", direction: "asc" as const }];
    expect(why({ sort }, cell("price"))).toBe("price (sort)");
    // An order changes no count, and a filter next to it does.
    expect(why({ sort }, cell("price"), undefined, true)).toBeUndefined();
    expect(why({ sort, filter: only("price", 1) }, cell("price"), undefined, true)).toBe(
      "price (filter)",
    );
  });

  it("are all of them with a search, params or computed columns", () => {
    const search = { text: "b", fields: ["side"], mode: "contains" as const };
    expect(why({ search }, cell("price"))).toBe("price (search)");
    expect(why({ params: { mode: 1 } }, cell("price"))).toBe("price (params)");
    const computedColumns = [{ id: "x", expression: "?", dataType: "number" as const }];
    expect(why({ computedColumns }, cell("price"))).toBe("price (computedColumns)");
  });

  it("of a whole row are those that differ from the row before it, or from the loaded one", () => {
    expect(why(bySide, update({ price: 2 }))).toBeUndefined();
    expect(why(bySide, update({ side: "sell" }))).toBe("side (groupBy)");
    // The adapter does not know what the grid shows.
    const next = { side: "sell" };
    expect(why(bySide, update(next, { ...row, ...next }))).toBeUndefined();
    expect(why(bySide, update(next, { ...row, ...next }), row)).toBe("side (groupBy)");
    // The same value in another object is no change.
    const byDate: View = { sort: [{ field: "at", direction: "asc" }] };
    expect(why(byDate, update({ at: new Date(5) }), { ...row, at: new Date(5) })).toBeUndefined();
    expect(why({ params: { mode: 1 } }, update({ at: new Date(5) }))).toBeUndefined();
    expect(why({ params: { mode: 1 } }, update({ price: 9 }))).toBe("price (params)");
  });

  it("any other patch counts by itself", () => {
    const gone: LivePatch<Row> = { kind: "row-delete", rowId: "r1", row, index: 0 };
    const moved: LivePatch<Row> = { kind: "row-move", rowId: "r1", fromIndex: 0, toIndex: 2 };
    expect(why({}, gone)).toBe("row-delete");
    expect(why({}, moved)).toBe("row-move");
    // It changes no count.
    expect(why({}, moved, undefined, true)).toBeUndefined();
  });

  it("for a count: an order says nothing", () => {
    const sort: readonly SortClause<Row>[] = [{ field: "price", direction: "asc" }];
    expect(why({ sort }, cell("price"), undefined, true)).toBeUndefined();
    expect(why({ sort, filter: only("price", 1) }, cell("price"), undefined, true)).toBeDefined();
    expect(why({ ...bySide, sort }, cell("price"), undefined, true)).toBeUndefined();
    expect(why({ ...bySide, sort }, cell("side"), undefined, true)).toBe("side (groupBy)");
  });
});
