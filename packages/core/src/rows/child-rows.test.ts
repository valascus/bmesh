/**
 * Phase P4 stream (c): child (tree) rows (§7.2, §8.7, D-25). Each scenario drives a real grid,
 * over the in-memory adapter and over the latency adapter.
 */
import { describe, expect, it } from "vitest";
import { createLatencyAdapter } from "../../../adapter-kit/src/latency-adapter";
import type { Adapter } from "../adapter/adapter";
import { err, gridError, ok } from "../adapter/errors";
import { createGrid } from "../grid/create-grid";
import type { CreateGridOptions, GridApi } from "../grid/grid-api";
import type { ChildRenderRow, RenderRow } from "../grid/render-row";
import { open as openSoak } from "../fetch/soak.harness";
import { selectRange } from "../selection/range-resolver";
import { scopedSelection } from "../selection/selection-store";
import { childRows as childRowsOption } from "./child-rows";
import { line } from "./child-rows.harness";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import { internalOf } from "../grid/internal-grid-api";

interface Row {
  id: string;
  region: string;
  cents: number;
  childCount?: number;
}

const columns = [
  { id: "id", field: "id", type: "string" },
  { id: "region", field: "region", type: "string" },
  { id: "cents", field: "cents", type: "number" },
] as const;

/** R-PRO-51: integer minor units, the remainder on the last line. */
const split = (parent: Row): Row[] => {
  const n = parent.childCount ?? 0;
  const share = Math.trunc(parent.cents / n);
  return Array.from({ length: n }, (_, i) => ({
    id: `${parent.id}/${i + 1}`,
    region: parent.region,
    cents: i === n - 1 ? parent.cents - share * (n - 1) : share,
  }));
};

/** Every third row is a parent of three lines. */
const makeRows = (count: number): Row[] =>
  Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    region: i < count / 2 ? "A" : "B",
    cents: 1000 + i,
    ...(i % 3 === 0 ? { childCount: 3 } : {}),
  }));

interface Source {
  readonly adapter: Adapter<Row>;
  readonly calls: string[];
  readonly ranges: number[];
  fail: boolean;
}

const source = (latency: boolean, rows: readonly Row[]): Source => {
  const calls: string[] = [];
  const ranges: number[] = [];
  const memory = new InMemoryAdapter<Row>({ rows, columns: [...columns], getRowId: (r) => r.id });
  const getRows = memory.getRows.bind(memory);
  const state = { fail: false };
  const withChildren: Adapter<Row> = Object.assign(memory, {
    getRows: (...args: Parameters<typeof getRows>) => {
      const { range } = args[0];
      if (range?.kind === "offset") ranges.push(range.offset);
      return getRows(...args);
    },
    getChildren: async (id: string) => {
      calls.push(id);
      if (state.fail) return err(gridError("network", "down"));
      return ok(split(rows.find((r) => r.id === id)!));
    },
  });
  return {
    adapter: latency
      ? createLatencyAdapter(withChildren, { baseMs: 5, jitterMs: 0 })
      : withChildren,
    calls,
    ranges,
    get fail() {
      return state.fail;
    },
    set fail(value) {
      state.fail = value;
    },
  };
};

