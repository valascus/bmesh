/** T-VZ-12: what the second review of the flat list that keeps its place (INV-24) found (2026-12-23). */
import { describe, expect, it, vi } from "vitest";
import {
  createTestServer,
  goTo,
  LATENCY,
  makeRows,
  mountServer,
  visibleIds,
  type ServerRow,
} from "../fetch/fetch-server.harness";
import { createFetchHarness } from "../fetch/fetch-determinism.harness";
import { gridError } from "../adapter/errors";
import { InMemoryAdapter } from "../in-memory-adapter/in-memory-adapter";
import type { Patch } from "../live/patch";

const HEIGHT = 32;
const mount = async (
  options: { isLive?: boolean; count?: number; top?: number; shown?: number; page?: number } = {},
) => {
  const { isLive = true, count = 400, top = 60, shown = 20, page = 50 } = options;
  const server = createTestServer(makeRows(count), { isLive });
  const h = await mountServer(server, {
    maxRowsPerRequest: page,
    blockCache: { prefetchBlocks: 0 },
    detailRows: true,
    initialViewport: { containerHeight: shown * HEIGHT, rowHeight: HEIGHT },
  });
  await goTo(h, top);
  return { server, h };
};
type Mounted = Awaited<ReturnType<typeof mount>>;
const settle = async ({ h }: Mounted): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await h.advance(LATENCY);
};
const topOf = ({ h }: Mounted): number => h.grid.getSnapshot().viewport.scrollTop / HEIGHT;
/** How many pixels row `id` is painted below the top of the screen. */
const pixelOf = ({ h }: Mounted, id: string): number | undefined => {
  const { rowIdByIndex, rowsStartOffset = 0, renderRowMetrics, viewport } = h.grid.getSnapshot();
  const offset = renderRowMetrics?.offsets[rowIdByIndex.indexOf(id)];
  return offset === undefined ? undefined : rowsStartOffset + offset - viewport.scrollTop;
};
const idsFrom = (first: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `r${first + i}`);

const insertAt = (m: Mounted, index: number): Patch<ServerRow> => {
  const row: ServerRow = { id: `new${m.server.rows.length}`, n: -1 };
  m.server.rows = [...m.server.rows.slice(0, index), row, ...m.server.rows.slice(index)];
  return { kind: "row-insert", rowId: row.id, row, index };
};
const remove = (m: Mounted, rowId: string): Patch<ServerRow> => {
  const index = m.server.rows.findIndex(({ id }) => id === rowId);
  const row = m.server.rows[index]!;
  m.server.rows = m.server.rows.filter((each) => each !== row);
  return { kind: "row-delete", rowId, row, index };
};
const move = (m: Mounted, rowId: string, toIndex: number): Patch<ServerRow> => {
  const fromIndex = m.server.rows.findIndex(({ id }) => id === rowId);
  const row = m.server.rows[fromIndex]!;
  const rest = m.server.rows.filter((each) => each !== row);
  m.server.rows = [...rest.slice(0, toIndex), row, ...rest.slice(toIndex)];
  return { kind: "row-move", rowId, fromIndex, toIndex };
};
const tell = async (m: Mounted, patches: readonly Patch<ServerRow>[]): Promise<void> => {
  if (m.server.isLive === false) m.h.grid.refresh();
  else m.server.emit(patches);
  await settle(m);
};
const random = (seed: number): (() => number) => {
  let a = seed;
  return () => {
    a = (Math.imul(a, 1_664_525) + 1_013_904_223) >>> 0;
    return a / 2 ** 32;
  };
};

describe("T-VZ-12 second review: no shift has most of the rows", () => {
  // Every value ticks a little between two refreshes. Each row goes its own way, two or three of twenty by the
  // same number of places: following those moves the view by up to half a screen and more, and keeps nothing.
  for (const [noise, top] of [
    [6, 60],
    [10, 60],
    [20, 60],
    [10, 200],
  ] as const) {
    it(`(W01) every row goes up to ${noise} places around its own: the view at ${top} does not walk away`, async () => {
      const m = await mount({ isLive: false, top });
      const next = random(7);
      const tops: number[] = [];
      for (let i = 0; i < 60; i += 1) {
        const value = new Map(
          m.server.rows.map(({ id, n }) => [id, n + (next() - 0.5) * 2 * noise]),
        );
        m.server.rows = [...m.server.rows].sort((a, b) => value.get(a.id)! - value.get(b.id)!);
        await tell(m, []);
        tops.push(topOf(m));
      }
      m.h.destroy();
      // Nothing ever came in above: less than half a screen away is generous.
      expect(Math.max(...tops.map((each) => Math.abs(each - top)))).toBeLessThan(10);
    });
  }
});

