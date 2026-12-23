/**
 * A cell without a mark shows what the server has, and nothing is sent that the user did not commit.
 * Sequences found by the review of P12 stream (a), 2026-12-22; `cell-session.fuzz.test.ts` looks for
 * more of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockExport,
  createGrid,
  editSeamsOf,
  gridError,
  InMemoryAdapter,
  materialiseSelection,
  Operator,
  type GetRowsResult,
  type GroupChildrenRequest,
  type LivePatch,
  type Query,
} from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import {
  flush,
  itemColumns,
  makeItems,
  mountCells,
  type CellHarness,
  type Item,
} from "./cell.harness";
import { createEditSession } from "./cell-session";
import { createEditChannel } from "./edit-channel";

type H = CellHarness;
const isMarked = (h: H, rowId: string, columnId: string): boolean =>
  h.session.getEditing().some((c) => c.rowId === rowId && c.columnId === columnId);
/** The screen is honest: it shows what the server has, or the cell is marked. */
const honest = (h: H, rowId: string, columnId: keyof Item): void => {
  const server = h.server.rows.find(({ id }) => id === rowId)?.[columnId];
  if (isMarked(h, rowId, columnId)) return;
  expect({ shown: h.api.getCellValue(rowId, columnId), marked: false }).toEqual({
    shown: server,
    marked: false,
  });
};
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};

describe("the row goes and comes back while its save is on its way", () => {
  it("T-ED-12 a refused save is told when the row left and came back by live patches", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    const row = h.server.rows[1]!;
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.emit([{ kind: "row-insert", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.said.length = 0;
    h.saves[0]!.fail(new Error("Period closed"));
    await h.settle();
    expect(h.api.getRow("r1")).toBeDefined();
    expect({ marked: isMarked(h, "r1", "amount"), said: h.said }).not.toEqual({
      marked: false,
      said: [],
    });
  });

  it("T-ED-12 a refused save marks the cell when the row left the filter and is back", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    const row = h.server.rows[1]!;
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.api.refresh();
    await h.settle();
    expect(h.api.getRow("r1")).toBeDefined();
    h.saves[0]!.fail(new Error("Period closed"));
    await h.settle();
    expect(isMarked(h, "r1", "amount")).toBe(true);
  });

  it("T-ED-13 an accepted save is shown when the row is back, read before the save", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r1", "amount", "50");
    const row = h.server.rows[1]!;
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.api.refresh();
    await h.settle();
    h.server.stream = false; // the server does not echo a write to the client that made it
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    honest(h, "r1", "amount");
  });

  it("T-ED-18 a value that is still being checked is not dropped without a word when the row is deleted", async () => {
    let verdict: (message?: string) => void = () => {};
    const h = await mountCells({
      rows: 3,
      live: true,
      validateCell: () => new Promise((resolve) => (verdict = resolve)),
    });
    h.edit("r1", "amount", "50");
    void h.session.commit("blur");
    const [row] = h.server.rows.splice(1, 1);
    h.emit([{ kind: "row-delete", rowId: "r1", row: row!, index: 1 }]);
    await h.settle();
    verdict();
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(h.said).not.toEqual([]);
  });
});

describe("a failed save whose outcome is not known", () => {
  it("T-ED-12 Escape after a lost answer does not show the old value as if it were the server's", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.saves[0]!.handle(); // stored; the answer is lost
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.session.discard("r0", "amount");
    await h.settle();
    honest(h, "r0", "amount");
  });

  it("T-ED-14 a retry does not overwrite someone else's change that the mark hid", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r0", "amount", "6");
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    const row = { ...h.server.rows[0]!, amount: "7.00" };
    h.emit([{ kind: "row-update", rowId: "r0", row, previousRow: h.server.rows[0]! }]);
    h.server.rows[0] = row;
    await h.settle();
    h.said.length = 0;
    h.session.beginEdit("r0", { columnId: "amount" });
    const hint = h.session.getView().editor?.hint;
    void h.session.commit("enter");
    // Either the user is told, or the server can see that the user started from 1.00.
    expect({ hint, previous: h.saves[0]?.request.previous, said: h.said }).not.toMatchObject({
      hint: undefined,
      previous: "7.00",
    });
  });
});

describe("the grid sends or drops text on its own", () => {
  it("T-ED-07 a refresh that moves the row out of the loaded window does not send a half-typed value", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15"); // the user is typing 1500
    // Someone else added many items above it, and the app refreshes on a timer.
    h.server.rows = [
      ...Array.from({ length: 3000 }, (_, i) => ({ ...h.server.rows[0]!, id: `new${i}` })),
      ...h.server.rows,
    ];
    h.api.refresh();
    await h.settle();
    expect(h.saves.map(({ request }) => request.value)).toEqual([]);
    expect(h.session.getView().editor).toBeDefined();
  });

  it("T-ED-07 a sort by the app that moves the row far away does not send a half-typed value", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15");
    h.api.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    expect(h.saves.map(({ request }) => request.value)).toEqual([]);
  });

  it("T-ED-07 a refresh after which the row no longer matches the filter does not send a half-typed value", async () => {
    const h = await mountCells({ rows: 5 });
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    } as never);
    await h.settle();
    h.edit("r0", "amount", "15");
    h.server.rows[0] = { ...h.server.rows[0]!, status: "matched" }; // someone else matched it
    h.api.refresh();
    await h.settle();
    expect(h.saves.map(({ request }) => request.value)).toEqual([]);
  });

  it("T-ED-12 a save that is refused after setAdapter is told", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.said.length = 0;
    const next = {
      columns: itemColumns,
      capabilities: h.api.getCapabilities(),
      getRows: () =>
        Promise.resolve({
          ok: true as const,
          value: { kind: "flat" as const, rows: h.server.rows, totalCount: 3 },
        }),
    };
    h.api.setAdapter(h.channel.connect(next as never));
    await h.settle();
    h.saves[0]!.fail(new Error("Period closed"));
    await h.settle();
    expect(h.said).not.toEqual([]);
  });
});

