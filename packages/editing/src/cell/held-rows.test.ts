/**
 * T-ED-33 and T-ED-36: saved rows that stay until rows load (DV-12-23), against a server of its own
 * (`held-rows.harness.ts`: `k0` to `k119` by rank, 5 or 6 rows on screen). The numbers behind B are the
 * findings of the review of 2026-12-23.
 */
import { describe, expect, it } from "vitest";
import {
  deferredLive,
  keepOnTop,
  querySurface,
  rangeEndpoint,
  readCells,
  resolveRange,
  scopedSelection,
  totals,
  trackOpenRow,
  viewState,
} from "@bmesh/core";
import { createInteractionHost } from "@bmesh/core/internal";
import { flush, mountCells } from "./cell.harness";
import { HEIGHT, mountHeld, onlyOpen, type Mounted, type Row } from "./held-rows.harness";

const byNote = [{ field: "note" as const, direction: "asc" as const }];
const byRank = [{ field: "rank" as const, direction: "asc" as const }];
const both = [false, true] as const;
const how = (live: boolean): string => (live ? "live patches" : "without live patches");
const small = { rows: 70, block: 5, shown: 6 } as const;

/** Rows load far away; then every place on the way is the server's. */
const expectWhole = async (h: Mounted): Promise<void> => {
  const last = h.server.list().length - 8;
  await h.scroll(last);
  for (let row = 0; row <= last; row += 4) {
    await h.scroll(row);
    expect(h.screen(), `at ${row}`).toEqual(h.wanted());
  }
};

