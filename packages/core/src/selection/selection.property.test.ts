/**
 * T-SL-02 (INV-6, E-48): 10,000 random operation sequences over a small grouped dataset. After
 * every step, `toFilter(sel)` evaluated with core's `evaluateFilter` selects exactly the rows
 * `isSelected` says (in scope: `S(scope) ∧ sel`; out of scope: exactly the include ids), I2 and I3
 * hold, group tri-states agree with the rows, and an "exact" count equals the true count (INV-7).
 * Seeded PRNG, no fast-check.
 */
import { describe, expect, it } from "vitest";
import { defaultInMemoryCapabilities } from "../adapter/capabilities";
import type { FilterExpr, SearchSpec } from "../adapter/query";
import type { ColumnDef } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { evaluateFilter, type FilterContext } from "../filtering/evaluate-filter";
import {
  ancestorOrSelfKeys,
  encodePathKey,
  isSameOrAncestorKey,
  parentPathKey,
  ROOT_PATH_KEY,
  type PathKey,
} from "../group-tree/path-key";
import { Sel, type QueryScope, type Selection, type SelectionPolicy } from "./sel";

interface Row {
  id: string;
  cur: string | null;
  side: string;
  flag: boolean;
  amt: number;
  name: string;
}

const CURS = ["GBP", "EUR", null, ""] as const;
const SIDES = ["A", "B", "null"] as const;
const NAMES = ["alpha", "bravo", "echo", "golf", "kilo", "oscar", "tango"] as const;

const rows: Row[] = Array.from({ length: 32 }, (_, i) => ({
  id: `r${i}`,
  cur: CURS[i % 4] ?? null,
  side: SIDES[Math.floor(i / 4) % 3] ?? "A",
  flag: i % 5 < 2,
  amt: (i * 7) % 40,
  name: NAMES[(i * 3) % NAMES.length] ?? "alpha",
}));

const columns: ColumnDef<Row>[] = [
  { id: "id", field: "id", type: "string" },
  { id: "cur", field: "cur", type: "string" },
  { id: "side", field: "side", type: "string" },
  { id: "flag", field: "flag", type: "boolean" },
  { id: "amt", field: "amt", type: "number" },
  { id: "name", field: "name", type: "string" },
];

const ctx: FilterContext<Row> = {
  columns,
  capabilities: defaultInMemoryCapabilities(),
  getRowId: (row) => row.id,
};

const GROUP_BYS: readonly (readonly (keyof Row & string)[])[] = [
  [],
  ["cur"],
  ["cur", "side"],
  ["side", "flag"],
  ["flag", "cur", "side"],
];

const FILTERS: readonly (FilterExpr<Row> | undefined)[] = [
  undefined,
  { kind: "predicate", predicate: { field: "amt", op: "gte", value: 15 } },
  { kind: "predicate", predicate: { field: "cur", op: "in", value: ["GBP", ""] } },
  {
    kind: "not",
    child: { kind: "predicate", predicate: { field: "flag", op: "eq", value: true } },
  },
];

const SEARCHES: readonly (SearchSpec | undefined)[] = [
  undefined,
  { text: "a", fields: ["name"], mode: "contains" },
  { text: "o", fields: ["name", "side"], mode: "contains" },
];

const PARAMS = [undefined, { m: 1 }, { m: 2 }] as const;

const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const policyPool: readonly SelectionPolicy[] = [
  Sel.policies.library,
  Sel.policies.itemsPage,
  Sel.policies.financePane,
  { ...Sel.policies.library, onQueryChange: "clear" },
  { ...Sel.policies.library, onQueryChange: "clear-if-described" },
  { ...Sel.policies.itemsPage, onQueryChange: { filter: "follow", groupBy: "follow" } },
  { ...Sel.policies.financePane, onQueryChange: { search: "follow", params: "narrow" } },
];

interface World {
  filter: number;
  search: number;
  params: number;
  groupBy: number;
  version: number;
  queryKey: number;
}

