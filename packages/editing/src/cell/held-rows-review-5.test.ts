/** T-ED-33: what the fifth review of the held rows found (2026-12-23). */
import { describe, expect, it } from "vitest";
import { mountCells, type CellHarness, type Item } from "./cell.harness";
import { mountHeld } from "./held-rows.harness";

/**
 * `r2` is edited, the server gives it the id `real`, and a colleague's row has the list read: the row stands under its
 * old id while it is edited or saved, and the list of the server has the new one.
 */
const mountRenamed = async (begin: (h: CellHarness) => void): Promise<CellHarness> => {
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
  h.server.stream = false;
  h.edit("r2", "name", "mine");
  begin(h);
  await h.settle();
  const at = h.server.rows.findIndex(({ id }) => id === "r2");
  const previousRow = h.server.rows[at]!;
  const row: Item = { ...previousRow, id: "real" };
  h.server.rows[at] = row;
  h.emit([{ kind: "row-update", rowId: "r2", row, previousRow }]);
  await h.settle();
  const other: Item = { ...h.server.rows[9]!, id: "other", amount: "1.50" };
  h.server.rows.push(other);
  const index = h.listNow().indexOf(other);
  h.emit([{ kind: "row-insert", rowId: "other", row: other, index }]);
  await h.settle();
  h.said.length = 0;
  return h;
};
const real = (h: CellHarness): Item => h.server.rows.find(({ id }) => id === "real")!;

describe("held rows, fifth review: a row that got another id while it is edited or saved", () => {
  it("T-ED-33 (G01) the save is answered: the focus stays on its row, and nobody says that it went", async () => {
    const h = await mountRenamed(({ session }) => void session.commit("enter"));
    expect(h.api.getSnapshot().focusedCell?.rowId).toBe("r2");
    const row = { ...real(h), name: "mine" };
    h.server.rows[h.server.rows.indexOf(real(h))] = row;
    h.saves[0]!.answer(row);
    await h.settle();
    expect(h.shown("real", "name")).toBe("mine");
    // INV-12: the row stands where it stood, so the next key is for it, and not for the row below.
    expect.soft(h.said.filter((text) => text.includes("went to its place"))).toEqual([]);
    expect(h.api.getSnapshot().focusedCell?.rowId).toBe("real");
  });

  // Open (section 5.1 of the plan): the fix is commit 7f0d14a9, which costs about 45 B gzip.
  it.fails("T-ED-33 (G02) a colleague changes the cell that is edited: the editor says so", async () => {
    const h = await mountRenamed(() => {});
    const before = real(h);
    h.server.rows[h.server.rows.indexOf(before)] = { ...before, name: "theirs" };
    h.emit([
      {
        kind: "cell-update",
        rowId: "real",
        field: "name",
        value: "theirs",
        previousValue: before.name,
      },
    ]);
    await h.settle();
    expect(h.session.getView().editor?.hint ?? "no hint").toContain("theirs");
  });

  it.fails("T-ED-33 (G03) the row is deleted: the editor closes, and the user hears why", async () => {
    const h = await mountRenamed(() => {});
    const row = real(h);
    const index = h.listNow().indexOf(row);
    h.server.rows.splice(h.server.rows.indexOf(row), 1);
    h.emit([{ kind: "row-delete", rowId: "real", row, index }]);
    await h.settle();
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.said).not.toEqual([]);
  });
});

describe("held rows, fifth review: a list without a count", () => {
  // Older than the hunt for size. The list is as long as what was read, and nothing is read ahead while a held row
  // is on screen: with small pages the end of the scroller comes first.
  it("T-ED-33 (G04) a saved row is in the last rows that were read: the user can scroll on to the rest of the list", async () => {
    const h = await mountHeld({
      rows: 70,
      shown: 6,
      block: 5,
      count: "none",
      grid: { prefetchRows: 1 },
    });
    await h.save("k5", "rank", "67.6");
    for (let i = 0; i < 20; i += 1) await h.scroll(h.api._displayRows().size() - 6);
    expect(h.api._displayRows().size()).toBe(70);
  });
});