describe("T-VZ-12 second review: an open detail fills the screen", () => {
  const inDetail = async (): Promise<Mounted> => {
    const m = await mount();
    m.h.grid.setDetailExpansion(["r60"]);
    await settle(m);
    m.h.grid.setRenderRowHeight("detail:r60", 1_200);
    await settle(m);
    m.h.grid.setViewport({ scrollTop: 61 * HEIGHT + 100 });
    await settle(m);
    expect(pixelOf(m, "detail:r60")).toBe(-100);
    return m;
  };
  for (const [what, change] of [
    ["a row comes in below it", (m: Mounted) => insertAt(m, 61)],
    ["the next row is deleted", (m: Mounted) => remove(m, "r61")],
    ["the next row goes to the top of the list", (m: Mounted) => move(m, "r61", 5)],
  ] as const) {
    it(`(W02) ${what}, out of sight: what the user reads stays`, async () => {
      const m = await inDetail();
      await tell(m, [change(m)]);
      const now = pixelOf(m, "detail:r60");
      m.h.destroy();
      expect(now).toBe(-100);
    });
  }
});

describe("T-VZ-12 second review: few of the rows on screen are left", () => {
  for (const shown of [3, 20]) {
    it(`(W03) of ${shown} rows on screen one is left, and it goes to the top of the list: the view does not follow it`, async () => {
      const m = await mount({ isLive: false, shown });
      const [first, last, ...rest] = idsFrom(60, shown);
      for (const id of [first!, ...rest]) remove(m, id);
      move(m, last!, 5);
      await tell(m, []);
      const top = topOf(m);
      m.h.destroy();
      expect(Math.abs(top - 60)).toBeLessThanOrEqual(shown);
    });
  }

  for (const isLive of [false, true]) {
    it(`(W04) all rows on screen are deleted: nothing above them changed, so the next rows come up (${isLive ? "live" : "polled"})`, async () => {
      const m = await mount({ isLive });
      await tell(
        m,
        idsFrom(60, 20).map((id) => remove(m, id)),
      );
      const ids = visibleIds(m.h);
      const top = topOf(m);
      m.h.destroy();
      expect.soft(top).toBe(60);
      expect(ids).toEqual(idsFrom(80, 20));
    });
  }
});

describe("T-VZ-12 second review: the work of a frame", () => {
  /** How many entries are written into maps while `act` runs: the loaded rows are listed in one. */
  const writesOf = (act: () => void): number => {
    const set = vi.spyOn(Map.prototype, "set");
    act();
    const { length } = set.mock.calls;
    set.mockRestore();
    return length;
  };
  const LOADED = 2_000;
  const mountLoaded = async (): Promise<Mounted> => {
    const m = await mount({ count: 4_000, page: 100 });
    for (let at = 0; at < LOADED; at += 50) await goTo(m.h, at);
    await goTo(m.h, 60);
    expect(m.h.grid.getLoadedRowIds().length).toBeGreaterThanOrEqual(LOADED);
    return m;
  };

  it("(W05) 50 moves in one frame do not list all loaded rows 50 times", async () => {
    const m = await mountLoaded();
    const patches = Array.from({ length: 50 }, (_, i) =>
      move(m, m.server.rows[150 + (i % 40)]!.id, 10 + (i % 40)),
    );
    m.server.emit(patches);
    const writes = writesOf(() => m.h.scheduler.tick());
    m.h.destroy();
    // It was about 11,000 before the places were listed, and most of 116,000 is one list for each move.
    expect(writes).toBeLessThan(10 * LOADED);
  });

  it("(W06) a scroll frame after a new value does not list all loaded rows: a value moves none", async () => {
    const m = await mountLoaded();
    const old = m.server.rows[65]!;
    const row = { ...old, n: old.n + 0.5 };
    m.server.rows = m.server.rows.map((each) => (each === old ? row : each));
    m.server.emit([{ kind: "row-update", rowId: row.id, row, previousRow: old }]);
    m.h.grid.setViewport({ scrollTop: 61 * HEIGHT });
    const writes = writesOf(() => {
      for (let i = 0; i < 3; i += 1) m.h.scheduler.tick();
    });
    m.h.destroy();
    expect(writes).toBeLessThan(LOADED / 2);
  });
});

