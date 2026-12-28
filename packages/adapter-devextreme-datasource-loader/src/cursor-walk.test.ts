import { createGrid, type ColumnDef, type Range } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { describe, expect, it } from "vitest";
import { createDataSourceLoaderAdapter } from "./create-data-source-loader-adapter";
import type { LoadOptions, LoadResultObject } from "./load-options";
interface Row {
  id: string;
  team: string;
}
const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "team", field: "team", type: "string" },
];
const setup = (count: number, counts = true) => {
  let rows: Row[] = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, team: `t${i % 5}` }));
  const asked: LoadOptions[] = [];
  const adapter = createDataSourceLoaderAdapter<Row>({
    columns,
    capabilities: {
      pagination: "cursor",
      grouping: { enabled: true },
      filtering: { enabled: true, operators: ["eq"] },
      ...(counts && { totalCount: "exact" as const }),
    },
    store: {
      async load(options): Promise<LoadResultObject> {
        asked.push(options);
        const filter = JSON.stringify(options.filter ?? "");
        const found = rows.filter(
          ({ team }) => !filter.includes("team") || filter.includes(`"${team}"`),
        );
        const { skip = 0, take = 1e9 } = options;
        if (options.group?.length) {
          const keys = [...new Set(found.map(({ team }) => team))];
          return {
            data: keys
              .slice(skip, skip + take)
              .map((key) => ({
                key,
                count: found.filter((r) => r.team === key).length,
                items: null,
              })),
            ...(counts && { totalCount: found.length, groupCount: keys.length }),
          };
        }
        return {
          data: found.slice(skip, skip + take),
          ...(counts && { totalCount: found.length }),
        };
      },
    },
  });
  return { adapter, asked, drop: (n: number) => void (rows = rows.slice(0, n)) };
};
const walk = async (
  adapter: ReturnType<typeof setup>["adapter"],
  limit: number,
  more: object = {},
) => {
  const got: string[] = [];
  let cursor: string | undefined;
  let back: string | undefined;
  for (let i = 0; i < 50; i += 1) {
    const range: Range = {
      kind: "cursor",
      direction: "next",
      limit,
      ...(cursor !== undefined && { cursor }),
    };
    const answer = await adapter.getRows({ range, ...more });
    if (!answer.ok) throw new Error(answer.error.message);
    const { value } = answer;
    got.push(
      ...(value.kind === "flat"
        ? value.rows.map((r) => r.id)
        : value.groups.map((g) => String(g.key))),
    );
    back = value.prevCursor;
    if (value.nextCursor === undefined) return { got, back };
    cursor = value.nextCursor;
  }
  throw new Error("no end");
};
describe("cursor pages of load options", () => {
  it.each([true, false])("walks to the end and back, counted: %s", async (counts) => {
    for (const count of [0, 1, 6, 7]) {
      const { adapter } = setup(count, counts);
      const { got } = await walk(adapter, 3);
      expect(got).toEqual(Array.from({ length: count }, (_, i) => `r${i}`));
    }
    const { adapter } = setup(7, counts);
    const { back } = await walk(adapter, 3);
    const prev = await adapter.getRows({
      range: { kind: "cursor", direction: "prev", limit: 3, cursor: back! },
    });
    expect(prev.ok && prev.value.kind === "flat" && prev.value.rows.map((r) => r.id)).toEqual([
      "r3",
      "r4",
      "r5",
    ]);
  });
  it("walks groups, and rows with a filter", async () => {
    const { adapter } = setup(23);
    expect((await walk(adapter, 2, { groupBy: [{ field: "team" }] })).got).toEqual([
      "t0",
      "t1",
      "t2",
      "t3",
      "t4",
    ]);
    const filter = { kind: "predicate", predicate: { field: "team", op: "eq", value: "t1" } };
    expect((await walk(adapter, 2, { filter })).got).toEqual(["r1", "r6", "r11", "r16", "r21"]);
  });
  it("a grid scrolls through all rows, and to the new end after a refresh", async () => {
    const scheduler = createManualScheduler();
    const { adapter, drop } = setup(95);
    const grid = createGrid<Row>({
      adapter,
      getRowId: (r) => r.id,
      scheduler,
      blockCache: { blockSize: 10 },
      maxRowsPerRequest: 10,
    });
    const drain = async () => {
      for (let i = 0; i < 10; i += 1) {
        scheduler.advance(50);
        scheduler.tick();
        for (let j = 0; j < 12; j += 1) await Promise.resolve();
      }
    };
    await drain();
    for (let i = 0; i <= 95; i += 5) {
      scheduler.advance(500);
      grid.setViewport({ scrollTop: i * 40 });
      await drain();
    }
    expect(grid.getLoadedRowIds()).toContain("r94");
    drop(42);
    grid.refresh();
    for (let i = 0; i < 6; i += 1) await drain();
    for (let i = 0; i <= 95; i += 5) {
      scheduler.advance(500);
      grid.setViewport({ scrollTop: i * 40 });
      await drain();
    }
    const ids = grid.getLoadedRowIds();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("r41");
    expect(ids).not.toContain("r42");
    grid.destroy();
  });
});