describe("held rows and the server's list", () => {
  it("T-ED-33 (B01) the end of the list can be reached under an open editor (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k0", "rank", "60.5");
    await h.save("k1", "rank", "53.5");
    h.open("k0", "note", "typed");
    await h.scroll(50);
    expect.soft(h.api.getSnapshot().totalCount).toBe(70);
    await h.scroll(64);
    expect(h.screen()).toHaveLength(6);
    expect(h.screen()).toContain("k69");
  });

  it("T-ED-33 (B02) with one row being edited no place stays blank when a page is one block (without live patches)", async () => {
    const h = await mountHeld({ block: 10, maxPageSize: 10 });
    await h.save("k0", "rank", "60.5");
    h.open("k0", "note", "typed");
    await h.scroll(58);
    await h.settle();
    expect(h.server.asks).toEqual([]);
    expect(h.screen()).toHaveLength(5);
    expect(h.screen()).not.toContain("-");

    const other = await mountHeld({ ...small, maxPageSize: 5 });
    await other.save("k0", "rank", "27.5");
    other.open("k0", "note", "typed");
    await other.scroll(27);
    expect(other.screen()).not.toContain("-");
  });

  for (const count of ["none", "approximate"] as const) {
    it(`T-ED-33 (B03) the list goes on after the first pages, also when the editor is closed (count: ${count}, without live patches)`, async () => {
      const h = await mountHeld({ count, maxPageSize: 10 });
      await h.save("k3", "rank", "80.5");
      h.open("k3", "note", "typed");
      for (let row = 0; row <= 60; row += 4) await h.scroll(row);
      expect.soft(h.screen()).toHaveLength(5);
      h.session.cancel();
      for (let row = 0; row <= 60; row += 4) await h.scroll(row);
      expect(h.screen()).toEqual(h.wanted());
    });
  }

  for (const live of both) {
    it(`T-ED-33 (B04) a prefetch does not move a row that is on screen, with the default settings (${how(live)})`, async () => {
      const h = await mountHeld({
        rows: 400,
        live,
        shown: 20,
        grid: { blockCache: {}, maxRowsPerRequest: 100 },
      });
      await h.save("k6", "rank", "300.5");
      const loaded = new Set(h.api.getLoadedRowIds());
      await h.scroll(1);
      const wanted = Array.from({ length: 20 }, (_, i) => `k${i + 1}`);
      expect(wanted.every((id) => loaded.has(id))).toBe(true); // nothing on screen had to load
      expect(h.screen()).toEqual(wanted);
    });
  }

  it("T-ED-33 (B05) a sort that is taken back before its answer: no row is missing (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k3", "rank", "40.5");
    h.server.state.isSlow = true;
    h.api.setSort(byNote);
    await h.settle();
    h.api.setSort(byRank);
    await h.settle();
    h.server.state.isSlow = false;
    for (const ask of h.server.asks.slice()) ask.answer();
    await h.settle();
    await expectWhole(h);
  });

  it("T-ED-33 a row that was saved before another filter is in its place in the rows that are read after it (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k4", "rank", "0.5");
    for (const filter of [onlyOpen, undefined]) {
      h.api.setFilter(filter);
      await h.settle();
    }
    expect(h.screen()).toEqual(["k0", "k4", "k1", "k2", "k3", "k5"]);
    await h.save("k3", "rank", "40.5"); // only this one goes
    await h.scroll(30);
    h.server.state.isSlow = true;
    await h.scroll(0); // rows that were read before, and are being read again
    expect(h.server.asks).toHaveLength(1);
    expect(h.screen().slice(0, 4)).toEqual(["k0", "k4", "k1", "k2"]);
  });

  it("T-ED-33 (B06) a sort that fails and is taken back: no row is missing (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.save("k3", "rank", "40.5");
    h.server.state.isDown = true;
    h.api.setSort(byNote);
    await h.settle();
    h.server.state.isDown = false;
    h.api.setSort(byRank);
    await h.settle();
    await expectWhole(h);
  });

  it("T-ED-33 (B07) with live patches a row that left the filter stays, with the editor that is open in it", async () => {
    const h = await mountHeld({ live: true });
    h.api.setFilter(onlyOpen);
    await h.settle();
    await h.save("k3", "state", "done", true);
    h.open("k3", "note", "typed");
    h.saves.get("k3")!.ok();
    await h.settle();
    expect.soft(h.screen()).toEqual(["k0", "k1", "k2", "k3", "k4"]);
    expect(h.session.getView().editor?.rowId).toBe("k3");
  });

  for (const live of both) {
    it(`T-ED-33 (B08) a server that takes whole pages only: every offset is a whole page (${how(live)})`, async () => {
      const h = await mountHeld({ live, step: 10 });
      await h.save("k3", "rank", "80.5");
      h.open("k3", "note", "typed");
      await h.scroll(24);
      expect.soft(h.api.getSnapshot().queryState.kind).toBe("success");
      h.session.cancel();
      await h.scroll(35);
      await h.scroll(20);
      expect(h.screen()).toEqual(h.wanted());
    });
  }

  it("T-ED-33 (B10) no row is missing on screen when the first of two requests lands (without live patches)", async () => {
    const h = await mountHeld(small);
    await h.scroll(59);
    await h.save("k63", "rank", "53.5"); // it goes up, past what is on screen
    h.server.state.isSlow = true;
    await h.scroll(55);
    expect(h.server.asks).toHaveLength(2);
    h.server.asks[0]!.answer(); // rows 50 to 59
    await h.settle();
    const rows = h.screen();
    expect(rows).toContain("k58");
    // The row after k58 is k59, or a place that loads.
    expect(["k59", "-"]).toContain(rows[rows.indexOf("k58") + 1]);
  });

  it("T-ED-33 (B09) T-ED-13 seed 951026: a colleague's value that waits for the frame survives the answer of a save without a row", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.api.setGroupBy([{ field: "name" }]);
    await h.settle();
    h.api.expandAllGroups?.();
    await h.settle();
    const row = h.server.rows[2]!;
    h.server.rows[2] = { ...row, amount: "0.50" };
    const { amount: previousValue } = row;
    h.emit([{ kind: "cell-update", rowId: "r2", field: "amount", value: "0.50", previousValue }]);
    // In the same frame: the ledger follows the row from here on, and does not know what is queued.
    h.edit("r2", "status", "matched");
    await h.session.commit("enter");
    const save = h.saves[0]!;
    save.handle(); // its echo is kept for the answer
    h.failReads = true;
    save.answer();
    await flush();
    await h.settle();
    expect(h.session.getView().marks).toEqual([]);
    expect(h.shown("r2", "amount")).toBe("0.50");
  });

  it("T-ED-33 (B11) `deferredLive()` without live patches: after two saves and a jump the end of the list can be reached", async () => {
    const h = await mountHeld({ ...small, grid: { live: deferredLive() } });
    await h.save("k0", "rank", "60.5");
    await h.save("k1", "rank", "53.5");
    await h.scroll(50);
    expect.soft(h.api.getSnapshot().totalCount).toBe(70);
    await h.scroll(64);
    expect(h.screen()).toHaveLength(6);
  });

  for (const live of both) {
    it(`T-ED-33 (B12) what is on screen keeps its place when a held row goes from above it (${how(live)})`, async () => {
      const h = await mountHeld({ live });
      await h.save("k3", "rank", "80.5");
      await h.scroll(4);
      const [, second] = h.screen();
      await h.scroll(5); // row 10 is next: block 1 loads
      expect(h.screen()[0]).toBe(second);
    });
  }
});

