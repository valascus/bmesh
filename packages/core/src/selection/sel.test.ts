import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { FilterExpr } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import { evaluateFilter, type FilterContext } from "../filtering/evaluate-filter";
import { encodePathKey, ROOT_PATH_KEY, type PathKey } from "../group-tree/path-key";
import {
  Sel,
  unionSelections,
  type QueryScope,
  type Selection,
  type SelectionGroupNode,
} from "./sel";

interface Row {
  id: string;
  cur: string | null;
  side: string;
  name: string;
}

// 12 rows: cur ∈ GBP/EUR/null, side ∈ A/B, two rows per (cur, side).
const rows: Row[] = (["GBP", "EUR", null] as const).flatMap((cur, c) =>
  (["A", "B"] as const).flatMap((side, s) =>
    [0, 1].map((k) => ({
      id: `${cur ?? "N"}-${side}-${k}`,
      cur,
      side,
      name: k === 0 ? `alpha ${c}${s}` : `bravo ${c}${s}`,
    })),
  ),
);

const columns: ColumnDef<Row>[] = [
  { id: "cur", field: "cur", type: "string" },
  { id: "side", field: "side", type: "string" },
  { id: "name", field: "name", type: "string" },
];
const ctx: FilterContext<Row> = {
  columns,
  capabilities: defaultInMemoryCapabilities(),
  getRowId: (row) => row.id,
};

const GROUP_BY = ["cur", "side"] as const;
const k1 = (cur: string | null): PathKey => encodePathKey([{ field: "cur", value: cur }]);
const k2 = (cur: string | null, side: string): PathKey =>
  encodePathKey([
    { field: "cur", value: cur },
    { field: "side", value: side },
  ]);
const parentOf = (row: Row): PathKey => k2(row.cur, row.side);
const row = (id: string): Row => rows.find((r) => r.id === id) as Row;

const node = (key: PathKey, version = 1): SelectionGroupNode => ({
  pathKey: key,
  rowCount: rows.filter((r) => key === k1(r.cur) || key === parentOf(r)).length,
  dataVersion: version,
});

const empty = (scope: QueryScope<Row> = {}): Selection<Row> => Sel.empty(scope, GROUP_BY);

/** Ids that `toFilter(s)` selects over the dataset (in-memory evaluation). */
const viaFilter = (s: Selection<Row>): string[] => {
  const f = Sel.toFilter(s);
  return f.kind === "false"
    ? []
    : rows.filter((r) => evaluateFilter(f.expr, r, ctx)).map((r) => r.id);
};
/** Ids that `isSelected` says, over rows in `scope`. */
const viaIsSelected = (s: Selection<Row>, scope?: FilterExpr<Row>): string[] =>
  rows
    .filter((r) => evaluateFilter(scope, r, ctx) && Sel.isSelected(s, r.id, parentOf(r)))
    .map((r) => r.id);

const noRepath = (): never => {
  throw new Error("unexpected repath");
};

