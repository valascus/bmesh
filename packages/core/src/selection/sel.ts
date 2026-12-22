// Scoped selection algebra `Sel.*` (master plan §7.1, D-10, D-11, D-12, §8.4, INV-6, INV-7).
//
// Pure: no grid, adapter, timer or fetch dependency. The grid (`selection-store.ts`) imports the
// functions it needs by name, so a consumer that never touches `Sel` does not bundle the rest.

import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ComputedColumnRequest, FilterExpr, JsonValue, SearchSpec } from "../adapter/query";
import type { Precision, SelectionFilter } from "../adapter/selection-filter";
import type { Field } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import {
  ancestorOrSelfKeys,
  decodePathKey,
  isAncestorKey,
  isSameOrAncestorKey,
  ROOT_PATH_KEY,
  type GroupPath,
  type PathKey,
} from "../group-tree/path-key";

// ---------------------------------------------------------------------------------------------
// Types (master plan §7.1)
// ---------------------------------------------------------------------------------------------

/** The universe a filter-described selection refers to. Captured from the canonical Query (master plan §7.1). */
export interface QueryScope<TRow> {
  /** AND of all non-transient and transient filter slots except "search". */
  readonly filter?: FilterExpr<TRow>;
  /** Quick search, kept separable (master plan §7.11). `toFilter` lowers it to `contains` predicates. */
  readonly search?: SearchSpec;
  /** Query-shaping parameters. Not expressible in a `FilterExpr`: send them with the filter. */
  readonly params?: Readonly<Record<string, JsonValue>>;
  /** Computed columns the scope filter may reference (master plan D-17). */
  readonly computedColumns?: readonly ComputedColumnRequest[];
}

/** A whole-group toggle (master plan §7.1). Invariant I2: never equal to its parent's effective mode. */
export interface GroupRule {
  /** Decoded path of the group. */
  readonly path: GroupPath;
  /** Every row under the group is selected ("all") or unselected ("none"), before id exceptions. */
  readonly mode: "all" | "none";
  /** Node rowCount when captured or last refreshed; null = unknown. */
  readonly count: number | null;
  /**
   * The grid's data generation when `count` was read. Bumped by a query change, `refresh`,
   * `invalidate` and `applyPending`, not by single patches.
   */
  readonly dataVersion: number;
}

/** A recorded id exception: its kind and the parent path it was toggled under (`null` = unknown). */
export interface SelectionIdEntry {
  readonly kind: "include" | "exclude";
  readonly path: PathKey | null;
}

/**
 * Shift-range layer for `rangeMode: "replace-layer"` (master plan §7.1, D-12). Replaced wholesale by
 * the next gesture from the same anchor under the same canonical query key.
 *
 * `prior` is an addition to §7.1: the id entries the layer overwrote, so that undoing the layer
 * restores exactly the state before it (an id that was explicitly unticked under a ticked group
 * becomes unticked again, not merely "follows the rule").
 */
export interface SelectionRangeLayer {
  readonly anchorId: string;
  readonly anchorQueryKey: string;
  /** Every id the layer applied its target state to. */
  readonly ownedIds: ReadonlySet<string>;
  /** Owned ids that had an include/exclude entry before the layer; restored on undo. */
  readonly prior: ReadonlyMap<string, SelectionIdEntry>;
}

/**
 * Row selection (master plan §7.1, D-10). Cell ranges are a separate store.
 *
 * Effective state of row r with parent path P:
 *   exclude.has(r) → false; include.has(r) → true; else mode of the deepest rule at P or an
 *   ancestor of P; else base.
 *
 * Invariants maintained by `Sel.*`:
 * - I1 setting a rule at P deletes every rule strictly under P and every include/exclude entry
 *   whose recorded path is P or under P;
 * - I2 a rule equal to its parent's effective mode is not stored;
 * - I3 include ids exist only where the effective rule mode is "none", exclude ids only where
 *   "all" (for ids with a known, non-null path);
 * - I4 base/rules are meaningful only under `scope`; include ids are valid under any scope.
 */
export interface Selection<TRow> {
  readonly base: "none" | "all";
  readonly scope: QueryScope<TRow>;
  readonly groupBy: readonly string[];
  readonly rules: ReadonlyMap<PathKey, GroupRule>;
  /** id → recorded parent path (`null` = unknown, e.g. a non-resident id). */
  readonly include: ReadonlyMap<string, PathKey | null>;
  /** id → recorded parent path (`null` = unknown). */
  readonly exclude: ReadonlyMap<string, PathKey | null>;
  /** Shift-range layer (rangeMode "replace-layer"). */
  readonly range?: SelectionRangeLayer;
  /**
   * Addition to §7.1. Set by `onQueryChange` in `follow` mode when exclude ids survive a scope
   * change: an exclude id may no longer match the scope, so `count` may under-count and is at best
   * "approximate" (§8.4.6, E-52). Cleared when the exclude set is emptied.
   */
  readonly exceptionsUnverified?: true;
}

/** Group or header checkbox state (master plan §7.1). */
export type TriState = "all" | "partial" | "none";

/** What happens to a selection when a query facet changes (master plan D-11, §8.4.5). */
export type SelectionQueryMode = "follow" | "narrow" | "clear" | "clear-if-described";