describe("what the screen says about two people", () => {
  it("T-ED-13 rows read during the save, before the server handled it: the older value is not shown as saved", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.server.rows[0] = { ...h.server.rows[0]!, amount: "7.00" }; // someone else, before our save
    h.api.refresh();
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle()); // the server has 6 and says so
    await h.settle();
    honest(h, "r0", "amount");
  });

  it("T-ED-13 the same with a live patch that is not echoed to the writer", async () => {
    const h = await mountCells({ rows: 3, live: true });
    save(h, "r0", "amount", "6");
    const row = { ...h.server.rows[0]!, amount: "7.00" };
    h.emit([{ kind: "row-update", rowId: "r0", row, previousRow: h.server.rows[0]! }]);
    h.server.rows[0] = row;
    await h.settle();
    h.server.stream = false;
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    honest(h, "r0", "amount");
  });
});

describe("values", () => {
  it("T-ED-28 Indian grouping, as the grid itself shows the amount, can be typed or pasted", async () => {
    const { normaliseNumber } = await import("../normalise");
    const shown = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2 }).format(1234567);
    expect(normaliseNumber(shown, "en-IN")).toEqual({ ok: true, value: "1234567.00" });
  });

  it("T-ED-08 text with a line break is not editable in a one-line editor", async () => {
    const h = await mountCells({ rows: 3 });
    h.server.rows[0] = { ...h.server.rows[0]!, name: "line 1\nline 2" };
    h.api.refresh();
    await h.settle();
    expect(h.session.beginEdit("r0", { columnId: "name" }).ok).toBe(false);
  });
});

describe("two saves of one cell", () => {
  it("T-ED-13 the network swaps them: the grid does not show a value the server lost", async () => {
    const h = await mountCells({ rows: 3 });
    h.edit("r0", "amount", "6");
    void h.session.commit("enter");
    h.edit("r0", "amount", "7");
    void h.session.commit("enter");
    // Either the second waits for the first, or what the server has in the end is shown or marked.
    if (h.saves.length > 1) {
      const [first, second] = h.saves.slice();
      const late = second!.handle();
      const early = first!.handle(); // arrives last: the server now has 6
      second!.answer(late);
      first!.answer(early);
      await h.settle();
      const marked = h.session.getEditing().length > 0;
      expect({ marked, shown: h.api.getRow("r0")?.amount }).toEqual({
        marked: false,
        shown: h.server.rows[0]!.amount,
      });
    }
  });
});

describe("scrolling and stopping", () => {
  it("T-ED-07 scrolling 4,000 rows away keeps the open editor and sends nothing", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15");
    for (const scrollTop of [20_000, 60_000, 100_000, 140_000]) {
      h.api.setViewport({ scrollTop });
      await h.settle();
    }
    expect(h.saves).toHaveLength(0);
    expect(h.session.getDraft()).toBe("15");
  });

  it("T-ED-07 a pending save far away: the refresh and the scroll keep its mark", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15");
    void h.session.commit("enter");
    for (const scrollTop of [60_000, 140_000]) {
      h.api.setViewport({ scrollTop });
      await h.settle();
    }
    h.api.refresh();
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.api.setViewport({ scrollTop: 0 });
    await h.settle();
    expect(h.api.getRow("r0")?.amount).toBe("15");
    expect(h.session.getEditing()).toEqual([]);
  });

  it("T-ED-13 answered while stopped: the old value is not shown without a mark after the start", async () => {
    const h = await mountCells({ rows: 3 });
    h.edit("r0", "amount", "6");
    void h.session.commit("enter");
    h.api.stop();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.holdReads = true; // a slow server
    h.api.start();
    await h.settle();
    expect({
      shown: h.api.getRow("r0")?.amount,
      marks: h.session.getEditing().length,
    }).not.toEqual({ shown: "1.00", marks: 0 });
  });
});

const mountGrouped = async (live: boolean) => {
  let rows: readonly Item[] = makeItems(6).map((row, i) =>
    i > 3 ? { ...row, status: "matched" } : row,
  );
  const make = () =>
    new InMemoryAdapter<Item>({ rows, columns: itemColumns, getRowId: ({ id }) => id });
  let memory = make();
  const asked: string[] = [];
  let observe: ((patches: readonly LivePatch<Item>[]) => void) | undefined;
  const channel = createEditChannel<Item>();
  const scheduler = createManualScheduler();
  const api = createGrid<Item>({
    adapter: channel.connect({
      columns: itemColumns,
      capabilities: memory.capabilities,
      getRows: (query: Query<Item>, ctx?: { reason?: { kind: string } }) => {
        asked.push(`rows:${ctx?.reason?.kind}`);
        return memory.getRows(query);
      },
      getGroupChildren: (request: GroupChildrenRequest<Item>): Promise<GetRowsResult<Item>> => {
        asked.push(`children:${request.reason?.kind}`);
        return memory.getGroupChildren(request);
      },
      ...(live
        ? {
            subscribe: (observer: { onPatches?: typeof observe }) => {
              observe = observer.onPatches?.bind(observer);
              return () => {};
            },
          }
        : {}),
    } as never),
    getRowId: ({ id }) => id,
    scheduler,
  });
  const sent: { value: unknown; columnId: string; resolve: (row: Item) => void }[] = [];
  const session = createEditSession<Item>({
    api,
    channel,
    mode: "cell",
    onCellEdit: ({ value, columnId }) =>
      new Promise((resolve) => void sent.push({ value, columnId, resolve })),
  });
  session.attach();
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 12; i += 1) {
      scheduler.tick();
      await flush();
    }
  };
  await settle();
  api.setGroupBy([{ field: "status" }] as never);
  await settle();
  return {
    api,
    session,
    asked,
    sent,
    settle,
    emit: (patches: readonly LivePatch<Item>[]) => observe?.(patches),
    store(id: string, change: Partial<Item>): Item {
      rows = rows.map((row) => (row.id === id ? { ...row, ...change } : row));
      memory = make();
      return rows.find((row) => row.id === id)!;
    },
  };
};

