// Scoped selection algebra `Sel.*` (master plan §7.1, D-10, D-11, D-12, §8.4, INV-6, INV-7).
//
// Pure: no grid, adapter, timer or fetch dependency. The grid (`selection-store.ts`) imports the
// functions it needs by name, so a consumer that never touches `Sel` does not bundle the rest.

import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { ComputedColumnRequest, FilterExpr, JsonValue, SearchSpec } from "../adapter/query";
import type { Precision, SelectionFilter } from "../adapter/selection-filter";
import type { Field } from "../columns/column-def";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { canonicalRepr } from "../grid/query-key";
import {
  ancestorOrSelfKeys,
  decodePathKey,
  encodePathKey,
  isAncestorKey,
  isSameOrAncestorKey,
  ROOT_PATH_KEY,
  type GroupPath,
  type PathKey,
} from "../group-tree/path-key";
import { canonicalFilterKey } from "../query/canonical-key";

// ---------------------------------------------------------------------------------------------
// Types (master plan §7.1)
// ---------------------------------------------------------------------------------------------

/** The universe a filter-described selection refers to. Captured from the canonical Query (master plan §7.1). */
export interface QueryScope<TRow> {
  /** AND of all non-transient and transient filter slots except "search". */
  readonly filter?: FilterExpr<TRow>;
  /**
   * Reserved. The grid does not set it, and only a list of ids can be selected with it: what a server
   * calls a search is no filter that the grid could write down (`Sel.toFilter` refuses it).
   */
  readonly search?: SearchSpec;
  /** Reserved, like `search`. */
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
 * - I3 a gesture writes include ids only where the effective rule mode is "none", exclude ids only
 *   where "all" (for ids with a known, non-null path). An entry stays when its row moves to another
 *   group, where it may say nothing: a row that comes back is what the user made it;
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
  /** Only while a saved one is restored: see {@link SerializedSelection.source}. */
  source?: string | undefined;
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
  readonly ids: readonly SelectionIdRef[];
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

/** JSON form of a selection, without the range layer. */
export interface SerializedSelection {
  readonly version: 1;
  /**
   * The query a select-all or whole groups were selected in: under any other they are other rows, and
   * are not restored. Absent for a list of ids, which is valid everywhere (I4).
   */
  readonly scope?: QueryScope<unknown>;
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
  /**
   * The data that a select-all or whole groups were selected in (`Adapter.sourceId`). Over any other,
   * or when it is not known, they are not restored: they would be other rows.
   */
  readonly source?: string;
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
    }
  | { readonly kind: "ids"; readonly ids: readonly string[] }
  | { readonly kind: "requires-materialisation" };

// ---------------------------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------------------------

const EMPTY_RULES: ReadonlyMap<PathKey, GroupRule> = /* @__PURE__ */ new Map();
const EMPTY_IDS: ReadonlyMap<string, PathKey | null> = /* @__PURE__ */ new Map();

/** A selection under construction: `build` leaves out the members that say nothing. */
type Draft<TRow> = Omit<Selection<TRow>, "range" | "exceptionsUnverified"> & {
  readonly range?: SelectionRangeLayer | undefined;
  readonly exceptionsUnverified?: boolean | undefined;
};

const build = <TRow>({ range, exceptionsUnverified, ...parts }: Draft<TRow>): Selection<TRow> => {
  // Nothing but ids is selected: there is nothing left to except from.
  const exclude = parts.base === "none" && parts.rules.size === 0 ? EMPTY_IDS : parts.exclude;
  return {
    ...parts,
    exclude,
    ...(range && { range }),
    ...(exceptionsUnverified && exclude.size > 0 && { exceptionsUnverified: true }),
  };
};

/** The mode of the deepest rule at or above `key`, else the base. */
const modeAt = (
  { base, rules }: Pick<Selection<never>, "base" | "rules">,
  key: PathKey | null,
): "none" | "all" => {
  if (key === null || rules.size === 0) return base;
  const at = ancestorOrSelfKeys(key).find((k) => rules.has(k));
  return at === undefined ? base : rules.get(at)!.mode;
};

/**
 * Sets one id's state on mutable maps. With an unknown parent (`null`) while rules exist, the
 * effective rule mode cannot be known, so an explicit entry is always written: this keeps INV-6
 * (the toggle changes exactly that id) at the cost of a possibly redundant entry (count precision
 * drops to "approximate"). The same goes for selecting a row that may not match the scope.
 */
const setIdInto = (
  s: Pick<Selection<never>, "base" | "rules">,
  { include, exclude }: MutableIds,
  { id, parent, unsure }: SelectionIdRef,
  on: boolean,
): void => {
  include.delete(id);
  exclude.delete(id);
  const known = (parent !== null || s.rules.size === 0) && !(on && unsure);
  if (!known || (modeAt(s, parent) === "all") !== on) (on ? include : exclude).set(id, parent);
};

type MutableIds = Record<"include" | "exclude", Map<string, PathKey | null>>;

/** `s` with its id entries edited by `change`, which also commits the range layer unless told not to. */
const editIds = <TRow>(
  s: Selection<TRow>,
  change: (ids: MutableIds) => void,
  range?: SelectionRangeLayer,
): Selection<TRow> => {
  const ids = { include: new Map(s.include), exclude: new Map(s.exclude) };
  change(ids);
  return build({ ...s, ...ids, range });
};

/** The range layer of `s` with another memory of what was before it. */
const withPrior = <TRow>(
  { range }: Selection<TRow>,
  change: (own: readonly [string, SelectionIdEntry]) => (readonly [string, SelectionIdEntry])[],
): SelectionRangeLayer | undefined =>
  range && { ...range, prior: new Map([...range.prior].flatMap(change)) };

const sortedKeys = <K extends string>(map: ReadonlyMap<K, unknown>): K[] => [...map.keys()].sort();

// FilterExpr construction with constant folding (`true`/`false` stand for the empty and/or).
type Expr<TRow> = FilterExpr<TRow> | boolean;

/** `and` drops `true` and stops at `false`; `or` is its mirror image. */
const join =
  (kind: "and" | "or") =>
  <TRow>(parts: readonly Expr<TRow>[]): Expr<TRow> => {
    const neutral = kind === "and";
    if (parts.includes(!neutral)) return !neutral;
    const children = parts.filter((part): part is FilterExpr<TRow> => typeof part !== "boolean");
    return children.length > 1 ? { kind, children } : (children[0] ?? neutral);
  };
const andX = /* @__PURE__ */ join("and");
const orX = /* @__PURE__ */ join("or");

const notX = <TRow>(part: Expr<TRow>): Expr<TRow> =>
  typeof part === "boolean"
    ? !part
    : part.kind === "not"
      ? part.child
      : { kind: "not", child: part };

const toFilterExpr = <TRow>(part: Expr<TRow>): FilterExpr<TRow> =>
  part === true ? { kind: "and", children: [] } : part === false ? { kind: "false" } : part;

const predicate = <TRow>(field: string, op: "eq", value: unknown): FilterExpr<TRow> => ({
  kind: "predicate",
  predicate: { field: field as Field<TRow>, op, value },
});

/** A search without a text and params without a key are none. */
const hasReserved = <TRow>({ search, params }: QueryScope<TRow>): boolean =>
  !!search?.text.trim() || Object.keys(params ?? {}).length > 0;

/** Whole groups or a select-all under a search or params: which rows those are cannot be said yet. */
export const isReserved = <TRow>(s: Selection<TRow>): boolean =>
  needsMaterialisation(s) && hasReserved(s.scope);

const facetMode = (policy: SelectionPolicy, facet: SelectionPolicyFacet): SelectionQueryMode =>
  typeof policy.onQueryChange === "string"
    ? policy.onQueryChange
    : (policy.onQueryChange[facet] ?? "narrow");

export const isEmptySelection = <TRow>(s: Selection<TRow>): boolean =>
  s.base === "none" && s.rules.size === 0 && s.include.size === 0;

// ---------------------------------------------------------------------------------------------
// Sel.* (master plan §7.1)
// ---------------------------------------------------------------------------------------------

/** Nothing selected under `scope` and `groupBy` (master plan §7.1). */
export const empty = <TRow>(
  scope: QueryScope<TRow>,
  groupBy: readonly string[],
): Selection<TRow> => ({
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

/** Nothing selected, in no particular scope. */
export const nothingSelected = <TRow>(): Selection<TRow> => NOTHING as Selection<TRow>;
const NOTHING: Selection<unknown> = /* @__PURE__ */ empty<unknown>({}, []);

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

/** An id with the path of its parent (`null` = unknown, e.g. a non-resident id). */
export interface SelectionIdRef {
  readonly id: string;
  readonly parent: PathKey | null;
  /**
   * The row may not match the scope. To select it, its id is always recorded, so that it is selected
   * in any case (INV-6); when it is deselected, the count is no longer exact.
   */
  readonly unsure?: boolean;
}

/**
 * Sets rows to `on` (master plan §7.1, §8.4.1). Writes an id entry only where it differs from the
 * effective rule mode at `parent` (I3), so it never inverts any other row (INV-6). Pass
 * rows in the current scope, or `parent: null` for a non-resident id; one that may not match the
 * scope is `unsure`. Any non-range mutation commits (drops) the range layer.
 */
export const setIds = <TRow>(
  s: Selection<TRow>,
  ids: Iterable<SelectionIdRef>,
  on: boolean,
): Selection<TRow> => {
  let { exceptionsUnverified } = s;
  const next = editIds(s, (into) => {
    for (const ref of ids) {
      setIdInto(s, into, ref, on);
      if (!on && ref.unsure) exceptionsUnverified = true;
    }
  });
  return exceptionsUnverified ? build({ ...next, exceptionsUnverified }) : next;
};

/** {@link setIds} for one row. */
export const toggleRow = <TRow>(
  s: Selection<TRow>,
  id: string,
  parent: PathKey | null,
  on: boolean,
): Selection<TRow> => setIds(s, [{ id, parent }], on);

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
  const parentMode = modeAt({ base: s.base, rules }, key);
  if (mode !== parentMode) {
    rules.set(key, {
      path: decodePathKey(key),
      mode,
      count: node.rowCount,
      dataVersion: node.dataVersion,
    });
  }
  return build({
    ...s,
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
  if (mode === "toggle-to-target") return setIds(s, range.ids, range.targetState);
  const include = new Map(s.include);
  const exclude = new Map(s.exclude);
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
  for (const ref of range.ids) {
    const { id } = ref;
    if (ownedIds.has(id)) continue;
    ownedIds.add(id);
    if (include.has(id)) prior.set(id, { kind: "include", path: include.get(id) ?? null });
    else if (exclude.has(id)) prior.set(id, { kind: "exclude", path: exclude.get(id) ?? null });
    setIdInto(s, { include, exclude }, ref, range.targetState);
  }
  return build({
    ...s,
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
export const isSelected = <TRow>(s: Selection<TRow>, id: string, parent: PathKey | null): boolean =>
  s.include.has(id) || (!s.exclude.has(id) && modeAt(s, parent) === "all");

/** Mode of the deepest rule at or above `path`, else base (the "stored" mode of a group, §8.4.3). */
const effectiveMode = <TRow>(s: Selection<TRow>, path: PathKey): "all" | "none" => modeAt(s, path);

/**
 * Group (or, at the root key, header) checkbox state (master plan §7.1, §8.4.2). The effective
 * mode at `path` unless a rule strictly under it, or an id entry at/under it that differs, makes it
 * "partial". Never "all" from descendants alone. Ids with a `null` recorded path count only at the
 * root (the header).
 */
export const triState = <TRow>(s: Selection<TRow>, path: PathKey): TriState => {
  const mode = modeAt(s, path);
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
 *   entry is provably counted once: a known path for an exclude id (an unknown one may lie outside
 *   the scope; under "none" it subtracts nothing), and one under "none" for an include id when base
 *   or rules could also select it;
 * - else "approximate".
 */
export const count = <TRow>(
  s: Selection<TRow>,
  total: number | null,
  totalVersion: number,
): { readonly value: number; readonly precision: Precision } => {
  const unknown = s.base === "all" && total === null;
  let value = s.base === "all" ? (total ?? 0) : 0;
  let exact = !s.exceptionsUnverified;
  for (const { mode, count: rows, dataVersion } of s.rules.values()) {
    value += mode === "all" ? (rows ?? 0) : -(rows ?? 0);
    if (rows === null || dataVersion !== totalVersion) exact = false;
  }
  for (const p of s.exclude.values()) {
    if (p === null) exact = false;
    else if (modeAt(s, p) === "none") continue; // its row left the ticked group
    value -= 1;
  }
  value += s.include.size;
  if (exact && needsMaterialisation(s)) {
    exact = [...s.include.values()].every((p) => p !== null && modeAt(s, p) === "none");
  }
  return {
    value: Math.max(0, value),
    precision: unknown ? "unknown" : exact ? "exact" : "approximate",
  };
};

/**
 * Server filter for exactly the selected rows (master plan §7.1, INV-6):
 *   sel = (S(scope) ∧ E(base, top(rules)) ∧ ¬ id∈exclude) ∨ id∈include
 *   E(m, R) = m==="all" ? ¬⋁_{r∈R}(P_r ∧ ¬E(r.mode, children(r))) : ⋁_{r∈R}(P_r ∧ E(r.mode, children(r)))
 * P_r = `eq` predicates on the keys r adds below its nearest ruled ancestor (`eq null` for null
 * keys). S(scope) = `scope.filter`. Ids and rules are emitted in sorted order, so equal selections give
 * equal filters. Empty → `{ kind: "false" }`; "everything" is the empty `and`. Throws for a select-all or
 * a group under `scope.search` or `scope.params`: they are reserved.
 */
export const toFilter = <TRow>(s: Selection<TRow>): SelectionFilter<TRow> => {
  if (isReserved(s)) throw new TypeError("A selection cannot carry a search or params yet.");
  // Sorted, a group is followed by everything under it.
  const keys = sortedKeys(s.rules);
  let next = 0;
  const describe = (mode: "all" | "none", parent: PathKey, depth: number): Expr<TRow> => {
    const terms: Expr<TRow>[] = [];
    while (next < keys.length && isSameOrAncestorKey(parent, keys[next]!)) {
      const key = keys[next]!;
      next += 1;
      const rule = s.rules.get(key)!;
      const inner = describe(rule.mode, key, rule.path.length);
      const own = rule.path.slice(depth).map((p) => predicate<TRow>(p.field, "eq", p.value));
      terms.push(andX([...own, mode === "all" ? notX(inner) : inner]));
    }
    return mode === "all" ? notX(orX(terms)) : orX(terms);
  };
  const excludeIds = sortedKeys(s.exclude);
  const includeIds = sortedKeys(s.include);
  const described = andX<TRow>([
    s.scope.filter ?? true,
    describe(s.base, ROOT_PATH_KEY, 0),
    excludeIds.length > 0 ? { kind: "not", child: { kind: "id-in", ids: excludeIds } } : true,
  ]);
  const expr = orX<TRow>([
    described,
    includeIds.length > 0 ? { kind: "id-in", ids: includeIds } : false,
  ]);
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
  let p: Draft<TRow> = s;
  const narrow = (): void => {
    p = { ...p, base: "none", rules: EMPTY_RULES, exclude: EMPTY_IDS, range: undefined };
  };
  const clearAll = (): void => {
    narrow();
    p = { ...p, include: EMPTY_IDS };
  };

  const modes = new Set(
    (["filter", "search", "params"] as const)
      .filter((facet) => changed.includes(facet))
      .map((facet) => facetMode(policy, facet)),
  );
  if (modes.has("clear") || (modes.has("clear-if-described") && needsMaterialisation(s))) {
    clearAll();
  } else if (modes.has("narrow")) narrow();
  else if (modes.size > 0) p = { ...p, exceptionsUnverified: true };

  if (changed.includes("groupBy")) {
    if (facetMode(policy, "groupBy") === "clear") clearAll();
    else {
      if (p.rules.size > 0) narrow();
      const repathAll = (kind: "include" | "exclude"): ReadonlyMap<string, PathKey | null> =>
        new Map(
          [...p[kind].keys()].map((id) => {
            const path = repath(id, kind);
            return [id, path === "pending" ? null : path];
          }),
        );
      p = { ...p, include: repathAll("include"), exclude: repathAll("exclude") };
    }
  }

  if (changed.some((facet) => facet !== "aggregations")) p = { ...p, range: undefined };

  const dropped: SelectionDroppedPart[] = [];
  if (p.base !== s.base) dropped.push("base");
  if (p.rules.size < s.rules.size) dropped.push("rules");
  if (p.range !== s.range) dropped.push("range");
  if (p.include.size + p.exclude.size < s.include.size + s.exclude.size) dropped.push("ids");
  return { selection: build({ ...p, scope: next, groupBy: nextGroupBy }), dropped };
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
  return rules ? build({ ...s, rules }) : s;
};

/**
 * Records where the rows of ids are now (master plan §7.1, §8.4.4b); never changes membership. The
 * exception of an unticked row that moved to a group that is not selected stays (I3): should the row
 * come back, or its new group be part of a wider one, it is still unticked.
 */
export const repathIds = <TRow>(
  s: Selection<TRow>,
  paths: ReadonlyMap<string, PathKey | null>,
): Selection<TRow> =>
  editIds(
    s,
    ({ include, exclude }) => {
      for (const [id, path] of paths)
        for (const ids of [include, exclude]) if (ids.has(id)) ids.set(id, path);
    },
    withPrior(s, ([id, own]) => [[id, paths.has(id) ? { ...own, path: paths.get(id)! } : own]]),
  );

/**
 * Forgets ids removed by a `delete` patch (master plan §8.4.7, E-54, E-55): their include/exclude
 * entries go, so a reinserted id is unselected in an explicit selection and follows base/rules
 * otherwise. Addition to §7.1 (store helper). It is no gesture: the range layer stays, without them.
 */
export const removeIds = <TRow>(s: Selection<TRow>, ids: Iterable<string>): Selection<TRow> => {
  const gone = new Set(ids);
  return editIds(
    s,
    ({ include, exclude }) => {
      for (const id of gone) {
        include.delete(id);
        exclude.delete(id);
      }
    },
    withPrior(s, (own) => (gone.has(own[0]) ? [] : [own])),
  );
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

/** JSON form (master plan §7.1), with the scope of what needs one; the range layer is left out. */
export const serialize = <TRow>(s: Selection<TRow>): SerializedSelection => {
  const { base, groupBy, rules, include, exclude, exceptionsUnverified } = s;
  return {
    version: 1,
    ...(needsMaterialisation(s) && { scope: s.scope as QueryScope<unknown> }),
    base,
    groupBy,
    rules: sortedKeys(rules).map((path) => {
      const { mode, count: rows, dataVersion } = rules.get(path)!;
      return { path, mode, count: rows, dataVersion };
    }),
    include: [...include].sort(byId),
    exclude: [...exclude].sort(byId),
    ...(exceptionsUnverified && { exceptionsUnverified }),
  };
};
const byId = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number =>
  a < b ? -1 : 1;

/**
 * The same query: under it, a select-all and whole groups are the same rows. Never with a search or params:
 * what they are is not settled.
 */
export const sameScope = <TRow>(a: QueryScope<TRow>, b: QueryScope<TRow>): boolean => {
  const [left, right] = [canonicalFilterKey(a.filter), canonicalFilterKey(b.filter)];
  return (
    !hasReserved(a) &&
    !hasReserved(b) &&
    left.ok &&
    right.ok &&
    left.value === right.value &&
    canonicalRepr(a.computedColumns ?? []) === canonicalRepr(b.computedColumns ?? [])
  );
};

/**
 * Reads a saved selection, of this form or of the one before the scoped model, under the scope it was
 * saved with. A saved state may come from anywhere: what is not understood is a `validation` error,
 * never a guess that could select more.
 */
export const parse = <TRow>(raw: unknown): AdapterResult<Selection<TRow>> => {
  const must = <T>(value: unknown, valid: boolean): T => {
    if (!valid) throw new TypeError(`Unexpected ${String(value)}.`);
    return value as T;
  };
  const text = (value: unknown): string => must(value, typeof value === "string");
  const mode = (value: unknown): "all" | "none" => must(value, value === "all" || value === "none");
  const list = <T>(value: unknown, read: (item: unknown) => T): T[] =>
    must<unknown[]>(value, Array.isArray(value)).map(read);
  const scopeOf = (value: unknown): QueryScope<TRow> => {
    const scope = must<QueryScope<TRow>>(
      value,
      typeof value === "object" && value !== null && !Array.isArray(value),
    );
    return must(scope, canonicalFilterKey(scope.filter).ok);
  };
  const read = (saved: Record<string, unknown>): Selection<TRow> => {
    if (saved.kind !== undefined) {
      if (saved.kind === "explicit") return fromIds(list(saved.rowIds, text));
      must(saved.kind, saved.kind === "all-matching");
      const { include: exclude } = fromIds(list(saved.excludedRowIds, text));
      return { ...selectAll(empty(scopeOf(saved.scope), [])), exclude };
    }
    must(saved.version, saved.version === 1);
    const groupBy = list(saved.groupBy, text);
    const rules = new Map<PathKey, GroupRule>();
    for (const rule of list(saved.rules, (item) => item as Record<string, unknown>)) {
      const key = text(rule.path) as PathKey;
      const path = decodePathKey(key);
      // A group of this grouping, written the way the grid writes it, and named once.
      must(key, path.length > 0 && encodePathKey(path) === key && !rules.has(key));
      must(
        key,
        path.every((part, i) => part.field === groupBy[i]),
      );
      const { count: rows, dataVersion } = rule;
      rules.set(key, {
        path,
        mode: mode(rule.mode),
        count: must(rows, rows === null || (Number.isInteger(rows) && (rows as number) >= 0)),
        dataVersion: must(dataVersion, typeof dataVersion === "number"),
      });
    }
    const ids = (value: unknown): Map<string, PathKey | null> =>
      new Map(
        list(value, (entry) => {
          const [id, path] = must<unknown[]>(entry, Array.isArray(entry));
          return [text(id), path === null ? null : (text(path) as PathKey)];
        }),
      );
    const include = ids(saved.include);
    const exclude = ids(saved.exclude);
    for (const id of exclude.keys()) must(id, !include.has(id));
    const base = mode(saved.base);
    return build({
      base,
      scope: base === "all" || rules.size > 0 ? scopeOf(saved.scope) : {},
      groupBy,
      rules,
      include,
      exclude,
      exceptionsUnverified: saved.exceptionsUnverified === true,
    });
  };
  try {
    const { source } = raw as { readonly source?: unknown };
    const selection = read(raw as Record<string, unknown>);
    return ok(source === undefined ? selection : { ...selection, source: text(source) });
  } catch (cause) {
    return err(gridError("validation", "Invalid saved selection.", cause));
  }
};

/**
 * Parses a serialised selection for `scope` (master plan §7.1). A `validation` error when it is
 * malformed, or when it describes rows of another scope.
 */
export const deserialize = <TRow>(
  raw: SerializedSelection,
  scope: QueryScope<TRow>,
): AdapterResult<Selection<TRow>> => {
  const parsed = parse<TRow>(raw);
  if (!parsed.ok) return parsed;
  return needsMaterialisation(parsed.value) && !sameScope(parsed.value.scope, scope)
    ? err(gridError("validation", "The selection was saved under another query."))
    : ok({ ...parsed.value, scope });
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
  setIds,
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
 * `or(A, B)`, not under a search or params (those `requires-materialisation`); computed columns
 * are unioned by id (a same-id column with a different definition → `requires-materialisation`).
 * A filter-described side with an ids-only side → `requires-materialisation` (E-59).
 */
export const unionSelections = <TRow>(
  a: Selection<TRow>,
  b: Selection<TRow>,
): SelectionUnion<TRow> => {
  const sides = [a, b].filter((s) => !isEmptySelection(s));
  if (sides.length === 0) return { kind: "empty" };
  if (sides.some(isReserved)) return { kind: "requires-materialisation" };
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
    };
  }
  const describedA = needsMaterialisation(a);
  const describedB = needsMaterialisation(b);
  if (!describedA && !describedB) {
    return { kind: "ids", ids: [...new Set([...asIds(a), ...asIds(b)])].sort() };
  }
  if (describedA !== describedB) return { kind: "requires-materialisation" };
  const columns = new Map<string, ComputedColumnRequest>();
  for (const column of [...(a.scope.computedColumns ?? []), ...(b.scope.computedColumns ?? [])]) {
    const seen = columns.get(column.id);
    if (seen && canonicalRepr(seen) !== canonicalRepr(column))
      return { kind: "requires-materialisation" };
    columns.set(column.id, column);
  }
  return {
    kind: "filter",
    expr: toFilterExpr(orX([asFilter(a), asFilter(b)])),
    computedColumns: [...columns.keys()]
      .sort()
      .map((id) => columns.get(id) as ComputedColumnRequest),
  };
};
