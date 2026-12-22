/** Review of P12 stream (a): each test states what should happen; a failing one is a finding. */
import { describe, expect, it } from "vitest";
import { Operator } from "@bmesh/core";
import { itemColumns, mountCells, type CellHarness, type Item } from "./cell.harness";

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

describe("R1 the row goes and comes back while its save is on its way", () => {
  it("a refused save is told when the row left and came back by live patches", async () => {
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

  it("a refused save marks the cell when the row left the filter and is back", async () => {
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

  it("an accepted save is shown when the row is back, read before the save", async () => {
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

  it("a value that is still being checked is not dropped without a word when the row is deleted", async () => {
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

describe("R2 a failed save whose outcome is not known", () => {
  it("Escape after a lost answer does not show the old value as if it were the server's", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.saves[0]!.handle(); // stored; the answer is lost
    h.saves[0]!.fail(new Error("Network error"));
    await h.settle();
    h.session.discard("r0", "amount");
    await h.settle();
    honest(h, "r0", "amount");
  });

  it("a retry does not overwrite someone else's change that the mark hid", async () => {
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

describe("R3 the grid sends or drops text on its own", () => {
  it("a refresh that moves the row out of the loaded window does not send a half-typed value", async () => {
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

  it("a sort by the app that moves the row far away does not send a half-typed value", async () => {
    const h = await mountCells({ rows: 5000 });
    h.edit("r0", "amount", "15");
    h.api.setSort([{ field: "amount", direction: "desc" }]);
    await h.settle();
    expect(h.saves.map(({ request }) => request.value)).toEqual([]);
  });

  it("a refresh after which the row no longer matches the filter does not send a half-typed value", async () => {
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

  it("a save that is refused after setAdapter is told", async () => {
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

describe("R4 what the screen says about two people", () => {
  it("rows read during the save, before the server handled it: the older value is not shown as saved", async () => {
    const h = await mountCells({ rows: 3 });
    save(h, "r0", "amount", "6");
    h.server.rows[0] = { ...h.server.rows[0]!, amount: "7.00" }; // someone else, before our save
    h.api.refresh();
    await h.settle();
    h.saves[0]!.answer(h.saves[0]!.handle()); // the server has 6 and says so
    await h.settle();
    honest(h, "r0", "amount");
  });

  it("the same with a live patch that is not echoed to the writer", async () => {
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

describe("R5 values", () => {
  it("Indian grouping, as the grid itself shows the amount, can be typed or pasted", async () => {
    const { normaliseNumber } = await import("../normalise");
    const shown = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2 }).format(1234567);
    expect(normaliseNumber(shown, "en-IN")).toEqual({ ok: true, value: "1234567.00" });
  });

  it("text with a line break is not editable in a one-line editor", async () => {
    const h = await mountCells({ rows: 3 });
    h.server.rows[0] = { ...h.server.rows[0]!, name: "line 1\nline 2" };
    h.api.refresh();
    await h.settle();
    expect(h.session.beginEdit("r0", { columnId: "name" }).ok).toBe(false);
  });
});
