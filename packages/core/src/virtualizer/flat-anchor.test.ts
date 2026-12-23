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
});