/** Facets that carry a per-facet `onQueryChange` mode (master plan §7.1). */
export type SelectionPolicyFacet = "filter" | "search" | "params" | "groupBy";

/** Per-grid selection behaviour (master plan §7.1, D-11, D-12, OD-1, OD-2, OD-11). */
export interface SelectionPolicy {
  /**
   * One mode for every facet, or per facet. Default "narrow". Reference Items page: "follow".
   * Finance pane: `{ filter: "clear", params: "clear", search: "clear-if-described", groupBy: "narrow" }`.
   * A facet missing from the map uses "narrow".
   */
  readonly onQueryChange:
    | SelectionQueryMode
    | Partial<Record<SelectionPolicyFacet, SelectionQueryMode>>;
  /** Default "toggle-to-target" (prototype). Finance pane: "replace-layer" (OD-2). */
  readonly rangeMode: "toggle-to-target" | "replace-layer";
  /** Clicking a group whose checkbox shows "partial". Default "select". Finance pane: "invert-stored" (OD-11). */
  readonly groupToggleFromPartial: "select" | "invert-stored";
}

/**
 * The part of a group-tree node `Sel` reads (master plan §7.2 `GroupNode`). P4's full `GroupNode`
 * is assignable to it.
 */
export interface SelectionGroupNode {
  readonly pathKey: PathKey;
  /** Leaf rows under the node; null = the server did not report. */
  readonly rowCount: number | null;
  /** The data generation `rowCount` was read at. */
  readonly dataVersion: number;
}

/** A resolved Shift-range, as given to `Sel.applyRange` (master plan §7.1, §7.5). */
export interface SelectionRangeInput {
  readonly anchorId: string;
  readonly anchorQueryKey: string;
  readonly ids: readonly { readonly id: string; readonly parent: PathKey | null }[];
  readonly targetState: boolean;
}

/** What `onQueryChange` dropped; "range" only commits the layer and never changes membership. */
export type SelectionDroppedPart = "base" | "rules" | "range" | "ids";

/** Result of `Sel.onQueryChange` (master plan §7.1). */
export interface SelectionQueryChangeResult<TRow> {
  readonly selection: Selection<TRow>;
  /** Non-empty base/rules/ids drops mean the store emits `selection:narrowed` (or cleared). */
  readonly dropped: readonly SelectionDroppedPart[];
}

/** JSON form of a selection, without its scope (the view owns the scope) and without the range layer. */
export interface SerializedSelection {
  readonly version: 1;
  readonly base: "none" | "all";
  readonly groupBy: readonly string[];
  readonly rules: readonly {
    readonly path: string;
    readonly mode: "all" | "none";
    readonly count: number | null;
    readonly dataVersion: number;
  }[];
  readonly include: readonly (readonly [string, string | null])[];
  readonly exclude: readonly (readonly [string, string | null])[];
  readonly exceptionsUnverified?: true;
}

/** The JSON form of "nothing selected". */
export const EMPTY_SELECTION_STATE: SerializedSelection = {
  version: 1,
  base: "none",
  groupBy: [],
  rules: [],
  include: [],
  exclude: [],
};

/** Result of `unionSelections` (master plan §7.1, §8.4.9). */
export type SelectionUnion<TRow> =
  | { readonly kind: "empty" }
  | {
      readonly kind: "filter";
      readonly expr: FilterExpr<TRow>;
      readonly computedColumns: readonly ComputedColumnRequest[];
      readonly params: Readonly<Record<string, JsonValue>>;
    }
  | { readonly kind: "ids"; readonly ids: readonly string[] }
  | { readonly kind: "requires-materialisation" };

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

const EMPTY_RULES: ReadonlyMap<PathKey, GroupRule> = /* @__PURE__ */ new Map();
const EMPTY_IDS: ReadonlyMap<string, PathKey | null> = /* @__PURE__ */ new Map();

interface Parts<TRow> {
  base: "none" | "all";
  scope: QueryScope<TRow>;
  groupBy: readonly string[];
  rules: ReadonlyMap<PathKey, GroupRule>;
  include: ReadonlyMap<string, PathKey | null>;
  exclude: ReadonlyMap<string, PathKey | null>;
  range: SelectionRangeLayer | undefined;
  exceptionsUnverified: boolean;
}

const partsOf = <TRow>(s: Selection<TRow>): Parts<TRow> => ({
  base: s.base,
  scope: s.scope,
  groupBy: s.groupBy,
  rules: s.rules,
  include: s.include,
  exclude: s.exclude,
  range: s.range,
  exceptionsUnverified: s.exceptionsUnverified === true,
});

const build = <TRow>(p: Parts<TRow>): Selection<TRow> => {
  const base = {
    base: p.base,
    scope: p.scope,
    groupBy: p.groupBy,
    rules: p.rules.size === 0 ? EMPTY_RULES : p.rules,
    include: p.include.size === 0 ? EMPTY_IDS : p.include,
    exclude: p.exclude.size === 0 ? EMPTY_IDS : p.exclude,
  };
  const unverified = p.exceptionsUnverified && p.exclude.size > 0;
  if (p.range && unverified) return { ...base, range: p.range, exceptionsUnverified: true };
  if (p.range) return { ...base, range: p.range };
  if (unverified) return { ...base, exceptionsUnverified: true };
  return base;
};