const scopeOf = (w: World): QueryScope<Row> => {
  const filter = FILTERS[w.filter];
  const search = SEARCHES[w.search];
  const params = PARAMS[w.params];
  return {
    ...(filter ? { filter } : {}),
    ...(search ? { search } : {}),
    ...(params ? { params } : {}),
  };
};

const fieldsOf = (w: World) => GROUP_BYS[w.groupBy] ?? [];

const pathCache = new Map<string, PathKey>();
const pathOf = (w: World, row: Row): PathKey => {
  const cacheKey = `${w.groupBy}|${row.id}`;
  let key = pathCache.get(cacheKey);
  if (key === undefined) {
    key = encodePathKey(fieldsOf(w).map((field) => ({ field, value: row[field] })));
    pathCache.set(cacheKey, key);
  }
  return key;
};

const scopeCache = new Map<string, boolean>();
const inScope = (w: World, row: Row): boolean => {
  const cacheKey = `${w.filter}|${w.search}|${row.id}`;
  let value = scopeCache.get(cacheKey);
  if (value === undefined) {
    value = computeInScope(w, row);
    scopeCache.set(cacheKey, value);
  }
  return value;
};

const computeInScope = (w: World, row: Row): boolean => {
  const filter = FILTERS[w.filter];
  if (filter && !evaluateFilter(filter, row, ctx)) return false;
  return isFound(w, row);
};
const isFound = (w: World, row: Row): boolean => {
  const search = SEARCHES[w.search];
  return !search || search.fields.some((f) => String(row[f as keyof Row]).includes(search.text));
};

const pick = <T>(rand: () => number, items: readonly T[]): T =>
  items[Math.floor(rand() * items.length)] as T;

const check = (
  w: World,
  s: Selection<Row>,
  step: string,
  unknownToggled: ReadonlySet<string>,
): void => {
  // A search and params are reserved: refused, and never left out without a word. The rest of the filter is
  // compared all the same.
  const isReserved = Sel.needsMaterialisation(s) && !!(s.scope.search ?? s.scope.params);
  if (isReserved) expect(() => Sel.toFilter(s), step).toThrow("search or params");
  const { search: _search, params: _params, ...plain } = s.scope;
  const filter = Sel.toFilter(isReserved ? { ...s, scope: plain } : s);
  const scoped = rows.filter((row) => inScope(w, row));
  let actual = 0;
  for (const row of rows) {
    const viaFilter =
      filter.kind === "expr" &&
      evaluateFilter(filter.expr, row, ctx) &&
      (!isReserved || s.include.has(row.id) || isFound(w, row));
    const expected = inScope(w, row)
      ? Sel.isSelected(s, row.id, pathOf(w, row))
      : s.include.has(row.id);
    if (viaFilter !== expected) {
      throw new Error(`${step}: row ${row.id} filter=${viaFilter} expected=${expected}`);
    }
    if (expected) actual += 1;
  }

  // I2: no rule equals its parent's effective mode.
  for (const [key, rule] of s.rules) {
    const parent = parentPathKey(key) ?? ROOT_PATH_KEY;
    const parentRule = ancestorOrSelfKeys(parent)
      .map((k) => s.rules.get(k))
      .find((r) => r !== undefined);
    if ((parentRule?.mode ?? s.base) === rule.mode) throw new Error(`${step}: I2 broken at ${key}`);
  }
  // I3: include ids only under "none", exclude ids only under "all" (known paths). An id toggled
  // with an unknown path while rules existed keeps an explicit entry (INV-6 wins over I3).
  for (const [id, path] of s.include) {
    if (path !== null && !unknownToggled.has(id) && Sel.effectiveMode(s, path) !== "none") {
      throw new Error(`${step}: I3 include ${id}`);
    }
  }
  for (const [id, path] of s.exclude) {
    if (path !== null && !unknownToggled.has(id) && Sel.effectiveMode(s, path) !== "all") {
      throw new Error(`${step}: I3 exclude ${id}`);
    }
  }

  // Tri-state agrees with rows when every id has a known path.
  const allPathed = [...s.include.values(), ...s.exclude.values()].every((p) => p !== null);
  if (allPathed) {
    const keys = new Set<PathKey>([ROOT_PATH_KEY]);
    for (const row of scoped) for (const k of ancestorOrSelfKeys(pathOf(w, row))) keys.add(k);
    for (const key of keys) {
      const state = Sel.triState(s, key);
      const under = scoped.filter((row) => isSameOrAncestorKey(key, pathOf(w, row)));
      const selected = under.filter((row) => Sel.isSelected(s, row.id, pathOf(w, row))).length;
      if (state === "all" && selected !== under.length) {
        throw new Error(`${step}: triState all but ${selected}/${under.length} at ${key}`);
      }
      if (state === "none" && selected !== 0) {
        throw new Error(`${step}: triState none but ${selected} selected at ${key}`);
      }
    }
  }

  // INV-7: an exact count is the true count.
  const c = Sel.count(s, scoped.length, w.version);
  if (c.precision === "exact" && c.value !== actual) {
    throw new Error(`${step}: exact count ${c.value} but ${actual} selected`);
  }
};