describe("a grouped view", () => {
  it("T-ED-11 a save of a field that the view does not name reads nothing, also when the server echoes it first", async () => {
    for (const live of [false, true]) {
      const g = await mountGrouped(live);
      g.api.expandAllGroups();
      await g.settle();
      g.asked.length = 0;
      g.session.beginEdit("r0", { columnId: "amount" });
      g.session.setDraft("77");
      void g.session.commit("enter");
      const row = g.store("r0", { amount: "77" });
      if (live) {
        g.emit([{ kind: "row-update", rowId: "r0", row, previousRow: makeItems(1)[0]! }]);
        await g.settle();
      }
      g.sent[0]!.resolve(row);
      await g.settle();
      expect({ live, asked: g.asked }).toEqual({ live, asked: [] });
      expect(g.api.getRow("r0")?.amount).toBe("77");
    }
  });

  it("T-ED-07 a saved group field, with the next editor open: the half-typed value is not sent", async () => {
    const g = await mountGrouped(false);
    // Only the group of r0 is open.
    const [, open] = g.api.getSnapshot().rows.filter(({ kind }) => kind === "group");
    g.api.toggleGroup((open as unknown as { rowId: string }).rowId);
    await g.settle();
    if (g.api.getRow("r0") === undefined) throw new Error("setup: r0 is not loaded");
    g.session.beginEdit("r0", { columnId: "status" });
    g.session.setDraft("matched");
    void g.session.commitAndMove(-1); // Shift+Tab: the due date of the same row
    await flush();
    expect(g.session.getView().editor?.columnId).toBe("due");
    g.session.setDraft("2026-1"); // the user is typing 2026-12-24
    g.sent[0]!.resolve(g.store("r0", { status: "matched" }));
    await g.settle();
    expect(g.sent.map(({ columnId, value }) => `${columnId}=${String(value)}`)).toEqual([
      "status=matched",
    ]);
  });
});

describe("hold", () => {
  const onlyOpen = {
    kind: "predicate",
    predicate: { field: "status", op: Operator.Eq, value: "open" },
  } as never;
  const ids = (h: H): readonly string[] => h.api.getSnapshot().rowIdByIndex;
  const openOnServer = (h: H): string[] =>
    h.server.rows.filter(({ status }) => status === "open").map(({ id }) => id);

  it("T-ED-15 a row that left the filter stays, says so, and leaves with the next refresh", async () => {
    for (const live of [false, true]) {
      const h = await mountCells({ rows: 5, live });
      h.api.setFilter(onlyOpen);
      await h.settle();
      h.requests.length = 0;
      save(h, "r1", "status", "matched");
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      expect(ids(h)).toEqual(["r0", "r1", "r2", "r3", "r4"]);
      expect(h.api.getRow("r1")?.status).toBe("matched");
      expect(h.requests).toHaveLength(0);
      expect(h.session.getView().marks).toMatchObject([
        { rowId: "r1", phase: "outside", text: "matched" },
      ]);
      expect(h.said.at(-1)).toBe("Saved. Item no longer matches the filter");
      // Nothing is left to do for the user.
      expect(h.session.getEditing()).toEqual([]);
      expect(h.session.isDirty("r1")).toBe(false);

      if (live) {
        const before = h.server.rows[1]!;
        const row = { ...before, status: "open" };
        h.server.rows[1] = row;
        h.emit([{ kind: "row-update", rowId: "r1", row, previousRow: before }]);
        await h.settle();
        expect(h.session.getView().marks).toEqual([]); // it matches again
        continue;
      }
      h.api.refresh();
      await h.settle();
      expect(ids(h)).toEqual(["r0", "r2", "r3", "r4"]);
      expect(h.session.getView().marks).toEqual([]);
    }
  });

  it("T-ED-15 select all with such a row: marks, count and rows for an action are the server's", async () => {
    for (const live of [false, true]) {
      for (const isSelectedFirst of [false, true]) {
        const h = await mountCells({ rows: 5, live });
        h.api.setFilter(onlyOpen);
        await h.settle();
        if (isSelectedFirst) h.api.selectAllMatching();
        save(h, "r1", "status", "matched");
        h.saves[0]!.answer(h.saves[0]!.handle());
        await h.settle();
        if (!isSelectedFirst) h.api.selectAllMatching();
        // Until the server was asked the count is honest about it, or right already.
        const early = h.api.getSelectionCount();
        expect(early).not.toEqual({ value: 5, precision: "exact" });
        const before = h.requests.length;
        h.scheduler.advance(1_000); // the selection asks once things are quiet
        await h.settle();
        expect(h.requests.length - before).toBeLessThanOrEqual(1); // `aux:matches`
        const expected = openOnServer(h);
        expect(ids(h).filter((id) => h.api.isRowSelected(id))).toEqual(expected);
        expect(h.api.getSelectionCount()).toEqual({ value: 4, precision: "exact" });
        const taken = await materialiseSelection(h.api, { limit: 100 });
        expect(taken).toMatchObject({ status: "ready" });
        expect((taken as unknown as { rows: Item[] }).rows.map(({ id }) => id)).toEqual(expected);
        expect(ids(h)).toContain("r1"); // and it is still there
      }
    }
  });
});