const ruleAtOrAbove = (
  rules: ReadonlyMap<PathKey, GroupRule>,
  key: PathKey,
): GroupRule | undefined => {
  if (rules.size === 0) return undefined;
  for (const k of ancestorOrSelfKeys(key)) {
    const rule = rules.get(k);
    if (rule) return rule;
  }
  return undefined;
};

const modeAt = (
  base: "none" | "all",
  rules: ReadonlyMap<PathKey, GroupRule>,
  key: PathKey | null,
): "none" | "all" => (key === null ? base : (ruleAtOrAbove(rules, key)?.mode ?? base));

/**
 * Sets one id's state on mutable maps. With an unknown parent (`null`) while rules exist, the
 * effective rule mode cannot be known, so an explicit entry is always written: this keeps INV-6
 * (the toggle changes exactly that id) at the cost of a possibly redundant entry (count precision
 * drops to "approximate").
 */
const setIdInto = (
  base: "none" | "all",
  rules: ReadonlyMap<PathKey, GroupRule>,
  include: Map<string, PathKey | null>,
  exclude: Map<string, PathKey | null>,
  id: string,
  parent: PathKey | null,
  on: boolean,
): void => {
  include.delete(id);
  exclude.delete(id);
  const known = parent !== null || rules.size === 0;
  const mode = modeAt(base, rules, parent);
  if (on && (!known || mode === "none")) include.set(id, parent);
  if (!on && (!known || mode === "all")) exclude.set(id, parent);
};

const sortedKeys = <K extends string>(map: ReadonlyMap<K, unknown>): K[] => [...map.keys()].sort();

// FilterExpr construction with constant folding (`true`/`false` stand for the empty and/or).
type Expr<TRow> = FilterExpr<TRow> | boolean;

const andX = <TRow>(...parts: readonly Expr<TRow>[]): Expr<TRow> => {
  const children: FilterExpr<TRow>[] = [];
  for (const part of parts) {
    if (part === false) return false;
    if (part !== true) children.push(part);
  }
  if (children.length === 0) return true;
  return children.length === 1 ? (children[0] as FilterExpr<TRow>) : { kind: "and", children };
};

const orX = <TRow>(...parts: readonly Expr<TRow>[]): Expr<TRow> => {
  const children: FilterExpr<TRow>[] = [];
  for (const part of parts) {
    if (part === true) return true;
    if (part !== false) children.push(part);
  }
  if (children.length === 0) return false;
  return children.length === 1 ? (children[0] as FilterExpr<TRow>) : { kind: "or", children };
};

const notX = <TRow>(part: Expr<TRow>): Expr<TRow> =>
  typeof part === "boolean"
    ? !part
    : part.kind === "not"
      ? part.child
      : { kind: "not", child: part };

const toFilterExpr = <TRow>(part: Expr<TRow>): FilterExpr<TRow> =>
  part === true ? { kind: "and", children: [] } : part === false ? { kind: "false" } : part;

const pathPredicates = <TRow>(path: GroupPath, fromDepth: number): Expr<TRow> =>
  andX<TRow>(
    ...path.slice(fromDepth).map(
      (part): FilterExpr<TRow> => ({
        kind: "predicate",
        predicate: { field: part.field as Field<TRow>, op: "eq", value: part.value },
      }),
    ),
  );

/**
 * Lowers a quick search to `or(contains(field, text))` over its fields, as the grid lowers the
 * "search" filter slot (master plan §7.11). An empty text means no search; no fields with a text
 * matches nothing.
 */
const lowerSearch = <TRow>(search: SearchSpec | undefined): Expr<TRow> => {
  if (!search || search.text === "") return true;
  return orX<TRow>(
    ...search.fields.map(
      (field): FilterExpr<TRow> => ({
        kind: "predicate",
        predicate: { field: field as Field<TRow>, op: "contains", value: search.text },
      }),
    ),
  );
};

const scopeExpr = <TRow>(scope: QueryScope<TRow>): Expr<TRow> =>
  andX(scope.filter ?? true, lowerSearch<TRow>(scope.search));

const facetMode = (policy: SelectionPolicy, facet: SelectionPolicyFacet): SelectionQueryMode =>
  typeof policy.onQueryChange === "string"
    ? policy.onQueryChange
    : (policy.onQueryChange[facet] ?? "narrow");

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

export const isEmptySelection = <TRow>(s: Selection<TRow>): boolean =>
  s.base === "none" && s.rules.size === 0 && s.include.size === 0;

// ---------------------------------------------------------------------------------------------
// Sel.* (master plan §7.1)
// ---------------------------------------------------------------------------------------------

/** Nothing selected under `scope` and `groupBy` (master plan §7.1). */
export const empty = <TRow>(scope: QueryScope<TRow>, groupBy: readonly string[]): Selection<TRow> => ({
  base: "none",
  scope,
  groupBy,
  rules: EMPTY_RULES,
  include: EMPTY_IDS,
  exclude: EMPTY_IDS,
});

/**
 * An ids-only selection (`base: "none"`, no rules). Parent paths are unknown (`null`); the grid fills
 * them in on `api.setSelection`. Addition to §7.1.
 */
