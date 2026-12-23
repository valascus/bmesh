/** T-BC-42: a query that is undone before its answer does not leave the grid deaf (D-P3-35). */
import { describe, expect, it } from "vitest";
import { open } from "./soak.harness";

type Grid = Awaited<ReturnType<typeof open>>;
type Pagination = "cursor" | "offset";

const mount = (pagination: Pagination): Promise<Grid> =>
  open(
    Array.from({ length: 30 }, (_, i) => ({ v: i % 2 })),
    { pagination },
  );
/** Filters on a value that the new row does not have, and undoes it after `wait` ms. */
const filterAndUndo = async (g: Grid, wait: number, meanwhile = (): void => {}): Promise<void> => {
  g.grid.setFilter({ kind: "predicate", predicate: { field: "v", op: "eq", value: 1 } });
  if (wait > 0) await g.clock.run(wait);
  meanwhile();
  g.grid.setFilter(undefined);
};
/** A row that comes first. The server tells of it only when the last query it was asked for has it. */
const insert = (g: Grid, isTold: boolean): void => {
  const row = { ...g.server.rows[2]!, id: "new", v: 5, pos: -1 };
  g.server.rows = [row, ...g.server.rows];
  if (isTold) g.server.emit([{ kind: "row-insert", rowId: "new", row, index: 0 }]);
};

describe.each<Pagination>(["offset", "cursor"])(
  "T-BC-42 %s: a filter undone before its answer",
  (pagination) => {
    it("shows a row that came meanwhile and that the filter hides", async () => {
      const g = await mount(pagination);
      await filterAndUndo(g, 20, () => insert(g, false));
      // The rows on screen stay while they are read again.
      expect(g.shown()[0]).toBe("r0");
      await g.clock.run(1000);
      expect(g.shown()[0]).toBe("new");
      expect(g.problems()).toEqual([]);
    });

    it("hears of the rows that come later: the server was asked for this query again", async () => {
      const g = await mount(pagination);
      await filterAndUndo(g, 20);
      await g.clock.run(1000);
      expect(g.log.at(-1)!.query.filter).toBeUndefined();
      insert(g, true);
      await g.clock.run(1000);
      expect(g.shown()[0]).toBe("new");
      expect(g.problems()).toEqual([]);
    });

    it("costs one request, and none when the filter was never asked for", async () => {
      const g = await mount(pagination);
      g.log.length = 0;
      await filterAndUndo(g, 20);
      await g.clock.run(3000);
      expect(g.log.map(({ query, aborted }) => [query.filter !== undefined, aborted])).toEqual([
        [true, true],
        [false, false],
      ]);
      g.log.length = 0;
      await filterAndUndo(g, 0);
      await g.clock.run(3000);
      expect(g.log).toEqual([]);
    });
  },
);