describe("the requests of one save in a grouped view", () => {
  const start = async (live: boolean): Promise<H> => {
    const h = await mountCells({ rows: 6, live });
    h.server.stream = false;
    h.server.rows = h.server.rows.map((row, i) => (i > 3 ? { ...row, status: "matched" } : row));
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.setSort([{ field: "amount", direction: "asc" }]);
    h.api.expandAllGroups();
    await h.settle();
    h.grouped.length = 0;
    return h;
  };
  const order = (h: H): string[] =>
    h.api.getSnapshot().rows.flatMap((row) => (row.kind === "data" ? [row.rowId] : []));
  const echo = (h: H, row: Item, before: Item): void =>
    h.emit([{ kind: "row-update", rowId: row.id, row, previousRow: before }]);

  it("T-ED-11 the list of groups once and each open group once for a field that the view names, whatever the echo", async () => {
    const once = ["top", "invalidate", "invalidate"];
    for (const [field, value, asked] of [
      ["name", "x", []],
      ["amount", "90", once], // the sort
      ["status", "matched", once], // the groups
    ] as const) {
      for (const echoed of ["never", "before the answer", "after the answer"]) {
        const h = await start(echoed !== "never");
        const before = h.server.rows[0]!;
        save(h, "r0", field, value);
        const row = h.saves[0]!.handle();
        if (echoed === "before the answer") echo(h, row, before);
        await h.settle();
        h.saves[0]!.answer(row);
        await h.settle();
        if (echoed === "after the answer") echo(h, row, before);
        await h.settle();
        // The answer is a patch (rule A), and an echo of it is not passed on.
        expect({ field, echoed, asked: h.grouped }).toEqual({ field, echoed, asked });
        expect(h.api.getRow("r0")?.[field]).toBe(value);
        expect(h.session.getView().marks).toEqual([]);
      }
    }
  });

  it("T-ED-15 nothing moves for a field that the query does not use; another moves its row, not the text", async () => {
    const h = await start(false);
    const before = order(h);
    save(h, "r0", "name", "zzz");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(order(h)).toEqual(before);

    h.edit("r0", "amount", "90");
    void h.session.commitAndMove(1);
    h.session.setText("half ty");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(order(h)).not.toEqual(before); // `hold` ends with the answer here
    expect(h.session.getView().editor).toMatchObject({ rowId: "r0", columnId: "due" });
    expect(h.session.getDraft()).toBe("half ty");
  });
});

describe("an async check", () => {
  const start = async () => {
    const verdicts: ((message?: string) => void)[] = [];
    const h = await mountCells({
      rows: 3,
      validateCell: () => new Promise((resolve) => void verdicts.push(resolve)),
    });
    h.edit("r0", "name", "first");
    void h.session.commit("blur");
    expect(h.session.getEditing()).toMatchObject([{ phase: "saving" }]);
    return { h, verdicts };
  };

  it("T-ED-09 a verdict that comes after setAdapter sends nothing; the value is listed", async () => {
    const { h, verdicts } = await start();
    h.api.setAdapter(h.nextAdapter());
    verdicts[0]!();
    await h.settle();
    expect(h.saves).toHaveLength(0);
    expect(h.session.getEditing()).toEqual([]);
    expect(h.session.getView().hidden).toMatchObject([{ text: "first", phase: "draft" }]);
  });

  it("T-ED-09 a verdict about a value that was edited again or taken back changes nothing", async () => {
    for (const verdict of [undefined, "taken"]) {
      const { h, verdicts } = await start();
      h.edit("r0", "name", "second");
      void h.session.commit("blur");
      verdicts[0]!(verdict);
      await h.settle();
      expect(h.saves).toHaveLength(0);
      expect(h.session.getView().marks).toMatchObject([{ text: "second", phase: "saving" }]);
      verdicts[1]!();
      await h.settle();
      expect(h.saves.map(({ request }) => request.value)).toEqual(["second"]);

      const back = await start();
      back.h.edit("r0", "name", "x");
      back.h.session.cancel();
      expect(back.h.session.getView().marks).toMatchObject([{ text: "first", phase: "draft" }]);
      back.verdicts[0]!(verdict);
      await back.h.settle();
      expect(back.h.saves).toHaveLength(0);
      expect(back.h.session.getView().marks).toMatchObject([{ text: "first", phase: "draft" }]);
    }
  });
});

describe("reading a row again", () => {
  const lose = async (h: H): Promise<void> => {
    save(h, "r0", "amount", "6");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.requests.length = 0;
    h.session.discard("r0", "amount");
  };

  it("T-ED-12 one request for the row by id, whatever the filter; `readRow` instead of it", async () => {
    const h = await mountCells({ rows: 3 });
    await lose(h);
    await h.settle();
    expect(h.requests.map(({ filter }) => filter)).toEqual([{ kind: "id-in", ids: ["r0"] }]);
    honest(h, "r0", "amount");

    const asked: string[] = [];
    const own: H = await mountCells({
      rows: 3,
      readRow: (rowId) => {
        asked.push(rowId);
        return Promise.resolve(own.server.rows.find(({ id }) => id === rowId));
      },
    });
    await lose(own);
    await own.settle();
    expect(own.requests).toHaveLength(0);
    expect(asked).toEqual(["r0"]);
    honest(own, "r0", "amount");
  });

  it("T-ED-12 when the row cannot be read alone: one refresh, and a mark until then", async () => {
    const h = await mountCells({ rows: 3, readRow: () => Promise.reject(new Error("no")) });
    await lose(h);
    h.holdReads = true;
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(h.session.getEditing()).toMatchObject([{ phase: "unknown" }]);
    h.reads[0]!.answer();
    await h.settle();
    honest(h, "r0", "amount");
    expect(h.session.getEditing()).toEqual([]);
    expect(h.requests).toHaveLength(1);
  });

  it("T-ED-12 a refusal needs no read, unless an earlier save of the cell got no answer", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.saves[0]!.fail(gridError("validation", "closed"));
    await h.settle();
    h.session.discard("r0", "amount");
    await h.settle();
    expect(h.requests).toHaveLength(0);

    save(h, "r0", "amount", "6");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    save(h, "r0", "amount", "7");
    h.saves[0]!.fail(gridError("validation", "closed"));
    await h.settle();
    h.session.discard("r0", "amount");
    await h.settle();
    expect(h.api.getRow("r0")?.amount).toBe("6");
    expect(h.requests).toHaveLength(1);
  });
});

describe("another adapter", () => {
  it("T-ED-07 what was not saved is listed with its cell, and the answers still count", async () => {
    const h = await mountCells({ rows: 3, rowName: ({ id }) => id });
    save(h, "r0", "amount", "6");
    save(h, "r0", "amount", "7"); // waits
    h.edit("r1", "amount", "15");
    h.api.setAdapter(h.nextAdapter());
    const listed = () =>
      h.session.getView().hidden.map(({ label, text, phase }) => `${label} ${text} ${phase}`);
    expect(listed().sort()).toEqual([
      "Amount of r0 £6.00 saving",
      "Amount of r0 £7.00 draft",
      "Amount of r1 15 draft",
    ]);
    expect(h.said.at(-1)).toBe("Your change was not saved");
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle()); // the same server: the new adapter had read 1.00
    await h.settle();
    expect(h.saves).toHaveLength(0);
    honest(h, "r0", "amount");
    for (const { id } of h.session.getView().hidden) h.session.dismiss(id);
    expect(h.session.getView().hidden).toEqual([]);
  });
});