export const fromIds = <TRow>(
  ids: Iterable<string>,
  scope: QueryScope<TRow> = {},
  groupBy: readonly string[] = [],
): Selection<TRow> => {
  const include = new Map<string, PathKey | null>();
  for (const id of ids) include.set(id, null);
  return { ...empty(scope, groupBy), include };
};

/** `base: "all"`; rules, ids and the range layer cleared. O(1): shares the empty maps (PF-SELECTALL-1M). */
export const selectAll = <TRow>(s: Selection<TRow>): Selection<TRow> => ({
  base: "all",
  scope: s.scope,
  groupBy: s.groupBy,
  rules: EMPTY_RULES,
  include: EMPTY_IDS,
  exclude: EMPTY_IDS,
});

/** Nothing selected; keeps scope and groupBy. O(1). */
export const clear = <TRow>(s: Selection<TRow>): Selection<TRow> => empty(s.scope, s.groupBy);

/**
 * Sets one row to `on` (master plan §7.1, §8.4.1). Writes an id entry only where it differs from
 * the effective rule mode at `parent` (I3), so it never inverts any other row (INV-6).
 * The caller passes rows in the current scope, or `parent: null` for a non-resident id. Any
 * non-range mutation commits (drops) the range layer.
 */
export const toggleRow = <TRow>(
  s: Selection<TRow>,
  id: string,
  parent: PathKey | null,
  on: boolean,
): Selection<TRow> => {
  const include = new Map(s.include);
  const exclude = new Map(s.exclude);
  setIdInto(s.base, s.rules, include, exclude, id, parent, on);
  return build({ ...partsOf(s), include, exclude, range: undefined });
};

/**
 * Whole-group toggle (master plan §7.1, §8.4.3). Applies I1 (drops rules strictly under the node
 * and id entries recorded at or under it) and I2 (no rule equal to the parent's effective mode).
 * The root path is not a group: `"all"` → `selectAll`, `"none"` → `clear`. Ids with a `null`
 * recorded path cannot be pruned and keep their state.
 */
export const setGroup = <TRow>(
  s: Selection<TRow>,
  node: SelectionGroupNode,
  mode: "all" | "none",
): Selection<TRow> => {
  const key = node.pathKey;
  if (key === ROOT_PATH_KEY) return mode === "all" ? selectAll(s) : clear(s);
  const rules = new Map<PathKey, GroupRule>();
  for (const [k, rule] of s.rules) if (!isSameOrAncestorKey(key, k)) rules.set(k, rule);
  const prune = (ids: ReadonlyMap<string, PathKey | null>): Map<string, PathKey | null> => {
    const out = new Map<string, PathKey | null>();
    for (const [id, path] of ids)
      if (path === null || !isSameOrAncestorKey(key, path)) out.set(id, path);
    return out;
  };
  const parentMode = modeAt(s.base, rules, key);
  if (mode !== parentMode) {
    rules.set(key, {
      path: decodePathKey(key),
      mode,
      count: node.rowCount,
      dataVersion: node.dataVersion,
    });
  }
  return build({
    ...partsOf(s),
    rules,
    include: prune(s.include),
    exclude: prune(s.exclude),
    range: undefined,
  });
};

/**
 * Applies a resolved Shift-range (master plan §7.1, §8.4.4, D-12).
 * - `toggle-to-target`: every id set to `targetState`; no layer is kept.
 * - `replace-layer`: if the current layer has the same anchor and anchor query key, it is undone
 *   first (owned ids restored to their prior entries); then every id is set to `targetState` and
 *   becomes the new layer. Selections outside the layer are untouched.
 */
export const applyRange = <TRow>(
  s: Selection<TRow>,
  range: SelectionRangeInput,
  mode: SelectionPolicy["rangeMode"],
): Selection<TRow> => {
  const include = new Map(s.include);
  const exclude = new Map(s.exclude);
  if (mode === "toggle-to-target") {
    for (const { id, parent } of range.ids) {
      setIdInto(s.base, s.rules, include, exclude, id, parent, range.targetState);
    }
    return build({ ...partsOf(s), include, exclude, range: undefined });
  }
  const previous = s.range;
  if (
    previous &&
    previous.anchorId === range.anchorId &&
    previous.anchorQueryKey === range.anchorQueryKey
  ) {
    for (const id of previous.ownedIds) {
      include.delete(id);
      exclude.delete(id);
      const prior = previous.prior.get(id);
      if (prior) (prior.kind === "include" ? include : exclude).set(id, prior.path);
    }
  }
  const ownedIds = new Set<string>();
  const prior = new Map<string, SelectionIdEntry>();
  for (const { id, parent } of range.ids) {
    if (ownedIds.has(id)) continue;
    ownedIds.add(id);
    if (include.has(id)) prior.set(id, { kind: "include", path: include.get(id) ?? null });
    else if (exclude.has(id)) prior.set(id, { kind: "exclude", path: exclude.get(id) ?? null });
    setIdInto(s.base, s.rules, include, exclude, id, parent, range.targetState);
  }
  return build({
    ...partsOf(s),
    include,
    exclude,
    range: {
      anchorId: range.anchorId,
      anchorQueryKey: range.anchorQueryKey,
      ownedIds,
      prior,
    },
  });
};