describe("Sel (T-SL pure algebra)", () => {
  it("T-SL-01 deselecting a non-resident id under select-all excludes only that id", () => {
    const all = Sel.selectAll(empty());
    const s = Sel.toggleRow(all, "GBP-A-1", null, false);
    expect(s.base).toBe("all");
    expect([...s.exclude]).toEqual([["GBP-A-1", null]]);
    expect(viaFilter(s)).toEqual(rows.map((r) => r.id).filter((id) => id !== "GBP-A-1"));
    expect(viaIsSelected(s)).toEqual(viaFilter(s));
    expect(Sel.count(s, 12, 1)).toEqual({ value: 11, precision: "approximate" });

    // With rules present and the path unknown, the toggle still changes only that id (INV-6).
    const ruled = Sel.setGroup(empty(), node(k1("GBP")), "all");
    const off = Sel.toggleRow(ruled, "GBP-B-0", null, false);
    expect(viaFilter(off)).toEqual(["GBP-A-0", "GBP-A-1", "GBP-B-1"]);
    const on = Sel.toggleRow(ruled, "EUR-A-0", null, true);
    expect(viaFilter(on)).toEqual(["GBP-A-0", "GBP-A-1", "GBP-B-0", "GBP-B-1", "EUR-A-0"]);
  });

  it("T-SL-03 group 'all' then untick one row inside: exclude with path, group and header partial", () => {
    const g = Sel.setGroup(empty(), node(k1("GBP")), "all");
    const s = Sel.toggleRow(g, "GBP-A-0", parentOf(row("GBP-A-0")), false);
    expect(s.exclude.get("GBP-A-0")).toBe(k2("GBP", "A"));
    expect(Sel.triState(s, k1("GBP"))).toBe("partial");
    expect(Sel.triState(s, k2("GBP", "A"))).toBe("partial");
    expect(Sel.triState(s, k2("GBP", "B"))).toBe("all");
    expect(Sel.triState(s, k1("EUR"))).toBe("none");
    expect(Sel.triState(s, ROOT_PATH_KEY)).toBe("partial");
    expect(Sel.headerState(s, 12).state).toBe("partial");
  });

  it("T-SL-04 a rule on the parent deletes child rules and ids under it (I1)", () => {
    let s = Sel.setGroup(empty(), node(k2("GBP", "A")), "all");
    s = Sel.setGroup(s, node(k2("GBP", "B")), "all");
    s = Sel.toggleRow(s, "GBP-A-0", parentOf(row("GBP-A-0")), false);
    s = Sel.toggleRow(s, "EUR-A-0", parentOf(row("EUR-A-0")), true);
    expect(s.rules.size).toBe(2);

    const parent = Sel.setGroup(s, node(k1("GBP")), "all");
    expect([...parent.rules.keys()]).toEqual([k1("GBP")]);
    expect(parent.exclude.size).toBe(0);
    expect([...parent.include.keys()]).toEqual(["EUR-A-0"]);
    expect(viaFilter(parent)).toEqual(["GBP-A-0", "GBP-A-1", "GBP-B-0", "GBP-B-1", "EUR-A-0"]);

    // I2: a rule equal to the parent's effective mode is not stored.
    expect(Sel.setGroup(parent, node(k1("GBP")), "none").rules.size).toBe(0);
    expect(Sel.setGroup(parent, node(k2("GBP", "A")), "all").rules.size).toBe(1);
  });

  it("T-SL-05 select-all is O(1) and the header tri-state follows it", () => {
    let big = empty();
    const include = new Map<string, PathKey | null>();
    for (let i = 0; i < 50_000; i += 1) include.set(`id${i}`, null);
    big = { ...big, include };
    expect(Sel.headerState(big, 12).state).toBe("partial"); // include-only is never "all"

    const started = performance.now();
    const all = Sel.selectAll(big);
    expect(performance.now() - started).toBeLessThan(5);
    expect(all.include.size + all.exclude.size + all.rules.size).toBe(0);
    expect(Sel.selectAll(empty()).include).toBe(all.include); // shared empty maps
    expect(Sel.headerState(all, 12).state).toBe("all");
    const one = Sel.toggleRow(all, "EUR-B-1", parentOf(row("EUR-B-1")), false);
    expect(Sel.headerState(one, 12).state).toBe("partial");
    expect(Sel.headerState(Sel.clear(one), 12).state).toBe("none");
  });

  it("T-SL-06 narrow drops base, rules, range and exclude ids; keeps include ids (E-51)", () => {
    let s = Sel.selectAll(empty());
    s = Sel.setGroup(s, node(k1("GBP")), "none");
    s = Sel.toggleRow(s, "GBP-A-0", parentOf(row("GBP-A-0")), true);
    s = Sel.toggleRow(s, "EUR-A-0", parentOf(row("EUR-A-0")), false);
    s = Sel.applyRange(
      s,
      {
        anchorId: "GBP-B-0",
        anchorQueryKey: "q1",
        ids: [{ id: "GBP-B-0", parent: k2("GBP", "B") }],
        targetState: true,
      },
      "replace-layer",
    );
    const next: QueryScope<Row> = {
      filter: { kind: "predicate", predicate: { field: "side", op: "eq", value: "A" } },
    };
    const { selection, dropped } = Sel.onQueryChange(
      s,
      ["filter"],
      next,
      GROUP_BY,
      Sel.policies.library,
      noRepath,
    );
    expect(dropped).toEqual(["base", "rules", "range", "ids"]);
    expect(selection.base).toBe("none");
    expect(selection.rules.size).toBe(0);
    expect(selection.exclude.size).toBe(0);
    expect(selection.range).toBeUndefined();
    expect([...selection.include.keys()].sort()).toEqual(["GBP-A-0", "GBP-B-0"]);
    expect(selection.scope).toBe(next);
    // I3: include ids only where the effective mode is "none".
    for (const path of selection.include.values()) {
      expect(path === null || Sel.effectiveMode(selection, path) === "none").toBe(true);
    }
  });

  it("T-SL-07 follow re-scopes, keeps exceptions and downgrades precision (pure part; the exact re-count is the store's)", () => {
    let s = Sel.selectAll(empty());
    s = Sel.toggleRow(s, "EUR-A-0", parentOf(row("EUR-A-0")), false);
    expect(Sel.count(s, 12, 1)).toEqual({ value: 11, precision: "exact" });
    const next: QueryScope<Row> = {
      filter: { kind: "predicate", predicate: { field: "side", op: "eq", value: "B" } },
    };
    const { selection, dropped } = Sel.onQueryChange(
      s,
      ["filter"],
      next,
      GROUP_BY,
      Sel.policies.itemsPage,
      noRepath,
    );
    expect(dropped).toEqual([]);
    expect(selection.scope).toBe(next);
    expect(selection.base).toBe("all");
    expect(selection.exclude.has("EUR-A-0")).toBe(true);
    // EUR-A-0 is no longer in scope: 6 rows match, all selected, but count says 5 → approximate.
    expect(viaFilter(selection)).toHaveLength(6);
    expect(Sel.count(selection, 6, 2)).toEqual({ value: 5, precision: "approximate" });

    // Rules keep their old dataVersion, so a rule count is approximate until refreshed.
    const ruled = Sel.setGroup(empty(), node(k1("GBP"), 1), "all");
    const followed = Sel.onQueryChange(
      ruled,
      ["filter"],
      next,
      GROUP_BY,
      Sel.policies.itemsPage,
      noRepath,
    );
    expect(Sel.count(followed.selection, 6, 2).precision).toBe("approximate");
  });

  it("T-SL-08 count precision: exact only when every input shares one data version (INV-7, E-67)", () => {
    const all = Sel.selectAll(empty());
    expect(Sel.count(all, null, 1)).toEqual({ value: 0, precision: "unknown" });
    expect(Sel.count(all, 12, 1)).toEqual({ value: 12, precision: "exact" });

    const nullCount = Sel.setGroup(
      all,
      { pathKey: k1("GBP"), rowCount: null, dataVersion: 1 },
      "none",
    );
    expect(Sel.count(nullCount, 12, 1).precision).toBe("approximate");

    const ruled = Sel.setGroup(all, node(k1("GBP"), 1), "none");
    expect(Sel.count(ruled, 12, 1)).toEqual({ value: 8, precision: "exact" });
    expect(Sel.count(ruled, 12, 2).precision).toBe("approximate");

    const nested = Sel.setGroup(ruled, node(k2("GBP", "A"), 1), "all");
    expect(Sel.count(nested, 12, 1)).toEqual({ value: 10, precision: "exact" });

    const explicit = Sel.toggleRow(empty(), "X", null, true);
    expect(Sel.count(explicit, null, 7)).toEqual({ value: 1, precision: "exact" });
  });

  it("T-SL-09 refreshCounts re-versions rule counts after a soft refresh (pure part, E-68)", () => {
    const s = Sel.setGroup(Sel.selectAll(empty()), node(k1("GBP"), 1), "none");
    expect(Sel.count(s, 13, 2).precision).toBe("approximate");
    const refreshed = Sel.refreshCounts(s, [{ pathKey: k1("GBP"), rowCount: 5, dataVersion: 2 }]);
    expect(Sel.count(refreshed, 13, 2)).toEqual({ value: 8, precision: "exact" });
    expect(viaFilter(refreshed)).toEqual(viaFilter(s)); // never changes membership
    expect(Sel.refreshCounts(refreshed, [])).toBe(refreshed);
  });

  it("T-SL-10 a groupBy change re-paths ids; with rules it narrows (E-53, §8.4.4b)", () => {
    const sideOnly = (id: string): PathKey =>
      encodePathKey([{ field: "side", value: row(id).side }]);
    let s = Sel.selectAll(empty());
    s = Sel.toggleRow(s, "EUR-A-0", parentOf(row("EUR-A-0")), false);
    const kept = Sel.onQueryChange(s, ["groupBy"], {}, ["side"], Sel.policies.library, sideOnly);
    expect(kept.dropped).toEqual([]);
    expect(kept.selection.base).toBe("all");
    expect(kept.selection.groupBy).toEqual(["side"]);
    expect(kept.selection.exclude.get("EUR-A-0")).toBe(sideOnly("EUR-A-0"));

    let r = Sel.setGroup(empty(), node(k1("GBP")), "all");
    r = Sel.toggleRow(r, "EUR-B-0", parentOf(row("EUR-B-0")), true);
    r = Sel.toggleRow(r, "N-A-0", parentOf(row("N-A-0")), true);
    const narrowed = Sel.onQueryChange(r, ["groupBy"], {}, ["side"], Sel.policies.library, (id) =>
      id === "N-A-0" ? "pending" : sideOnly(id),
    );
    expect(narrowed.dropped).toEqual(["rules"]);
    expect(narrowed.selection.rules.size).toBe(0);
    expect(narrowed.selection.include.get("EUR-B-0")).toBe(sideOnly("EUR-B-0"));
    expect(narrowed.selection.include.get("N-A-0")).toBeNull();
    const resolved = Sel.repathIds(narrowed.selection, new Map([["N-A-0", sideOnly("N-A-0")]]));
    expect(resolved.include.get("N-A-0")).toBe(sideOnly("N-A-0"));
  });

  it("T-SL-11 a deleted row leaves include/exclude and the count decreases (pure part)", () => {
    let s = Sel.toggleRow(empty(), "GBP-A-0", parentOf(row("GBP-A-0")), true);
    s = Sel.toggleRow(s, "GBP-A-1", parentOf(row("GBP-A-1")), true);
    const removed = Sel.removeIds(s, ["GBP-A-0"]);
    expect([...removed.include.keys()]).toEqual(["GBP-A-1"]);
    expect(Sel.count(removed, 11, 1).value).toBe(1);
  });

  it("T-SL-15 unionSelections: empty sides, ids, filters, computed columns", () => {
    const a = empty();
    const described: QueryScope<Row> = {
      filter: { kind: "predicate", predicate: { field: "cur", op: "eq", value: "GBP" } },
      computedColumns: [{ id: "net", expression: "a-b", dataType: "number" }],
    };
    const b = Sel.selectAll(Sel.empty(described, GROUP_BY));
    // E-58: A empty, B filter-described → B's filter only.
    expect(unionSelections(a, b)).toEqual({
      kind: "filter",
      expr: (Sel.toFilter(b) as { expr: FilterExpr<Row> }).expr,
      computedColumns: described.computedColumns,
    });
    // E-59: A filter-described, B ids → requires-materialisation.
    const ids = Sel.toggleRow(empty(), "EUR-A-0", null, true);
    expect(unionSelections(b, ids)).toEqual({ kind: "requires-materialisation" });
    expect(unionSelections(ids, Sel.toggleRow(empty(), "N-B-1", null, true))).toEqual({
      kind: "ids",
      ids: ["EUR-A-0", "N-B-1"],
    });
    expect(unionSelections(empty(), empty())).toEqual({ kind: "empty" });

    const other = Sel.selectAll(
      Sel.empty<Row>(
        {
          filter: { kind: "predicate", predicate: { field: "side", op: "eq", value: "B" } },
          computedColumns: [
            { id: "net", expression: "a-b", dataType: "number" },
            { id: "abs", expression: "abs(a)", dataType: "number" },
          ],
        },
        GROUP_BY,
      ),
    );
    const union = unionSelections(b, other);
    expect(union.kind).toBe("filter");
    if (union.kind !== "filter") return;
    expect(union.computedColumns.map((c) => c.id)).toEqual(["abs", "net"]);
    expect(rows.filter((r) => evaluateFilter(union.expr, r, ctx)).map((r) => r.id)).toEqual(
      rows.filter((r) => r.cur === "GBP" || r.side === "B").map((r) => r.id),
    );
    const withParams = { ...other, scope: { ...other.scope, params: { mode: 3 } } };
    expect(unionSelections(b, withParams)).toEqual({ kind: "requires-materialisation" });
  });

  it("T-SL-16 a scope with a search keeps ticked ids, and nothing else can be said with it", () => {
    const scope: QueryScope<Row> = {
      search: { text: "alpha", fields: ["name"], mode: "contains" },
    };
    const { selection } = Sel.onQueryChange(
      Sel.toggleRow(empty(), "GBP-A-1", null, true),
      ["search"],
      scope,
      GROUP_BY,
      Sel.policies.itemsPage,
      noRepath,
    );
    expect(selection.scope.search?.text).toBe("alpha");
    // Ticked ids stay selected even when the search hides them (include ids are scope-independent).
    expect(viaFilter(selection)).toEqual(["GBP-A-1"]);
    expect(() => Sel.toFilter(Sel.selectAll(selection))).toThrow("search or params");
  });

  it("T-SL-95 toFilter refuses a select-all or a group under a search or params: they are reserved", () => {
    const search = { text: "alpha", fields: ["name"], mode: "contains" } as const;
    for (const scope of [{ search }, { params: { mode: 2 } }, { search, params: { mode: 2 } }]) {
      const none = Sel.empty<Row>(scope, GROUP_BY);
      const all = Sel.selectAll(none);
      const group = Sel.setGroup(none, node(k1("GBP")), "all");
      for (const described of [all, group]) {
        // What a server calls a search is not `contains`, so it is not lowered to that.
        expect(() => Sel.toFilter(described)).toThrow("search or params");
        expect(unionSelections(described, empty())).toEqual({ kind: "requires-materialisation" });
        expect(unionSelections(described, all)).toEqual({ kind: "requires-materialisation" });
        // Nor is it taken for the same rows, not even under the same words.
        expect(Sel.deserialize(Sel.serialize(described), scope).ok).toBe(false);
      }
      expect(Sel.toFilter(none)).toEqual({ kind: "false" });
      expect(unionSelections(Sel.toggleRow(none, "a", null, true), none)).toMatchObject({
        kind: "ids",
      });
    }
  });

  it("T-SL-19 toggle-to-target sets every resolved id to the target's inverse state", () => {
    let s = Sel.toggleRow(empty(), "GBP-B-0", parentOf(row("GBP-B-0")), true);
    const ids = ["GBP-A-0", "GBP-A-1", "GBP-B-0", "GBP-B-1"];
    const target = row("GBP-B-1");
    s = Sel.applyRange(
      s,
      {
        anchorId: "GBP-A-0",
        anchorQueryKey: "q",
        ids: ids.map((id) => ({ id, parent: parentOf(row(id)) })),
        targetState: !Sel.isSelected(s, target.id, parentOf(target)),
      },
      "toggle-to-target",
    );
    expect(viaFilter(s)).toEqual(ids);
    expect(s.range).toBeUndefined();
  });

  it("T-SL-20 replace-layer undoes the anchor's previous layer and leaves the rest untouched", () => {
    const ref = (id: string) => ({ id, parent: parentOf(row(id)) });
    let s = Sel.setGroup(empty(), node(k2("EUR", "A")), "all");
    s = Sel.toggleRow(s, "EUR-A-1", parentOf(row("EUR-A-1")), false); // explicit untick in a ticked group
    s = Sel.toggleRow(s, "N-B-1", parentOf(row("N-B-1")), true); // outside any range
    const before = viaFilter(s);

    const wide = ["GBP-B-0", "GBP-B-1", "EUR-A-0", "EUR-A-1", "EUR-B-0"];
    s = Sel.applyRange(
      s,
      { anchorId: "GBP-B-0", anchorQueryKey: "q", ids: wide.map(ref), targetState: true },
      "replace-layer",
    );
    expect(viaFilter(s)).toEqual(["GBP-B-0", "GBP-B-1", "EUR-A-0", "EUR-A-1", "EUR-B-0", "N-B-1"]);

    s = Sel.applyRange(
      s,
      {
        anchorId: "GBP-B-0",
        anchorQueryKey: "q",
        ids: ["GBP-B-0", "GBP-B-1"].map(ref),
        targetState: true,
      },
      "replace-layer",
    );
    // EUR-A-1 is unticked again (prior entry restored); EUR-A-0 follows its rule; N-B-1 untouched.
    expect(viaFilter(s)).toEqual(["GBP-B-0", "GBP-B-1", "EUR-A-0", "N-B-1"]);
    expect(s.range?.ownedIds).toEqual(new Set(["GBP-B-0", "GBP-B-1"]));

    // A new anchor commits the old layer instead of undoing it.
    const other = Sel.applyRange(
      s,
      { anchorId: "N-A-0", anchorQueryKey: "q", ids: [ref("N-A-0")], targetState: true },
      "replace-layer",
    );
    expect(viaFilter(other)).toEqual(
      [...viaFilter(s), "N-A-0"].sort((a, b) => rows.indexOf(row(a)) - rows.indexOf(row(b))),
    );
    expect(before).toEqual(["EUR-A-0", "N-B-1"]);
  });

  it("T-SL-26 reinserted id: explicit → unselected; base all → selected if in scope (pure part)", () => {
    const explicit = Sel.removeIds(Sel.toggleRow(empty(), "EUR-A-0", null, true), ["EUR-A-0"]);
    expect(Sel.isSelected(explicit, "EUR-A-0", parentOf(row("EUR-A-0")))).toBe(false);

    const scope: QueryScope<Row> = {
      filter: { kind: "predicate", predicate: { field: "side", op: "eq", value: "A" } },
    };
    const all = Sel.removeIds(
      Sel.toggleRow(Sel.selectAll(Sel.empty(scope, GROUP_BY)), "EUR-A-0", null, false),
      ["EUR-A-0"],
    );
    expect(viaFilter(all)).toContain("EUR-A-0");
    expect(viaFilter(all)).not.toContain("EUR-B-0"); // not in scope
  });

  it("T-SL-27 include ids missing from materialise are pruned and reported (pure part)", () => {
    let s = Sel.toggleRow(empty(), "a", null, true);
    s = Sel.toggleRow(s, "b", null, true);
    s = Sel.toggleRow(s, "c", null, true);
    const { selection, pruned } = Sel.pruneMissing(s, new Set(["a", "c"]));
    expect(pruned).toEqual(["b"]);
    expect([...selection.include.keys()]).toEqual(["a", "c"]);
    expect(Sel.pruneMissing(selection, new Set(["a", "c"])).selection).toBe(selection);
  });

  it("T-SL-28 header checkbox is disabled at 0 matching rows (pure part)", () => {
    expect(Sel.headerState(empty(), 0)).toEqual({ state: "none", disabled: true });
    expect(Sel.headerState(empty(), null).disabled).toBe(false);
    expect(Sel.count(Sel.selectAll(empty()), 0, 1)).toEqual({ value: 0, precision: "exact" });
  });

  it("T-SL-30 a click on a partial group follows groupToggleFromPartial (E-166)", () => {
    let s = Sel.setGroup(empty(), node(k1("GBP")), "all");
    s = Sel.toggleRow(s, "GBP-A-0", parentOf(row("GBP-A-0")), false);
    expect(Sel.triState(s, k1("GBP"))).toBe("partial");
    expect(Sel.groupToggleTarget(s, k1("GBP"), "select")).toBe("all");
    expect(Sel.groupToggleTarget(s, k1("GBP"), "invert-stored")).toBe("none");
    expect(Sel.triState(Sel.setGroup(s, node(k1("GBP")), "all"), k1("GBP"))).toBe("all");
    expect(Sel.triState(Sel.setGroup(s, node(k1("GBP")), "none"), k1("GBP"))).toBe("none");

    const full = Sel.setGroup(empty(), node(k1("EUR")), "all");
    expect(Sel.groupToggleTarget(full, k1("EUR"), "select")).toBe("none");
    expect(Sel.groupToggleTarget(full, k1("EUR"), "invert-stored")).toBe("none");
  });

  it("T-SL-31 finance pane per-facet parity: filter clears; search keeps ticked ids; search under select-all clears (E-150)", () => {
    const finance = Sel.policies.financePane;
    const ticked = Sel.toggleRow(empty(), "GBP-A-0", parentOf(row("GBP-A-0")), true);
    const search: QueryScope<Row> = {
      search: { text: "bravo", fields: ["name"], mode: "contains" },
    };

    const byFilter = Sel.onQueryChange(ticked, ["filter"], {}, GROUP_BY, finance, noRepath);
    expect(byFilter.selection.include.size).toBe(0);
    expect(byFilter.dropped).toEqual(["ids"]);
    expect(
      Sel.onQueryChange(ticked, ["params"], {}, GROUP_BY, finance, noRepath).selection.include.size,
    ).toBe(0);

    const bySearch = Sel.onQueryChange(ticked, ["search"], search, GROUP_BY, finance, noRepath);
    expect([...bySearch.selection.include.keys()]).toEqual(["GBP-A-0"]);
    expect(bySearch.dropped).toEqual([]);

    const all = Sel.toggleRow(Sel.selectAll(empty()), "EUR-A-0", parentOf(row("EUR-A-0")), false);
    const allBySearch = Sel.onQueryChange(all, ["search"], search, GROUP_BY, finance, noRepath);
    expect(allBySearch.selection.base).toBe("none");
    expect(allBySearch.selection.exclude.size).toBe(0);
    expect(allBySearch.dropped).toEqual(["base", "ids"]);

    // A facet missing from a per-facet map uses "narrow".
    const partial = { ...finance, onQueryChange: { filter: "clear" as const } };
    expect(Sel.onQueryChange(all, ["search"], search, GROUP_BY, partial, noRepath).dropped).toEqual(
      ["base", "ids"],
    );
  });

  it("T-SL-32 a groupBy change never widens a selection (E-151)", () => {
    let s = Sel.selectAll(empty());
    s = Sel.setGroup(s, node(k1("GBP")), "none");
    s = Sel.toggleRow(s, "GBP-B-1", parentOf(row("GBP-B-1")), true);
    s = Sel.toggleRow(s, "EUR-A-0", parentOf(row("EUR-A-0")), false);
    const before = new Set(viaFilter(s));
    for (const mode of ["follow", "narrow", "clear-if-described"] as const) {
      const policy = { ...Sel.policies.library, onQueryChange: mode };
      const { selection, dropped } = Sel.onQueryChange(s, ["groupBy"], {}, ["side"], policy, (id) =>
        encodePathKey([{ field: "side", value: row(id).side }]),
      );
      expect(dropped).toEqual(["base", "rules", "ids"]);
      const after = viaFilter(selection);
      expect(after).toEqual(["GBP-B-1"]);
      for (const id of after) expect(before.has(id)).toBe(true);
    }
  });

  it("T-SL-34 finance pane grouping change: rules narrowed; select-all and ticked ids kept (E-176)", () => {
    const finance = Sel.policies.financePane;
    const sideOnly = (id: string): PathKey =>
      encodePathKey([{ field: "side", value: row(id).side }]);

    let grouped = Sel.setGroup(empty(), node(k1("GBP")), "all");
    grouped = Sel.toggleRow(grouped, "EUR-A-1", parentOf(row("EUR-A-1")), true);
    const narrowed = Sel.onQueryChange(grouped, ["groupBy"], {}, ["side"], finance, sideOnly);
    expect(narrowed.dropped).toEqual(["rules"]);
    expect(viaFilter(narrowed.selection)).toEqual(["EUR-A-1"]);
    expect(narrowed.selection.include.get("EUR-A-1")).toBe(sideOnly("EUR-A-1"));

    const all = Sel.toggleRow(Sel.selectAll(empty()), "N-B-0", parentOf(row("N-B-0")), false);
    const keptAll = Sel.onQueryChange(all, ["groupBy"], {}, ["side"], finance, sideOnly);
    expect(keptAll.dropped).toEqual([]);
    expect(viaFilter(keptAll.selection)).toEqual(viaFilter(all));

    const ids = Sel.toggleRow(empty(), "GBP-A-0", parentOf(row("GBP-A-0")), true);
    const keptIds = Sel.onQueryChange(ids, ["groupBy"], {}, ["side"], finance, sideOnly);
    expect(keptIds.dropped).toEqual([]);
    expect(viaFilter(keptIds.selection)).toEqual(["GBP-A-0"]);
  });
});