it("T-ED-07 another adapter that is still loading when the save of the last one is answered", async () => {
  const h = await mountCells({ rows: 3 });
  save(h, "r0", "amount", "6");
  h.holdReads = true;
  h.api.setAdapter(h.nextAdapter());
  h.scheduler.tick();
  await flush();
  h.reads[0]!.read(); // the server reads the row before it has the value
  h.saves[0]!.answer(h.saves[0]!.handle());
  await h.settle();
  h.holdReads = false;
  for (const read of h.reads.slice()) read.answer();
  await h.settle();
  honest(h, "r0", "amount");
  expect(h.session.getEditing()).toEqual([]);

  // Other data, without that row: nothing is left over.
  const other = await mountCells({ rows: 3 });
  save(other, "r0", "amount", "6");
  other.server.rows = other.server.rows.slice(1);
  other.api.setAdapter(other.nextAdapter());
  await other.settle();
  other.saves[0]!.answer(undefined);
  await other.settle();
  expect(other.session.getView()).toMatchObject({ marks: [], hidden: [] });
});

describe("patches under an open editor", () => {
  const ids = (h: H): readonly string[] => h.api.getSnapshot().rowIdByIndex;
  const typedIn = (h: H): string | undefined => {
    const { editor } = h.session.getView();
    return editor && `${editor.rowId}.${editor.columnId}=${String(h.session.getDraft())}`;
  };

  it("T-ED-15 moves, inserts and deletes go through at once; the editor keeps its text", async () => {
    const h = await mountCells({ rows: 6, live: true });
    const move = (from: number, to: number): LivePatch<Item> => {
      const [row] = h.server.rows.splice(from, 1);
      h.server.rows.splice(to, 0, row!);
      return { kind: "row-move", rowId: row!.id, fromIndex: from, toIndex: to };
    };
    const insert = (id: string, index: number): LivePatch<Item> => {
      const row = { ...h.server.rows[0]!, id };
      h.server.rows.splice(index, 0, row);
      return { kind: "row-insert", rowId: id, row, index };
    };
    h.edit("r0", "amount", "9");
    h.emit([move(0, 5), insert("x", 2)]);
    h.emit([move(4, 1), insert("y", 0)]);
    const [gone] = h.server.rows.splice(4, 1);
    h.emit([{ kind: "row-delete", rowId: gone!.id, row: gone!, index: 4 }]);
    await h.settle();
    expect(ids(h)).toEqual(h.server.rows.map(({ id }) => id));
    expect(typedIn(h)).toBe("r0.amount=9");
    await h.session.commit("enter");
    expect(h.saves[0]!.request).toMatchObject({ rowId: "r0", value: "9" });
  });

  it("T-ED-15 of a delete, an insert and a delete of one row the last one counts", async () => {
    const h = await mountCells({ live: true });
    h.edit("r1", "amount", "9");
    const [row] = h.server.rows.splice(1, 1);
    const gone = { kind: "row-delete", rowId: "r1", row: row!, index: 1 } as const;
    h.emit([gone, { kind: "row-insert", rowId: "r1", row: row!, index: 1 }, gone]);
    await h.settle();
    expect(h.session.getView().editor).toBeUndefined();
    expect(h.session.getView().hidden).toMatchObject([
      { rowId: "r1", text: "9", message: "This item was removed" },
    ]);
    // Deleted and inserted again: the row is there, and the user goes on.
    const again = await mountCells({ live: true });
    again.edit("r1", "amount", "9");
    again.emit([gone, { kind: "row-insert", rowId: "r1", row: row!, index: 1 }]);
    await again.settle();
    expect(typedIn(again)).toBe("r1.amount=9");
  });

  it("T-ED-15 hold: the move of a saved row is not kept for later", async () => {
    const h = await mountCells({ live: true, rows: 10 });
    await saved(h, "r1", "amount", "5");
    h.emit([{ kind: "row-move", rowId: "r1", fromIndex: 1, toIndex: 8 }]);
    const row = h.server.rows[1]!;
    h.emit([{ kind: "row-delete", rowId: "r1", row, index: 1 }]);
    await h.settle();
    h.emit([{ kind: "row-insert", rowId: "r1", row, index: 1 }]);
    await h.settle();
    const before = ids(h).join();
    h.holdReads = true;
    h.edit("r3", "name", "x");
    h.session.cancel();
    await h.settle();
    expect(ids(h).join()).toBe(before);
    // Inserted again it is not a saved row any more: it moves.
    h.emit([{ kind: "row-move", rowId: "r1", fromIndex: 1, toIndex: 3 }]);
    await h.settle();
    expect(ids(h)[3]).toBe("r1");
  });

  it("T-ED-15 a delete under an open editor is not lost when the next refresh fails", async () => {
    const h = await mountCells({ live: true, rows: 5 });
    h.edit("r0", "name", "x");
    h.failReads = true;
    const [row] = h.server.rows.splice(3, 1);
    h.emit([{ kind: "row-delete", rowId: "r3", row: row!, index: 3 }]);
    await h.settle();
    h.api.refresh();
    await h.settle();
    h.session.cancel();
    await h.settle();
    expect(ids(h)).not.toContain("r3");
  });
});

/** The row is changed on the server; the patch that says so. */
const patchOf = (h: H, rowId: string, change: Partial<Item>) => {
  const at = h.server.rows.findIndex(({ id }) => id === rowId);
  const previousRow = h.server.rows[at]!;
  const row = { ...previousRow, ...change };
  h.server.rows[at] = row;
  return { kind: "row-update", rowId, row, previousRow } as const;
};
const saved = async (h: H, rowId: string, columnId: string, value: string): Promise<void> => {
  save(h, rowId, columnId, value);
  const pending = h.saves.at(-1)!;
  pending.answer(pending.handle());
  await h.settle();
};
const phaseOf = (h: H, rowId: string, columnId: string): string | undefined =>
  h.session.getView().marks.find((m) => m.rowId === rowId && m.columnId === columnId)?.phase;