/**
 * Effective state of a row (master plan §7.1): id exception → deepest rule at/above `parent` →
 * base. The row is assumed to be in `s.scope` (I4). With `parent: null` rules are not consulted.
 */
export const isSelected = <TRow>(s: Selection<TRow>, id: string, parent: PathKey | null): boolean => {
  if (s.exclude.has(id)) return false;
  if (s.include.has(id)) return true;
  return modeAt(s.base, s.rules, parent) === "all";
};

/** Mode of the deepest rule at or above `path`, else base (the "stored" mode of a group, §8.4.3). */
const effectiveMode = <TRow>(s: Selection<TRow>, path: PathKey): "all" | "none" =>
  modeAt(s.base, s.rules, path);

/**
 * Group (or, at the root key, header) checkbox state (master plan §7.1, §8.4.2). The effective
 * mode at `path` unless a rule strictly under it, or an id entry at/under it that differs, makes it
 * "partial". Never "all" from descendants alone. Ids with a `null` recorded path count only at the
 * root (the header).
 */
export const triState = <TRow>(s: Selection<TRow>, path: PathKey): TriState => {
  const mode = modeAt(s.base, s.rules, path);
  for (const k of s.rules.keys()) if (isAncestorKey(path, k)) return "partial";
  const under = (p: PathKey | null): boolean =>
    p === null ? path === ROOT_PATH_KEY : isSameOrAncestorKey(path, p);
  const differing = mode === "all" ? s.exclude : s.include;
  for (const p of differing.values()) if (under(p)) return "partial";
  return mode;
};

/**
 * Header checkbox (master plan §8.4.2, E-64): tri-state at the root, disabled when the scope is
 * known to match 0 rows. `total: null` (unknown) keeps it enabled.
 */
const headerState = <TRow>(
  s: Selection<TRow>,
  total: number | null,
): { readonly state: TriState; readonly disabled: boolean } => ({
  state: triState(s, ROOT_PATH_KEY),
  disabled: total === 0,
});

/**
 * The mode a group checkbox click applies (master plan §8.4.3, OD-11, E-166):
 * - "select": "none" if the group shows "all", else "all" (a "partial" group becomes all-selected);
 * - "invert-stored": the opposite of the group's stored effective mode (a partial "all" group is deselected).
 */
export const groupToggleTarget = <TRow>(
  s: Selection<TRow>,
  path: PathKey,
  behaviour: SelectionPolicy["groupToggleFromPartial"],
): "all" | "none" => {
  if (behaviour === "select") return triState(s, path) === "all" ? "none" : "all";
  return effectiveMode(s, path) === "all" ? "none" : "all";
};

/**
 * Selected-row count with precision (master plan §7.1, INV-7):
 *   value = (base==="all" ? total : 0) + Σ rules (mode==="all" ? +count : −count) + |include| − |exclude|
 * (clamped at 0). Precision:
 * - "unknown" when base is "all" and `total` is unknown;
 * - "exact" only when `total` (if used) and every rule count are known and read at `totalVersion`,
 *   the exclude ids are verified against the scope (`exceptionsUnverified` unset), and every id
 *   entry provably inverts its effective mode (I3): a known path under "all" for an exclude id (an
 *   unknown path may lie outside the scope), under "none" for an include id when base or rules
 *   could also select it;
 * - else "approximate".
 */
export const count = <TRow>(
  s: Selection<TRow>,
  total: number | null,
  totalVersion: number,
): { readonly value: number; readonly precision: Precision } => {
  let value = s.base === "all" ? (total ?? 0) : 0;
  let exact = !(s.base === "all" && total === null) && s.exceptionsUnverified !== true;
  for (const rule of s.rules.values()) {
    if (rule.count === null) exact = false;
    else value += rule.mode === "all" ? rule.count : -rule.count;
    if (rule.dataVersion !== totalVersion) exact = false;
  }
  value += s.include.size - s.exclude.size;
  // Every id entry must be verifiably counted once: a known path whose effective mode it inverts.
  if (exact) {
    for (const p of s.exclude.values()) {
      if (p === null || modeAt(s.base, s.rules, p) !== "all") {
        exact = false;
        break;
      }
    }
  }
  if (exact && (s.rules.size > 0 || s.base === "all")) {
    for (const p of s.include.values()) {
      if (p === null || modeAt(s.base, s.rules, p) !== "none") {
        exact = false;
        break;
      }
    }
  }
  const precision: Precision =
    s.base === "all" && total === null ? "unknown" : exact ? "exact" : "approximate";
  return { value: Math.max(0, value), precision };
};

/**
 * Server filter for exactly the selected rows (master plan §7.1, INV-6):
 *   sel = (S(scope) ∧ E(base, top(rules)) ∧ ¬ id∈exclude) ∨ id∈include
 *   E(m, R) = m==="all" ? ¬⋁_{r∈R}(P_r ∧ ¬E(r.mode, children(r))) : ⋁_{r∈R}(P_r ∧ E(r.mode, children(r)))
 * P_r = `eq` predicates on the keys r adds below its nearest ruled ancestor (`eq null` for null
 * keys). S(scope) = `scope.filter` ∧ lowered `scope.search`. Ids and rules are emitted in sorted
 * order, so equal selections give equal filters. Empty → `{ kind: "false" }`; "everything" is the
 * empty `and`. `params` are not part of the expression: send `scope.params` with it.
 */
