/** Editing next to live changes: what was said, or read, while the session was not looking. */
import { describe, expect, it, vi } from "vitest";
import { encodePathKey, Operator, type LivePatch } from "@bmesh/core";
import {
  flush,
  mountCells,
  type CellHarness,
  type HarnessOptions,
  type Item,
} from "./cell.harness";

type H = CellHarness;
const mount = (options: HarnessOptions = {}): Promise<H> =>
  mountCells({ rows: 5, live: true, deferred: true, ...options });
const save = (h: H, rowId: string, columnId: string, value: unknown): void => {
  h.edit(rowId, columnId, value);
  void h.session.commit("enter");
};
const live = (h: H) => {
  const { stale, pendingCount } = h.api.getSnapshot().live!;
  return { stale, pendingCount };
};
const cell = (field: keyof Item, value: string, previousValue: string): LivePatch<Item> => ({
  kind: "cell-update",
  rowId: "r1",
  field,
  value,
  previousValue,
});
const write = (h: H, rowId: string, change: Partial<Item>): LivePatch<Item> => {
  const at = h.server.rows.findIndex(({ id }) => id === rowId);
  const previousRow = h.server.rows[at]!;
  const row = { ...previousRow, ...change };
  h.server.rows[at] = row;
  return { kind: "row-update", rowId, row, previousRow };
};
/** A save whose echo the test sends by hand. */
const store = (h: H): Item => {
  h.server.stream = false;
  const row = h.saves[0]!.handle();
  h.server.stream = true;
  return row;
};

