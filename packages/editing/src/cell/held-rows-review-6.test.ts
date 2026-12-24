/** T-ED-33: what the sixth review of the held rows found (2026-12-24). Older than the fixes that it looked at. */
import { describe, expect, it } from "vitest";
import { mountCells, type CellHarness, type Item } from "./cell.harness";

const mountLive = async (): Promise<CellHarness> => {
  const h = await mountCells({
    rows: 60,
    live: true,
    grid: {
      maxRowsPerRequest: 10,
      overscanRows: 0,
      prefetchRows: 0,
      initialViewport: { containerHeight: 160, rowHeight: 32 },
      blockCache: { blockSize: 5, overscanRows: 1, prefetchBlocks: 0, flingVelocity: 1e9 },
    },
  });
  h.api.setSort([{ field: "amount", direction: "asc" }]);
  await h.settle();
  h.server.stream = false; // it does not send the writer his own values
  return h;
};
/** The server gives `r2` the id `real`. */
const rename = async (h: CellHarness): Promise<Item> => {
  const previousRow = h.server.rows[2]!;
  const row: Item = { ...previousRow, id: "real" };
  h.server.rows[2] = row;
  h.emit([{ kind: "row-update", rowId: "r2", row, previousRow }]);
  await h.settle();
  return row;
};
const placeOf = (h: CellHarness, id: string): number =>
  h.listNow().findIndex((row) => row.id === id);

describe("held rows, sixth review", () => {
  it("T-ED-33 (H01) a save moves its row, which got a new id meanwhile: the saved value shows, or the cell is marked", async () => {
    const h = await mountLive();
    h.edit("r2", "amount", "5.50");
    void h.session.commit("enter");
    await h.settle();
    const row = await rename(h);
    // A colleague's row has the list read, with the amount from before the save.
    const other: Item = { ...h.server.rows[9]!, id: "other", amount: "1.50" };
    h.server.rows.push(other);
    h.emit([{ kind: "row-insert", rowId: "other", row: other, index: placeOf(h, "other") }]);
    await h.settle();
    const fromIndex = placeOf(h, "real");
    const stored: Item = { ...row, amount: "5.50" };
    h.server.rows[2] = stored;
    h.emit([{ kind: "row-move", rowId: "real", fromIndex, toIndex: placeOf(h, "real") }]);
    await h.settle();
    h.saves[0]!.answer(stored);
    await h.settle();
    const isMarked = h.session.getView().marks.some(({ rowId }) => rowId === "real");
    expect(isMarked ? "marked" : h.shown("real", "amount")).toMatch(/^(marked|5\.50)$/);
  });

  it("T-ED-33 (H02) Escape in a row that got a new id: the focus is on a row that is there", async () => {
    const h = await mountLive();
    h.edit("r2", "name", "mine");
    await rename(h);
    h.session.cancel();
    await h.settle();
    const { focusedCell, rowIdByIndex } = h.api.getSnapshot();
    expect(rowIdByIndex).toContain("real");
    expect(rowIdByIndex).toContain(focusedCell?.rowId); // INV-12
  });
});