const until = async (check: () => boolean): Promise<void> => {
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out");
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

const ids = (api: GridApi<Row>): string[] => api.getSnapshot().rows.map((r) => r.rowId);
const childRows = (api: GridApi<Row>): ChildRenderRow<Row>[] =>
  api.getSnapshot().rows.filter((r): r is ChildRenderRow<Row> => r.kind === "child");
const rowOf = (api: GridApi<Row>, id: string): RenderRow<Row> | undefined =>
  api.getSnapshot().rows.find((r) => r.rowId === id);

const open = async (src: Source, options: Partial<CreateGridOptions<Row>> = {}) => {
  const api = createGrid<Row>({
    adapter: src.adapter,
    getRowId: (r) => r.id,
    childRows: childRowsOption(),
    ...options,
  });
  await until(() => api.getSnapshot().queryState.kind === "success");
  return api;
};

describe.each([
  ["in-memory", false],
  ["latency", true],
])("child rows over the %s adapter", (_name, latency) => {
  it("T-TR-01 the first expand requests the lines once, shows a loading row, then the lines", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    expect(rowOf(api, "p0")).toMatchObject({ tree: { count: 3, expanded: false } });
    expect(rowOf(api, "p1")).not.toHaveProperty("tree");
    expect(src.calls).toEqual([]);

    expect(api.toggleChildren("p0").ok).toBe(true);
    expect(childRows(api)).toMatchObject([{ rowId: "children:p0", status: "loading", level: 1 }]);
    expect(api.getChildRowsState("p0")).toEqual({ status: "loading", count: 0 });
    expect(internalOf(api)._childRowCount()).toBe(-1);

    await until(() => api.getChildRowsState("p0")?.status === "ready");
    expect(ids(api).slice(0, 5)).toEqual(["p0", line("p0", 1), line("p0", 2), line("p0", 3), "p1"]);
    expect(childRows(api)[2]).toMatchObject({ posInSet: 3, setSize: 3, parentRowId: "p0" });
    expect(rowOf(api, "p0")).toMatchObject({ tree: { expanded: true } });
    expect(api.getRow(line("p0", 2))?.cents).toBe(333);
    expect(internalOf(api)._childRowCount()).toBe(3);
    expect(src.calls).toEqual(["p0"]);
    api.destroy();
  });

  it("T-TR-02 collapse and expand again uses the cache; only a parent expands", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "ready");
    api.toggleChildren("p0");
    expect(childRows(api)).toEqual([]);
    expect(ids(api)[1]).toBe("p1");
    api.toggleChildren("p0", true);
    expect(childRows(api)).toHaveLength(3);
    expect(src.calls).toEqual(["p0"]);
    expect(api.toggleChildren("p1").ok).toBe(false);
    api.destroy();
  });

  it("T-TR-03 lines are not loaded rows: not counted, not in a row range", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src, { selection: scopedSelection() });
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "ready");
    expect(api.getSnapshot().totalCount).toBe(30);
    expect(api.getLoadedRowIds()).not.toContain(line("p0", 1));
    api.selectRows(["p0"]);
    expect((await selectRange(api, "p2")).status).toBe("ok");
    expect([...api.getSnapshot().selection.include.keys()]).toEqual(["p0", "p1", "p2"]);
    api.destroy();
  });

  it("T-TR-04 a failed request shows an error row; one request per retry", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    src.fail = true;
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "error");
    expect(childRows(api)).toMatchObject([{ status: "error" }]);
    await settle();
    expect(src.calls).toHaveLength(1);
    api.retryChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "error");
    expect(src.calls).toHaveLength(2);
    src.fail = false;
    api.retryChildren("p0");
    await until(() => childRows(api).length === 3);
    expect(src.calls).toHaveLength(3);
    api.destroy();
  });

  it("T-TR-05 a parent filtered out takes its lines with it", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "ready");
    api.setFilter({ kind: "predicate", predicate: { field: "region", op: "eq", value: "B" } });
    await until(() => ids(api)[0] === "p15");
    expect(childRows(api)).toEqual([]);
    expect(api.getRow(line("p0", 1))).toBeUndefined();
    api.setFilter(undefined);
    await until(() => ids(api)[0] === "p0" && childRows(api).length === 3);
    expect(src.calls).toEqual(["p0"]);
    api.destroy();
  });

  it("T-TR-06 invalidateRow requests the lines of an expanded parent again", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "ready");
    api.invalidateRow("p0");
    expect(childRows(api)).toMatchObject([{ status: "loading" }]);
    await until(() => childRows(api).length === 3);
    expect(src.calls).toEqual(["p0", "p0"]);
    api.destroy();
  });

  it("T-TR-07 lines are lazy and their amounts add up to the parent's", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src);
    await settle();
    expect(src.calls).toEqual([]);
    api.toggleChildren("p3");
    await until(() => api.getChildRowsState("p3")?.status === "ready");
    const lines = childRows(api).map((r) => r.row!.cents);
    expect(lines).toEqual([334, 334, 335]);
    expect(lines.reduce((a, b) => a + b)).toBe(api.getRow("p3")!.cents);
    api.destroy();
  });

  it("T-VZ-11 expanding above the viewport keeps the anchor row and the block ranges", async () => {
    const src = source(latency, makeRows(600));
    const api = await open(src, { blockCache: { blockSize: 50 }, overscanRows: 0 });
    api.setViewport({ containerHeight: 320, scrollTop: 0 });
    api.toggleChildren("p0");
    await until(() => api.getChildRowsState("p0")?.status === "ready");
    api.toggleChildren("p0");
    api.setViewport({ scrollTop: 40 * 32 });
    await until(() => ids(api).includes("p40"));
    await settle();
    const requests = [...src.ranges];

    api.toggleChildren("p0", true);
    await settle();
    expect(api.getSnapshot().viewport.scrollTop).toBe(43 * 32);
    expect(ids(api)).toContain("p40");
    expect(src.ranges).toEqual(requests);
    expect(src.ranges.every((offset) => offset % 50 === 0)).toBe(true);
    api.destroy();
  });

  it("T-TR-01 lines sit in the parent's slot of a grouped view", async () => {
    const src = source(latency, makeRows(30));
    const api = await open(src, {
      initialState: {
        version: 3,
        groupBy: [{ field: "region" }],
        expandedGroups: [],
        columns: {},
        sort: [],
        expandedDetail: [],
        selection: { kind: "explicit", rowIds: [] },
      } as never,
    });
    api.expandAllGroups();
    await until(() => rowOf(api, "p0") !== undefined);
    const size = internalOf(api)._groupedRowCount();
    api.toggleChildren("p0");
    await until(() => childRows(api).length === 3);
    const at = ids(api).indexOf("p0");
    expect(ids(api).slice(at, at + 5)).toEqual([
      "p0",
      line("p0", 1),
      line("p0", 2),
      line("p0", 3),
      "p1",
    ]);
    expect(childRows(api)[0]).toMatchObject({ level: 2 });
    expect(internalOf(api)._groupedRowCount()).toBe(size + 3);
    api.toggleChildren("p0");
    expect(childRows(api)).toEqual([]);
    expect(internalOf(api)._groupedRowCount()).toBe(size);
    api.destroy();
  });
});

describe("lines and the selection", () => {
  it("T-TR-03 a line whose group was just collapsed is on screen for a frame, and not selected", async () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({
      region: i < 40 ? "A" : "B",
      childCount: i === 0 ? 2 : 0,
    }));
    const t = await openSoak(
      rows,
      { groupBy: ["region"], lines: true },
      { selection: scopedSelection(), childRows: childRowsOption() },
    );
    t.grid.expandAllGroups();
    await t.clock.run(500);
    t.grid.toggleChildren("r0");
    await t.clock.run(500);
    // The rows of the second group are not loaded: the display waits a frame for them.
    t.grid.toggleGroup(t.shown()[0]!);
    expect(t.shown()).toContain(line("r0", 1));
    t.grid.selectRows([line("r0", 1)]);
    expect(t.grid.getSelection().include.size).toBe(0);
    t.grid.destroy();
  });
});