describe("Sel misc", () => {
  it("toFilter is deterministic, empty → false, everything → empty and", () => {
    expect(Sel.toFilter(empty())).toEqual({ kind: "false" });
    expect(Sel.toFilter(Sel.selectAll(empty()))).toEqual({
      kind: "expr",
      expr: { kind: "and", children: [] },
      idsOnly: false,
      computedColumns: [],
    });
    const a = Sel.toggleRow(Sel.toggleRow(empty(), "b", null, true), "a", null, true);
    const b = Sel.toggleRow(Sel.toggleRow(empty(), "a", null, true), "b", null, true);
    expect(Sel.toFilter(a)).toEqual(Sel.toFilter(b));
    expect(Sel.toFilter(a)).toMatchObject({
      idsOnly: true,
      expr: { kind: "id-in", ids: ["a", "b"] },
    });
    expect(Sel.needsMaterialisation(a)).toBe(false);
    expect(Sel.needsMaterialisation(Sel.setGroup(a, node(k1("GBP")), "all"))).toBe(true);
  });

  it("serialize/deserialize round-trips and rejects malformed input", () => {
    let s = Sel.selectAll(empty());
    s = Sel.setGroup(s, node(k1(null)), "none");
    s = Sel.toggleRow(s, "N-A-0", parentOf(row("N-A-0")), true);
    s = Sel.toggleRow(s, "GBP-A-0", parentOf(row("GBP-A-0")), false);
    const raw = JSON.parse(JSON.stringify(Sel.serialize(s)));
    const back = Sel.deserialize<Row>(raw, s.scope);
    expect(back.ok).toBe(true);
    if (back.ok) {
      expect(Sel.serialize(back.value)).toEqual(Sel.serialize(s));
      expect(viaFilter(back.value)).toEqual(viaFilter(s));
    }
    expect(Sel.deserialize<Row>({ ...raw, version: 2 }, {}).ok).toBe(false);
    expect(
      Sel.deserialize<Row>(
        { ...raw, rules: [{ path: "bad", mode: "all", count: 1, dataVersion: 1 }] },
        {},
      ).ok,
    ).toBe(false);
  });

  it("setGroup at the root is select-all / clear", () => {
    const s = Sel.toggleRow(empty(), "a", null, true);
    const root = { pathKey: ROOT_PATH_KEY, rowCount: 12, dataVersion: 1 };
    expect(Sel.setGroup(s, root, "all").base).toBe("all");
    expect(Sel.setGroup(s, root, "none").include.size).toBe(0);
  });
});
