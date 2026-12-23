/**
 * Rows of another list than the one on screen stay in the cache, such as those of a sort that was taken
 * back. Nothing may take them for rows of the list (T-LV-34).
 */
import { describe, expect, it } from "vitest";
import { Clock, ROW, VISIBLE } from "../fetch/soak.harness";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions } from "../grid/grid-api";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { deferredLive } from "./deferred-live";

interface Row {
  id: string;
  n: number;
}
const BY_N = [{ field: "n" as const, direction: "desc" as const }];

const openGrid = async (count: number, options: Partial<CreateGridOptions<Row>> = {}) => {
  let rows: Row[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, n: i }));
  const memory = new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "n", field: "n", type: "number" }],
    getRowId: (row) => row.id,
    capabilities: { pagination: "cursor", maxPageSize: 40, pageSize: 20 },
  });
  const clock = new Clock();
  const getRows = memory.getRows.bind(memory);
  memory.getRows = async (query, ctx) => {
    const answer = await getRows(query, ctx);
    await new Promise<void>((resolve) => clock.scheduleAfter(50, resolve));
    return answer;
  };
  const grid = createGrid<Row>({
    adapter: memory,
    getRowId: (row) => row.id,
    scheduler: clock,
    rowHeight: ROW,
    overscanRows: 5,
    initialViewport: { containerHeight: ROW * VISIBLE, rowHeight: ROW },
    blockCache: { blockSize: 20, maxBlocks: 40 },
    ...options,
  });
  const warnings: string[] = [];
  grid.diagnostics.subscribeWarnings(({ kind }) => warnings.push(kind));
  await clock.run(1_000);
  return {
    grid,
    clock,
    warnings,
    change(to: (rows: readonly Row[]) => Row[]) {
      rows = to(rows);
      memory.setData(rows);
    },
  };
};

/** Takes the rows out and puts them in at `to`, in this order. */
const moved =
  (to: number, ...ids: string[]) =>
  (rows: readonly Row[]): Row[] => {
    const next = rows.filter(({ id }) => !ids.includes(id));
    next.splice(to, 0, ...ids.map((id) => rows.find((row) => row.id === id)!));
    return next;
  };

describe("rows of a sort that was taken back", () => {
  /** The rows of the other order are on screen until those of this one are there. */
  const undone = async (options: Partial<CreateGridOptions<Row>>) => {
    const g = await openGrid(1_000, options);
    g.grid.setSort(BY_N);
    await g.clock.run(1_000);
    g.grid.setSort([]);
    await g.clock.run(20);
    return g;
  };
  for (const deferred of [true, false]) {
    it(`T-LV-36 right moves are not called a contradiction (${deferred ? "deferred" : "apply"}, soak seed 96015)`, async () => {
      const g = await undone(deferred ? { live: deferredLive() } : {});
      // Loaded in the other order only, where they are ten places from each other the other way round.
      g.change(moved(500, "r990", "r980"));
      await g.clock.run(1_000);
      expect(g.warnings).toEqual([]);
      g.grid.destroy();
    });
  }
});
