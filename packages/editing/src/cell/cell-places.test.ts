/**
 * T-ED-31 to T-ED-34: a saved row stays where the user edited it until the grid has to load more rows of
 * the list, and then goes to its real place (OD-6, the owner on 2026-12-23, DV-12-23).
 */
import { describe, expect, it } from "vitest";
import {
  keepOnTop,
  Operator,
  rangeEndpoint,
  resolveRange,
  totals,
  type FetchDiagnostic,
} from "@bmesh/core";
import { mountCells, type CellHarness, type HarnessOptions, type Item } from "./cell.harness";

const ROW = 32;
const byAmount = [{ field: "amount" as const, direction: "asc" as const }];
const isOpen = {
  kind: "predicate",
  predicate: { field: "status", op: Operator.Eq, value: "open" },
} as never;

interface Mounted extends CellHarness {
  /** Reason, first block and outcome of each request, as `window 3`. */
  readonly log: string[];
  /** The server handles the save of a row and answers; with live patches it says where the row went. */
  save(rowId: string, columnId: string, value: string): Promise<void>;
  handle(rowId: string): void;
  scrollTo(row: number): Promise<void>;
  /** What is on screen is the server's list, row by row. */
  expectServer(): void;
  ids(): readonly string[];
}

/** Blocks of 10 rows, 5 on screen, sorted by amount; rows 0 to 29 are loaded, and 10 to 14 on screen. */
const mount = async (options: HarnessOptions = {}): Promise<Mounted> => {
  const h = await mountCells({
    rows: 200,
    ...options,
    grid: {
      maxRowsPerRequest: 20,
      overscanRows: 0,
      prefetchRows: 0,
      initialViewport: { containerHeight: 5 * ROW, rowHeight: ROW },
      blockCache: { blockSize: 10, overscanRows: 1, prefetchBlocks: 0, flingVelocity: 1e9 },
      ...options.grid,
    },
  });
  h.api.setSort(byAmount);
  await h.settle();
  const log: string[] = [];
  h.api.diagnostics.subscribe((event) => {
    const { phase, reason, block, outcome } = event as FetchDiagnostic;
    const kind = reason?.kind === "aux" ? `aux ${reason.op}` : reason?.kind;
    if (phase === "end" && outcome !== "aborted") log.push(`${kind} ${block}`);
  });
  const place = (id: string): number => h.listNow().findIndex((row) => row.id === id);
  const mounted: Mounted = Object.assign(h, {
    log,
    handle(rowId: string) {
      const save = h.saves.find(({ request }) => request.rowId === rowId)!;
      const fromIndex = place(rowId);
      const row = save.handle();
      const toIndex = place(rowId);
      if (h.server.stream && fromIndex !== toIndex && toIndex >= 0) {
        h.emit([{ kind: "row-move", rowId, fromIndex, toIndex }]);
      }
      save.answer(row);
    },
    async save(rowId: string, columnId: string, value: string) {
      h.edit(rowId, columnId, value);
      await h.session.commit("enter");
      mounted.handle(rowId);
      await h.settle();
    },
    async scrollTo(row: number) {
      h.api.setViewport({ scrollTop: row * ROW });
      await h.settle();
      expect(h.api.getSnapshot().viewport.scrollTop).toBe(row * ROW);
    },
    ids: () => h.api.getSnapshot().rowIdByIndex,
    expectServer() {
      const start = h.api.getSnapshot().rowsStartIndex;
      const ids = h.api.getSnapshot().rowIdByIndex;
      expect(ids).toEqual(
        h
          .listNow()
          .slice(start, start + ids.length)
          .map(({ id }) => id),
      );
    },
  });
  await mounted.scrollTo(10);
  log.length = 0;
  h.requests.length = 0;
  return mounted;
};
const both = [false, true] as const;

