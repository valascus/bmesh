/** T-VZ-12: what a review of the first row that keeps its place (INV-24) tried in a flat list (2026-12-23). */
import { describe, expect, it } from "vitest";
import {
  createTestServer,
  goTo,
  LATENCY,
  makeRows,
  mountServer,
  visibleIds,
  type ServerRow,
} from "../fetch/fetch-server.harness";
import type { Patch } from "../live/patch";

type Rows = readonly ServerRow[];
const mount = async (options: { isLive?: boolean; count?: number; top?: number } = {}) => {
  const { isLive = true, count = 400, top = 60 } = options;
  const server = createTestServer(makeRows(count), { isLive });
  const h = await mountServer(server, {
    maxRowsPerRequest: 50,
    blockCache: { prefetchBlocks: 0 },
    detailRows: true,
  });
  await goTo(h, top);
  return { server, h };
};
type Mounted = Awaited<ReturnType<typeof mount>>;
const settle = async ({ h }: Mounted): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await h.advance(LATENCY);
};
const topOf = ({ h }: Mounted): number => h.grid.getSnapshot().viewport.scrollTop / 32;
/** How many places row `id` is below the top of the screen; -1 when it is not there. */
const placeOf = ({ h }: Mounted, id: string): number => visibleIds(h).indexOf(id);
/** How many pixels row `id` is painted below the top of the screen. */
const pixelOf = ({ h }: Mounted, id: string): number | undefined => {
  const { rowIdByIndex, rowsStartOffset = 0, renderRowMetrics, viewport } = h.grid.getSnapshot();
  const offset = renderRowMetrics?.offsets[rowIdByIndex.indexOf(id)];
  return offset === undefined ? undefined : rowsStartOffset + offset - viewport.scrollTop;
};
/** These rows, as they come in the list, go to `to` together. */
const moved = (rows: Rows, ids: readonly string[], to: number): ServerRow[] => {
  const rest = rows.filter(({ id }) => !ids.includes(id));
  return [...rest.slice(0, to), ...rows.filter(({ id }) => ids.includes(id)), ...rest.slice(to)];
};
/** The list of the server is another one, and the grid hears of it with a refresh. */
const refresh = async (m: Mounted, change: (rows: Rows) => ServerRow[]): Promise<void> => {
  m.server.rows = change(m.server.rows);
  m.h.grid.refresh();
  await settle(m);
};
const move = (m: Mounted, rowId: string, toIndex: number): void => {
  const fromIndex = m.server.rows.findIndex(({ id }) => id === rowId);
  m.server.rows = moved(m.server.rows, [rowId], toIndex);
  m.server.emit([{ kind: "row-move", rowId, fromIndex, toIndex }]);
};
const insert = (m: Mounted, count: number): void => {
  m.server.emit(
    Array.from({ length: count }, (): Patch<ServerRow> => {
      const row: ServerRow = { id: `new${m.server.rows.length}`, n: -1 };
      m.server.rows = [row, ...m.server.rows];
      return { kind: "row-insert", rowId: row.id, row, index: 0 };
    }),
  );
};
const remove = (m: Mounted, rowId: string): void => {
  const index = m.server.rows.findIndex(({ id }) => id === rowId);
  const row = m.server.rows[index]!;
  m.server.rows = m.server.rows.filter((each) => each !== row);
  m.server.emit([{ kind: "row-delete", rowId, row, index }]);
};

