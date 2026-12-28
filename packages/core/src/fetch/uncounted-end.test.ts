/**
 * A list that nobody counted (`totalCount: "none"`) ends with what was read. The user can go on from its
 * last row, also when the app turned read-ahead off: nothing is cut without saying so (INV-4).
 */
import { describe, expect, it } from "vitest";
import { createTestServer, goTo, makeRows, mountServer } from "./fetch-server.harness";
import { internalOf } from "../grid/internal-grid-api";

const ROWS = 230;
/** Goes to the last row that was read, again and again; returns the rows that the list has then. */
const toTheEnd = async (prefetchRows?: number): Promise<number> => {
  const server = createTestServer(makeRows(ROWS), {
    capabilities: { totalCount: "none" },
    isLive: false,
  });
  const h = await mountServer(server, {
    maxRowsPerRequest: 100,
    ...(prefetchRows === undefined ? {} : { prefetchRows }),
  });
  for (let i = 0; i < 6; i += 1) await goTo(h, internalOf(h.grid)._displayRows().size() - 20);
  const size = internalOf(h.grid)._displayRows().size();
  h.destroy();
  return size;
};

describe("T-BC-51 the end of a list without a count can be reached", () => {
  it("holds: with the default settings", async () => {
    expect(await toTheEnd()).toBe(ROWS);
  });
  it("with `prefetchRows: 0`", async () => {
    expect(await toTheEnd(0)).toBe(ROWS);
  });
});
