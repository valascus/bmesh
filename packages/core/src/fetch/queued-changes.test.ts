/** A request that waits in the shared scheduler, and changes that come meanwhile. */
import { describe, expect, it } from "vitest";
import { createGrid } from "../grid/create-grid";
import type { LivePatch } from "../live/patch";
import { createRequestScheduler } from "./request-scheduler";
import { open, type Config, type Item } from "./soak.harness";

const setup = async (config: Partial<Config>) => {
  const requestScheduler = createRequestScheduler({ maxConcurrent: 1 });
  const g = await open(
    Array.from({ length: 60 }, () => ({})),
    { maxPage: 10, ...config },
    { requestScheduler },
  );
  let count = 0;
  return {
    ...g,
    requestScheduler,
    /** Another grid has the only place, until the returned function is called. */
    occupy(): () => void {
      let free!: () => void;
      const run = (): Promise<void> => new Promise((resolve) => (free = resolve));
      const { signal } = new AbortController();
      void requestScheduler.schedule(run, { owner: {}, priority: "visible", signal });
      return () => free();
    },
    insert(index: number): void {
      const [before, after] = [g.server.rows[index - 1]!, g.server.rows[index]!];
      const id = `new${(count += 1)}`;
      const row: Item = { ...before, id, pos: (before.pos + after.pos) / 2 };
      g.server.rows.splice(index, 0, row);
      g.server.emit([{ kind: "row-insert", rowId: id, row, index } satisfies LivePatch<Item>]);
    },
  };
};

describe("changes while a request waits in the queue", () => {
  it("offset pages: the first answer has them, so nothing is read again, also not the count", async () => {
    const g = await setup({});
    g.grid.destroy();
    const free = g.occupy();
    const grid = createGrid<Item>({
      adapter: g.connect(g.server),
      getRowId: (row) => row.id,
      scheduler: g.clock,
      requestScheduler: g.requestScheduler,
      blockCache: { blockSize: 10, maxBlocks: 40 },
      overscanRows: 0,
      initialViewport: { containerHeight: 160, rowHeight: 32 },
    });
    const sent = g.log.length;
    await g.clock.run(100);
    for (const index of [3, 5]) {
      g.insert(index);
      await g.clock.run(100);
    }
    expect(g.log.length).toBe(sent);
    free();
    await g.clock.run(10_000);
    expect(grid.getSnapshot().totalCount).toBe(62);
    expect(grid.getLoadedRowIds().slice(0, 10)).toEqual(
      g.server.rows.slice(0, 10).map(({ id }) => id),
    );
    const asked = g.log.slice(sent).map(({ range }) => JSON.stringify(range));
    expect(asked.filter((range) => range.includes('"offset":0'))).toHaveLength(1);
    expect(new Set(asked).size).toBe(asked.length);
    grid.destroy();
  });

  it("cursor pages: a cursor of before them starts at another place, so that page is read again", async () => {
    const g = await setup({ pagination: "cursor" });
    g.insert(3);
    await g.clock.run(150); // the first page is here again, and the second one on its way
    g.insert(4);
    await g.clock.run(60); // the first page once more
    const free = g.occupy();
    await g.clock.run(100); // the second one waits, with the cursor of the first
    g.insert(5);
    await g.clock.run(50);
    free();
    await g.clock.run(10_000);
    expect(g.problems()).toEqual([]);
    const loaded = g.grid.getLoadedRowIds();
    expect(loaded.length).toBeGreaterThan(20);
    expect(loaded).toEqual(g.server.rows.slice(0, loaded.length).map(({ id }) => id));
    g.grid.destroy();
  });
});