describe("T-ED-31 a saved row goes to its real place when the grid loads more rows", () => {
  for (const live of both) {
    const how = live ? "with a row-move of the server" : "without live patches";

    it(`stays while nothing loads, and no row is missing or there twice afterwards (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r11", "amount", "150.5");
      expect(h.ids()).toEqual(["r10", "r11", "r12", "r13", "r14"]);
      await h.scrollTo(5);
      await h.scrollTo(14);
      expect(h.log).toEqual([]);
      expect(h.ids()).toEqual(["r14", "r15", "r16", "r17", "r18"]);

      await h.scrollTo(27);
      h.expectServer();
      const seen = new Set<string>();
      for (let row = 0; row < 196; row += 5) {
        await h.scrollTo(row);
        h.expectServer();
        for (const id of h.ids()) seen.add(id);
      }
      expect(seen.size).toBe(200);
    });

    it(`one request loads the new rows and those that have shifted (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r11", "amount", "150.5");
      await h.scrollTo(27); // block 2 is loaded, block 3 is new
      expect(h.log).toEqual(["invalidate 2"]);
      expect(h.requests.map(({ range }) => range)).toEqual([
        { kind: "offset", offset: 20, limit: 20 },
      ]);
      // Block 0 is before both places. Without live patches nobody knows that: it is read when it is shown.
      h.log.length = 0;
      await h.scrollTo(0);
      expect(h.log).toEqual(live ? [] : ["stale-revalidate 0"]);
      h.expectServer();
    });

    it(`a row whose place cannot have changed costs nothing (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r11", "name", "Another name");
      await h.save("r12", "amount", "13.25"); // before r13, where it was
      if (live) {
        await h.scrollTo(27);
        expect(h.log).toEqual(["window 3"]);
      }
      const other = await mount({ live });
      await other.save("r11", "name", "Another name");
      await other.scrollTo(27);
      expect(other.log).toEqual(["window 3"]);
      other.expectServer();
    });

    it(`several rows at once (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r11", "amount", "150.5");
      await h.save("r13", "amount", "0.5");
      await h.save("r14", "amount", "25.5");
      expect(h.ids()).toEqual(["r10", "r11", "r12", "r13", "r14"]);
      expect(h.log).toEqual([]);
      await h.scrollTo(26);
      h.expectServer();
      for (const row of [0, 5, 20, 24, 150, 12]) {
        await h.scrollTo(row);
        h.expectServer();
      }
    });

    it(`under an open editor it stays, and the rows around it are right (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r15", "amount", "150.5");
      h.edit("r15", "name", "typed");
      await h.scrollTo(27);
      const rest = h
        .listNow()
        .map(({ id }) => id)
        .filter((id) => id !== "r15");
      const list = [...rest.slice(0, 15), "r15", ...rest.slice(15)];
      const expectAround = (row: number): void => {
        const at = list.indexOf(h.ids()[0]!);
        expect(h.ids(), `at ${row}`).toEqual(list.slice(at, at + 5));
        expect(Math.abs(at - row)).toBeLessThanOrEqual(1);
      };
      expectAround(27);
      // Near row 150, its real place, it does not show a second time.
      for (const row of [30, 12, 146, 150]) {
        await h.scrollTo(row);
        expectAround(row);
      }
      expect(h.session.getDraft()).toBe("typed");
      await h.scrollTo(13);
      expect(h.ids()[2]).toBe("r15");

      h.session.cancel();
      await h.settle();
      expect(h.ids()[2]).toBe("r15");
      await h.scrollTo(57);
      h.expectServer();
      await h.scrollTo(13);
      h.expectServer();
      expect(h.ids()).not.toContain("r15");
    });

    it(`with a save on its way it stays until the answer (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r15", "amount", "150.5");
      h.edit("r15", "name", "later");
      await h.session.commit("enter");
      await h.scrollTo(27);
      await h.scrollTo(13);
      expect(h.ids()[2]).toBe("r15");
      expect(h.shown("r15", "name")).toBe("later");
      h.handle("r15");
      await h.settle();
      expect(h.ids()[2]).toBe("r15");
      await h.scrollTo(37);
      await h.scrollTo(13);
      h.expectServer();
      expect(h.ids()).not.toContain("r15");
    });

    it(`an unsaved mark goes along, or is listed (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r15", "amount", "150.5");
      h.edit("r15", "name", "typed");
      h.session.park();
      await h.scrollTo(27);
      h.expectServer();
      expect(h.session.getView().hidden).toMatchObject([{ rowId: "r15", text: "typed" }]);
      await h.scrollTo(149);
      expect(h.ids()).toContain("r15");
      expect(h.session.getView().hidden).toEqual([]);
      expect(h.shown("r15", "name")).toBe("typed");
    });

    it(`the focus stays with the row (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r15", "amount", "29.5");
      expect(h.api.getSnapshot().focusedCell).toMatchObject({ rowId: "r15", columnId: "amount" });
      await h.scrollTo(27);
      h.expectServer();
      expect(h.ids()).toContain("r15");
      expect(h.api.getSnapshot().focusedCell).toMatchObject({ rowId: "r15", columnId: "amount" });
    });

    it(`when its real place is not loaded, the row in its place gets the focus (${how})`, async () => {
      const h = await mount({ live });
      const moved: string[] = [];
      h.session.onEvent((event) => {
        if (event.kind === "focus-moved") moved.push(`${event.rowId}.${event.columnId}`);
      });
      await h.save("r15", "amount", "150.5");
      await h.scrollTo(27);
      expect(h.api.getSnapshot().focusedCell).toMatchObject({ rowId: "r16", columnId: "amount" });
      expect(moved).toEqual(["r16.amount"]);
      expect(h.api.getSnapshot().pendingFocusRequest).toBeUndefined(); // the grid would scroll
      // The focus is somewhere else by then: it stays there.
      const other = await mount({ live });
      await other.save("r15", "amount", "150.5");
      other.api.focusCell("r11", "name");
      await other.scrollTo(27);
      expect(other.api.getSnapshot().focusedCell).toMatchObject({ rowId: "r11", columnId: "name" });
    });

    it(`a sort, or a refresh, puts it in its place as before (${how})`, async () => {
      const h = await mount({ live });
      await h.save("r11", "amount", "150.5");
      h.api.refresh();
      await h.settle();
      h.expectServer();
      h.log.length = 0;
      await h.scrollTo(27);
      expect(h.log).toEqual(["window 2"]); // the refresh has read what was on screen
      h.expectServer();
    });

    it(`the count and the totals are not asked for again (${how})`, async () => {
      const h = await mount({ live, grid: { totals: totals({ columns: ["amount"] }) } });
      await h.settle();
      await h.save("r11", "amount", "150.5");
      const before = h.log.filter((each) => each.startsWith("aux")).length;
      await h.scrollTo(27);
      expect(h.log.filter((each) => each.startsWith("aux"))).toHaveLength(before);
      expect(h.api.getSnapshot().totalCount).toBe(200);
    });

    it(`a range over a held row, and over rows that are not loaded (${how})`, async () => {
      const h = await mount({ live });
      await h.scrollTo(100);
      await h.scrollTo(10);
      await h.save("r13", "amount", "60.5");
      h.log.length = 0;
      const anchor = rangeEndpoint(h.api, "r12")!;
      const range = await resolveRange(h.api, anchor, rangeEndpoint(h.api, "r103")!);
      expect(h.log).toEqual(h.log.map(() => "aux resolve-range null"));
      const wanted = Array.from({ length: 92 }, (_, i) => `r${i + 12}`);
      expect(range).toMatchObject({ status: "ok", count: 92 });
      expect(range.status === "ok" && range.ids.map(({ id }) => id)).toEqual(wanted);
      expect(h.ids()).toContain("r13");
    });
  }

  it("a row that left the filter stays, and goes with the next rows", async () => {
    const h = await mount();
    h.api.setFilter(isOpen);
    await h.settle();
    await h.scrollTo(10);
    await h.save("r11", "status", "matched");
    expect(h.session.getView().marks).toMatchObject([{ rowId: "r11", phase: "outside" }]);
    expect(h.ids()).toContain("r11");
    // Its editor keeps it, and the end of the list is still there.
    h.edit("r11", "name", "typed");
    h.api.setViewport({ scrollTop: 200 * ROW });
    await h.settle();
    expect(h.ids()).toEqual(["r195", "r196", "r197", "r198", "r199"]);
    h.session.cancel();
    await h.scrollTo(60);
    h.expectServer();
    expect(h.api.getSnapshot().totalCount).toBe(199);
    expect(h.session.getView().marks).toEqual([]);
    await h.scrollTo(10);
    h.expectServer();
  });

  it("a colleague's insert, delete or move of another row leaves a held row where it is", async () => {
    const h = await mount({ live: true });
    await h.save("r12", "amount", "150.5");
    const own = { ...h.server.rows[0]!, id: "x", amount: "11.75" };
    h.server.rows.push(own);
    h.emit([
      { kind: "row-insert", rowId: "x", row: own, index: 11 },
      { kind: "row-delete", rowId: "r0", row: h.server.rows[0]!, index: 0 },
    ]);
    h.server.rows.splice(0, 1);
    await h.settle();
    // One came in above r11 to r14 and one left: they stay where they are, and the held one with them (INV-24).
    expect(h.ids()).toEqual(["x", "r11", "r12", "r13", "r14"]);
    await h.scrollTo(27);
    h.expectServer();
    await h.scrollTo(10);
    h.expectServer();
  });

  it("the server says where a row went after more rows were loaded: it stays while its save is out", async () => {
    const h = await mount({ live: true });
    h.edit("r15", "amount", "150.5");
    await h.session.commit("enter");
    // The server has the value and the new order; its patches are late.
    h.delayed = [];
    const save = h.saves[0]!;
    const row = save.handle();
    h.emit([{ kind: "row-move", rowId: "r15", fromIndex: 15, toIndex: 150 }]);
    await h.scrollTo(27);
    h.deliver();
    h.deliver();
    await h.settle();
    await h.scrollTo(13);
    expect(h.ids()).toEqual(["r13", "r14", "r15", "r16", "r17"]);
    await h.scrollTo(27);
    expect(h.ids()).toEqual(["r27", "r28", "r29", "r30", "r31"]);
    save.answer(row);
    await h.settle();
    await h.scrollTo(37);
    await h.scrollTo(27);
    h.expectServer();
  });

  it("no request is larger than the adapter takes, and the page is whole all the same", async () => {
    const h = await mount({ capabilities: { maxPageSize: 10 } });
    await h.save("r15", "amount", "150.5");
    h.edit("r15", "name", "typed");
    for (const row of [27, 45, 13, 90, 60]) {
      await h.scrollTo(row);
      expect(h.ids().filter((id) => id.startsWith("root#"))).toEqual([]);
    }
    expect(Math.max(...h.requests.map(({ range }) => range.limit))).toBe(10);
    await h.scrollTo(13);
    expect(h.ids()).toEqual(["r13", "r14", "r15", "r16", "r17"]);
    await h.scrollTo(27);
    expect(h.ids()).toEqual(["r27", "r28", "r29", "r30", "r31"]);
  });

  it("when the session goes, held rows go to their places", async () => {
    for (const live of both) {
      const h = await mount({ live });
      await h.save("r11", "amount", "150.5");
      h.session.destroy();
      await h.settle();
      h.expectServer();
      await h.scrollTo(27);
      h.expectServer();
    }
  });

  it("`move` is as it was: the row goes at once", async () => {
    const h = await mount({ live: true, afterEdit: "move" });
    await h.save("r11", "amount", "150.5");
    h.expectServer();
    await h.scrollTo(27);
    h.expectServer();
  });
});

