import { describe, expect, it } from "vitest";
import { gridError } from "../adapter/errors";
import {
  compareGroupKeys,
  createGroupTree,
  groupTreeAriaRowIndex,
  type ExpansionDefault,
  type GroupTree,
  type GroupTreeNodeInput,
} from "./group-tree";
import {
  ROOT_PATH_KEY,
  encodePathKey,
  pathKeyDepth,
  type GroupPath,
  type PathKey,
} from "./path-key";

interface Row {
  readonly id: string;
}

const ROOT = ROOT_PATH_KEY;
const BS = 50;

const makeTree = (groupBy: readonly string[], extra: { maxBlocks?: number } = {}): GroupTree<Row> =>
  createGroupTree<Row>({ groupBy, getRowId: (r) => r.id, blockSize: BS, ...extra });

const pk = (fields: readonly string[], ...values: unknown[]): PathKey =>
  encodePathKey(values.map((value, i) => ({ field: fields[i] ?? "", value })));

const g = (
  field: string,
  value: unknown,
  rowCount: number | null,
  more: Partial<GroupTreeNodeInput> = {},
): GroupTreeNodeInput => ({
  key: { field, value },
  rowCount,
  ...more,
});

/** The blocks that rows `first..last` still have to load, as the fetch policy picks them. */
const demandOf = (tree: GroupTree<Row>, first: number, last: number) =>
  tree.windowBlocks(first, last).filter(({ state }) => state === "missing" || state === "stale");

/** The ids of the loaded data rows of a scope, by server offset. */
const loadedRowIds = (tree: GroupTree<Row>, scope: PathKey, count: number): string[] =>
  tree.cache
    .blocks(tree.cache.currentKey()!, scope === ROOT ? "root" : scope)
    .flatMap(({ key, rows }) =>
      rows.flatMap((entry, i) => {
        const offset = key.blockIndex * BS + i;
        const at = entry.kind === "row" && offset < count ? tree.slotOfRow(entry.id) : undefined;
        return entry.kind === "row" && at?.scope === scope && at.offset === offset
          ? [entry.id]
          : [];
      }),
    );

/** The loaded child groups of a scope, by server offset. */
const loadedGroups = (tree: GroupTree<Row>, scope: PathKey): ReadonlyMap<number, PathKey> => {
  const out = new Map<number, PathKey>();
  const blocks = tree.cache.blocks(tree.cache.currentKey()!, scope === ROOT ? "root" : scope);
  for (const { key, rows } of blocks) {
    rows.forEach((entry, i) => {
      if (entry.kind === "group") out.set(key.blockIndex * BS + i, entry.pathKey);
    });
  }
  return out;
};

/** A group that is loaded and not removed: a removed one has the count 0 (INV-16). */
const groupOf = (tree: GroupTree<Row>, key: PathKey) => {
  const counts = tree.countsOf(key);
  if (counts === undefined || counts.rowCount === 0) return undefined;
  return { ...counts, isLeafLevel: pathKeyDepth(key) === tree.getGroupBy().length };
};

let epoch = 0;
const loadGroups = (
  tree: GroupTree<Row>,
  parent: PathKey,
  inputs: readonly GroupTreeNodeInput[],
  childCount: number | null = inputs.length,
  blocks?: readonly number[],
): void => {
  const total = Math.ceil(inputs.length / BS);
  for (const b of blocks ?? Array.from({ length: total }, (_, i) => i)) {
    epoch += 1;
    expect(tree.request(parent, b, epoch)).toBe(true);
    expect(
      tree.resolveGroups(parent, b, epoch, inputs.slice(b * BS, (b + 1) * BS), { childCount }),
    ).toBe("applied");
  }
};

