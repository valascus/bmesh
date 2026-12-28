/** T-VZ-18: what the review of W07 found in the view of a grouped list, and in one that is too long for the browser. */
import { expect, it } from "vitest";
import { createFetchHarness } from "../fetch/fetch-determinism.harness";
import { createTestServer, LATENCY, makeRows, mountServer } from "../fetch/fetch-server.harness";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";

interface Row {
  readonly id: string;
  readonly team: string;
}
const HEIGHT = 32;

/** Open teams of these sizes, and the row in place `top` of the list is the first one on screen. */
const mount = async (sizes: readonly number[], top: number, detailRows = false) => {
  let rows = sizes.flatMap((size, t) =>
    Array.from({ length: size }, (_, i): Row => ({ id: `t${t}-${i}`, team: `t${t}` })),
  );
  const memory = new InMemoryAdapter<Row>({
    rows,
    columns: [{ id: "team", field: "team", type: "string" }],
    getRowId: ({ id }) => id,
  });
  const h = createFetchHarness<Row>({
    adapter: memory,
    getRowId: ({ id }) => id,
    maxRowsPerRequest: 50,
    detailRows,
    initialViewport: { containerHeight: 20 * HEIGHT, rowHeight: HEIGHT },
  });
  const land = async (): Promise<void> => {
    for (let i = 0; i < 6; i += 1) await h.advance(LATENCY);
  };
  h.grid.setGroupBy([{ field: "team" }]);
  await land();
  h.grid.expandAllGroups();
  await land();
  h.grid.setViewport({ scrollTop: top * HEIGHT });
  await land();
  return {
    h,
    /** In rows, from the top of the screen. */
    placeOf(id: string): number | undefined {
      const { rowIdByIndex, rowsStartIndex, viewport } = h.grid.getSnapshot();
      const at = rowIdByIndex.indexOf(id);
      return at < 0 ? undefined : rowsStartIndex + at - viewport.scrollTop / HEIGHT;
    },
    /** A colleague puts `count` rows from `from` on before the row `to`, in its group; the grid reads again. */
    async move(from: string, count: number, to: string, isRefreshed = true): Promise<void> {
      const at = rows.findIndex(({ id }) => id === from);
      const { team } = rows.find(({ id }) => id === to)!;
      const block = rows.slice(at, at + count).map((row) => ({ ...row, team }));
      const rest = rows.filter((_, i) => i < at || i >= at + count);
      const index = rest.findIndex(({ id }) => id === to);
      rows = [...rest.slice(0, index), ...block, ...rest.slice(index)];
      memory.setData(rows);
      if (isRefreshed) h.grid.refresh();
      await land();
    },
  };
};

it("T-VZ-18 review 1: 15 rows under the first one go to the top of the group: the first one did not go, and stays", async () => {
  const m = await mount([100, 100], 60);
  expect(m.placeOf("t0-59")).toBe(0);
  await m.move("t0-60", 15, "t0-0");
  const now = m.placeOf("t0-59");
  m.h.destroy();
  expect(now).toBe(0);
});

for (const [where, to] of [
  ["the next group", "t1-25"],
  ["the group after it", "t2-25"],
] as const) {
  it(`T-VZ-18 review 2: the last row of a group whose header is out of view goes into ${where}: the view does not follow it`, async () => {
    const m = await mount([40, 40, 40], 40);
    expect(m.placeOf("t0-39")).toBe(0);
    await m.move("t0-39", 1, to);
    const now = m.placeOf('group:team:string:"t1"');
    m.h.destroy();
    expect(now).toBe(1);
  });
}

it("T-VZ-18 review 3: a jump to the end of a list that is too long, where details open again: the last row shows", async () => {
  // 600 rows of 40,000 px.
  const height = 40_000;
  const h = await mountServer(createTestServer(makeRows(600), { isLive: false }), {
    maxRowsPerRequest: 50,
    blockCache: { maxBlocks: 3 },
    detailRows: true,
    initialViewport: { containerHeight: height * 10, rowHeight: height },
  });
  const goTo = async (part: number): Promise<void> => {
    const { scrollHeight = 0, viewport } = h.grid.getSnapshot();
    h.grid.setViewport({ scrollTop: (scrollHeight - viewport.containerHeight) * part });
    for (let i = 0; i < 6; i += 1) await h.advance(LATENCY);
  };
  await goTo(1);
  h.grid.setDetailExpansion(["r580", "r585"]);
  for (const id of ["r580", "r585"]) h.grid.setRenderRowHeight(`detail:${id}`, height * 4);
  // The rows of the end are let go.
  for (const part of [0, 0.3, 0.5]) await goTo(part);
  expect(h.grid.getRow("r580")).toBeUndefined();
  await goTo(1);
  const { rowIdByIndex, rowsStartOffset = 0, renderRowMetrics, viewport } = h.grid.getSnapshot();
  const offset = renderRowMetrics!.offsets[rowIdByIndex.indexOf("r599")]!;
  h.destroy();
  expect((rowsStartOffset + offset - viewport.scrollTop) / height).toBeCloseTo(9, 3);
});

