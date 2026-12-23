import { describe, expect, it, vi } from "vitest";
import { createDraftStore } from "./draft-store";
import type { PasteGridResult } from "./types";

type Row = { amount: string | null; account: string | null; currency: string | null };
const empty = (): Row => ({ amount: null, account: null, currency: null });

describe("createDraftStore", () => {
  it("adds drafts with stable ids and never beyond maxDrafts", () => {
    const store = createDraftStore<Row>({ empty, maxDrafts: 2 });
    const a = store.add();
    const b = store.add({ amount: "1" });
    expect(a.ok && b.ok).toBe(true);
    const third = store.add();
    expect(third.ok).toBe(false);
    if (!third.ok) expect(third.error.kind).toBe("validation");
    expect(store.limits).toEqual({ max: 2 });
    if (a.ok) store.remove(a.value);
    const c = store.add();
    expect(c.ok && c.value !== (a.ok ? a.value : "")).toBe(true);
    expect(store.list().map((d) => d.row.amount)).toEqual(["1", null]);
  });

  it("duplicates after the source, removes and discards with one notification each", () => {
    const store = createDraftStore<Row>({ empty });
    const a = store.add({ amount: "5" });
    if (!a.ok) throw new Error("add failed");
    const calls = vi.fn();
    store.subscribe(calls);
    const copy = store.duplicate(a.value);
    expect(copy).not.toBe("");
    expect(store.getRowIds()).toEqual([a.value, copy]);
    expect(store.get(copy)).toEqual({ ...empty(), amount: "5" });
    store.remove(copy);
    expect(store.get(copy)).toBeUndefined();
    store.discard();
    expect(store.list()).toEqual([]);
    expect(calls).toHaveBeenCalledTimes(3);
    store.discard();
    expect(calls).toHaveBeenCalledTimes(3);
    expect(store.duplicate("missing")).toBe("");
  });

  it("refuses duplicate and insert at the limit with an empty id", () => {
    const store = createDraftStore<Row>({ empty, maxDrafts: 1 });
    const a = store.add();
    if (!a.ok) throw new Error("add failed");
    expect(store.duplicate(a.value)).toBe("");
    expect(store.insert?.(0, empty())).toBe("");
  });

  it("insert takes any index: before the first, after the last, and none at all", () => {
    const store = createDraftStore<Row>({ empty });
    const at = (index: number): number => {
      const id = store.insert(index, empty());
      return store.getRowIds().indexOf(id);
    };
    expect([0, 9, -3, 1.7, NaN, Infinity].map(at)).toEqual([0, 1, 0, 1, 0, 5]);
  });

  it("subscribeRow notifies only that row; get returns a new object per change", () => {
    const store = createDraftStore<Row>({ empty });
    const a = store.add();
    const b = store.add();
    if (!a.ok || !b.ok) throw new Error("add failed");
    const forA = vi.fn();
    const forB = vi.fn();
    const stop = store.subscribeRow(a.value, forA);
    store.subscribeRow(b.value, forB);
    const before = store.get(a.value);
    store.setField(a.value, "amount", "9");
    expect(forA).toHaveBeenCalledTimes(1);
    expect(forB).not.toHaveBeenCalled();
    expect(store.get(a.value)).not.toBe(before);
    expect(before?.amount).toBeNull();
    stop();
    store.setField(a.value, "amount", "10");
    expect(forA).toHaveBeenCalledTimes(1);
  });

  it("keeps getRowIds and list identities stable until something changes", () => {
    const store = createDraftStore<Row>({ empty });
    store.add();
    const ids = store.getRowIds();
    const list = store.list();
    expect(store.getRowIds()).toBe(ids);
    expect(store.list()).toBe(list);
    const id = ids[0] as string;
    store.setField(id, "amount", "1");
    expect(store.getRowIds()).toBe(ids);
    expect(store.list()).not.toBe(list);
  });

  it("applies dependencies on setField and validates per the display rule", () => {
    const store = createDraftStore<Row>({
      empty,
      dependencies: { account: (row) => ({ currency: row.account === "JP" ? "JPY" : "GBP" }) },
      validate: (row, touched) => {
        const errors: Record<string, string> = {};
        if (touched.has("amount") && !row.amount) errors["amount"] = "Required";
        if (touched.has("account") && !row.account) errors["account"] = "Required";
        return errors;
      },
    });
    const id = store.add();
    if (!id.ok) throw new Error("add failed");
    store.setField(id.value, "account", "JP");
    expect(store.get(id.value)?.currency).toBe("JPY");
    expect(store.getErrors(id.value)).toEqual({});
    expect(store.isEmpty?.(id.value)).toBe(false);
    expect(store.validateRow(id.value)).toBe(false);
    expect(store.getErrors(id.value)).toEqual({ amount: "Required" });
    store.setField(id.value, "amount", "3");
    expect(store.getErrors(id.value)).toEqual({});
    expect(store.validateAll?.()).toBe(true);
  });

  it("restoreRow replaces the row and clears errors; isEmpty ignores blanks", () => {
    const store = createDraftStore<Row>({ empty });
    const id = store.add();
    if (!id.ok) throw new Error("add failed");
    expect(store.isEmpty?.(id.value)).toBe(true);
    store.setField(id.value, "amount", "");
    expect(store.isEmpty?.(id.value)).toBe(true);
    store.restoreRow(id.value, { ...empty(), amount: "4" });
    expect(store.get(id.value)?.amount).toBe("4");
  });

  it("applyPaste overwrites following drafts and creates new ones in one commit", () => {
    const store = createDraftStore<Row>({ empty });
    const a = store.add({ currency: "GBP" });
    const b = store.add({ amount: "old", currency: "EUR" });
    if (!a.ok || !b.ok) throw new Error("add failed");
    const list = vi.fn();
    const rowA = vi.fn();
    const rowB = vi.fn();
    store.subscribe(list);
    store.subscribeRow(a.value, rowA);
    store.subscribeRow(b.value, rowB);
    const outcome = store.applyPaste(
      {
        rows: [["1", "x"], ["2"], ["3", null]],
        columnIds: ["amount", "account"],
        truncated: false,
        skippedColumns: [],
        droppedCells: 0,
        errors: [],
      },
      { startDraftId: a.value },
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(rowA).toHaveBeenCalledTimes(1);
    expect(rowB).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ applied: 3, truncated: false, updatedIds: [a.value, b.value] });
    expect(outcome.createdIds).toHaveLength(1);
    expect(store.list().map((d) => d.row)).toEqual([
      { amount: "1", account: "x", currency: "GBP" },
      { amount: "2", account: null, currency: "EUR" },
      { amount: "3", account: null, currency: null },
    ]);
    expect(store.getRowIds()[0]).toBe(a.value);
  });

  it("applyPaste with an unknown start or a refused parse changes nothing", () => {
    const store = createDraftStore<Row>({ empty });
    const a = store.add();
    if (!a.ok) throw new Error("add failed");
    const list = vi.fn();
    store.subscribe(list);
    const none = {
      rows: [],
      columnIds: [],
      truncated: false,
      skippedColumns: [],
      droppedCells: 0,
      errors: [],
    };
    expect(store.applyPaste(none, { startDraftId: a.value }).applied).toBe(0);
    expect(
      store.applyPaste({ ...none, rows: [["1"]], columnIds: ["amount"] }, { startDraftId: "nope" })
        .applied,
    ).toBe(0);
    expect(list).not.toHaveBeenCalled();
  });

  it("T-CR-07 a paste of wrong cells takes as long in wide rows as in many", () => {
    /**
     * How often the errors of a row are put down, for the same 40,000 errors: a copy of them for each new one
     * has to be put down each time. Counted, because the time of a wide row is not the same on every computer.
     */
    const writesOf = (rows: number, columns: number): number => {
      const columnIds = Array.from({ length: columns }, (_, at) => `c${at}`);
      const result: PasteGridResult = {
        rows: Array.from({ length: rows }, () => columnIds.map(() => null)),
        columnIds,
        truncated: false,
        skippedColumns: [],
        droppedCells: 0,
        errors: Array.from({ length: rows }, (_, row) =>
          columnIds.map((columnId) => ({
            code: "invalid-number" as const,
            row,
            columnId,
            value: "x",
            message: `No ${columnId}`,
          })),
        ).flat(),
      };
      const store = createDraftStore();
      const first = store.add();
      if (!first.ok) throw new Error("add failed");
      const set = vi.spyOn(Map.prototype, "set");
      store.applyPaste(result, { startDraftId: first.value });
      const writes = set.mock.calls.length;
      set.mockRestore();
      const [last] = store.getRowIds().slice(-1);
      expect(Object.keys(store.getErrors(last!))).toHaveLength(columns);
      expect(store.getErrors(last!)).toMatchObject({ c0: "No c0" });
      return writes;
    };
    // The errors of each row, and the drafts that the paste makes.
    expect(writesOf(400, 100)).toBeLessThanOrEqual(2 * 400);
    expect(writesOf(100, 400)).toBeLessThanOrEqual(2 * 100);
  });
});
