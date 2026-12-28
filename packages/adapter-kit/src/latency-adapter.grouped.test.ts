import { Sel } from "@bmesh/core";
import { InMemoryAdapter, createGrid, type GridApi } from "@bmesh/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLatencyAdapter } from "./latency-adapter";

interface Row {
  id: string;
  region: string;
}

const rows: Row[] = [
  ...Array.from({ length: 1_200 }, (_, i) => ({ id: `a${i}`, region: "A" })),
  { id: "b0", region: "B" },
];
const setup = () => {
  const inner = new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "region", field: "region", type: "string" }],
    getRowId: (r) => r.id,
  });
  const adapter = createLatencyAdapter<Row>(inner, { baseMs: 50, jitterMs: 0 });
  return { inner, adapter };
};
const byRegion = {
  query: {
    range: { kind: "offset" as const, offset: 0, limit: 50 },
    groupBy: [{ field: "region" as const }],
  },
  path: [{ field: "region" as const, key: "A" }],
};

describe("createLatencyAdapter with groups", () => {
  let grid: GridApi<Row> | undefined;
  afterEach(() => {
    grid?.destroy();
    grid = undefined;
    vi.useRealTimers();
  });

  it("delays getGroupChildren and answers an abort without reaching the wrapped adapter", async () => {
    vi.useFakeTimers();
    const { inner, adapter } = setup();
    const spy = vi.spyOn(inner, "getGroupChildren");
    const range = { kind: "offset" as const, offset: 1_190, limit: 50 };
    const page = adapter.getGroupChildren!({ ...byRegion, range });
    await vi.advanceTimersByTimeAsync(50);
    expect(await page).toMatchObject({ ok: true, value: { kind: "flat", totalCount: 1_200 } });

    const controller = new AbortController();
    const aborted = adapter.getGroupChildren!({ ...byRegion, range, signal: controller.signal });
    controller.abort();
    expect(await aborted).toMatchObject({ ok: false, error: { kind: "aborted" } });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(adapter).toMatchObject({ calls: 2, aborted: 1 });
  });

  it("T-GT-01 a grouped grid pages past row 500 through it", async () => {
    vi.useFakeTimers();
    grid = createGrid<Row>({
      adapter: setup().adapter,
      getRowId: (r) => r.id,
      initialViewport: { containerHeight: 320, rowHeight: 32 },
      initialState: {
        version: 3,
        columns: { order: [], widths: {}, hidden: [], pinned: {} },
        sort: undefined,
        groupBy: [{ field: "region" }],
        expandedGroups: ['group:region:string:"A"'],
        expandedDetail: [],
        selection: Sel.serialize(Sel.empty({}, [])),
      },
    });
    await vi.advanceTimersByTimeAsync(400);
    grid.setViewport({ scrollTop: 1_192 * 32 });
    await vi.advanceTimersByTimeAsync(400);
    expect(grid.getSnapshot().rowIdByIndex.slice(-2)).toEqual(["a1199", 'group:region:string:"B"']);
  });
});
