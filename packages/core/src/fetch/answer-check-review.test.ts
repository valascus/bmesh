/** T-BC-52, what a review found: local rows that could be grouped before, and an answer that still hangs. */
import { describe, expect, it } from "vitest";
import type { GetRowsResult } from "../adapter/adapter";
import { createGrid } from "../grid/create-grid";
import { groupRows } from "../grouping/group-rows";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { makeRows, memory, type Row } from "./group-fetch.harness";

const wait = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 60));

describe("T-BC-52 review: local rows grouped by a value that is an object", () => {
  interface Deal {
    id: string;
    day: unknown;
    ccy: string;
  }
  const open = async (dayOf: () => unknown) => {
    const rows: Deal[] = Array.from({ length: 4 }, (_, i) => ({
      id: `d${i}`,
      day: i < 2 ? dayOf() : null,
      ccy: "GBP",
    }));
    const grid = createGrid<Deal>({
      adapter: new InMemoryAdapter<Deal>({
        rows,
        columns: [
          { id: "day", field: "day", type: "date" },
          { id: "ccy", field: "ccy", type: "string" },
        ],
        getRowId: (row) => row.id,
      }),
      getRowId: (row) => row.id,
      initialViewport: { containerHeight: 640, rowHeight: 32 },
    });
    await wait();
    return grid;
  };

  it("two rows of one day (equal dates, two objects): the groups show", async () => {
    const grid = await open(() => new Date("2026-01-05T00:00:00Z"));
    grid.setGroupBy([{ field: "day" }]);
    await wait();
    const { queryState, rows } = grid.getSnapshot();
    expect(queryState).toMatchObject({ kind: "success" });
    // The id is made of the day and the hour that the cell shows, in the time zone of this computer.
    expect(rows.map((row) => row.kind === "group" && [row.group.key, row.group.rowCount])).toEqual([
      [new Date("2026-01-05T00:00:00Z"), 2],
      [null, 2],
    ]);
    grid.destroy();
  });

  it("a text that reads like the id of a date is a group of its own", async () => {
    const day = new Date("2026-01-05T00:00:00Z");
    const groups = groupRows(
      [day, new Date(day), "date:2026-01-05T00:00:00.000Z"].map((key, i) => ({ id: `${i}`, key })),
      [{ field: "key" }],
      [],
      [{ id: "key", field: "key", type: "custom" }],
    );
    expect(groups.map(({ rowCount }) => rowCount).sort()).toEqual([1, 2]);
  });

  it("the same below another group: it opens", async () => {
    const grid = await open(() => new Date("2026-01-05T00:00:00Z"));
    grid.setGroupBy([{ field: "ccy" }, { field: "day" }]);
    await wait();
    grid.toggleGroup('group:ccy:string:"GBP"');
    await wait();
    const { queryState, rows } = grid.getSnapshot();
    expect("blockError" in queryState ? queryState.blockError : undefined).toBeUndefined();
    expect(rows.filter(({ kind }) => kind === "group").length).toBeGreaterThan(1);
    grid.destroy();
  });
});

describe("T-BC-52 review: a list that has no text of its own", () => {
  const nullProto = (value: object): object => Object.assign(Object.create(null) as object, value);
  it.each([
    ["rows", (rows: readonly Row[]) => ({ kind: "flat", rows: nullProto({ nodes: rows }) })],
    ["kind", (rows: readonly Row[]) => ({ kind: nullProto({}), rows })],
  ])("%s made by graphql-js (no prototype) is an error, not loading for ever", async (_n, make) => {
    const unhandled: unknown[] = [];
    const on = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", on);
    const rows = makeRows(1, 5);
    const inner = memory(rows);
    const grid = createGrid<Row>({
      adapter: {
        capabilities: inner.capabilities,
        columns: inner.columns,
        getRows: async () => ({ ok: true, value: make(rows) }) as unknown as GetRowsResult<Row>,
      },
      getRowId: (row) => row.id,
    });
    await wait();
    process.off("unhandledRejection", on);
    expect(grid.getSnapshot().queryState).toMatchObject({ kind: "error" });
    expect(unhandled).toEqual([]);
    grid.destroy();
  });
});