const rowsOf = (prefix: string, from: number, n: number): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${from + i}` }));

const loadRows = (
  tree: GroupTree<Row>,
  parent: PathKey,
  block: number,
  rows: readonly Row[],
): void => {
  epoch += 1;
  expect(tree.request(parent, block, epoch)).toBe(true);
  expect(tree.resolveRows(parent, block, epoch, rows)).toBe("applied");
};

describe("group tree", () => {
  it("T-GT-02 nullable counts: rowCount/childCount null are estimates and keep aria-rowcount at -1", () => {
    const tree = makeTree(["a"]);
    loadGroups(tree, ROOT, [g("a", "x", null), g("a", "y", 3)]);
    const x = pk(["a"], "x");
    expect(tree.countsOf(x)).toEqual({ rowCount: null, childCount: null });
    expect(tree.locate(0)).toMatchObject({ kind: "group", pathKey: x, level: 0 });
    expect(tree.size()).toBe(2);
    expect(tree.isExact()).toBe(true); // collapsed nodes are exactly one row each
    tree.toggle(x, true);
    // expanded leaf-level with rowCount null → 1 + 1 (E-39: size estimate 1)
    expect(tree.size()).toBe(3);
    expect(tree.isExact()).toBe(false);
    expect(tree.ariaRowCount({ h: 1, d: 0, k: 0 })).toBe(-1);
    tree.applyPatch({ kind: "group-update", pathKey: x, rowCount: 4 });
    expect(tree.size()).toBe(6);
    expect(tree.isExact()).toBe(true);
    expect(tree.ariaRowCount({ h: 1, d: 0, k: 0 })).toBe(7);
  });

  it("T-GT-03 index space rules (collapsed, leaf, non-leaf unknown, known children, flat root)", () => {
    const F = ["a", "b"];
    const tree = makeTree(F);
    expect(tree.size()).toBe(0);
    expect(demandOf(tree, 0, 10)).toEqual([{ scope: "root", blockIndex: 0, state: "missing" }]);
    loadGroups(tree, ROOT, [g("a", 1, 10), g("a", 2, 5), g("a", 3, 7)]);
    expect(tree.size()).toBe(3); // collapsed → 1 each
    const a1 = pk(F, 1);
    tree.toggle(a1, true);
    // expanded non-leaf, childCount null → 1 + 1 loading row
    expect(tree.size()).toBe(4);
    expect(tree.locate(1)).toMatchObject({ kind: "loading", scope: a1 });
    expect(demandOf(tree, 0, 3)).toEqual([{ scope: a1, blockIndex: 0, state: "missing" }]);
    loadGroups(tree, a1, [g("b", "p", 4), g("b", "q", 6)]);
    expect(tree.size()).toBe(3 + 2); // 1 + Σ size(child) (children collapsed)
    const a1p = pk(F, 1, "p");
    tree.toggle(a1p, true);
    // expanded leaf-level → 1 + rowCount skeleton rows
    expect(tree.size()).toBe(9);
    expect(tree.locate(3)).toMatchObject({
      kind: "placeholder",
      scope: a1p,
      offset: 1,
      key: `${a1p}#1`,
      isGroup: false,
    });
    loadRows(tree, a1p, 0, rowsOf("p", 0, 4));
    expect(tree.locate(3)).toMatchObject({
      kind: "row",
      rowId: "p-1",
      offset: 1,
      level: 2,
      childIndex: 0,
    });
    expect(tree.locate(0)).toMatchObject({ kind: "group", pathKey: a1, level: 0, expanded: true });
    expect(tree.locate(6)).toMatchObject({ kind: "group", pathKey: pk(F, 1, "q"), level: 1 });
    expect(tree.locate(7)).toMatchObject({
      kind: "group",
      pathKey: pk(F, 2),
      offset: 1,
      scope: "root",
    });
    expect(tree.locate(9)).toBeUndefined();
    expect(tree.displayIndexOf(a1p, 3)).toBe(5);
    expect(tree.displayIndexOfGroup(pk(F, 3))).toBe(8);
    expect(tree.isExact()).toBe(true);

    const flat = makeTree([]);
    flat.setNodeCounts(ROOT, { rowCount: 120 });
    expect(flat.size()).toBe(120);
    expect(flat.locate(60)).toMatchObject({
      kind: "placeholder",
      scope: "root",
      offset: 60,
      key: "root#60",
    });
    expect(demandOf(flat, 40, 60)).toEqual([
      { scope: "root", blockIndex: 0, state: "missing" },
      { scope: "root", blockIndex: 1, state: "missing" },
    ]);
  });

  it("T-GT-03 expand-all sizing floor (NB-5): 1 + childCount + rowCount while children load", () => {
    const F = ["a", "b"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", 1, 100, { childCount: 4 })]);
    tree.expandAll();
    // without the floor: 1 + 4 × (1 + 1) = 9
    expect(tree.size()).toBe(105);
    expect(tree.isExact()).toBe(false);
    const a1 = pk(F, 1);
    loadGroups(tree, a1, [g("b", "w", 25), g("b", "x", 25), g("b", "y", 25), g("b", "z", 25)]);
    expect(tree.size()).toBe(1 + 4 * 26);
    expect(tree.isExact()).toBe(true);
    // childCount unknown: at least 1 + rowCount
    const t2 = makeTree(F);
    loadGroups(t2, ROOT, [g("a", 1, 30)]);
    t2.expandAll();
    expect(t2.size()).toBe(31);
    expect(demandOf(t2, 0, 5)).toEqual([{ scope: a1, blockIndex: 0, state: "missing" }]);
  });

  it("the rows of a group are found whatever its field is called", () => {
    const fields = ["children:of"];
    const tree = makeTree(fields);
    const key = pk(fields, "a");
    tree.request(ROOT, 0, 1);
    tree.resolveGroups(ROOT, 0, 1, [g("children:of", "a", 2)], { childCount: 1 });
    tree.toggle(key, true);
    tree.request(key, 0, 1);
    tree.resolveRows(key, 0, 1, [{ id: "r1" }, { id: "r2" }], { rowCount: 2 });
    expect(tree.slotOfRow("r2")).toMatchObject({ scope: key, offset: 1 });
    expect(tree.locate(2)).toMatchObject({ kind: "row", rowId: "r2" });
  });

  it("T-GT-04 expand-all is O(1), sticky for new nodes, and keeps user-closed exceptions afterwards", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(
      tree,
      ROOT,
      Array.from({ length: 120 }, (_, i) => g("a", i, 2)),
      120,
      [0],
    );
    tree.toggle(pk(F, 5), true);
    tree.expandAll();
    expect(tree.getExpansion().defaults).toEqual(["expanded"]);
    expect(tree.getExpansion().exceptions.size).toBe(0);
    expect(tree.isExpanded(pk(F, 99))).toBe(true); // not loaded yet: sticky by default
    loadGroups(
      tree,
      ROOT,
      Array.from({ length: 120 }, (_, i) => g("a", i, 2)),
      120,
      [1],
    );
    expect(tree.isExpanded(pk(F, 60))).toBe(true);
    tree.toggle(pk(F, 1), false); // user closes one
    expect([...tree.getExpansion().exceptions]).toEqual([pk(F, 1)]);
    // survives refresh, eviction and node disappearance (INV-19)
    tree.markAllStale();
    loadGroups(
      tree,
      ROOT,
      Array.from({ length: 120 }, (_, i) => g("a", i, 2)),
      120,
      [0],
    );
    tree.applyPatch({ kind: "group-update", pathKey: pk(F, 1), rowCount: 0 });
    expect(tree.isExpanded(pk(F, 1))).toBe(false);
    expect(tree.getExpansion().exceptions.has(pk(F, 1))).toBe(true);
    tree.collapseAll();
    expect(tree.getExpansion()).toEqual({ defaults: ["collapsed"], exceptions: new Set() });
    // per level
    const t2 = makeTree(["a", "b", "c"]);
    t2.toggle(pk(["a", "b"], 1, 2), true);
    t2.expandAll(1);
    expect(t2.getExpansion().defaults).toEqual(["collapsed", "expanded", "collapsed"]);
    expect(t2.getExpansion().exceptions.size).toBe(0);
  });

  it("T-GT-05 a groupBy change clears exceptions from the lowest changed level and resets defaults (expand-all ends)", () => {
    const tree = makeTree(["a", "b", "c"]);
    const top = pk(["a"], 1);
    const mid = pk(["a", "b"], 1, 2);
    const low = pk(["a", "b", "c"], 1, 2, 3);
    tree.expandAll();
    tree.toggle(top, false);
    tree.toggle(mid, false);
    tree.toggle(low, false);
    expect(tree.setGroupBy(["a", "b", "d"])).toBe(2);
    expect([...tree.getExpansion().exceptions].sort()).toEqual([top, mid].sort());
    expect(tree.getExpansion().defaults).toEqual(["expanded", "expanded", "collapsed"]);
    // level 1 changed → "collapsed" from level 1 down
    const t2 = makeTree(["a", "b", "c"]);
    t2.expandAll();
    t2.toggle(top, false);
    t2.toggle(mid, false);
    expect(t2.setGroupBy(["a", "x"])).toBe(1);
    expect([...t2.getExpansion().exceptions]).toEqual([top]);
    expect(t2.getExpansion().defaults).toEqual(["expanded", "collapsed"]);
    expect(t2.isExpanded(pk(["a", "x"], 1, 9))).toBe(false);
    // unchanged groupBy is a no-op
    expect(t2.setGroupBy(["a", "x"])).toBe(-1);
    expect([...t2.getExpansion().exceptions]).toEqual([top]);
  });

  it("T-GT-06 rowCount 0 removes the node (patch and server sentinel), keeps the exception and server offsets", () => {
    const F = ["a"];
    const tree = makeTree(F);
    tree.expandAll();
    loadGroups(tree, ROOT, [
      g("a", "x", 2),
      g("a", "s", 0, { meta: { sentinel: true } }),
      g("a", "m", 5, { meta: { sentinel: true } }),
      g("a", "y", 3),
    ]);
    // sentinels are never rendered; their offsets stay reserved
    expect(tree.displayIndexOfGroup(pk(F, "s"))).toBeUndefined();
    expect(tree.displayIndexOfGroup(pk(F, "m"))).toBeUndefined();
    expect(tree.size()).toBe(3 + 4);
    expect(tree.displayIndexOfGroup(pk(F, "y"))).toBe(3);
    expect(tree.locate(3)).toMatchObject({ kind: "group", pathKey: pk(F, "y"), offset: 3 });
    const demanded = demandOf(tree, 0, 100).map((d) => d.scope);
    expect(demanded).toEqual([pk(F, "x"), pk(F, "y")]);
    // patch to rowCount 0
    tree.toggle(pk(F, "x"), false);
    tree.toggle(pk(F, "x"), true);
    tree.toggle(pk(F, "y"), false);
    expect(tree.applyPatch({ kind: "group-update", pathKey: pk(F, "y"), rowCount: 0 })).toBe(true);
    expect(tree.displayIndexOfGroup(pk(F, "y"))).toBeUndefined();
    expect(tree.size()).toBe(3);
    expect(tree.getExpansion().exceptions.has(pk(F, "y"))).toBe(true);
    expect(demandOf(tree, 0, 100).map((d) => d.scope)).toEqual([pk(F, "x")]);
    expect(tree.applyPatch({ kind: "group-update", pathKey: pk(F, "y"), rowCount: 4 })).toBe(false);
  });

  it("T-GT-07 a group-update neither collapses the group nor asks for its children again (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "x", 3)]);
    const x = pk(F, "x");
    tree.toggle(x, true);
    loadRows(tree, x, 0, rowsOf("x", 0, 3));
    const patch = { pathKey: x, aggregates: { amount: 12.5 }, meta: { v: 1 } };
    expect(tree.applyPatch({ kind: "group-update", ...patch })).toBe(true);
    expect(tree.countsOf(x)).toEqual({ rowCount: 3, childCount: null });
    expect(tree.isExpanded(x)).toBe(true);
    expect(demandOf(tree, 0, 10)).toEqual([]);
    expect(tree.locate(1)).toMatchObject({ kind: "row", rowId: "x-0" });
  });

  it("T-GT-12 ordering: ascending, empty keys last (pure part)", () => {
    const keys = [null, "b", "", "a", undefined, Number.NaN, "c"];
    const sorted = [...keys].sort(compareGroupKeys);
    expect(sorted.slice(0, 3)).toEqual(["a", "b", "c"]);
    expect(
      sorted.slice(3).every((k) => k === null || k === undefined || k === "" || Number.isNaN(k)),
    ).toBe(true);
    expect([3, null, 1, 2].sort(compareGroupKeys)).toEqual([1, 2, 3, null]);
    const d1 = new Date("2024-01-01");
    const d2 = new Date("2023-01-01");
    expect([d1, null, d2].sort(compareGroupKeys)).toEqual([d2, d1, null]);
    expect([true, false].sort(compareGroupKeys)).toEqual([false, true]);
  });

  it("T-GT-01 a group with 12,000 rows is paged in 50-row blocks with no 500 cap (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "big", 12_000)]);
    const big = pk(F, "big");
    tree.toggle(big, true);
    expect(tree.size()).toBe(12_001);
    expect(tree.locate(12_000)).toMatchObject({ kind: "placeholder", offset: 11_999 });
    expect(demandOf(tree, 11_980, 12_000)).toEqual([
      { scope: big, blockIndex: 239, state: "missing" },
    ]);
    loadRows(tree, big, 239, rowsOf("big", 11_950, 50));
    expect(tree.locate(12_000)).toMatchObject({ kind: "row", rowId: "big-11999" });
    expect(tree.slotOfRow("big-11999")).toMatchObject({ scope: big, offset: 11_999 });
  });

  it("T-GT-09 placeholders keyed ${scope}#${index}; stale responses drop (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "x", 80)]);
    const x = pk(F, "x");
    tree.toggle(x, true);
    expect(tree.locate(56)).toMatchObject({ kind: "placeholder", key: `${x}#55` });
    expect(tree.request(x, 1, 1)).toBe(true);
    expect(tree.request(x, 1, 2)).toBe(true);
    expect(tree.resolveRows(x, 1, 1, rowsOf("x", 50, 30))).toBe("stale-dropped");
    expect(tree.locate(56)?.kind).toBe("placeholder");
    expect(tree.resolveRows(x, 1, 2, rowsOf("x", 50, 30))).toBe("applied");
    expect(tree.locate(56)).toMatchObject({ kind: "row", rowId: "x-55" });
  });

  it("T-GT-15 expand-all over 5,000 groups demands only the visible nodes' blocks (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(
      tree,
      ROOT,
      Array.from({ length: 5000 }, (_, i) => g("a", i, 20)),
    );
    tree.expandAll();
    expect(tree.size()).toBe(5000 * 21);
    const demand = demandOf(tree, 0, 99);
    expect(demand.length).toBe(5);
    expect(demand.every((d) => d.blockIndex === 0 && d.scope !== "root")).toBe(true);
    expect(demandOf(tree, 50_000, 50_020).length).toBeLessThanOrEqual(2);
  });

  it("T-GT-16 collapse stops demanding a node's blocks; an in-flight response is still cached (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "x", 10)]);
    const x = pk(F, "x");
    tree.toggle(x, true);
    expect(demandOf(tree, 0, 20)).toEqual([{ scope: x, blockIndex: 0, state: "missing" }]);
    expect(tree.request(x, 0, 7)).toBe(true);
    tree.toggle(x, false);
    expect(demandOf(tree, 0, 20)).toEqual([]);
    expect(tree.resolveRows(x, 0, 7, rowsOf("x", 0, 10))).toBe("applied");
    tree.toggle(x, true);
    expect(demandOf(tree, 0, 20)).toEqual([]);
    expect(tree.locate(1)).toMatchObject({ kind: "row", rowId: "x-0" });
  });

  it("T-GT-08 pure part: error blocks are never auto-demanded", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "x", 10)]);
    const x = pk(F, "x");
    tree.toggle(x, true);
    tree.request(x, 0, 3);
    tree.reject(x, 0, 3, gridError("network", "down"));
    expect(demandOf(tree, 0, 20)).toEqual([]);
    expect(tree.windowBlocks(1, 1)).toEqual([{ scope: x, blockIndex: 0, state: "error" }]);
  });

  it("INV-18 aria-rowindex / aria-rowcount over slots", () => {
    expect(groupTreeAriaRowIndex(0, { h: 1, d: 2, k: 1 })).toBe(5);
    const tree = makeTree([]);
    tree.setNodeCounts(ROOT, { rowCount: 60 });
    expect(tree.ariaRowCount({ h: 1, d: 0, k: 0 })).toBe(61);
    loadRows(tree, ROOT, 0, rowsOf("r", 0, 50));
    expect(tree.displayIndexOf(ROOT, 10)).toBe(10);
    expect(groupTreeAriaRowIndex(10, { h: 1, d: 0, k: 1 })).toBe(13);
    expect(tree.ariaRowCount({ h: 1, d: 2, k: 1, f: 1 })).toBe(1 + 2 + 1 + 60 + 1);
  });

  it("T-VZ-11 pure part: tree (child) rows sit inside the parent's slot; server offsets are unchanged", () => {
    const tree = makeTree([]);
    tree.setNodeCounts(ROOT, { rowCount: 50 });
    loadRows(tree, ROOT, 0, rowsOf("r", 0, 50));
    tree.setRowChildren("r-2", null); // loading
    expect(tree.size()).toBe(51);
    expect(tree.locate(3)).toMatchObject({ kind: "row", rowId: "r-2", childIndex: 1 });
    expect(tree.ariaRowCount({ h: 0, d: 0, k: 0 })).toBe(-1);
    tree.setRowChildren("r-2", 3);
    expect(tree.size()).toBe(53);
    expect(tree.locate(5)).toMatchObject({ kind: "row", rowId: "r-2", childIndex: 3 });
    expect(tree.locate(6)).toMatchObject({ kind: "row", rowId: "r-3", offset: 3, childIndex: 0 });
    expect(tree.displayIndexOf(ROOT, 3)).toBe(6);
    expect(demandOf(tree, 0, 52)).toEqual([]);
    tree.setRowChildren("r-2", undefined);
    expect(tree.size()).toBe(50);
  });
});