export const toFilter = <TRow>(s: Selection<TRow>): SelectionFilter<TRow> => {
  const children = new Map<PathKey | undefined, PathKey[]>();
  for (const key of sortedKeys(s.rules)) {
    let parent: PathKey | undefined;
    for (const k of ancestorOrSelfKeys(key).slice(1)) {
      if (s.rules.has(k)) {
        parent = k;
        break;
      }
    }
    const list = children.get(parent);
    if (list) list.push(key);
    else children.set(parent, [key]);
  }
  const describe = (
    mode: "all" | "none",
    parent: PathKey | undefined,
    depth: number,
  ): Expr<TRow> => {
    const terms = (children.get(parent) ?? []).map((key) => {
      const rule = s.rules.get(key) as GroupRule;
      const inner = describe(rule.mode, key, rule.path.length);
      const p = pathPredicates<TRow>(rule.path, depth);
      return mode === "all" ? andX(p, notX(inner)) : andX(p, inner);
    });
    return mode === "all" ? notX(orX(...terms)) : orX(...terms);
  };
  const excludeIds = sortedKeys(s.exclude);
  const includeIds = sortedKeys(s.include);
  const described = andX<TRow>(
    scopeExpr(s.scope),
    describe(s.base, undefined, 0),
    excludeIds.length > 0 ? { kind: "not", child: { kind: "id-in", ids: excludeIds } } : true,
  );
  const expr = orX<TRow>(
    described,
    includeIds.length > 0 ? { kind: "id-in", ids: includeIds } : false,
  );
  if (expr === false) return { kind: "false" };
  return {
    kind: "expr",
    expr: toFilterExpr(expr),
    idsOnly: described === false,
    computedColumns: described === false ? [] : (s.scope.computedColumns ?? []),
  };
};

/** false iff base==="none" && rules.size===0: an ids-only selection is already explicit (master plan §7.1). */
export const needsMaterialisation = <TRow>(s: Selection<TRow>): boolean =>
  !(s.base === "none" && s.rules.size === 0);

/**
 * Pure policy for a canonical query change (master plan §7.1, §8.4.5, D-11), resolved per facet.
 *
 * - filter / search / params: the modes of the changed facets combine as the strongest one:
 *   `clear` (or `clear-if-described` on a filter-described selection) clears everything; else
 *   `narrow` drops base, rules, range and exclude ids and keeps include ids; else (`follow`, or
 *   `clear-if-described` on an ids-only selection) everything is kept under the new scope, and
 *   surviving exclude ids are marked unverified (count "approximate" until re-read, E-52).
 * - groupBy: `clear` clears everything. Every other mode never widens: with rules present it
 *   narrows (as above, E-151/E-176); then every id is re-pathed with `repath` (§8.4.4b). "pending"
 *   leaves a `null` path until `Sel.repathIds`.
 * - sort / computedColumns: the range layer is dropped (committed). aggregations: nothing.
 * The new selection always takes `next` and `nextGroupBy`. The range layer is dropped on any
 * row-query facet change, because its anchor query key can no longer match.
 */
export const onQueryChange = <TRow>(
  s: Selection<TRow>,
  changed: readonly QueryFacet[],
  next: QueryScope<TRow>,
  nextGroupBy: readonly string[],
  policy: SelectionPolicy,
  repath: (id: string, kind: "include" | "exclude") => PathKey | null | "pending",
): SelectionQueryChangeResult<TRow> => {
  const p = partsOf(s);
  const dropped = new Set<SelectionDroppedPart>();
  const dropRange = (): void => {
    if (p.range) dropped.add("range");
    p.range = undefined;
  };
  const narrow = (): void => {
    if (p.base === "all") dropped.add("base");
    if (p.rules.size > 0) dropped.add("rules");
    if (p.exclude.size > 0) dropped.add("ids");
    dropRange();
    p.base = "none";
    p.rules = EMPTY_RULES;
    p.exclude = EMPTY_IDS;
    p.exceptionsUnverified = false;
  };
  const clearAll = (): void => {
    narrow();
    if (p.include.size > 0) dropped.add("ids");
    p.include = EMPTY_IDS;
  };

  const scopeFacets = changed.filter(
    (f): f is "filter" | "search" | "params" => f === "filter" || f === "search" || f === "params",
  );
  if (scopeFacets.length > 0) {
    const modes = new Set(scopeFacets.map((f) => facetMode(policy, f)));
    if (modes.has("clear") || (modes.has("clear-if-described") && needsMaterialisation(s))) {
      clearAll();
    } else if (modes.has("narrow")) {
      narrow();
    } else {
      if (p.exclude.size > 0) p.exceptionsUnverified = true;
      dropRange();
    }
  }

  if (changed.includes("groupBy")) {
    if (facetMode(policy, "groupBy") === "clear") {
      clearAll();
    } else {
      if (p.rules.size > 0) narrow();
      dropRange();
      const repathAll = (
        ids: ReadonlyMap<string, PathKey | null>,
        kind: "include" | "exclude",
      ): ReadonlyMap<string, PathKey | null> => {
        if (ids.size === 0) return ids;
        const out = new Map<string, PathKey | null>();
        for (const id of ids.keys()) {
          const resolved = repath(id, kind);
          const path = resolved === "pending" ? null : resolved;
          if (kind === "exclude" && path !== null && modeAt(p.base, p.rules, path) === "none")
            continue;
          out.set(id, path);
        }
        return out;
      };
      p.include = repathAll(p.include, "include");
      p.exclude = repathAll(p.exclude, "exclude");
    }
  }

  if (changed.includes("sort") || changed.includes("computedColumns")) dropRange();

  p.scope = next;
  p.groupBy = nextGroupBy;
  const order: readonly SelectionDroppedPart[] = ["base", "rules", "range", "ids"];
  return { selection: build(p), dropped: order.filter((part) => dropped.has(part)) };
};

