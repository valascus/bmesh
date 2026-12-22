import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputedColumnRequest } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { flushMicrotasks } from "../fetch/fetch-determinism.harness";
import { createGrid } from "../grid/create-grid";
import { querySurface } from "../query/query-surface";
import { createManualScheduler } from "../testing/manual-scheduler";
import { computeColumns } from "./compute-columns";
import { InMemoryAdapter } from "./in-memory-adapter";

interface Row {
  id: string;
  n: number;
}
const rows: readonly Row[] = [
  { id: "a", n: 1 },
  { id: "b", n: 2 },
];
const columns: readonly ColumnDef<Row>[] = [{ id: "n", field: "n", type: "number" }];
const times = (factor: number): ComputedColumnRequest => ({
  id: "times",
  expression: String(factor),
  dataType: "number",
});
const memory = (evaluate = (c: ComputedColumnRequest, r: Row): unknown => r.n * +c.expression) =>
  new InMemoryAdapter<Row>({
    rows,
    columns,
    getRowId: (r) => r.id,
    computedColumns: computeColumns(evaluate),
  });

/** Grids on one adapter, and `settle` for all of them. */
const mount = <TRow extends { id: string }>(adapter: InMemoryAdapter<TRow>) => {
  const scheduler = createManualScheduler();
  const add = (...computedColumns: ComputedColumnRequest[]) =>
    createGrid<TRow>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      querySurface: querySurface({ computedColumns }),
    });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) {
      scheduler.tick();
      await flushMicrotasks();
    }
  };
  return { add, settle };
};
const change = (n: number): Row[] => rows.map((r) => (r.id === "a" ? { ...r, n } : r));

afterEach(() => vi.restoreAllMocks());

describe("T-QS-21 computed columns in memory", () => {
  it("a function that throws leaves that cell empty, says so once, and stops nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const adapter = memory((_c, r) => {
      if (r.n < 0) throw new Error("negative");
      return r.n * 2;
    });
    const { add, settle } = mount(adapter);
    const grid = add(times(2));
    await settle();
    adapter.setData(change(-1));
    await settle();
    expect(["a", "b"].map((id) => grid.getCellValue(id, "times"))).toEqual([null, 4]);
    expect(grid.getCellValue("a", "n")).toBe(-1);
    adapter.setData(change(-2));
    adapter.setData(change(5));
    await settle();
    expect([grid.getCellValue("a", "n"), grid.getCellValue("a", "times")]).toEqual([5, 10]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("rows that are class instances keep their getters", async () => {
    class Item {
      constructor(
        readonly id: string,
        readonly n: number,
      ) {}
      get label(): string {
        return `L${this.id}`;
      }
    }
    const { add, settle } = mount(
      new InMemoryAdapter<Item>({
        rows: [new Item("a", 1)],
        columns: [{ id: "label", field: "label", type: "string" }],
        getRowId: (r) => r.id,
        computedColumns: computeColumns((_c, r) => r.n * 2),
      }),
    );
    const grid = add(times(2));
    await settle();
    expect([grid.getCellValue("a", "label"), grid.getCellValue("a", "times")]).toEqual(["La", 2]);
  });

  it("a change reaches every grid on the adapter, whatever the others asked for", async () => {
    const adapter = memory();
    const { add, settle } = mount(adapter);
    const first = add(times(2));
    await settle();
    const plain = add();
    await settle();
    adapter.setData(change(5));
    await settle();
    expect([first.getCellValue("a", "times"), plain.getCellValue("a", "n")]).toEqual([10, 5]);

    // Two meanings of one id: both grids read again instead.
    const other = add(times(3));
    await settle();
    for (const n of [7, 8]) {
      adapter.setData(change(n));
      await settle();
      expect([first, other].map((g) => g.getCellValue("a", "times"))).toEqual([n * 2, n * 3]);
    }
    other.destroy();
    adapter.setData(change(9));
    await settle();
    expect(first.getCellValue("a", "times")).toBe(18);
  });
});