describe("T-ED-32 with other options", () => {
  it("rows on top stay on top, and a held one of them too", async () => {
    const h = await mount({ grid: { keepOnTop: keepOnTop() } });
    await h.scrollTo(0);
    const own: Item = { ...h.server.rows[0]!, id: "new", amount: "90.5" };
    h.server.rows.push(own);
    h.api.keepOnTop?.([own]);
    await h.settle();
    expect(h.ids()[0]).toBe("new");
    await h.save("new", "amount", "91.5");
    await h.save("r1", "amount", "150.5");
    expect(h.ids().slice(0, 3)).toEqual(["new", "r0", "r1"]);
    await h.scrollTo(37);
    await h.scrollTo(0);
    expect(h.api.getKeepOnTopIds?.()).toEqual(["new"]);
    expect(h.ids()).toEqual(["new", "r0", "r2", "r3", "r4"]);
  });

  it("`deferredLive()` without live patches: nothing waits, so the row goes when rows load", async () => {
    const h = await mount({ deferred: true });
    await h.save("r11", "amount", "150.5");
    await h.scrollTo(14);
    expect(h.log).toEqual([]);
    await h.scrollTo(27);
    await h.scrollTo(60);
    h.expectServer();
    await h.scrollTo(10);
    h.expectServer();
    expect(h.api.getSnapshot().live).toMatchObject({ stale: false });
  });

  it("`deferredLive()` with live patches: the move waits, and the row goes with the apply", async () => {
    const h = await mount({ deferred: true, live: true });
    await h.save("r11", "amount", "150.5");
    await h.scrollTo(27);
    expect(h.ids()).toEqual(["r27", "r28", "r29", "r30", "r31"]);
    await h.scrollTo(10);
    expect(h.ids()).toContain("r11");
    await h.api.applyPending();
    await h.settle();
    h.expectServer();
  });

  it("a grouped view reads its groups again after a save, and holds nothing", async () => {
    const h = await mount();
    h.api.setGroupBy([{ field: "status" }]);
    await h.settle();
    h.api.expandAllGroups?.();
    await h.settle();
    h.grouped.length = 0;
    await h.save("r1", "amount", "150.5");
    expect(h.grouped).toEqual(["top", "invalidate"]);
    expect(h.requests).toEqual([]);
    expect(h.ids()).not.toContain("r1");
  });
});