/** Re-reads rule counts from re-fetched nodes (master plan §7.1, E-68); never changes membership. */
export const refreshCounts = <TRow>(
  s: Selection<TRow>,
  nodes: Iterable<SelectionGroupNode>,
): Selection<TRow> => {
  let rules: Map<PathKey, GroupRule> | undefined;
  for (const node of nodes) {
    const rule = (rules ?? s.rules).get(node.pathKey);
    if (!rule || (rule.count === node.rowCount && rule.dataVersion === node.dataVersion)) continue;
    rules ??= new Map(s.rules);
    rules.set(node.pathKey, { ...rule, count: node.rowCount, dataVersion: node.dataVersion });
  }
  return rules ? build({ ...partsOf(s), rules }) : s;
};

/** Applies paths resolved by `aux:resolve-paths` (master plan §7.1, §8.4.4b); never changes membership. */
export const repathIds = <TRow>(
  s: Selection<TRow>,
  paths: ReadonlyMap<string, PathKey | null>,
): Selection<TRow> => {
  const include = new Map(s.include);
  const exclude = new Map(s.exclude);
  for (const [id, path] of paths) {
    if (include.has(id)) include.set(id, path);
    if (!exclude.has(id)) continue;
    // An exclude id that lands under "none" is redundant (unselected either way): dropped for I3.
    if (path !== null && modeAt(s.base, s.rules, path) === "none") exclude.delete(id);
    else exclude.set(id, path);
  }
  return build({ ...partsOf(s), include, exclude });
};

/**
 * Forgets ids removed by a `delete` patch (master plan §8.4.7, E-54, E-55): their include/exclude
 * entries go, so a reinserted id is unselected in an explicit selection and follows base/rules
 * otherwise. Addition to §7.1 (store helper). Commits the range layer.
 */
export const removeIds = <TRow>(s: Selection<TRow>, ids: Iterable<string>): Selection<TRow> => {
  const include = new Map(s.include);
  const exclude = new Map(s.exclude);
  for (const id of ids) {
    include.delete(id);
    exclude.delete(id);
  }
  return build({ ...partsOf(s), include, exclude, range: undefined });
};

/**
 * Drops include ids that `materialise` did not return (master plan §8.4.7, E-57) and reports them
 * for `selection:pruned`. Addition to §7.1 (store helper).
 */
const pruneMissing = <TRow>(
  s: Selection<TRow>,
  found: ReadonlySet<string>,
): { readonly selection: Selection<TRow>; readonly pruned: readonly string[] } => {
  const pruned = sortedKeys(s.include).filter((id) => !found.has(id));
  return { selection: pruned.length > 0 ? removeIds(s, pruned) : s, pruned };
};

/** JSON form (master plan §7.1). Scope and range layer are not serialised. */
export const serialize = <TRow>(s: Selection<TRow>): SerializedSelection => {
  const out: SerializedSelection = {
    version: 1,
    base: s.base,
    groupBy: [...s.groupBy],
    rules: sortedKeys(s.rules).map((key) => {
      const rule = s.rules.get(key) as GroupRule;
      return { path: key, mode: rule.mode, count: rule.count, dataVersion: rule.dataVersion };
    }),
    include: sortedKeys(s.include).map((id) => [id, s.include.get(id) ?? null] as const),
    exclude: sortedKeys(s.exclude).map((id) => [id, s.exclude.get(id) ?? null] as const),
  };
  return s.exceptionsUnverified ? { ...out, exceptionsUnverified: true } : out;
};

