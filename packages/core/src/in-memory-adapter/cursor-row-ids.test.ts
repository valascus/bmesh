/** `getRowIds` is asked by offset, whatever the pagination of the adapter: see `range-resolver.ts`. */
import { expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import { createManualScheduler } from "../testing/index";
import { selectRange } from "../selection/range-resolver";
import { scopedSelection } from "../selection/selection-store";
import { InMemoryAdapter } from "./in-memory-adapter";

interface Row {
  id: string;
}
const rows: Row[] = Array.from({ length: 600 }, (_, i) => ({ id: `r${i}` }));
const memory = () =>
  new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "id", field: "id", type: "string" }],
    getRowId: ({ id }) => id,
    pagination: "cursor",
  });

it("answers the ids of an offset range with cursor pages", async () => {
  const range = { kind: "offset", offset: 1, limit: 2 } as const;
  const { signal } = new AbortController();
  expect(await memory().getRowIds({ query: { range }, range, signal })).toEqual({
    ok: true,
    value: ["r1", "r2"],
  });
});

it("asks its own `getRows`, which a subclass may narrow, with either pagination", async () => {
  const range = { kind: "offset", offset: 0, limit: 2 } as const;
  const { signal } = new AbortController();
  for (const pagination of ["offset", "cursor"] as const) {
    class Even extends InMemoryAdapter<Row> {
      override getRows(...[query, context]: Parameters<InMemoryAdapter<Row>["getRows"]>) {
        return super.getRows(
          { ...query, filter: { kind: "id-in", ids: ["r0", "r2", "r4"] } },
          context,
        );
      }
    }
    const adapter = new Even({
      rows,
      columns: [{ id: "id", field: "id", type: "string" }],
      getRowId: ({ id }) => id,
      pagination,
    });
    const ids = await adapter.getRowIds({ query: { range }, range, signal });
    expect(ids, pagination).toEqual({ ok: true, value: ["r0", "r2"] });
  }
});

it("a shift-click over rows that were dropped selects them", async () => {
  const scheduler = createManualScheduler();
  const grid = createGrid<Row>({
    adapter: memory(),
    getRowId: ({ id }) => id,
    scheduler,
    selection: scopedSelection(),
    prefetchRows: 0,
    blockCache: { blockSize: 10, maxBlocks: 6 },
    maxRowsPerRequest: 10,
  });
  const drain = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      scheduler.advance(50);
      scheduler.tick();
      for (let j = 0; j < 12; j += 1) await Promise.resolve();
    }
  };
  const jump = async (index: number): Promise<void> => {
    scheduler.advance(500);
    grid.setViewport({ scrollTop: index * 40 });
    await drain();
  };
  await drain();
  grid.selectRows(["r3"]);
  for (let i = 10; i <= 300; i += 10) await jump(i);
  const last = grid.getLoadedRowIds().at(-1)!;
  const pending = selectRange(grid, last);
  await drain();
  expect(await pending).toMatchObject({ status: "ok", count: Number(last.slice(1)) - 2 });
  grid.destroy();
});