describe("a saved value is only compared, never shown instead of the grid's", () => {
  it("T-ED-11 the session has nothing of a saved cell once the grid shows it", async () => {
    for (const live of [false, true]) {
      const h = await mountCells({ live });
      await saved(h, "r0", "amount", "5");
      expect(h.session.getView().marks).toEqual([]);
      expect(h.api.getRow("r0")?.amount).toBe("5");
      // Someone else's change, and one that no patch announces: a refresh brings it.
      h.server.rows[0] = { ...h.server.rows[0]!, amount: "8.00" };
      h.api.refresh();
      await h.settle();
      expect(h.shown("r0", "amount")).toBe("8.00");
      expect(h.session.getView().marks).toEqual([]);
    }
  });

  it("T-ED-13 a patch from before the save that comes after its answer: checked, and the save stays", async () => {
    const h = await mountCells({ live: true });
    h.server.stream = false; // others hear of a write, its writer does not
    const late = patchOf(h, "r0", { amount: "7.00" });
    await saved(h, "r0", "amount", "5");
    h.emit([late]);
    expect(phaseOf(h, "r0", "amount")).toBe("unknown");
    await h.settle();
    expect(h.shown("r0", "amount")).toBe("5");
    expect(h.api.getRow("r0")?.amount).toBe("5");
    expect(h.session.getView().marks).toEqual([]);
    expect(h.requests).toHaveLength(1); // one read of the row
  });

  it("T-ED-13 the echo of the first save after the answer of the second", async () => {
    const h = await mountCells({ live: true });
    h.server.stream = false;
    await saved(h, "r0", "amount", "5");
    await saved(h, "r0", "amount", "6");
    h.emit([
      { kind: "cell-update", rowId: "r0", field: "amount", value: "5", previousValue: "1.00" },
    ]);
    await h.settle();
    expect(h.shown("r0", "amount")).toBe("6");
    expect(h.api.getRow("r0")?.amount).toBe("6");
  });

  it("T-ED-13 a row patch whose previousRow is the row itself is news all the same", async () => {
    const h = await mountCells({ live: true });
    await saved(h, "r0", "amount", "5");
    const patch = patchOf(h, "r0", { amount: "7.00" });
    h.emit([{ ...patch, previousRow: patch.row }]);
    await h.settle();
    expect(h.api.getRow("r0")?.amount).toBe("7.00");
    expect(h.shown("r0", "amount")).toBe("7.00");
  });

  it("T-ED-13 grouped: someone else's change of a cell that was saved once reaches the grid", async () => {
    const h = await mountCells({ live: true, rows: 4 });
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    await saved(h, "r1", "status", "matched");
    h.grouped.length = 0;
    h.emit([patchOf(h, "r1", { status: "open" })]);
    await h.settle();
    expect(h.grouped.length).toBeGreaterThan(0);
    expect(h.api.getRow("r1")?.status).toBe("open");
  });

  it("T-ED-13 a patch during a save in a grouped view is not played again later", async () => {
    const h = await mountCells({ live: true, rows: 4 });
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    save(h, "r1", "amount", "5");
    h.emit([patchOf(h, "r1", { name: "A" })]);
    h.session.attach()();
    h.api.setGroupBy([]);
    await h.settle();
    h.emit([patchOf(h, "r1", { name: "B" })]);
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.session.attach();
    await h.settle();
    expect(h.api.getRow("r1")?.name).toBe("B");
  });

  it("T-ED-12 a save in doubt keeps its doubt when the save behind it is refused", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    save(h, "r0", "amount", "6");
    h.session.attach()(); // unmounted and mounted again: patches may have been missed
    h.session.attach();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await flush();
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.session.discard("r0", "amount");
    await h.settle();
    expect(h.shown("r0", "amount")).toBe("5");
  });

  it("T-ED-12 a read from before the lost save does not say that it was refused", async () => {
    const h = await mountCells();
    h.holdReads = true;
    h.api.refresh();
    await h.settle();
    h.reads[0]!.read(); // the server reads the rows, and then handles the save
    save(h, "r0", "amount", "5");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("network"));
    await flush();
    h.reads[0]!.answer();
    await h.settle();
    h.requests.length = 0;
    h.session.discard("r0", "amount");
    await flush();
    expect(h.requests).toHaveLength(1); // still in doubt: the row is read
    h.reads[0]!.answer();
    await h.settle();
    expect(h.shown("r0", "amount")).toBe("5");
  });
});