describe("T-VZ-12 each part of the rule by itself", () => {
  it("exactly half of the rows are no majority: the offset stays", async () => {
    const m = await mount();
    await tell(m, [insertAt(m, 70)]);
    expect(topOf(m)).toBe(60);
    // One row more goes on than stays.
    await goTo(m.h, 100);
    await tell(m, [insertAt(m, 109)]);
    expect(topOf(m)).toBe(101);
    m.h.destroy();
  });

  it("rows that are cut off at the edges of the screen do not vote", async () => {
    const m = await mount({ shown: 4 });
    m.h.grid.setViewport({ scrollTop: 60 * HEIGHT + 10 });
    await settle(m);
    // Whole are 61, 62 and 63; cut are 60 and 64.
    await tell(m, [insertAt(m, 63)]);
    expect(topOf(m) * HEIGHT).toBe(60 * HEIGHT + 10);
    await tell(m, [insertAt(m, 62)]);
    expect(topOf(m) * HEIGHT).toBe(61 * HEIGHT + 10);
    m.h.destroy();
  });

  it("details that open in another block are no shift of the rows on screen", async () => {
    const m = await mount({ top: 10 });
    await goTo(m.h, 210);
    m.h.grid.setDetailExpansion(["r215"]);
    await settle(m);
    const before = pixelOf(m, "r216");
    // Two rows have to be told apart from the details that open above in the same step.
    m.server.isLive = false;
    m.h.grid.setDetailExpansion(["r5", "r215"]);
    expect(pixelOf(m, "r216")).toBe(before);
    await settle(m);
    expect(pixelOf(m, "r216")).toBe(before);
    m.h.destroy();
  });

  it("with details open, a row that an older block still has votes for the place where it is drawn", async () => {
    const m = await mount({ isLive: false, shown: 3, top: 100 });
    m.h.grid.setDetailExpansion(["r120"]);
    await settle(m);
    // The block before the screen cannot be read again: it keeps r97, which is on screen now.
    m.server.failWith = ({ kind, ...range }) =>
      kind === "offset" && (range as { offset: number }).offset === 50
        ? gridError("adapter", "down")
        : undefined;
    move(m, "r97", 101);
    await tell(m, []);
    expect(visibleIds(m.h)).toEqual(["r101", "r97", "r102"]);
    remove(m, "r101");
    await tell(m, []);
    expect(topOf(m)).toBe(99);
    m.h.destroy();
  });

  it("in a list that is too long for the browser a scroll counts once, with a new row and without", async () => {
    const m = await mount({ count: 400_000, top: 100_000 });
    /** How far the list is scrolled, whatever the scroller shows. */
    const scrolled = (): number => {
      const { rowsStartIndex, rowsStartOffset = 0, viewport } = m.h.grid.getSnapshot();
      return rowsStartIndex * HEIGHT + viewport.scrollTop - rowsStartOffset;
    };
    // The scroller is set back now and then, where it has gone too far from the place that it stands for.
    let hasRebased = false;
    for (let i = 0; i < 90; i += 1) {
      const before = scrolled();
      const top = m.h.grid.getScroll().top + 100;
      const isNew = i > 45 && i % 2 === 0;
      if (isNew) m.server.emit([insertAt(m, 0)]);
      // Below the screen: nothing on it has to keep its place then, and the list has another height.
      else if (i % 60 > 20) m.server.emit([insertAt(m, 300_000)]);
      m.h.grid.setViewport({ scrollTop: top });
      await settle(m);
      hasRebased ||= m.h.grid.getScroll().top < top;
      expect(scrolled() - before).toBeCloseTo(isNew ? 100 + HEIGHT : 100, 3);
    }
    expect(hasRebased).toBe(true);
    m.h.destroy();
  });
});

interface Item {
  readonly id: string;
  readonly team: string;
  readonly n: number;
}
const mountGroup = async () => {
  const rows = Array.from({ length: 200 }, (_, i): Item => ({ id: `r${i}`, team: "a", n: i }));
  const memory = new InMemoryAdapter<Item>({
    rows,
    columns: [
      { id: "team", field: "team", type: "string" },
      { id: "n", field: "n", type: "number" },
    ],
    getRowId: ({ id }) => id,
  });
  const h = createFetchHarness<Item>({
    adapter: memory,
    getRowId: ({ id }) => id,
    maxRowsPerRequest: 200,
    detailRows: true,
    initialViewport: { containerHeight: 20 * HEIGHT, rowHeight: HEIGHT },
  });
  const land = async (): Promise<void> => {
    for (let i = 0; i < 8; i += 1) await h.advance(LATENCY);
  };
  await land();
  h.grid.setSort([{ field: "n", direction: "asc" }]);
  h.grid.setGroupBy([{ field: "team" }]);
  await land();
  h.grid.toggleGroup(h.grid.getSnapshot().rows[0]!.rowId);
  await land();
  return { h, land, memory, rows };
};

it("T-VZ-12 a jump up in a grouped list goes where it says, also when rows change above it in the same frame", async () => {
  const { h, land } = await mountGroup();
  h.grid.setViewport({ scrollTop: 150 * HEIGHT });
  await land();
  h.grid.setViewport({ scrollTop: 60 * HEIGHT });
  h.grid.setDetailExpansion(["r5"]);
  await land();
  const { scrollTop } = h.grid.getSnapshot().viewport;
  h.destroy();
  // The rows of before were all below the screen: they say nothing about the place that the user goes to.
  expect(scrollTop).toBe(60 * HEIGHT);
});

// Older than the rule of the flat list, and open: section 5.5 of the plan.
it.fails("(W07) of T-VZ-12, second review: the first row on screen goes to the top of its group: the view does not follow it", async () => {
  const { h, land, memory, rows } = await mountGroup();
  h.grid.setViewport({ scrollTop: 60 * HEIGHT });
  await land();
  const { rowIdByIndex, rowsStartIndex } = h.grid.getSnapshot();
  const first = rowIdByIndex[60 - rowsStartIndex];
  expect(first).toBe("r59");
  memory.setData(rows.map((row) => (row.id === first ? { ...row, n: 5.5 } : row)));
  h.grid.refresh();
  await land();
  const top = h.grid.getSnapshot().viewport.scrollTop / HEIGHT;
  h.destroy();
  // All other rows on screen are where they were: a flat list stays at 60 here.
  expect(Math.abs(top - 60)).toBeLessThanOrEqual(1);
});