/** Parses a serialised selection under `scope` (master plan §7.1); malformed input → `validation`. */
export const deserialize = <TRow>(
  raw: SerializedSelection,
  scope: QueryScope<TRow>,
): AdapterResult<Selection<TRow>> => {
  const invalid = (why: string): AdapterResult<Selection<TRow>> =>
    err(gridError("validation", `Invalid serialised selection: ${why}.`));
  const value = raw as Partial<SerializedSelection> | null;
  if (typeof value !== "object" || value === null || value.version !== 1) return invalid("version");
  if (value.base !== "all" && value.base !== "none") return invalid("base");
  if (!Array.isArray(value.groupBy) || !value.groupBy.every((f) => typeof f === "string")) {
    return invalid("groupBy");
  }
  if (
    !Array.isArray(value.rules) ||
    !Array.isArray(value.include) ||
    !Array.isArray(value.exclude)
  ) {
    return invalid("rules/include/exclude");
  }
  const rules = new Map<PathKey, GroupRule>();
  try {
    for (const rule of value.rules) {
      if (rule.mode !== "all" && rule.mode !== "none") return invalid("rule mode");
      if (rule.count !== null && typeof rule.count !== "number") return invalid("rule count");
      if (typeof rule.dataVersion !== "number" || typeof rule.path !== "string") {
        return invalid("rule");
      }
      const key = rule.path as PathKey;
      rules.set(key, {
        path: decodePathKey(key),
        mode: rule.mode,
        count: rule.count,
        dataVersion: rule.dataVersion,
      });
    }
  } catch {
    return invalid("rule path");
  }
  const ids = (
    entries: readonly (readonly [string, string | null])[],
  ): Map<string, PathKey | null> | undefined => {
    const out = new Map<string, PathKey | null>();
    for (const entry of entries) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") return undefined;
      const path = entry[1];
      if (path !== null && typeof path !== "string") return undefined;
      out.set(entry[0], path as PathKey | null);
    }
    return out;
  };
  const include = ids(value.include);
  const exclude = ids(value.exclude);
  if (!include || !exclude) return invalid("ids");
  return ok(
    build({
      base: value.base,
      scope,
      groupBy: [...value.groupBy],
      rules,
      include,
      exclude,
      range: undefined,
      exceptionsUnverified: value.exceptionsUnverified === true,
    }),
  );
};

export const library: SelectionPolicy = /* @__PURE__ */ Object.freeze({
  onQueryChange: "narrow",
  rangeMode: "toggle-to-target",
  groupToggleFromPartial: "select",
});
const itemsPage: SelectionPolicy = /* @__PURE__ */ Object.freeze({
  onQueryChange: "follow",
  rangeMode: "toggle-to-target",
  groupToggleFromPartial: "select",
});
const financePane: SelectionPolicy = /* @__PURE__ */ Object.freeze({
  onQueryChange: /* @__PURE__ */ Object.freeze({
    filter: "clear",
    params: "clear",
    search: "clear-if-described",
    groupBy: "narrow",
  }),
  rangeMode: "replace-layer",
  groupToggleFromPartial: "invert-stored",
});

/**
 * The pure scoped selection algebra (master plan §7.1, D-10). Every function returns a new
 * `Selection` and never fetches. `none` and `setRow` are aliases of `empty` and `toggleRow`.
 */
export const Sel = {
  empty,
  none: empty,
  fromIds,
  selectAll,
  clear,
  toggleRow,
  setRow: toggleRow,
  setGroup,
  applyRange,
  isSelected,
  effectiveMode,
  triState,
  headerState,
  groupToggleTarget,
  count,
  toFilter,
  needsMaterialisation,
  onQueryChange,
  refreshCounts,
  repathIds,
  removeIds,
  pruneMissing,
  serialize,
  deserialize,
  /** Council-default policies (master plan §15 OD-1, OD-2, OD-11). */
  policies: /* @__PURE__ */ Object.freeze({ library, itemsPage, financePane }),
} as const;

/**
 * App-level union of two selections (master plan §7.1, §8.4.9). Empty selections never
 * contribute. Two ids-only selections union their ids. Two filter-described selections union to
 * `or(A, B)` when their `params` are equal (else `requires-materialisation`); computed columns
 * are unioned by id (a same-id column with a different definition → `requires-materialisation`).
 * A filter-described side with an ids-only side → `requires-materialisation` (E-59).
 */
export const unionSelections = <TRow>(
  a: Selection<TRow>,
  b: Selection<TRow>,
): SelectionUnion<TRow> => {
  const sides = [a, b].filter((s) => !isEmptySelection(s));
  if (sides.length === 0) return { kind: "empty" };
  const asIds = (s: Selection<TRow>): readonly string[] => sortedKeys(s.include);
  const asFilter = (s: Selection<TRow>): FilterExpr<TRow> => {
    const f = toFilter(s);
    return f.kind === "false" ? { kind: "false" } : f.expr;
  };
  if (sides.length === 1) {
    const only = sides[0] as Selection<TRow>;
    if (!needsMaterialisation(only)) return { kind: "ids", ids: asIds(only) };
    return {
      kind: "filter",
      expr: asFilter(only),
      computedColumns: only.scope.computedColumns ?? [],
      params: only.scope.params ?? {},
    };
  }
  const describedA = needsMaterialisation(a);
  const describedB = needsMaterialisation(b);
  if (!describedA && !describedB) {
    return { kind: "ids", ids: [...new Set([...asIds(a), ...asIds(b)])].sort() };
  }
  if (describedA !== describedB) return { kind: "requires-materialisation" };
  if (stableJson(a.scope.params ?? {}) !== stableJson(b.scope.params ?? {})) {
    return { kind: "requires-materialisation" };
  }
  const columns = new Map<string, ComputedColumnRequest>();
  for (const column of [...(a.scope.computedColumns ?? []), ...(b.scope.computedColumns ?? [])]) {
    const seen = columns.get(column.id);
    if (seen && stableJson(seen) !== stableJson(column))
      return { kind: "requires-materialisation" };
    columns.set(column.id, column);
  }
  return {
    kind: "filter",
    expr: toFilterExpr(orX(asFilter(a), asFilter(b))),
    computedColumns: [...columns.keys()]
      .sort()
      .map((id) => columns.get(id) as ComputedColumnRequest),
    params: a.scope.params ?? {},
  };
};