describe("when the row is read again", () => {
  const said = (h: H, amount: string, previousValue: string): void =>
    h.emit([{ kind: "cell-update", rowId: "r0", field: "amount", value: amount, previousValue }]);

  it("T-ED-13 a read from before the doubt does not end it, nor one that a patch overtook", async () => {
    const h = await mountCells({ live: true });
    h.server.stream = false;
    await saved(h, "r0", "amount", "5");
    h.holdReads = true;
    h.api.refresh();
    await h.settle();
    h.reads[0]!.read();
    said(h, "7.00", "1.00"); // late, from before the save
    await flush();
    expect(h.reads).toHaveLength(2); // the refresh, and the row
    h.reads[0]!.answer();
    await flush();
    expect(phaseOf(h, "r0", "amount")).toBe("unknown");
    h.reads[0]!.read();
    said(h, "8.00", "7.00"); // another late one, after the server read the row
    h.reads[0]!.answer();
    await flush();
    expect(phaseOf(h, "r0", "amount")).toBe("unknown");
    h.reads[0]!.answer();
    await h.settle();
    expect(h.session.getView().marks).toEqual([]);
    expect(h.api.getRow("r0")?.amount).toBe("5");
  });

  it("T-ED-13 only while it is not sure: not for an echo, and once for what others write later", async () => {
    const h = await mountCells({ live: true });
    await saved(h, "r0", "amount", "5");
    save(h, "r0", "amount", "6");
    const row = h.saves[0]!.handle(); // echoes 6 before the answer
    await h.settle();
    h.saves[0]!.answer(row);
    await h.settle();
    expect(h.requests).toEqual([]);
    for (const amount of ["7.00", "8.00", "9.00"]) {
      h.emit([patchOf(h, "r0", { amount })]);
      await h.settle();
      expect(h.shown("r0", "amount")).toBe(amount);
      expect(h.requests).toHaveLength(1); // the first one could have been older than the save
    }
  });

  it("T-ED-13 a save that is sent while nobody hears the patches is checked", async () => {
    let settle!: () => void;
    const h = await mountCells({
      live: true,
      validateCell: () =>
        new Promise<undefined>((resolve) => void (settle = () => resolve(undefined))),
    });
    h.edit("r0", "amount", "5");
    void h.session.commit("blur");
    h.session.attach()(); // unmounted
    settle();
    await flush();
    const answer = h.saves[0]!.handle();
    h.emit([patchOf(h, "r0", { amount: "7.00" })]); // someone else, afterwards
    h.session.attach();
    h.saves[0]!.answer(answer);
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(h.shown("r0", "amount")).toBe("7.00");
    expect(h.api.getRow("r0")?.amount).toBe("7.00");
  });

  it("T-ED-15 hold: a save that a read confirmed says too that its row left the filter", async () => {
    const h = await mountCells({ rows: 4 });
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    } as never);
    await h.settle();
    save(h, "r1", "status", "matched");
    h.session.attach()(); // the answer alone is not enough then
    h.session.attach();
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.session.getView().marks).toMatchObject([
      { rowId: "r1", phase: "outside", text: "matched" },
    ]);
    expect(h.said.at(-1)).toBe("Saved. Item no longer matches the filter");
  });

  it("T-ED-12 a save that was lost stays unsaved whatever a refresh reads; Escape reads the row", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    h.api.refresh();
    await h.settle();
    expect(phaseOf(h, "r0", "amount")).toBe("error");
    h.saves.length = 0;
    h.requests.length = 0;
    h.server.rows[0] = { ...h.server.rows[0]!, amount: "5" }; // stored after the refresh
    h.session.discard("r0", "amount");
    expect(phaseOf(h, "r0", "amount")).toBe("unknown");
    await h.settle();
    expect(h.requests).toHaveLength(1);
    expect(h.shown("r0", "amount")).toBe("5");
  });

  it("T-ED-18 after `destroy` no answer says or asks anything", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    h.api.setAdapter(h.nextAdapter());
    await h.settle();
    h.session.destroy();
    h.requests.length = 0;
    h.said.length = 0;
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.said).toEqual([]);
    expect(h.requests).toEqual([]);
  });

  it("T-ED-09 a change of locale writes the marks again", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "1234.5");
    expect(h.session.getView().marks[0]!.text).toBe("£1,234.50");
    let calls = 0;
    h.session.subscribe(() => void (calls += 1));
    h.api.setLocale("de-DE");
    await h.settle();
    expect(calls).toBeGreaterThan(0);
    expect(h.session.getView().marks[0]!.text).toMatch(/^1\.234,50/);
  });
});

describe("a way out of everything", () => {
  it("T-ED-12 a doubt off screen can be dismissed, also when its read failed", async () => {
    let reject!: (error: Error) => void;
    const h = await mountCells({ readRow: () => new Promise((_, no) => void (reject = no)) });
    save(h, "r0", "amount", "5");
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    h.session.discard("r0", "amount");
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "name", op: Operator.Eq, value: "Item 3" },
    } as never);
    await h.settle();
    expect(h.session.getView().hidden).toMatchObject([{ phase: "unknown", canDiscard: true }]);
    reject(new Error("network"));
    await h.settle();
    for (const { id } of h.session.getView().hidden) h.session.dismiss(id);
    expect(h.session.getView().hidden).toEqual([]);
  });

  it("T-ED-13 behind a save without an answer the user takes back the value that waits", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    expect(h.session.discard("r0", "amount")).toBe(false); // it is on its way
    save(h, "r0", "amount", "6");
    expect(h.session.discard("r0", "amount")).toBe(true);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.saves).toEqual([]);
    expect(h.shown("r0", "amount")).toBe("5");
  });

  describe("after `saveTimeout`", () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
    afterEach(() => void vi.useRealTimers());

    it("T-ED-12 a save without an answer failed, perhaps; the value that waited goes", async () => {
      const h = await mountCells();
      save(h, "r0", "amount", "5");
      save(h, "r0", "amount", "6");
      vi.advanceTimersByTime(29_999);
      expect(h.saves).toHaveLength(1);
      vi.advanceTimersByTime(1);
      await flush();
      expect(h.saves.map(({ request }) => request.value)).toEqual(["5", "6"]);
      const [first, second] = h.saves;
      second!.answer(second!.handle());
      await h.settle();
      // The first one can still be stored: nothing settles the cell before it has answered.
      expect(h.shown("r0", "amount")).toBe("£6.00");
      expect(phaseOf(h, "r0", "amount")).toBe("unknown");
      h.api.refresh();
      await h.settle();
      expect(phaseOf(h, "r0", "amount")).toBe("unknown");
      first!.answer(first!.handle());
      await h.settle();
      expect(h.shown("r0", "amount")).toBe("5");
      expect(h.api.getRow("r0")?.amount).toBe("5");
    });

    it("T-ED-13 its late answer during the next save: nobody knows which came last", async () => {
      const h = await mountCells();
      save(h, "r0", "amount", "5");
      save(h, "r0", "amount", "6");
      vi.advanceTimersByTime(30_000);
      await flush();
      const [first, second] = h.saves;
      const newer = second!.handle();
      first!.answer(first!.handle()); // the server ends with 5
      await flush();
      second!.answer(newer);
      await h.settle();
      expect(h.shown("r0", "amount")).toBe("5");
      expect(h.api.getRow("r0")?.amount).toBe("5");
    });

    it("T-ED-12 alone it is marked as failed, and its late answer ends that", async () => {
      const h = await mountCells({ saveTimeout: 1_000 });
      save(h, "r0", "amount", "5");
      vi.advanceTimersByTime(1_000);
      await h.settle();
      expect(h.session.getView().marks).toMatchObject([
        { phase: "error", message: "Could not save: the server did not answer" },
      ]);
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
      expect(h.session.getView().marks).toEqual([]);
      expect(h.shown("r0", "amount")).toBe("5");
      expect(h.said.at(-1)).toBe("Saved");
      const never = await mountCells({ saveTimeout: 0 });
      save(never, "r0", "amount", "5");
      vi.advanceTimersByTime(10_000_000);
      expect(phaseOf(never, "r0", "amount")).toBe("saving");
    });
  });

  it("T-ED-12 what was typed off screen is dropped, the failed save under it is not", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.edit("r0", "amount", "6");
    h.api.setColumnVisibility("amount", false);
    await h.settle();
    const [entry] = h.session.getView().hidden;
    expect(entry!.text).toBe("6");
    h.session.dismiss(entry!.id);
    await h.settle();
    expect(h.session.getView().hidden).toMatchObject([{ text: "£5.00", phase: "error" }]);
  });

  it("T-ED-17 a row that is locked while an async check runs is not saved", async () => {
    for (const source of ["blur", "enter"] as const) {
      let settle!: (message?: string) => void;
      const h = await mountCells({
        live: true,
        isRowLocked: (row) => row.locked,
        validateCell: () => new Promise<string | undefined>((resolve) => void (settle = resolve)),
      });
      h.edit("r0", "amount", "5");
      void h.session.commit(source);
      h.emit([patchOf(h, "r0", { locked: true })]);
      await h.settle();
      settle();
      await h.settle();
      expect(h.saves).toEqual([]);
      expect(h.session.getView().marks).toMatchObject([
        { text: "5", message: "This item can no longer be edited" },
      ]);
    }
  });

  it("T-ED-14 Saved is not said while an editor is open over the cell", async () => {
    const h = await mountCells();
    save(h, "r0", "amount", "5");
    h.edit("r0", "amount", "8");
    h.said.length = 0;
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.said).toEqual([]);
  });
});