const nodesOf = (w: World) => {
  const counts = new Map<PathKey, number>();
  for (const row of rows) {
    if (!inScope(w, row)) continue;
    const keys = ancestorOrSelfKeys(pathOf(w, row));
    for (const k of keys.slice(0, -1)) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].map(([pathKey, rowCount]) => ({ pathKey, rowCount, dataVersion: w.version }));
};

const runSequence = (seed: number, steps: number): void => {
  const rand = mulberry32(seed);
  const w: World = {
    filter: Math.floor(rand() * FILTERS.length),
    search: Math.floor(rand() * SEARCHES.length),
    params: 0,
    groupBy: Math.floor(rand() * GROUP_BYS.length),
    version: 1,
    queryKey: 1,
  };
  let policy = pick(rand, policyPool);
  let s = Sel.empty(scopeOf(w), fieldsOf(w));
  const pending = new Set<string>();
  const unknownToggled = new Set<string>();

  for (let i = 0; i < steps; i += 1) {
    const scoped = rows.filter((row) => inScope(w, row));
    const roll = rand();
    let step: string;
    if (pending.size > 0 && rand() < 0.5) {
      // aux:resolve-paths completes.
      const paths = new Map<string, PathKey | null>();
      for (const id of pending) {
        const row = rows.find((r) => r.id === id) as Row;
        paths.set(id, pathOf(w, row));
      }
      pending.clear();
      s = Sel.repathIds(s, paths);
      step = "repathIds";
    } else if (roll < 0.3 && scoped.length > 0) {
      const row = pick(rand, scoped);
      const parent = rand() < 0.15 ? null : pathOf(w, row);
      const on = rand() < 0.6 ? !Sel.isSelected(s, row.id, pathOf(w, row)) : rand() < 0.5;
      if (parent === null && s.rules.size > 0) unknownToggled.add(row.id);
      else unknownToggled.delete(row.id);
      s = Sel.toggleRow(s, row.id, parent, on);
      step = `toggle ${row.id} ${on}${parent === null ? " (no path)" : ""}`;
    } else if (roll < 0.36) {
      const outside = rows.filter((row) => !inScope(w, row));
      if (outside.length === 0) continue;
      const row = pick(rand, outside);
      const on = rand() < 0.7;
      // The grid says when it cannot tell that a row matches: `selectRows` on a hidden row (T-SL-80).
      s = Sel.setIds(s, [{ id: row.id, parent: pathOf(w, row), unsure: true }], on);
      unknownToggled.add(row.id);
      if (s.include.has(row.id) !== on) throw new Error(`seed ${seed}: ${row.id} on ${on} is lost`);
      step = `toggle out-of-scope ${row.id} ${on}`;
    } else if (roll < 0.38 && scoped.length > 0) {
      // One that is not loaded, and matches.
      const row = pick(rand, scoped);
      const on = rand() < 0.7;
      const parent = rand() < 0.5 ? null : pathOf(w, row);
      s = Sel.setIds(s, [{ id: row.id, parent, unsure: true }], on);
      unknownToggled.add(row.id);
      step = `toggle unloaded ${row.id} ${on}`;
    } else if (roll < 0.52) {
      if (pending.size > 0) continue; // group checkboxes are aria-disabled while re-pathing
      const nodes = nodesOf(w);
      if (nodes.length === 0) continue;
      const node = pick(rand, nodes);
      const mode =
        rand() < 0.5
          ? Sel.groupToggleTarget(s, node.pathKey, policy.groupToggleFromPartial)
          : rand() < 0.5
            ? "all"
            : "none";
      s = Sel.setGroup(s, rand() < 0.1 ? { ...node, rowCount: null } : node, mode);
      step = `setGroup ${node.pathKey} ${mode}`;
    } else if (roll < 0.56) {
      s = Sel.selectAll(s);
      step = "selectAll";
    } else if (roll < 0.58) {
      s = Sel.clear(s);
      step = "clear";
    } else if (roll < 0.7 && scoped.length > 1) {
      const a = Math.floor(rand() * scoped.length);
      const b = Math.floor(rand() * scoped.length);
      const slice = scoped.slice(Math.min(a, b), Math.max(a, b) + 1);
      const anchor = scoped[a] as Row;
      const target = scoped[b] as Row;
      const mode = rand() < 0.5 ? "toggle-to-target" : "replace-layer";
      s = Sel.applyRange(
        s,
        {
          anchorId: anchor.id,
          anchorQueryKey: String(w.queryKey),
          ids: slice.map((row) => ({ id: row.id, parent: pathOf(w, row) })),
          targetState:
            mode === "replace-layer" && rand() < 0.7
              ? true
              : !Sel.isSelected(s, target.id, pathOf(w, target)),
        },
        mode,
      );
      step = `range ${mode} ${anchor.id}..${target.id}`;
    } else if (roll < 0.8) {
      s = Sel.refreshCounts(s, nodesOf(w));
      step = "refreshCounts";
    } else {
      // Canonical query change.
      const changed: QueryFacet[] = [];
      const facets: QueryFacet[] = [
        "filter",
        "search",
        "params",
        "groupBy",
        "sort",
        "computedColumns",
        "aggregations",
      ];
      for (const facet of facets) if (rand() < 0.3) changed.push(facet);
      if (changed.length === 0) changed.push(pick(rand, facets));
      if (rand() < 0.3) policy = pick(rand, policyPool);
      if (changed.includes("filter")) w.filter = (w.filter + 1 + Math.floor(rand() * 3)) % 4;
      if (changed.includes("search")) w.search = (w.search + 1 + Math.floor(rand() * 2)) % 3;
      if (changed.includes("params")) w.params = (w.params + 1) % 3;
      if (changed.includes("groupBy")) w.groupBy = (w.groupBy + 1 + Math.floor(rand() * 4)) % 5;
      w.queryKey += 1;
      if (changed.some((f) => f !== "aggregations")) w.version += 1;
      const result = Sel.onQueryChange(s, changed, scopeOf(w), fieldsOf(w), policy, (id) => {
        if (rand() < 0.2) {
          pending.add(id);
          return "pending";
        }
        return pathOf(w, rows.find((r) => r.id === id) as Row);
      });
      s = result.selection;
      for (const id of pending) if (!s.include.has(id) && !s.exclude.has(id)) pending.delete(id);
      step = `query ${changed.join("+")} policy=${JSON.stringify(policy.onQueryChange)}`;
    }
    for (const id of unknownToggled)
      if (!s.include.has(id) && !s.exclude.has(id)) unknownToggled.delete(id);
    check(w, s, `seed ${seed} step ${i} ${step}`, unknownToggled);
  }
};

describe("Sel property", () => {
  // In parts: 10,000 sequences in one test pass its time limit on a busy machine.
  it.each(Array.from({ length: 10 }, (_, part) => part * 1000))(
    "T-SL-02 toFilter selects exactly isSelected over 10k random sequences, from %i (INV-6, I2, I3, INV-7)",
    (from) => {
      const started = performance.now();
      for (let seed = from + 1; seed <= from + 1000; seed += 1) runSequence(seed, 12);
      expect(performance.now() - started).toBeLessThan(20_000);
    },
    30_000,
  );
});