describe("T-VZ-12 review: the view does not go with rows that leave the top of the screen", () => {
  for (const [ids, to] of [
    [["r60"], 90],
    [["r60", "r61"], 10],
    [["r60", "r61"], 75],
    [["r60", "r61", "r62"], 90],
  ] as const) {
    it(`(V01) a refresh finds ${ids.join(", ")} at ${to}: the rows behind them stay`, async () => {
      const m = await mount({ isLive: false });
      await refresh(m, (rows) => moved(rows, ids, to));
      // The other rows of the screen are where they were, or as many places on as rows went.
      expect.soft(Math.abs(topOf(m) - 60)).toBeLessThanOrEqual(ids.length);
      expect(visibleIds(m.h)).toContain("r70");
      m.h.destroy();
    });
  }

  it("(V01) a refresh finds the first row elsewhere and the one behind it deleted", async () => {
    const m = await mount({ isLive: false });
    await refresh(m, (rows) => moved(rows, ["r60"], 90).filter(({ id }) => id !== "r61"));
    expect(visibleIds(m.h)).toContain("r70");
    m.h.destroy();
  });

  for (const to of [5, 75]) {
    it(`(V02) the first row has its details open and goes to ${to} (live patches)`, async () => {
      const m = await mount();
      m.h.grid.setDetailExpansion(["r60"]);
      await settle(m);
      const before = pixelOf(m, "r70");
      expect(before).toBe(10 * 32 + 96);
      move(m, "r60", to);
      const seen = new Set<number | undefined>();
      const stop = m.h.grid.subscribe(() => void seen.add(pixelOf(m, "r70")));
      await settle(m);
      stop();
      // It takes its details along: the rows behind it stay where they are, in pixels and in every frame.
      expect([...seen]).toEqual([before]);
      m.h.destroy();
    });
  }

  it("(V03) the first row goes two places on, time after time: the view does not walk away", async () => {
    const m = await mount();
    for (let i = 0; i < 20; i += 1) {
      const first = visibleIds(m.h)[0]!;
      move(m, first, m.server.rows.findIndex(({ id }) => id === first) + 2);
      await settle(m);
    }
    // Most rows on screen never moved by more than a place: they say that nothing came in above.
    expect(Math.abs(topOf(m) - 60)).toBeLessThanOrEqual(3);
    m.h.destroy();
  });
});

it("T-VZ-12 a row that comes to the top of the screen is in an older block too, at its old place: the view does not go there", async () => {
  const m = await mount({ isLive: false, top: 10 });
  await goTo(m.h, 210);
  // Only the rows in view are read again: the first block still has r10.
  await refresh(m, (rows) => moved(rows, ["r10"], 210));
  expect(topOf(m)).toBe(210);
  expect(visibleIds(m.h).slice(0, 3)).toEqual(["r10", "r211", "r212"]);
  for (const by of [1, 2, 3]) {
    m.h.grid.setViewport({ scrollTop: 210 * 32 - by });
    await settle(m);
    expect(topOf(m) * 32).toBe(210 * 32 - by);
  }
  m.h.destroy();
});

describe("T-VZ-12 review: rows that come and go around the screen", () => {
  for (const count of [2, 30, 120]) {
    it(`${count} rows come in above in one push`, async () => {
      const m = await mount();
      insert(m, count);
      await settle(m);
      expect([placeOf(m, "r60"), placeOf(m, "r70")]).toEqual([0, 10]);
      m.h.destroy();
    });
  }

  it("60 rows come in above with a refresh", async () => {
    const m = await mount({ isLive: false });
    const added = makeRows(60).map(({ n }) => ({ id: `new${n}`, n: -1 }));
    await refresh(m, (rows) => [...added, ...rows]);
    expect([placeOf(m, "r60"), placeOf(m, "r70")]).toEqual([0, 10]);
    m.h.destroy();
  });

  it("the first row on screen is deleted: the one behind it stays where it is", async () => {
    const m = await mount();
    remove(m, "r60");
    await settle(m);
    expect(placeOf(m, "r61")).toBe(1);
    m.h.destroy();
  });

  it("the end of the list is on screen, and the last row is deleted", async () => {
    const m = await mount({ count: 100, top: 80 });
    insert(m, 1);
    await settle(m);
    expect(placeOf(m, "r80")).toBe(0);
    remove(m, "r99");
    await settle(m);
    expect(visibleIds(m.h).at(-1)).toBe("r98");
    m.h.destroy();
  });

  for (const top of [1, 32, 64]) {
    it(`the user stands ${top} px below the very top`, async () => {
      const m = await mount({ top: 0 });
      m.h.grid.setViewport({ scrollTop: top });
      await settle(m);
      insert(m, 1);
      await settle(m);
      expect(topOf(m) * 32).toBe(top + 32);
      m.h.destroy();
    });
  }

  it("the wheel turns while rows come in: each turn and each row count once", async () => {
    const m = await mount();
    for (let i = 0; i < 20; i += 1) {
      insert(m, 1);
      m.h.grid.setViewport({ scrollTop: m.h.grid.getScroll().top + 96 });
      await m.h.settle();
    }
    await settle(m);
    expect(topOf(m)).toBe(60 + 20 * 3 + 20);
    expect(visibleIds(m.h)[0]).toBe("r120");
    m.h.destroy();
  });
});