describe("group tree, a row with lines in two groups", () => {
  it("T-VZ-11 the lines go with the copy that landed last, and its old group shrinks (pure part)", () => {
    const F = ["a"];
    const tree = makeTree(F);
    loadGroups(tree, ROOT, [g("a", "x", 2), g("a", "y", 2)]);
    const [x, y] = [pk(F, "x"), pk(F, "y")];
    tree.expandAll();
    loadRows(tree, x, 0, [{ id: "r1" }, { id: "r2" }]);
    tree.setRowChildren("r1", 3);
    expect(tree.displayIndexOfGroup(y)).toBe(6); // x, r1, 3 lines, r2
    loadRows(tree, y, 0, [{ id: "r1" }, { id: "r3" }]);
    expect(tree.displayIndexOfGroup(y)).toBe(3);
    expect(tree.size()).toBe(9);
    tree.toggle(y, false); // the copy in x is the one on display again
    expect(tree.displayIndexOfGroup(y)).toBe(6);
  });
});

// ─── Property test: incremental prefix sums vs a naive recount ─────────────────

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Independent recursive recount of §7.2 (no layouts, no Fenwick). */
const naiveSize = (
  tree: GroupTree<Row>,
  kids: ReadonlyMap<string, number | null>,
  rootCount: number | null,
): { size: number; exact: boolean } => {
  const groupBy = tree.getGroupBy();
  const exp = tree.getExpansion();
  const def = (l: number): ExpansionDefault =>
    exp.defaults[Math.min(l, exp.defaults.length - 1)] ?? "collapsed";
  const descExpanded = (level: number): boolean => {
    for (let l = level + 1; l < groupBy.length; l += 1) if (def(l) !== "expanded") return false;
    return true;
  };
  const leafRegion = (
    key: PathKey,
    rowCount: number | null,
    isRoot: boolean,
  ): { size: number; exact: boolean } => {
    const base = rowCount ?? (isRoot ? 0 : 1);
    let size = base;
    let exact = rowCount !== null;
    for (const id of loadedRowIds(tree, key, base)) {
      const n = kids.get(id);
      if (n === undefined) continue;
      size += n ?? 1;
      if (n === null) exact = false;
    }
    return { size, exact };
  };
  const nodeSlot = (key: PathKey, level: number): { size: number; exact: boolean } => {
    const node = groupOf(tree, key);
    if (!node) return { size: 0, exact: true }; // removed
    if (!tree.isExpanded(key)) return { size: 1, exact: true };
    if (node.isLeafLevel) {
      const r = leafRegion(key, node.rowCount, false);
      return { size: 1 + r.size, exact: r.exact };
    }
    if (node.childCount === null) {
      const floor = descExpanded(level) ? Math.max(1, node.rowCount ?? 0) : 1;
      return { size: 1 + floor, exact: false };
    }
    const r = groupRegion(key, level, node.childCount);
    let size = r.size;
    let exact = r.exact;
    if (r.unknown > 0 && descExpanded(level)) {
      size = Math.max(size, node.childCount + (node.rowCount ?? 0));
      exact = false;
    }
    return { size: 1 + size, exact };
  };
  const groupRegion = (
    key: PathKey,
    level: number,
    childCount: number,
  ): { size: number; exact: boolean; unknown: number } => {
    const children = loadedGroups(tree, key);
    let size = 0;
    let exact = true;
    let unknown = 0;
    for (let i = 0; i < childCount; i += 1) {
      const child = children.get(i);
      if (child === undefined) {
        unknown += 1;
        exact = false;
        size += def(level + 1) === "expanded" ? 2 : 1;
      } else {
        const s = nodeSlot(child, level + 1);
        size += s.size;
        exact &&= s.exact;
      }
    }
    return { size, exact, unknown };
  };
  if (groupBy.length === 0) return leafRegion(ROOT, rootCount, true);
  if (rootCount === null) return { size: 0, exact: false };
  const r = groupRegion(ROOT, -1, rootCount);
  return { size: r.size, exact: r.exact };
};

