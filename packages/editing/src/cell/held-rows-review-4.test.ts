/** T-ED-33: what the fourth review of the held rows found (2026-12-23). */
import { describe, expect, it } from "vitest";
import { editSeamsOf, type LivePatch } from "@bmesh/core";
import { createEditSession } from "./cell-session";
import { mountCells, type CellHarness, type Item } from "./cell.harness";
import { mountHeld, type Row } from "./held-rows.harness";
import { internalOf } from "../internal-api";

/** A list of small blocks, drawn without rows around it, sorted by the column that is edited. */
const mountList = async (live: boolean, prefetchBlocks = 0): Promise<CellHarness> => {
  const h = await mountCells({
    rows: 60,
    live,
    grid: {
      maxRowsPerRequest: 10,
      overscanRows: 0,
      prefetchRows: 0,
      initialViewport: { containerHeight: 160, rowHeight: 32 },
      blockCache: { blockSize: 5, overscanRows: 1, prefetchBlocks, flingVelocity: 1e9 },
    },
  });
  h.api.setSort([{ field: "amount", direction: "asc" }]);
  await h.settle();
  return h;
};
const scroll = async (h: CellHarness, row: number): Promise<void> => {
  h.api.setViewport({ scrollTop: row * 32 });
  await h.settle();
};
const save = async (h: CellHarness, rowId: string, columnId: string, value: string) => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
  await h.settle();
};

describe("held rows, fourth review", () => {
  // Pages that failed: `reading` ends before the grid has the failure, and its next plan starts the read anew.
  for (const { path, last, prefetch } of [
    { path: [9, 30, 9], last: false, prefetch: 0 },
    { path: [47, 46, 13, 14], last: true, prefetch: 1 },
  ]) {
    it(`T-ED-33 (F01) the server fails after the user scrolled (${path.join()}) while a row is held: the page is not asked for again and again (without live patches)`, async () => {
      const h = await mountHeld({ rows: 70, shown: 6, block: 5, maxPageSize: 5, prefetch });
      await h.save("k3", "rank", "39.7");
      h.server.state.isSlow = true;
      for (const row of path) await h.scroll(row);
      h.server.state.isSlow = false;
      h.server.state.isDown = true;
      h.server.asks.at(last ? -1 : 0)!.answer();
      await h.settle();
      h.server.log.length = 0;
      // Nobody does anything from here on: a request that failed waits for `retry()` (INV-1).
      await h.settle();
      await h.settle();
      expect(h.server.log).toEqual([]);
    });
  }

  // `loadedAt` belongs to the list now, and is in the time of the session before.
  it("T-ED-33 (F02) another session on the same grid: a save reads nothing, and its row stays until rows are needed", async () => {
    const h = await mountHeld({ rows: 70, live: true, block: 5, shown: 5 });
    for (let i = 0; i < 20; i += 1) {
      h.open(`k${i % 5}`, "note", "x");
      h.session.cancel();
    }
    await h.scroll(5);
    await h.scroll(0);
    h.session.destroy();
    const session = createEditSession<Row>({
      api: h.api,
      channel: h.channel,
      mode: "cell",
      onCellEdit: async ({ rowId, columnId, value }) => {
        h.server.change(rowId, { [columnId]: value } as Partial<Row>);
        return h.server.row(rowId);
      },
    });
    session.attach();
    await h.settle();
    h.server.log.length = 0;
    editSeamsOf(h.api).activate("k2", "rank", "dblclick");
    session.setText("30.5");
    void session.commit("enter");
    await h.settle();
    expect(h.screen()).toEqual(["k0", "k1", "k2", "k3", "k4"]);
    expect(h.server.log).toEqual([]);
  });

  it("T-ED-33 (F03) a row that is being saved is moved by the server and gets a new id: it is in the list once", async () => {
    const h = await mountList(true);
    await save(h, "r2", "amount", "8.50");
    const from = h.listNow().findIndex(({ id }) => id === "r2");
    h.server.stream = false;
    const stored = h.saves[0]!.handle();
    const toIndex = h.listNow().findIndex(({ id }) => id === "r2");
    h.emit([{ kind: "row-move", rowId: "r2", fromIndex: from, toIndex }]);
    await h.settle();
    const row: Item = { ...stored, id: "real" };
    h.server.rows[h.server.rows.indexOf(stored)] = row;
    const patch: LivePatch<Item> = { kind: "row-update", rowId: "r2", row, previousRow: stored };
    h.emit([patch]);
    await h.settle();
    const rows = internalOf(h.api)._displayRows();
    const ids = Array.from({ length: 10 }, (_, i) => rows.rowAt(i)).flatMap((each) =>
      each?.kind === "data" && ["r2", "real"].includes(each.rowId) ? [each.rowId] : [],
    );
    expect(ids).toHaveLength(1);
  });

  // ADR-0025: rows on screen that are out of date for another reason are read again, and the held rows stay.
  it("T-ED-33 (F04) another row gets a new id: a saved row does not leave its place for that read", async () => {
    const h = await mountHeld({ rows: 70, live: true, block: 5, shown: 6 });
    await h.save("k2", "rank", "30.5");
    const previousRow = h.server.row("k4")!;
    const row: Row = { ...previousRow, id: "k4000" };
    const rows = h.server.all() as Row[];
    rows[rows.indexOf(previousRow)] = row;
    h.channel.push([{ kind: "row-update", rowId: "k4", row, previousRow }]);
    await h.settle();
    expect(h.screen()[2]).toBe("k2");
  });
});

/** Older than the hunt for size, and open (section 5.1 of the plan): the shortest way to each. */
describe("held rows, known and open", () => {
  it.fails("seed 90400552: a row that is being saved stays loaded when another one pushes it over the edge of a page", async () => {
    const h = await mountList(false, 1);
    await scroll(h, 3);
    await save(h, "r3", "amount", "43");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.edit("r5", "status", "matched");
    void h.session.commit("enter");
    await scroll(h, 1.5);
    await scroll(h, 9);
    expect(h.api.getRow("r5")).toBeDefined();
  });

  it("T-ED-29 (seed 90400552) what was typed there is not lost: a failure keeps it in the notice, a save shows", async () => {
    for (const isStored of [true, false]) {
      const h = await mountList(false, 1);
      await scroll(h, 3);
      await save(h, "r3", "amount", "43");
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      h.edit("r5", "status", "matched");
      void h.session.commit("enter");
      await scroll(h, 1.5);
      await scroll(h, 9);
      if (isStored) h.saves[0]!.answer(h.saves[0]!.handle());
      else h.saves[0]!.fail(new Error("lost"));
      await h.settle();
      const { hidden } = h.session.getView();
      expect(hidden.map(({ rowId, text }) => [rowId, text])).toEqual(
        isStored ? [] : [["r5", "matched"]],
      );
      await scroll(h, 1);
      expect(h.shown("r5", "status")).toBe("matched");
    }
  });

  it.fails("seed 90400679: the rows on screen are at their place while the page of an edited row above is not read", async () => {
    const h = await mountList(false);
    h.api.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    await save(h, "r58", "amount", "38");
    h.api.setSort([{ field: "amount", direction: "asc" }]);
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.holdReads = true;
    h.edit("r4", "amount", "77");
    await scroll(h, 7.5);
    await scroll(h, 13.5);
    for (let i = 0; i < 20 && h.reads.length > 0; i += 1) {
      for (const read of h.reads.slice()) read.answer();
      await h.settle();
    }
    // All of them are there and in order, one place too low.
    expect(internalOf(h.api)._displayRows().indexOf("r13")).toBe(13);
  });
});
