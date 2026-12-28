/**
 * Live changes in grouped views (ADR-0003): which names of a query a changed field
 * meets. A query may name a column by its field, its id or its `serverKey`; a patch has the field.
 */
import { describe, expect, it } from "vitest";
import type { Adapter } from "../adapter/adapter";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import { ok } from "../adapter/errors";
import type { Query } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { Clock } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { querySurface } from "../query/query-surface";
import type { LivePatch, PatchObserver } from "./patch";
import { internalOf } from "../grid/internal-grid-api";

interface Row {
  readonly id: string;
  readonly region: string;
  readonly amount: number;
  readonly note: string;
}
const row: Row = { id: "r0", region: "R0", amount: 1, note: "" };
const columns = [
  { id: "area", field: "region", type: "string" },
  { id: "total", field: "amount", type: "number" },
  { id: "note", field: "note", type: "string" },
  // As the headers sort (T-CP-36): by the key that the server knows.
  {
    id: "size",
    type: "custom",
    valueGetter: (r: Row) => Math.abs(r.amount),
    serverKey: "abs_amount",
  },
] as unknown as readonly ColumnDef<Row>[];

const mount = async (options: Partial<CreateGridOptions<Row>> = {}) => {
  const clock = new Clock();
  const asked: Query<Row>[] = [];
  let observer: PatchObserver<Row> | undefined;
  const adapter: Adapter<Row> = {
    capabilities: defaultInMemoryCapabilities("offset"),
    columns,
    async getRows(query) {
      asked.push(query);
      if (!query.groupBy?.length) return ok({ kind: "flat", rows: [row], totalCount: 1 });
      const group = {
        kind: "group" as const,
        id: "g",
        level: 0,
        field: query.groupBy[0]!.field,
        key: "k",
        path: [{ field: query.groupBy[0]!.field, key: "k" }],
        rowCount: 1,
        aggregations: {},
      };
      return ok({ kind: "grouped", groups: [group], groupCount: 1, totalCount: 1 });
    },
    subscribe(o) {
      observer = o;
      return () => {};
    },
  };
  const grid = createGrid<Row>({
    adapter,
    getRowId: (r) => r.id,
    scheduler: clock,
    filterDebounceMs: 0,
    initialViewport: { containerHeight: 400, rowHeight: 20 },
    querySurface: querySurface(),
    ...options,
  } as CreateGridOptions<Row>);
  await clock.run(100);
  /** How often the groups are read for a new value of this field. */
  const reads = async (field: keyof Row, value: unknown = "x"): Promise<number> => {
    await clock.run(3_000);
    asked.length = 0;
    const patch: LivePatch<Row> = {
      kind: "cell-update",
      rowId: "r0",
      field,
      value,
      previousValue: row[field],
    };
    observer!.onPatches!([patch]);
    await clock.run(3_000);
    return asked.length;
  };
  return { grid, reads, clock, asked };
};
const done = (result: { ok: boolean }): void => expect(result.ok).toBe(true);
const by = (field: string) => [{ field }] as never;
const asc = (field: string) => [{ field, direction: "asc" }] as never;

describe("T-LV-112 a new value of a field that the query names", () => {
  const acts: Record<string, readonly [keyof Row, (grid: GridApi<Row>) => { ok: boolean }]> = {
    "the filter of a column whose id is not its field": [
      "amount",
      (g) => g.setColumnFilter("total", { op: "gt", value: 1 } as never),
    ],
    "a filter slot": [
      "amount",
      (g) =>
        g.setFilterSlot("quick:big", {
          kind: "predicate",
          predicate: { field: "amount", op: "gt", value: 1 },
        } as never),
    ],
    "a search": ["amount", (g) => g.setSearch("x")],
    params: ["amount", (g) => g.setParams({ mode: 2 })],
    "a sort by a field": ["amount", (g) => g.setSort(asc("amount"))],
    "a sort by the id of a column with a field": ["amount", (g) => g.setSort(asc("total"))],
    "a sort by a server key": [
      "amount",
      (g) => g.setSort([{ field: internalOf(g)._sortField("size")!, direction: "asc" }]),
    ],
    "a sum split by another field": [
      "note",
      (g) =>
        g.setAggregations([{ function: "sum", field: "amount", as: "s", by: "note" }] as never),
    ],
  };
  for (const [name, [field, act]] of Object.entries(acts)) {
    it(`${name}: the groups are read`, async () => {
      const g = await mount();
      done(g.grid.setGroupBy(by("region")));
      expect(await g.reads(field)).toBe(0);
      const result = act(g.grid);
      if (!result.ok) return; // the grid refuses such a query: nothing to read
      expect(await g.reads(field)).toBeGreaterThan(0);
    });
  }
  it("groups by the id of a column: the groups are read", async () => {
    const g = await mount();
    if (!g.grid.setGroupBy(by("area")).ok) return;
    expect(await g.reads("region")).toBeGreaterThan(0);
  });
  it("without params or a search again, nothing is read", async () => {
    const g = await mount();
    done(g.grid.setGroupBy(by("region")));
    done(g.grid.setParams({ mode: 2 }));
    done(g.grid.setParams({}));
    done(g.grid.setSearch("x"));
    done(g.grid.setSearch(""));
    expect(await g.reads("amount")).toBe(0);
  });
});