describe("group tree property", () => {
  it("random expand/collapse/patch/groupBy/load sequences keep prefix sums equal to a naive recount", () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const rnd = mulberry32(seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
      const layouts = [["a", "b"], ["a", "c"], ["a"], ["a", "b", "c"]] as const;
      let fields: readonly string[] = layouts[0];
      const tree = makeTree(fields);
      const kids = new Map<string, number | null>();
      const TOP = 7;
      const known: PathKey[] = [];
      const paths = new Map<PathKey, GroupPath>();
      tree.setNodeCounts(ROOT, { childCount: TOP });
      const rootCount = (): number | null => (fields.length === 0 ? null : TOP);
      const loadChildren = (parent: PathKey, level: number): void => {
        const field = fields[level];
        if (field === undefined) return;
        const n = 1 + Math.floor(rnd() * 4);
        const inputs = Array.from({ length: n }, (_, i) => {
          const rc = rnd() < 0.15 ? 0 : rnd() < 0.15 ? null : 1 + Math.floor(rnd() * 6);
          return g(field, `${level}-${i}`, rc, {
            childCount: level + 1 < fields.length && rnd() < 0.5 ? 1 + Math.floor(rnd() * 4) : null,
          });
        });
        epoch += 1;
        tree.request(parent, 0, epoch);
        tree.resolveGroups(
          parent,
          0,
          epoch,
          inputs,
          parent === ROOT ? { childCount: TOP } : { childCount: n },
        );
        for (const input of inputs) {
          const path = [...(paths.get(parent) ?? []), input.key];
          const key = encodePathKey(path);
          paths.set(key, path);
          known.push(key);
        }
      };
      loadChildren(ROOT, 0);
      for (let step = 0; step < 120; step += 1) {
        const op = rnd();
        const node = known.length > 0 ? pick(known) : undefined;
        if (op < 0.3 && node) tree.toggle(node);
        else if (op < 0.38) {
          const level = rnd() < 0.5 ? undefined : Math.floor(rnd() * 3);
          if (rnd() < 0.5) tree.expandAll(level);
          else tree.collapseAll(level);
        } else if (op < 0.5 && node) {
          const rc = rnd() < 0.2 ? 0 : rnd() < 0.1 ? null : 1 + Math.floor(rnd() * 8);
          tree.applyPatch({ kind: "group-update", pathKey: node, rowCount: rc });
        } else if (op < 0.68 && node) {
          const n = groupOf(tree, node);
          if (n && !n.isLeafLevel) loadChildren(node, pathKeyDepth(node));
          else if (n?.isLeafLevel && n.rowCount !== null && n.rowCount > 0) {
            epoch += 1;
            tree.request(node, 0, epoch);
            tree.resolveRows(node, 0, epoch, rowsOf(node, 0, Math.min(BS, n.rowCount)));
          }
        } else if (op < 0.76 && node) {
          const ids = groupOf(tree, node)?.isLeafLevel ? loadedRowIds(tree, node, 10) : [];
          const id = ids.length > 0 ? pick(ids) : undefined;
          if (id !== undefined) {
            const n = rnd() < 0.2 ? null : Math.floor(rnd() * 4);
            tree.setRowChildren(id, n);
            if (n === 0) kids.delete(id);
            else kids.set(id, n);
          }
        } else if (op < 0.8) {
          fields = pick(layouts);
          tree.setGroupBy(fields);
          known.length = 0;
          for (const id of kids.keys()) tree.setRowChildren(id, undefined);
          kids.clear();
          tree.setNodeCounts(ROOT, { childCount: TOP });
          loadChildren(ROOT, 0);
        } else if (op < 0.85) {
          tree.markAllStale();
        }
        const expected = naiveSize(tree, kids, rootCount());
        expect(tree.size(), `seed ${seed} step ${step}`).toBe(expected.size);
        expect(tree.isExact(), `seed ${seed} step ${step} exact`).toBe(expected.exact);
        // locate ↔ displayIndexOf round trip
        for (let d = 0; d < tree.size(); d += 1) {
          const row = tree.locate(d);
          expect(row, `seed ${seed} step ${step} d ${d}`).toBeDefined();
          if (!row) continue;
          if (row.kind === "group") expect(tree.displayIndexOfGroup(row.pathKey)).toBe(d);
          if ((row.kind === "row" && row.childIndex === 0) || row.kind === "placeholder") {
            const scope = row.scope === "root" ? ROOT : (row.scope as PathKey);
            expect(tree.displayIndexOf(scope, row.offset)).toBe(d);
          }
        }
      }
    }
  });
});
