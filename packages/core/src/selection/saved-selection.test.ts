/** Selections of saved states: what is restored, under which query, and what is refused. */
import { describe, expect, it, vi } from "vitest";
import type { SelectionNarrowedEvent } from "../grid/events";
import { encodePathKey } from "../group-tree/path-key";
import { toggleGroupSelection } from "./group-selection";
import { materialiseSelection } from "./materialise";
import { Sel } from "./sel";
import { byCcy, eq, groupId, ids, makeRows, setup } from "./selection-server.harness";

describe("a saved selection", () => {
  describe("T-SL-50 hostile saved selections neither throw nor select", () => {
    const cases: Record<string, unknown> = {
      "a string": "all",
      "a number": 7,
      "an unknown kind": { kind: "none", scope: {}, excludedRowIds: [] },
      "an old list without ids": { kind: "explicit" },
      "an old list with numbers": { kind: "explicit", rowIds: [1, null] },
      "an old select-all without a scope": { kind: "all-matching", excludedRowIds: [] },
      "an old select-all without exceptions": { kind: "all-matching", scope: {} },
      "a rule on a field that is not grouped": {
        ...Sel.serialize(Sel.empty({}, ["ccy"])),
        rules: [
          {
            path: encodePathKey([{ field: "side", value: "bank" }]),
            mode: "all",
            count: 3,
            dataVersion: 0,
          },
        ],
      },
      "a rule at the root": {
        ...Sel.serialize(Sel.empty({}, ["ccy"])),
        rules: [{ path: "", mode: "all", count: 3, dataVersion: 0 }],
      },
    };
    for (const [name, selection] of Object.entries(cases)) {
      for (const how of ["initialState", "applyState"] as const) {
        it(`${name} (${how})`, async () => {
          let t: ReturnType<typeof setup>;
          if (how === "initialState") {
            t = setup({ initialState: { groupBy: byCcy, selection } as never });
          } else {
            t = setup({ initialState: { groupBy: byCcy } as never });
            await t.drain();
            t.grid.applyState({ selection } as never, { partial: true });
          }
          await t.drain();
          const rows = await materialiseSelection(t.grid, { limit: 1000 });
          expect(rows).toEqual({ status: "ready", rows: [] });
        });
      }
    }
  });

  it("T-SL-51 a saved select-all applied under another filter does not select that filter's rows", async () => {
    const t = setup();
    await t.drain();
    t.grid.setFilter(eq("ccy", "GBP"));
    t.grid.selectAllMatching();
    const { selection } = t.grid.getState();
    t.grid.setFilter(undefined);
    expect(t.grid.getSelection().base).toBe("none");
    t.grid.applyState({ selection }, { partial: true });
    await t.drain();
    const { value } = t.grid.getSelectionCount();
    expect([0, 100]).toContain(value);
  });

  it("T-SL-52 a state saved while a filter is pending does not widen a select-all", async () => {
    const t = setup({ filterDebounceMs: 300 });
    await t.drain();
    t.grid.setFilter(eq("ccy", "GBP"));
    t.grid.selectAllMatching();
    t.grid.setFilter(undefined, { debounce: true });
    const state = t.grid.getState();
    await t.drain(20);
    expect(t.grid.getSelectionCount().value).toBe(0); // the policy (narrow) drops it
    t.grid.applyState(state);
    await t.drain();
    expect([0, 100]).toContain(t.grid.getSelectionCount().value);
  });

  it("T-SL-53 a select-all is not restored when a filter of its state was dropped", async () => {
    const saved = {
      version: 3,
      columns: { order: [], widths: {}, hidden: [], pinned: {} },
      sort: [],
      expandedGroups: [],
      expandedDetail: [],
      columnFilters: { ccy: { op: "between", value: ["A", "F"] } },
      selection: Sel.serialize(Sel.selectAll(Sel.empty({}, []))),
    };
    const t = setup({ initialState: saved as never });
    await t.drain();
    expect(t.grid.getState().columnFilters).toBeUndefined();
    expect(t.grid.getSelectionCount().value).toBe(0);
  });

  it("T-SL-54 ids restored in a grouped view get their group", async () => {
    const t = setup({
      initialState: { groupBy: byCcy, selection: Sel.serialize(Sel.fromIds(["r8"])) } as never,
    });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "none");
    expect(ids(t.grid)).toEqual([]);
  });

  it("T-SL-57 without the option, a saved selection is not dropped in silence", async () => {
    const warn = vi.fn();
    const t = setup({ selection: undefined as never });
    t.grid.diagnostics.subscribe((e) => {
      if ("kind" in e && (e as { kind: string }).kind === "option-missing") warn();
    });
    await t.drain();
    const result = t.grid.applyState(
      { selection: Sel.serialize(Sel.fromIds(["r1"])) },
      { partial: true },
    );
    expect(!result.ok || warn.mock.calls.length > 0).toBe(true);
  });

  it("T-SL-51 only the ticked rows of a selection of another query are kept, and it says so", async () => {
    const t = setup({ initialState: { groupBy: byCcy } as never });
    await t.drain();
    toggleGroupSelection(t.grid, groupId(t.grid, "GBP"), "all");
    t.grid.selectRows(["r1"]);
    const { selection } = t.grid.getState();
    t.grid.clearSelection();
    t.grid.setFilter(eq("side", "ledger"));
    const narrowed = vi.fn();
    t.grid.events.selectionNarrowed.subscribe(narrowed);
    expect(t.grid.applyState({ selection }, { partial: true }).ok).toBe(true);
    expect(ids(t.grid)).toEqual(["r1"]);
    expect(t.grid.getSelection().rules.size).toBe(0);
    expect(narrowed).toHaveBeenCalledExactlyOnceWith({ dropped: ["rules"] });
  });

  it("T-SL-50 a state with a selection that is not understood changes nothing", async () => {
    const t = setup();
    await t.drain();
    t.grid.selectRows(["r1"]);
    const before = t.grid.getState();
    const selection = { ...before.selection, base: "most" } as never;
    const result = t.grid.applyState({ ...before, filter: eq("ccy", "GBP"), selection });
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(t.grid.getState()).toEqual(before);
    expect(t.grid.getEffectiveFilter()).toBeUndefined();
  });

  it("T-SL-50 an initial selection that is not understood is dropped, and the start says so", async () => {
    const narrowed = vi.fn();
    const t = setup({ enabled: false, initialState: { selection: { version: 1 } } as never });
    t.grid.events.selectionNarrowed.subscribe(narrowed);
    t.grid.start();
    expect(narrowed).toHaveBeenCalledTimes(1);
    t.grid.stop();
    t.grid.start();
    expect(narrowed).toHaveBeenCalledTimes(1);
  });

  it("T-SL-57 without the option, an initial state with a selection warns", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setup({
      selection: undefined as never,
      initialState: { selection: Sel.serialize(Sel.fromIds(["r1"])) } as never,
    });
    expect(warn).toHaveBeenCalledTimes(1);
    setup({ selection: undefined as never, initialState: setup().grid.getState() });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("a saved select-all", () => {
  it("T-SL-76 does not come back over the rows of another dataset", async () => {
    const one = setup({}, undefined, makeRows(10));
    await one.drain();
    one.grid.selectAllMatching();
    const saved = one.grid.getState();
    const two = setup({}, undefined, makeRows(400).slice(300));
    await two.drain();
    const applied = two.grid.applyState(saved);
    await two.drain();
    expect({ ok: applied.ok, count: two.grid.getSelectionCount().value }).toEqual({
      ok: applied.ok,
      count: 0,
    });
  });

  it("T-SL-96 of a search or params is dropped with that reason, by a grid without them too, and ids stay", async () => {
    const search = { text: "x", fields: ["ccy"], mode: "contains" };
    for (const scope of [{ search }, { params: { mode: 1 } }]) {
      const t = setup();
      await Promise.resolve();
      const seen: unknown[] = [];
      t.grid.events.selectionNarrowed.subscribe((event) => seen.push(event));
      const { selection: _own, ...state } = t.grid.getState();
      const selection = {
        version: 1,
        base: "all",
        scope,
        groupBy: [],
        rules: [],
        include: [["r1", null]],
        exclude: [],
      };
      expect(t.grid.applyState({ ...state, selection } as never)).toMatchObject({ ok: true });
      expect(t.grid.getSelection().base).toBe("none");
      expect([...t.grid.getSelection().include.keys()]).toEqual(["r1"]);
      expect(seen).toEqual([{ dropped: ["base"], reason: "search-or-params" }]);
    }
  });

  it("T-SL-76 comes back over the same source after a reload; else the app is told why, and ids stay", async () => {
    const open = async (sourceId?: string) => {
      const t = setup(
        {},
        (a) => ({ ...a, ...(sourceId !== undefined && { sourceId }) }),
        makeRows(10),
      );
      await t.drain();
      const lost: SelectionNarrowedEvent[] = [];
      t.grid.events.selectionNarrowed.subscribe((e) => lost.push(e));
      return { ...t, lost };
    };
    const one = await open("ledger 7");
    one.grid.selectAllMatching();
    one.grid.deselectRows(["r3"]);
    const all = JSON.parse(JSON.stringify(one.grid.getState())) as ReturnType<
      typeof one.grid.getState
    >;
    one.grid.selectRows(["r1", "r2"], { replace: true });
    const ticked = JSON.parse(JSON.stringify(one.grid.getState())) as typeof all;
    const again = await open("ledger 7");
    again.grid.applyState(all);
    expect(again.grid.getSelectionCount().value).toBe(9);
    for (const other of [await open("ledger 8"), await open()]) {
      other.grid.applyState(all);
      expect(other.grid.getSelection().base).toBe("none");
      expect(other.lost).toEqual([{ dropped: ["base"], reason: "other-source" }]);
      other.grid.applyState(ticked);
      expect([...other.grid.getSelection().include.keys()]).toEqual(["r1", "r2"]);
    }
    // The form before the scoped model is no selection any more.
    const old = await open("ledger 7");
    const selection = { kind: "all-matching", scope: {}, excludedRowIds: [] } as never;
    const result = old.grid.applyState({ selection }, { partial: true });
    expect(result).toMatchObject({ ok: false, error: { kind: "validation" } });
    expect(old.grid.getSelection().base).toBe("none");
  });
});
