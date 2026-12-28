/**
 * Review of "a group means its rows": each test shows a fault that the item left or made. The adapters are
 * ones that worked before it, unless a test says otherwise.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "../adapter/adapter";
import type { ColumnDef } from "../columns/column-def";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { computeColumns } from "../in-memory-adapter/compute-columns";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { querySurface } from "../query/query-surface";
import { toggleGroupSelection } from "../selection/group-selection";
import { materialiseSelection } from "../selection/materialise";
import { scopedSelection } from "../selection/selection-store";

interface Row {
  readonly id: string;
  readonly [field: string]: unknown;
}

const settle = () => vi.advanceTimersByTimeAsync(3_000);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const getRowId = (row: Row): string => row.id;
const columnsOf = (column: Record<string, unknown>): readonly ColumnDef<Row>[] =>
  [
    { id: "id", field: "id", type: "string" },
    { id: "v", field: "v", ...column },
  ] as unknown as readonly ColumnDef<Row>[];
const memoryOf = (values: readonly unknown[], column: Record<string, unknown>) =>
  new InMemoryAdapter<Row>({
    rows: values.map((v, i) => ({ id: `r${i}`, v })),
    columns: columnsOf(column),
    getRowId,
    computedColumns: computeColumns(({ expression }, row) => row[expression]),
  });

const open = async (adapter: Adapter<Row>, more: Partial<CreateGridOptions<Row>> = {}) => {
  const grid = createGrid<Row>({ adapter, getRowId, selection: scopedSelection(), ...more });
  await settle();
  return grid;
};
const groupBy = async (grid: GridApi<Row>, field: string): Promise<void> => {
  expect(grid.setGroupBy([{ field }] as never).ok).toBe(true);
  await settle();
};
const firstGroup = (grid: GridApi<Row>) => {
  const row = grid.getSnapshot().rows[0];
  if (row?.kind !== "group") throw new Error("No group on display.");
  return row;
};
const shownIds = (grid: GridApi<Row>): readonly string[] =>
  grid.getSnapshot().rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
const acts = async (grid: GridApi<Row>): Promise<readonly string[]> => {
  const read = await materialiseSelection(grid, { limit: 100 });
  if (read.status !== "ready") throw new Error(JSON.stringify(read));
  return read.rows.map(getRowId).sort();
};

/** Ticks a row, groups, ticks its group and takes the tick of the group away again. */
const tickAndUntick = async (grid: GridApi<Row>, field: string): Promise<void> => {
  grid.selectRows(["r0"]);
  await settle();
  await groupBy(grid, field);
  const { rowId } = firstGroup(grid);
  toggleGroupSelection(grid, rowId);
  await settle();
  expect(await acts(grid)).toEqual(["r0", "r1"]);
  expect(grid.getSelectionCount()).toEqual({ value: 2, precision: "exact" });
  toggleGroupSelection(grid, rowId);
  await settle();
  expect(await acts(grid)).toEqual([]);
};

describe("R4-1 an adapter around InMemoryAdapter that forwards getRows only, as adapters.md allows", () => {
  for (const [name, column, values] of [
    ["days", { type: "date" }, ["2026-03-05", "2026-03-05", "2026-03-06"]],
    ["amounts", { type: "currency", groupable: true }, ["1.00", "1.00", "2.50"]],
  ] as const) {
    it(`a row that was ticked before is in its group: ${name}`, async () => {
      const memory = memoryOf(values, column);
      const grid = await open({
        columns: memory.columns,
        capabilities: memory.capabilities,
        getRows: (query, ctx) => memory.getRows(query, ctx),
      });
      await tickAndUntick(grid, "v");
      grid.destroy();
    });
  }
});

