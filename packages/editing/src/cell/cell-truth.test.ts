/**
 * A cell without a mark shows what the server has, and nothing is sent that the user did not commit.
 * Sequences found by the review of P12 stream (a), 2026-12-22; `cell-session.fuzz.test.ts` looks for
 * more of them.
 */
import { describe, expect, it } from "vitest";
import {
  createGrid,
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
  it("T-ED-11 a save of a flat field reads the groups once, also when the server echoes it first", async () => {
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
      const tops = g.asked.filter((kind) => kind.startsWith("rows")).length;
      expect({ live, tops, asked: g.asked }).toMatchObject({ live, tops: 1 });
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

describe("hold in a grouped view", () => {
  it("T-ED-15 hold: the edited row keeps its place in its group, with the next editor open", async () => {
    const g = await mountGrouped(false);
    g.api.setSort([{ field: "amount", direction: "asc" }]);
    g.api.expandAllGroups();
    await g.settle();
    const ids = () => g.api.getSnapshot().rows.flatMap((r) => (r.kind === "data" ? [r.rowId] : []));
    const before = ids();
    g.session.beginEdit("r0", { columnId: "amount" });
    g.session.setDraft("90");
    void g.session.commitAndMove(1);
    await flush();
    g.sent[0]!.resolve(g.store("r0", { amount: "90" }));
    await g.settle();
    expect(g.session.getView().editor?.columnId).toBe("due");
    expect(ids()).toEqual(before);
  });
});

it("T-ED-13 a server that answers with nothing: a patch of another field in the same frame stays", async () => {
  const h = await mountCells({ rows: 3, live: true });
  h.server.stream = false;
  const before = h.server.rows[0]!;
  h.server.rows[0] = { ...before, name: "Other" };
  h.emit([
    { kind: "cell-update", rowId: "r0", field: "name", value: "Other", previousValue: before.name },
  ]);
  save(h, "r0", "amount", "6"); // before the grid has shown the patch
  h.saves[0]!.handle();
  h.saves[0]!.answer();
  await h.settle();
  expect(h.api.getRow("r0")).toMatchObject({ name: "Other", amount: "6" });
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

  it("T-ED-11 the list of groups once and each open group once, whatever the field and the echo", async () => {
    for (const [field, value] of [
      ["name", "x"], // the query does not use it: core reads all the same
      ["amount", "90"],
      ["status", "matched"],
    ] as const) {
      for (const echoed of ["never", "before the answer", "after the answer"]) {
        const h = await start(echoed !== "never");
        const before = h.server.rows[0]!;
        save(h, "r0", field, value);
        const row = h.saves[0]!.handle();
        if (echoed === "before the answer") echo(h, row, before);
        await h.settle();
        expect(h.grouped).toEqual([]);
        h.saves[0]!.answer(row);
        await h.settle();
        if (echoed === "after the answer") echo(h, row, before);
        await h.settle();
        expect({ field, echoed, asked: h.grouped }).toEqual({
          field,
          echoed,
          asked: ["top", "invalidate", "invalidate"],
        });
        expect(h.api.getRow("r0")?.[field]).toBe(value);
      }
    }
  });

  it("T-ED-15 nothing moves for a field that the query does not use, nor under an open editor", async () => {
    const h = await start(false);
    const before = order(h);
    save(h, "r0", "name", "zzz");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(order(h)).toEqual(before);

    h.edit("r0", "amount", "90");
    void h.session.commitAndMove(1);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.session.getView().editor?.columnId).toBe("due");
    expect(order(h)).toEqual(before);
    h.session.cancel();
    await h.settle();
    expect(order(h)).not.toEqual(before); // `hold` ends with the editor here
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

describe("patches that wait for the editor", () => {
  const ids = (h: H): readonly string[] => h.api.getSnapshot().rowIdByIndex;
  const move = (h: H, from: number, to: number): LivePatch<Item> => {
    const [row] = h.server.rows.splice(from, 1);
    h.server.rows.splice(to, 0, row!);
    return { kind: "row-move", rowId: row!.id, fromIndex: from, toIndex: to };
  };
  const insert = (h: H, id: string, at: number): LivePatch<Item> => {
    const row = { ...h.server.rows[0]!, id };
    h.server.rows.splice(at, 0, row);
    return { kind: "row-insert", rowId: id, row, index: at };
  };

  it("T-ED-15 nothing moves under an open editor, and afterwards every row is where the server has it", async () => {
    for (const isSaved of [false, true]) {
      const h = await mountCells({ rows: 6, live: true });
      const before = ids(h);
      h.edit("r0", "amount", "9");
      h.emit([move(h, 0, 5), insert(h, "x", 2)]);
      h.emit([move(h, 4, 1), insert(h, "y", 0)]);
      await h.settle();
      expect(ids(h)).toEqual(before);
      h.requests.length = 0;
      if (isSaved) {
        void h.session.commit("enter");
        h.saves[0]!.answer(h.saves[0]!.handle());
      } else h.session.cancel();
      await h.settle();
      expect(new Set(ids(h)).size).toBe(8);
      expect(ids(h)).toEqual(h.server.rows.map(({ id }) => id));
      expect(h.requests.length).toBeLessThanOrEqual(2);
    }
  });

  it("T-ED-15 one that waited in a grouped view does not overwrite what was read or said since", async () => {
    const h = await mountCells({ rows: 3, live: true });
    const due = (value: string): void => {
      const before = h.server.rows[0]!;
      h.server.rows[0] = { ...before, due: value };
      h.emit([{ kind: "row-update", rowId: "r0", row: h.server.rows[0], previousRow: before }]);
    };
    h.api.setGroupBy([{ field: "status" }] as never);
    h.api.expandAllGroups();
    await h.settle();
    save(h, "r0", "name", "x");
    due("2027-01-01"); // waits: it would read the groups again under the save
    h.api.setGroupBy([]);
    await h.settle();
    due("2027-02-02");
    await h.settle();
    h.saves[0]!.fail(gridError("validation", "no"));
    await h.settle();
    expect(h.api.getRow("r0")?.due).toBe("2027-02-02");
  });

  it("T-ED-15 a new value of a row that waits to be inserted comes after the row", async () => {
    const h = await mountCells({ rows: 3, live: true });
    h.edit("r0", "amount", "9");
    const [row] = h.server.rows.splice(2, 1);
    const again = { ...row!, name: "again" };
    const newest = { ...again, name: "newest" };
    h.emit([{ kind: "row-delete", rowId: "r2", row: row!, index: 2 }]);
    h.server.rows.push(newest);
    h.emit([{ kind: "row-insert", rowId: "r2", row: again, index: 2 }]);
    h.emit([{ kind: "row-update", rowId: "r2", row: newest, previousRow: again }]);
    h.holdReads = true; // what the patches say, not what a request brings
    h.session.cancel();
    await h.settle();
    expect(h.api.getRow("r2")?.name).toBe("newest");
  });

  it("T-ED-15 too many of them are replaced by one refresh", async () => {
    const h = await mountCells({ rows: 6, live: true });
    h.edit("r0", "amount", "9");
    for (let i = 0; i < 600; i += 1) h.emit([move(h, 0, 5), move(h, 2, 0)]);
    await h.settle();
    expect(ids(h)[0]).toBe("r0");
    h.session.cancel();
    await h.settle();
    expect(ids(h)).toEqual(h.server.rows.map(({ id }) => id));
  });
});