it("T-ED-06 a binding does nothing once its editor is closed", async () => {
  const h = await mountCells({ attach: false });
  const attach = vi.spyOn(editSeamsOf(h.api), "attachEditController");
  h.session.attach();
  const [controller] = attach.mock.calls[0]!;
  h.edit("r0", "name", "mine");
  const closed = controller.bind("r0", "name");
  closed.setValue("other");
  expect(h.session.getDraft()).toBe("other");
  closed.cancel();
  h.edit("r1", "due", "2026-12-24");
  closed.setValue("late");
  closed.commit();
  closed.cancel();
  await h.settle();
  expect(h.session.getView().editor?.rowId).toBe("r1");
  expect(h.session.getDraft()).toBe("2026-12-24");
  expect(h.saves).toEqual([]);
});

describe("a number is text in one locale only", () => {
  const columns = itemColumns.map((column) =>
    column.id === "amount"
      ? { id: "amount", field: "amount", type: "number", header: "Amount", editable: true }
      : column,
  ) as typeof itemColumns;

  it("T-ED-09 typed text is read in the locale its editor was opened with", async () => {
    const h = await mountCells({ columns });
    h.api.setLocale("de-DE");
    h.edit("r0", "amount", "1.234"); // one thousand two hundred and thirty-four
    await h.session.commit("enter");
    expect(h.saves[0]!.request.value).toBe("1234");
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    h.api.setLocale("en-GB");
    await h.settle();
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    expect(h.session.getView().editor!.seed).toBe("1234");
    await h.session.commit("enter"); // nothing typed: the failed value goes again
    expect(h.saves[0]!.request.value).toBe("1234");
  });

  it("T-ED-09 the locale changes under an open editor, and under a draft", async () => {
    const h = await mountCells({ columns });
    h.api.setLocale("de-DE");
    h.edit("r0", "amount", "1.234,5");
    h.api.setLocale("en-GB");
    await h.settle();
    h.session.park();
    expect(h.session.getView().marks[0]!.text).toBe("1234.5");
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    expect(h.session.getView().editor!.seed).toBe("1234.5");
    await h.session.commit("enter");
    expect(h.saves[0]!.request.value).toBe("1234.5");
  });

  it("T-ED-09 what a custom editor hands back is a value, whatever the locale", async () => {
    const h = await mountCells({ columns });
    h.api.setLocale("de-DE");
    for (const [draft, value] of [
      ["1.125", "1.125"],
      [7.5, "7.5"],
    ] as const) {
      editSeamsOf(h.api).activate("r0", "amount", "f2");
      h.session.setDraft(draft);
      expect(await h.session.commit("enter")).toBe(true);
      expect(h.saves[0]!.request.value).toBe(value);
      h.saves[0]!.answer(h.saves[0]!.handle());
      await h.settle();
    }
    editSeamsOf(h.api).activate("r0", "amount", "f2");
    h.session.setDraft("1.234,5"); // text of a locale is not a value
    expect(await h.session.commit("enter")).toBe(false);
  });
});

it("T-ED-13 an export says how many of its cells have another value on screen, or one that nobody knows", async () => {
  const h = await mountCells({ rows: 3, grid: { exporter: blockExport() } });
  const exported = async (columns?: readonly string[]) => {
    const file = await h.api.exportData({
      format: "csv",
      scope: "loaded",
      ...(columns && { columns }),
    });
    if (!file.ok || file.value.kind !== "download") throw new Error("no file");
    return { text: String(file.value.content), unsavedCells: file.value.unsavedCells };
  };
  expect((await exported()).unsavedCells).toBeUndefined();
  h.edit("r1", "amount", "7.50");
  void h.session.commit("enter");
  await flush();
  const file = await exported();
  expect(file.unsavedCells).toBe(1);
  expect(file.text).toContain("2.00"); // the value of the grid's row
  expect((await exported(["name"])).unsavedCells).toBeUndefined(); // it is not in this file
  // Stored, and nobody told: the cell is marked "unknown".
  h.failReads = true;
  h.saves[0]!.handle();
  h.saves[0]!.fail(new Error("lost"));
  await h.settle();
  expect(h.session.getView().marks).toHaveLength(1);
  expect((await exported()).unsavedCells).toBe(1);
});