describe("R4-2 two grids on one adapter, each with its own computed columns", () => {
  it("a row that was ticked before is in its group, whichever grid read last", async () => {
    const memory = memoryOf(["2026-03-05", "2026-03-05", "2026-03-06"], { type: "date" });
    const withColumn = (id: string): Partial<CreateGridOptions<Row>> => ({
      querySurface: querySurface<Row>({
        computedColumns: [{ id, expression: "v", dataType: "date", header: id }],
      }),
    });
    const grid = await open(memory, withColumn("due"));
    await groupBy(grid, "due");
    const other = await open(memory, withColumn("paid"));
    grid.selectRows(["r0"]);
    await settle();
    const { rowId } = firstGroup(grid);
    toggleGroupSelection(grid, rowId);
    await settle();
    toggleGroupSelection(grid, rowId);
    await settle();
    expect(await acts(grid)).toEqual([]);
    other.destroy();
    grid.destroy();
  });
});

describe("R4-3 a select-all without one group, saved before the item, on a column with a filterValue", () => {
  // The act was as wrong before; new is that the group is there again, ticked, and nothing says so.
  it("does not take the group that the user left out, or says that it could not be kept", async () => {
    const memory = memoryOf(["A", "B", "B"], {
      type: "string",
      filterValue: (row: Row) => String(row.v).toLowerCase(),
    });
    Object.assign(memory, { sourceId: "one" });
    const grid = await open(memory);
    await groupBy(grid, "v");
    const narrowed: unknown[] = [];
    grid.events.selectionNarrowed.subscribe((event) => void narrowed.push(event));
    const path = encodePathKey([{ field: "v", value: "A" }]);
    const selection = {
      ...grid.getState().selection,
      version: 1,
      scope: {},
      source: "one",
      base: "all",
      rules: [{ path, mode: "none", count: 1, dataVersion: 1 }],
    };
    expect(grid.applyState({ selection } as never, { partial: true }).ok).toBe(true);
    await settle();
    const reached = await acts(grid);
    expect(narrowed.length > 0 || !reached.includes("r0")).toBe(true);
    grid.destroy();
  });
});

/** A server in the same process: values do not have to be written down. One group with `rows`. */
const serverOf = (
  key: unknown,
  rows: readonly Row[],
  more: Partial<Adapter<Row>> & { readonly pagination?: "cursor" } = {},
): Adapter<Row> => {
  const { pagination, ...members } = more;
  const { columns, capabilities } = memoryOf([], { type: "number" });
  return {
    columns,
    capabilities: { ...capabilities, ...(pagination && { pagination }) },
    async getRows(query) {
      if (!query.groupBy?.length) {
        return { ok: true, value: { kind: "flat", rows, totalCount: rows.length } };
      }
      const group = {
        kind: "group" as const,
        id: "g",
        level: 0,
        field: "v" as never,
        key,
        path: [{ field: "v" as never, key }],
        rowCount: rows.length,
        aggregations: {},
      };
      return { ok: true, value: { kind: "grouped", groups: [group], groupCount: 1 } };
    },
    ...members,
  };
};

describe("R4-4 a group with a bigint key of an adapter in the same process", () => {
  it("still opens", async () => {
    const grid = await open(serverOf(5n, [{ id: "a", v: 5n }]));
    await groupBy(grid, "v");
    expect(grid.toggleGroup("g").ok).toBe(true);
    await settle();
    expect(shownIds(grid)).toEqual(["a"]);
    grid.destroy();
  });
});

describe("R4-5 cursor pages and a getGroupChildren that reads offsets, as its type still says", () => {
  it("a group does not open empty", async () => {
    const rows = [
      { id: "a", v: 1 },
      { id: "b", v: 1 },
    ];
    const grid = await open(
      serverOf(1, rows, {
        pagination: "cursor",
        getGroupChildren: async ({ range: { offset, limit } }) => ({
          ok: true,
          value: {
            kind: "flat",
            rows: rows.slice(offset, offset + limit),
            totalCount: rows.length,
          },
        }),
      }),
    );
    await groupBy(grid, "v");
    grid.toggleGroup("g");
    await settle();
    expect(shownIds(grid)).toEqual(["a", "b"]);
    grid.destroy();
  });
});