describe("held rows and the rest of the grid", () => {
  for (const live of both) {
    it(`T-ED-36 (H11) a copy over a held row and rows that are not loaded has each row once (${how(live)})`, async () => {
      const h = await mountHeld({ rows: 70, live, grid: { selection: scopedSelection() } });
      await h.scroll(60);
      await h.scroll(0);
      await h.save("k3", "rank", "30.5");
      const text = await readCells(h.api, {
        anchor: { rowId: "k1", columnId: "id" },
        focus: { rowId: "k62", columnId: "rank" },
      });
      expect(text).toMatchObject({ status: "ready", rows: 62 });
      const lines = text.status === "ready" ? text.text.trim().split(/\r?\n/) : [];
      expect(lines.map((line) => line.split("\t")[0])).toEqual(
        Array.from({ length: 62 }, (_, i) => `k${i + 1}`),
      );
      expect(lines[2]).toContain("30.5");
    });

    it(`T-ED-36 (H12) a saved view puts a held row in its place (${how(live)})`, async () => {
      const h = await mountHeld({ rows: 70, live, grid: { viewState: viewState() } });
      const byRankView = h.api.getViewState!();
      h.api.setSort(byNote);
      await h.settle();
      h.api.applyViewState!(byRankView);
      await h.settle();
      await h.save("k3", "rank", "50.5");
      h.api.setSort(byNote);
      await h.settle();
      h.api.applyViewState!(byRankView);
      await h.settle();
      await expectWhole(h);
    });

    it(`T-ED-36 (H01) a value that is put back by a second edit asks for nothing it did not need (${how(live)})`, async () => {
      const h = await mountHeld({ live });
      await h.save("k3", "rank", "80.5");
      await h.save("k3", "rank", "3.00");
      expect(h.server.log).toEqual([]);
      await expectWhole(h);
    });

    it(`T-ED-36 (H02) a save that is refused, or lost, after rows were loaded (${how(live)})`, async () => {
      for (const isStored of both) {
        const h = await mountHeld({ live });
        await h.save("k3", "rank", "80.5", true);
        await h.scroll(27);
        if (isStored) h.server.change("k3", { rank: "80.5" });
        h.saves.get("k3")!.fail();
        await h.settle();
        // It was busy, so it stayed where it was; what was entered is still there, marked.
        expect(h.session.getView().marks).toMatchObject([{ rowId: "k3", phase: "error" }]);
        await expectWhole(h);
      }
    });

    it(`T-ED-36 (H03) rows on top, with a held row under them that is edited (${how(live)})`, async () => {
      const h = await mountHeld({ rows: 70, live, grid: { keepOnTop: keepOnTop() } });
      const own: Row = { id: "k900", rank: "40.5", state: "open", note: "new" };
      h.server.change("k900", own);
      h.api.keepOnTop?.([own]);
      await h.settle();
      await h.save("k2", "rank", "50.5");
      h.open("k2", "note", "typed");
      for (const row of [8, 20, 0]) await h.scroll(row);
      expect(h.screen()).toEqual(["k900", "k0", "k1", "k2", "k3"]);
      h.session.cancel();
      await h.scroll(55);
      await h.scroll(0);
      expect(h.screen()).toEqual(["k900", "k0", "k1", "k3", "k4"]);
    });

    it(`T-ED-36 (H04) a range over a held row is what is on screen (${how(live)})`, async () => {
      const h = await mountHeld({ rows: 70, live, grid: { selection: scopedSelection() } });
      await h.save("k2", "rank", "50.5");
      const range = await resolveRange(
        h.api,
        rangeEndpoint(h.api, "k1")!,
        rangeEndpoint(h.api, "k4")!,
      );
      expect(range).toMatchObject({ status: "ok", count: 4 });
      expect(range.status === "ok" && range.ids.map(({ id }) => id)).toEqual([
        "k1",
        "k2",
        "k3",
        "k4",
      ]);
    });

    it(`T-ED-36 (H05) the open row of a panel that goes to a place that is not loaded was not removed (${how(live)})`, async () => {
      const h = await mountHeld({ rows: 200, live, grid: { openRow: trackOpenRow() } });
      const host = createInteractionHost(h.api);
      const removed: string[] = [];
      h.api.events.rowRemoved?.subscribe(({ rowIds }) => void removed.push(...rowIds));
      host.setOpenRow("k3");
      await h.save("k3", "rank", "150.5");
      await h.scroll(35);
      expect(h.api.getRow("k3")).toBeUndefined();
      expect(removed).toEqual([]);
      expect(host.getOpenRow()).toBe("k3");
      expect(host.getOpenRowData()).toMatchObject({ id: "k3", rank: "150.5" });
    });

    it(`T-ED-36 (H06) stop and start, and a detach and attach (StrictMode) (${how(live)})`, async () => {
      const stopped = await mountHeld({ live });
      await stopped.save("k3", "rank", "80.5");
      stopped.api.stop();
      await stopped.settle();
      stopped.api.start();
      await stopped.settle();
      await expectWhole(stopped);

      const strict = await mountHeld({ live });
      await strict.save("k3", "rank", "80.5");
      strict.session.attach()();
      strict.session.attach();
      await strict.settle();
      await expectWhole(strict);
    });

    it(`T-ED-36 (H07) the request that moves the row is one, and the scroll position stays (${how(live)})`, async () => {
      const h = await mountHeld({ live, grid: { totals: totals({ columns: ["rank"] }) } });
      await h.settle();
      await h.save("k3", "rank", "80.5");
      h.server.log.length = 0;
      await h.scroll(15);
      expect(h.server.log.filter(({ reason }) => !reason.startsWith("aux"))).toHaveLength(1);
      expect(h.api.getSnapshot().viewport.scrollTop).toBe(15 * HEIGHT);
      expect(h.screen()).toEqual(h.wanted());
    });

    it(`T-ED-36 (H08) cursor pages: what was typed in a held row is kept when it goes (${how(live)})`, async () => {
      const h = await mountHeld({ live, pagination: "cursor", count: "none" });
      await h.save("k3", "rank", "80.5");
      h.open("k3", "note", "typed");
      for (let row = 0; row <= 24; row += 4) await h.scroll(row);
      expect(h.screen()).toEqual(h.wanted());
      expect(h.session.getDraft()).toBe("typed");
      expect(h.session.getView().hidden).toMatchObject([{ rowId: "k3", text: "typed" }]);
    });

    it(`T-ED-36 (H09) "-0" is 0: nothing is sent for a zero, and no minus is stored (${how(live)})`, async () => {
      const h = await mountHeld({ live });
      h.open("k0", "rank", "-0");
      await h.session.commit("enter");
      expect(h.saves.size).toBe(0);
      await h.save("k4", "rank", "-0");
      expect(h.server.row("k4")!.rank).toBe("0");
    });
  }

  /** The reasons of what is read when the user goes far away. */
  const readsFar = async (h: Mounted): Promise<string[]> => {
    h.server.log.length = 0;
    await h.scroll(30);
    return h.server.log.map(({ reason }) => reason);
  };

  it("T-ED-36 a computed column in the query can use any field: the row may have moved", async () => {
    const twice = { id: "twice", expression: "rank * 2", dataType: "number" } as const;
    for (const computes of both) {
      const h = await mountHeld({
        computes,
        grid: computes ? { querySurface: querySurface({ computedColumns: [twice] }) } : {},
      });
      h.api.setSort(byNote);
      await h.settle();
      await h.save(h.screen()[2]!, "rank", "80.5"); // no other part of the query names it
      expect(await readsFar(h)).toEqual([computes ? "invalidate" : "window"]);
    }
  });

  it("T-ED-36 a column that the query names by the key of the server: the row may have moved", async () => {
    const h = await mountHeld({ rankKey: "sort_rank" });
    h.api.setSort([{ field: "sort_rank" as "rank", direction: "asc" }]);
    await h.settle();
    await h.save("k3", "rank", "80.5");
    expect(await readsFar(h)).toEqual(["invalidate"]);
    expect(h.screen()).toEqual(h.wanted());
  });

  for (const isNamed of both) {
    const [own, other] = isNamed ? [byRank, byNote] : [byNote, byRank];
    it(`T-ED-36 a save that ends while another sort is asked for: the view of before goes by its own names (${isNamed ? "" : "not "}named)`, async () => {
      const h = await mountHeld();
      h.api.setSort(own);
      await h.settle();
      const id = h.screen()[2]!;
      await h.save(id, "rank", "80.5", true);
      h.server.state.isSlow = true;
      h.api.setSort(other);
      await h.settle();
      h.saves.get(id)!.ok();
      await h.settle();
      h.api.setSort(own); // the rows of before are on screen again
      h.server.state.isSlow = false;
      for (const ask of h.server.asks.slice()) ask.answer();
      await h.settle();
      expect((await readsFar(h)).at(-1)).toBe(isNamed ? "invalidate" : "window");
      await expectWhole(h);
    });
  }

  it("T-ED-36 a save that was lost can have moved its row: the list is read as one state", async () => {
    const h = await mountHeld();
    await h.save("k3", "rank", "80.5", true);
    h.server.change("k3", { rank: "80.5" });
    h.saves.get("k3")!.fail();
    await h.settle();
    h.server.log.length = 0;
    await h.scroll(27);
    expect(h.server.log.at(-1)!.reason).toBe("invalidate");
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-36 an answer after the session is gone: the next rows still make one list", async () => {
    const h = await mountHeld();
    await h.save("k3", "rank", "80.5", true);
    h.session.attach()();
    h.saves.get("k3")!.ok();
    await h.settle();
    await expectWhole(h);
  });

  it("T-ED-36 after rows went, and after a stop and a start, nothing is read that did not shift", async () => {
    const h = await mountHeld();
    await h.save("k3", "rank", "80.5");
    await h.scroll(30);
    h.api.stop();
    h.api.start();
    await h.settle();
    h.server.log.length = 0;
    await h.scroll(45);
    expect(h.server.log.map(({ reason }) => reason)).toEqual(["window"]);
    expect(h.screen()).toEqual(h.wanted());
  });

  it("T-ED-36 the row with the focus goes to a place that is not loaded: a screen reader hears it", async () => {
    for (const live of both) {
      const h = await mountHeld({ live, session: { rowName: ({ id }) => id } });
      await h.save("k3", "rank", "80.5");
      h.api.focusCell("k3", "rank");
      await h.scroll(30);
      expect(h.events).toContain("k3 went to its place in the list");
      expect(h.events).toContain("focus-moved k4.rank");
    }
  });
});