describe("editing next to live changes", () => {
  for (const isGrouped of [false, true]) {
    it(`T-LV-62 the echo is kept back and the session is destroyed before the answer (${isGrouped ? "grouped" : "deferred"})`, async () => {
      const h = await mount({ deferred: !isGrouped });
      if (isGrouped) {
        h.api.setGroupBy([{ field: "status" }]);
        h.api.expandAllGroups();
        await h.settle();
      }
      save(h, "r1", "amount", "50");
      h.saves[0]!.handle(); // the server sends the echo
      await h.settle();
      h.session.destroy();
      await h.settle();
      const isSaid = !isGrouped && live(h).stale;
      expect(h.api.getRow("r1")!.amount === "50" || isSaid).toBe(true);
    });
  }

  it("T-LV-63 the user enters the value that waits: it is sent, and the cell shows it", async () => {
    const h = await mount();
    h.emit([write(h, "r1", { amount: "60" })]);
    await h.settle();
    save(h, "r1", "amount", "60");
    expect(h.saves.map(({ request }) => request.value)).toEqual(["60"]);
    h.saves[0]!.answer(h.saves[0]!.handle());
    await h.settle();
    expect(h.api.getRow("r1")!.amount).toBe("60");
    expect(live(h)).toEqual({ stale: false, pendingCount: 0 });
    // What is on screen is not sent again, also when another value waits.
    h.emit([write(h, "r1", { amount: "70" })]);
    await h.settle();
    save(h, "r1", "amount", "60");
    expect(h.saves).toHaveLength(0);
    expect(live(h)).toEqual({ stale: true, pendingCount: 1 });
  });

  it("T-LV-61 the tab is in the background: a doubt is read, and later changes of others still show", async () => {
    for (const isEdited of [false, true]) {
      const h = await mount({ deferred: false });
      let now = 0;
      Object.assign(h.scheduler, { now: () => now });
      if (isEdited) {
        save(h, "r1", "amount", "50");
        h.saves[0]!.answer(h.saves[0]!.handle());
        await h.settle();
      }
      // The tab is hidden: promises go on, frames do not. Colleagues write.
      h.emit([write(h, "r2", { name: "A" })]);
      await flush();
      now += 2_000;
      h.emit([write(h, "r3", { name: "B" })]);
      await flush();
      now += 2_000;
      h.emit([write(h, "r1", { amount: "60" })]); // the cell that was saved before
      for (let i = 0; i < 5; i += 1) await flush();
      // The tab is back, and all is well.
      await h.settle();
      expect(h.shown("r1", "amount")).toBe("60");
      expect(h.shown("r2", "name")).toBe("A");
      now += 5_000;
      h.emit([write(h, "r2", { amount: "999" })]);
      await h.settle();
      now += 5_000;
      h.emit([write(h, "r3", { amount: "888" })]);
      await h.settle();
      expect([isEdited, h.shown("r2", "amount"), h.shown("r3", "amount")]).toEqual([
        isEdited,
        "999",
        "888",
      ]);
      expect(h.session.getEditing()).toEqual([]);
    }
  });

  it("T-LV-64 a colleague's change of another field, told during the save, goes on waiting", async () => {
    const h = await mount();
    save(h, "r1", "amount", "50");
    const row = store(h);
    h.emit([write(h, "r1", { name: "Z" })]);
    await h.settle();
    expect(live(h)).toEqual({ stale: true, pendingCount: 1 });
    h.saves[0]!.answer(row);
    await h.settle();
    expect([h.shown("r1", "name"), live(h)]).toEqual(["Item 1", { stale: true, pendingCount: 1 }]);
  });

  it("T-LV-68 a save that was lost and dropped, written over by a colleague: that waits, and the apply shows it", async () => {
    const h = await mount();
    save(h, "r1", "amount", "50");
    h.saves[0]!.handle();
    h.saves[0]!.fail(new Error("network"));
    await h.settle();
    h.emit([write(h, "r1", { amount: "70" })]);
    h.session.discard("r1", "amount");
    await h.settle();
    expect(h.session.getEditing()).toEqual([]);
    expect([h.api.getRow("r1")!.amount, live(h)]).toEqual([
      "2.00",
      { stale: true, pendingCount: 1 },
    ]);
    await h.api.applyPending();
    expect(h.api.getRow("r1")!.amount).toBe("70");
  });

  it("T-LV-65 one read fails while the filter hides the row: the doubt ends once the server is quiet", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = await mount({ deferred: false });
    save(h, "r1", "amount", "50");
    h.saves[0]!.answer(store(h));
    await h.settle();
    h.api.setFilter({
      kind: "predicate",
      predicate: { field: "name", op: Operator.Eq, value: "Item 3" },
    } as never);
    await h.settle();
    h.failReads = true;
    h.emit([cell("amount", "7", "2.00")]); // late, from before the save
    await flush();
    h.failReads = false;
    for (let i = 0; i < 6; i += 1) {
      await h.settle();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    vi.useRealTimers();
    expect(h.session.getView().hidden).toEqual([]);
  });

  it("T-LV-66 grouped: the groups could not be read after the answer, and the echo reads them", async () => {
    const h = await mount({ deferred: false });
    h.api.setGroupBy([{ field: "status" }]);
    h.api.expandAllGroups();
    await h.settle();
    save(h, "r1", "status", "matched");
    const row = store(h);
    h.failReads = true;
    h.saves[0]!.answer(row);
    await h.settle();
    h.failReads = false;
    h.emit([cell("status", "matched", "open")]);
    await h.settle();
    const groups = h.api
      .getSnapshot()
      .rows.flatMap((each) =>
        each.kind === "group" ? [`${String(each.group.key)} ${each.group.rowCount}`] : [],
      );
    expect(groups.sort()).toEqual(["matched 1", "open 4"]);
  });

  it("T-LV-67 grouped: a total that the server works out later needs a word of the server", async () => {
    for (const word of ["none", "echo", "group-update", "invalidate"] as const) {
      const h = await mount({ deferred: false });
      // The server has the rows at once, and the totals of the groups later.
      let total = 14;
      const adapter = h.nextAdapter();
      const getRows = adapter.getRows.bind(adapter);
      adapter.getRows = async (query, context) => {
        const result = await getRows(query, context);
        if (!result.ok || result.value.kind !== "grouped") return result;
        const groups = result.value.groups.map((group) => ({ ...group, aggregations: { total } }));
        return { ok: true, value: { ...result.value, groups } };
      };
      h.api.setAdapter(adapter);
      h.api.setGroupBy([{ field: "status" }]);
      h.api.expandAllGroups();
      await h.settle();
      const shown = (): unknown => {
        const [group] = h.api.getSnapshot().rows;
        return group?.kind === "group" ? group.group.aggregations.total : undefined;
      };
      expect(shown()).toBe(14);
      save(h, "r1", "amount", "50");
      h.saves[0]!.answer(store(h));
      await h.settle();
      expect([h.api.getRow("r1")?.amount, shown()]).toEqual(["50", 14]);
      total = 62;
      if (word === "echo") h.emit([cell("amount", "50", "2.00")]);
      if (word === "invalidate") h.api.invalidate("totals");
      if (word === "group-update") {
        const pathKey = encodePathKey([{ field: "status", value: "open" }]);
        h.emit([{ kind: "group-update", pathKey, aggregates: { total } }]);
      }
      await h.settle();
      const isTold = word === "group-update" || word === "invalidate";
      expect([word, shown()]).toEqual([word, isTold ? 62 : 14]);
    }
  });
});

describe("a row that gets a new id while it is edited", () => {
  // The server took the save under the old id, and does not send the grid its own change again.
  it("the save that was running is answered with the new id: the cell shows what was saved", async () => {
    const h = await mount({ deferred: false });
    save(h, "r1", "amount", "55");
    await h.settle();
    h.emit([write(h, "r1", { id: "real" })]);
    await h.settle();
    write(h, "real", { amount: "55" });
    h.saves[0]!.answer(h.server.rows.find(({ id }) => id === "real")!);
    await h.settle();
    expect(h.shown("real", "amount")).toBe("55");
  });
});
