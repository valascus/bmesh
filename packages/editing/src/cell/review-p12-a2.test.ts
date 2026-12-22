/** Review of P12 stream (a), second batch: each test states what should happen. */
import { describe, expect, it } from "vitest";
import { createGrid, InMemoryAdapter, Operator, type LivePatch } from "@bmesh/core";
import { createManualScheduler } from "@bmesh/core/testing";
import { flush, itemColumns, makeItems, mountCells, type Item } from "./cell.harness";
import { createEditSession } from "./cell-session";
import { createEditChannel } from "./edit-channel";

describe("R6 two saves of one cell", () => {
  it("the network swaps them: the grid does not show a value the server lost", async () => {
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

describe("R7 scrolling and stopping", () => {
  it("scrolling 4,000 rows away keeps the open editor and sends nothing", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15");
    for (const scrollTop of [20_000, 60_000, 100_000, 140_000]) {
      h.api.setViewport({ scrollTop });
      await h.settle();
    }
    expect(h.saves).toHaveLength(0);
    expect(h.session.getDraft()).toBe("15");
  });

  it("a pending save far away: the refresh and the scroll keep its mark", async () => {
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

  it("answered while stopped: the old value is not shown without a mark after the start", async () => {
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
      getRows: (query, ctx) => {
        asked.push(`rows:${ctx?.reason?.kind}`);
        return memory.getRows(query);
      },
      getGroupChildren: (request) => {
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

describe("R8 a grouped view", () => {
  it("a save of a flat field reads the groups once, also when the server echoes it first", async () => {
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

  it("a saved group field, with the next editor open: the half-typed value is not sent", async () => {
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

describe("R8b hold in a grouped view", () => {
  it("hold: the edited row keeps its place in its group, with the next editor open", async () => {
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

describe("R9 hold and selection", () => {
  it("select all with a held row that left the filter: the count is what a bulk action gets", async () => {
    const h = await mountCells({ rows: 5 });
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "status", op: Operator.Eq, value: "open" },
    } as never);
    await h.settle();
    h.edit("r0", "status", "matched");
    void h.session.commit("enter");
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    h.api.selectAllMatching(); // the scope is the filter: the server applies it to 4 rows
    const matching = h.server.rows.filter(({ status }) => status === "open").length;
    expect(h.api.getSnapshot().totalCount).toBe(matching);
  });
});