it("T-VZ-18 at the end of a list that is too long a row comes in below the screen: what is on it stays", async () => {
  const height = 40_000;
  const server = createTestServer(makeRows(600), { isLive: true });
  const h = await mountServer(server, {
    maxRowsPerRequest: 50,
    initialViewport: { containerHeight: height * 10, rowHeight: height },
  });
  const { scrollHeight = 0, viewport } = h.grid.getSnapshot();
  h.grid.setViewport({ scrollTop: scrollHeight - viewport.containerHeight });
  for (let i = 0; i < 6; i += 1) await h.advance(LATENCY);
  const placeOf = (id: string): number => {
    const snap = h.grid.getSnapshot();
    const offset = snap.renderRowMetrics!.offsets[snap.rowIdByIndex.indexOf(id)]!;
    return ((snap.rowsStartOffset ?? 0) + offset - snap.viewport.scrollTop) / height;
  };
  expect(placeOf("r599")).toBeCloseTo(9, 3);
  const row = { id: "new", n: -1 };
  server.rows = [...server.rows, row];
  server.emit([{ kind: "row-insert", rowId: row.id, row, index: 600 }]);
  for (let i = 0; i < 6; i += 1) await h.advance(LATENCY);
  const now = placeOf("r599");
  h.destroy();
  expect(now).toBeCloseTo(9, 3);
});

const AGAIN = {
  "a live change": (m) => m.move("t1-9", 1, "t1-3", false),
  "a refresh that starts anew": (m) => void m.h.grid.refresh({ mode: "reset" }),
  "a sort": (m) => void m.h.grid.setSort([{ field: "team", direction: "asc" }]),
  "a filter": (m) =>
    void m.h.grid.setFilter({
      kind: "predicate",
      predicate: { field: "team", op: "eq", value: "t0" },
    }),
  "a new grouping": (m) => void m.h.grid.setGroupBy([]),
  "another adapter": (m) =>
    void m.h.grid.setAdapter(
      new InMemoryAdapter<Row>({
        rows: Array.from({ length: 9 }, (_, i) => ({ id: `t0-${i}`, team: "t0" })),
        columns: [{ id: "team", field: "team", type: "string" }],
        getRowId: ({ id }) => id,
      }),
    ),
} satisfies Record<string, (m: Awaited<ReturnType<typeof mount>>) => Promise<void> | void>;
for (const [how, act] of Object.entries(AGAIN)) {
  it(`T-VZ-18 review 5: after ${how} an open detail has the height that was measured, in view and out of it`, async () => {
    const m = await mount([100, 100], 0, true);
    const { grid } = m.h;
    grid.setDetailExpansion(["t0-2", "t0-60"]);
    for (const id of ["t0-2", "t0-60"]) grid.setRenderRowHeight(`detail:${id}`, 5 * HEIGHT);
    await act(m);
    for (let i = 0; i < 12; i += 1) await m.h.advance(LATENCY);
    grid.expandAllGroups();
    for (let i = 0; i < 6; i += 1) await m.h.advance(LATENCY);
    const heightOf = (id: string): number | undefined => {
      const { rowIdByIndex, renderRowMetrics } = grid.getSnapshot();
      return renderRowMetrics!.heights[rowIdByIndex.indexOf(`detail:${id}`)];
    };
    const near = heightOf("t0-2");
    // The other one is loaded and not drawn: its room is counted once it comes into view.
    grid.setViewport({ scrollTop: 55 * HEIGHT });
    for (let i = 0; i < 6; i += 1) await m.h.advance(LATENCY);
    const far = heightOf("t0-60");
    m.h.destroy();
    expect(near).toBe(5 * HEIGHT);
    if (how !== "another adapter") expect(far).toBe(5 * HEIGHT);
  });
}
