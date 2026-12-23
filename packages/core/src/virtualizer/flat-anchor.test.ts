/**
 * T-VZ-12: what is on screen keeps its place in pixels when something above it changes (INV-24), in a flat
 * list too: a colleague inserts a row above, or moves one there that is not loaded.
 */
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

const mount = async () => {
  const server = createTestServer(makeRows(400));
  const h = await mountServer(server, { maxRowsPerRequest: 50, blockCache: { prefetchBlocks: 0 } });
  await goTo(h, 60);
  return { server, h };
};
const settle = async (h: Awaited<ReturnType<typeof mount>>["h"]): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await h.advance(LATENCY);
};

describe("T-VZ-12 a flat list keeps its first row on screen in its place", () => {
  it("when a row is inserted above it", async () => {
    const { server, h } = await mount();
    const [first] = visibleIds(h);
    const row: ServerRow = { id: "new", n: -1 };
    server.rows = [row, ...server.rows];
    server.emit([{ kind: "row-insert", rowId: "new", row, index: 0 }]);
    await settle(h);
    expect(visibleIds(h)[0]).toBe(first);
    h.destroy();
  });

  it("when a row that is not loaded moves in above it", async () => {
    const { server, h } = await mount();
    const [first] = visibleIds(h);
    const moved = server.rows[350]!;
    server.rows = [moved, ...server.rows.filter((row) => row !== moved)];
    server.emit([{ kind: "row-move", rowId: moved.id, fromIndex: 350, toIndex: 0 }]);
    await settle(h);
    expect(visibleIds(h)[0]).toBe(first);
    h.destroy();
  });

  /** A row that nobody has comes in at `index`. */
  const insertAt = (server: Awaited<ReturnType<typeof mount>>["server"], index = 0): void => {
    const row: ServerRow = { id: `new${server.rows.length}`, n: -1 };
    server.rows = [...server.rows.slice(0, index), row, ...server.rows.slice(index)];
    server.emit([{ kind: "row-insert", rowId: row.id, row, index }]);
  };
  const moveTo = (
    server: Awaited<ReturnType<typeof mount>>["server"],
    fromIndex: number,
    toIndex: number,
  ): void => {
    const row = server.rows[fromIndex]!;
    const rest = server.rows.filter((each) => each !== row);
    server.rows = [...rest.slice(0, toIndex), row, ...rest.slice(toIndex)];
    server.emit([{ kind: "row-move", rowId: row.id, fromIndex, toIndex }]);
  };
  const idsFrom = (rows: readonly ServerRow[], first: number): string[] =>
    rows.slice(first, first + 20).map(({ id }) => id);

  it("not at the very top: what is new there shows", async () => {
    const { server, h } = await mount();
    await goTo(h, 0);
    insertAt(server);
    await settle(h);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);
    expect(visibleIds(h)).toEqual(idsFrom(server.rows, 0));
    h.destroy();
  });

  for (const to of [50, 75, 110]) {
    it(`the view does not follow the first row when that one moves to ${to}`, async () => {
      const { server, h } = await mount();
      const before = visibleIds(h);
      moveTo(server, 60, to);
      await settle(h);
      // Every other row that is still on screen is where it was, or one place on when the row went past it.
      const now = visibleIds(h);
      expect(now.slice(5, 14).filter((id) => before.includes(id)).length).toBeGreaterThan(7);
      const { scrollTop } = h.grid.getSnapshot().viewport;
      expect(Math.abs(scrollTop / 32 - 60)).toBeLessThanOrEqual(1);
      const at = server.rows.findIndex(({ id }) => id === now[0]);
      expect(now).toEqual(idsFrom(server.rows, at));
      h.destroy();
    });
  }

  it("with a scroll in the same frame: the scroll and the row both count", async () => {
    const { server, h } = await mount();
    insertAt(server);
    h.grid.setViewport({ scrollTop: 63 * 32 + 10 });
    await settle(h);
    // Row 63 of before, 10 px of it gone, is row 64 now.
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(64 * 32 + 10);
    expect(visibleIds(h)[0]).toBe("r63");
    h.destroy();
  });

  it("not across a jump: the rows of before say nothing about the place that the user goes to", async () => {
    const { server, h } = await mount();
    h.grid.setViewport({ scrollTop: 300 * 32 });
    insertAt(server);
    await settle(h);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(300 * 32);
    expect(visibleIds(h)).toEqual(idsFrom(server.rows, 300));
    h.destroy();
  });

  it("not across another query, which starts at its top", async () => {
    const { server, h } = await mount();
    h.grid.setSort([{ field: "n", direction: "asc" }]);
    insertAt(server);
    await settle(h);
    expect(h.grid.getSnapshot().viewport.scrollTop).toBe(0);
    expect(visibleIds(h)).toEqual(idsFrom(server.rows, 0));
    h.destroy();
  });

  it("in a list that is too long for the browser, where a pixel of the scroller is more than one", async () => {
    const server = createTestServer(makeRows(400_000));
    const h = await mountServer(server, { maxRowsPerRequest: 50 });
    h.grid.setViewport({ scrollTop: 6_000_000 });
    await settle(h);
    const { scrollHeight } = h.grid.getSnapshot();
    expect(scrollHeight).toBeLessThan(400_000 * 32);
    const shown = (): string[] => {
      const { rowIdByIndex, rowsStartOffset = 0, viewport } = h.grid.getSnapshot();
      const first = Math.floor((viewport.scrollTop - rowsStartOffset) / 32);
      return rowIdByIndex.slice(first, first + 10);
    };
    const before = shown();
    expect(before[0]).toMatch(/^r/);
    insertAt(server);
    await settle(h);
    expect(shown()).toEqual(before);
    h.destroy();
  });

  it("in one publication, with the row that came in", async () => {
    const { server, h } = await mount();
    const tops: number[] = [];
    h.grid.subscribe(() => void tops.push(h.grid.getSnapshot().viewport.scrollTop / 32));
    insertAt(server);
    await h.settle();
    expect(tops).toEqual([61]);
    await settle(h);
    expect(new Set(tops)).toEqual(new Set([61]));
    h.destroy();
  });
});
