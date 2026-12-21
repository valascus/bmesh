import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type { GroupClause, SortClause } from "../adapter/query";
import type { Field } from "../columns/column-def";
import {
  type ColumnFilterModel,
  type ColumnFiltersState,
  isColumnFilterOperator,
} from "../filtering/column-filter-model";
import type { Operator } from "../filtering/operators";
import type { ClearableGridStatePatch, GridState } from "../grid/grid-state";

/**
 * The part of a grid's state a saved view keeps (ADR-0023). A strict subset of `GridState`:
 * column layout, sort, grouping and column filters. Session/app state (the programmatic
 * `filter`, aggregations, selection, expansion, scroll, focus) is deliberately not here.
 */
export interface ViewState {
  readonly version: 1;
  readonly columns: {
    /** User columns only (no system columns). Full order incl. hidden. */
    readonly order: readonly string[];
    readonly widths: Readonly<Record<string, number>>;
    readonly hidden: readonly string[];
    readonly pinned: Readonly<Record<string, "start" | "end">>;
  };
  readonly sort: readonly { readonly columnId: string; readonly direction: "asc" | "desc" }[];
  readonly groupBy: readonly { readonly columnId: string }[];
  /** Column filters by column id (= GridState.columnFilters). */
  readonly filters: Readonly<Record<string, ColumnFilterModel>>;
}

export type ViewFacet = "order" | "widths" | "hidden" | "pinned" | "sort" | "groupBy" | "filters";

/** An unknown column reference that `applyViewState` dropped. */
export interface DroppedRef {
  readonly facet: ViewFacet;
  readonly ref: string;
  /** True when dropping the ref widens the result set (a dropped filter). */
  readonly widensResult: boolean;
}

export interface ApplyViewStateOptions {
  /**
   * `'report'` (default): drop unknown column refs in every facet, apply the rest and return
   * them in `dropped`. `'error'`: reject the whole apply with a `validation` error.
   */
  onUnknownRef?: "error" | "report";
}

export interface ViewStateChange {
  readonly facets: readonly ViewFacet[];
  /** `'api'` for `applyViewState`/`resetViewState`; `'user'` for every other writer. */
  readonly origin: "user" | "api";
}

export type ViewStateListener = (state: ViewState, change: ViewStateChange) => void;

export const VIEW_FACETS: readonly ViewFacet[] = [
  "order",
  "widths",
  "hidden",
  "pinned",
  "sort",
  "groupBy",
  "filters",
];

// ─── Equality ──────────────────────────────────────────────────────────────────

/** Structural equality; object key order irrelevant, array order significant. */
const plainEquals = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => plainEquals(v, b[i]));
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  if (ka.length !== Object.keys(rb).length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(rb, k) && plainEquals(ra[k], rb[k]));
};

const sameSet = (a: readonly string[], b: readonly string[]): boolean => {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const v of sa) if (!sb.has(v)) return false;
  return true;
};

const facetEquals = (facet: ViewFacet, a: ViewState, b: ViewState): boolean => {
  switch (facet) {
    case "order":
      return plainEquals(a.columns.order, b.columns.order);
    case "widths":
      return plainEquals(a.columns.widths, b.columns.widths);
    case "hidden":
      return sameSet(a.columns.hidden, b.columns.hidden);
    case "pinned":
      return plainEquals(a.columns.pinned, b.columns.pinned);
    case "sort":
      return plainEquals(a.sort, b.sort);
    case "groupBy":
      return plainEquals(a.groupBy, b.groupBy);
    case "filters":
      return plainEquals(a.filters, b.filters);
  }
};

/**
 * Pure. The facets that differ between `a` and `b`, in {@link VIEW_FACETS} order. Object key
 * order is irrelevant; `hidden` compares as a set; `order`, `sort` and `groupBy` are ordered.
 */
export const diffViewState = (
  a: ViewState,
  b: ViewState,
  options?: { ignore?: readonly ViewFacet[] },
): readonly ViewFacet[] => {
  const ignore = new Set(options?.ignore ?? []);
  return VIEW_FACETS.filter((facet) => !ignore.has(facet) && !facetEquals(facet, a, b));
};

// ─── Codec ─────────────────────────────────────────────────────────────────────

/** JSON, versioned. Canonical key order so equal states encode identically. */
export const encodeViewState = (state: ViewState): string =>
  JSON.stringify({
    version: state.version,
    columns: {
      order: state.columns.order,
      widths: state.columns.widths,
      hidden: state.columns.hidden,
      pinned: state.columns.pinned,
    },
    sort: state.sort.map((s) => ({ columnId: s.columnId, direction: s.direction })),
    groupBy: state.groupBy.map((g) => ({ columnId: g.columnId })),
    filters: state.filters,
  });

const KNOWN_TOP_LEVEL_KEYS = new Set(["version", "columns", "sort", "groupBy", "filters"]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

const isFilterValue = (v: unknown): v is string | number | boolean =>
  typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));

const decodeFilterModel = (raw: unknown): ColumnFilterModel | undefined => {
  if (!isRecord(raw) || typeof raw.op !== "string") return undefined;
  const op = raw.op as Operator;
  if (!isColumnFilterOperator(op)) return undefined;
  switch (op) {
    case "isNull":
    case "isNotNull":
      return { op };
    case "in":
    case "notIn": {
      const values = raw.values;
      if (!Array.isArray(values) || !values.every(isFilterValue)) return undefined;
      return { op, values: [...values] };
    }
    case "between": {
      const value = raw.value;
      if (!Array.isArray(value) || value.length !== 2) return undefined;
      const [from, to] = value as unknown[];
      if (!isFilterValue(from) || !isFilterValue(to)) return undefined;
      return { op, value: [from, to] };
    }
    default:
      return isFilterValue(raw.value) ? { op, value: raw.value } : undefined;
  }
};

const invalid = (message: string): AdapterResult<never> =>
  err(gridError("validation", `Invalid view state: ${message}`));

/**
 * Decode a persisted view state (JSON string or already-parsed object). Never throws.
 * Missing facets decode to their empty value; unknown top-level keys (e.g. other-grid's `density`,
 * `quickFilterValues`) are dropped and reported in `droppedKeys`, not treated as errors.
 */
export const decodeViewState = (
  raw: string | unknown,
): AdapterResult<{ state: ViewState; droppedKeys: readonly string[] }> => {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch (cause) {
      return err(gridError("validation", "Invalid view state: not valid JSON.", cause));
    }
  }
  if (!isRecord(value)) return invalid("expected an object.");
  if (value.version !== 1) return invalid(`unsupported version ${String(value.version)}.`);

  const droppedKeys = Object.keys(value).filter((k) => !KNOWN_TOP_LEVEL_KEYS.has(k));

  const columnsRaw = value.columns ?? {};
  if (!isRecord(columnsRaw)) return invalid("columns must be an object.");
  const order = columnsRaw.order ?? [];
  if (!isStringArray(order)) return invalid("columns.order must be a string array.");
  const hidden = columnsRaw.hidden ?? [];
  if (!isStringArray(hidden)) return invalid("columns.hidden must be a string array.");
  const widthsRaw = columnsRaw.widths ?? {};
  if (!isRecord(widthsRaw)) return invalid("columns.widths must be an object.");
  const widths: Record<string, number> = {};
  for (const [id, w] of Object.entries(widthsRaw)) {
    if (typeof w !== "number" || !Number.isFinite(w) || w <= 0) {
      return invalid(`columns.widths["${id}"] must be a positive number.`);
    }
    widths[id] = w;
  }
  const pinnedRaw = columnsRaw.pinned ?? {};
  if (!isRecord(pinnedRaw)) return invalid("columns.pinned must be an object.");
  const pinned: Record<string, "start" | "end"> = {};
  for (const [id, side] of Object.entries(pinnedRaw)) {
    if (side !== "start" && side !== "end") {
      return invalid(`columns.pinned["${id}"] must be "start" or "end".`);
    }
    pinned[id] = side;
  }

  const sortRaw = value.sort ?? [];
  if (!Array.isArray(sortRaw)) return invalid("sort must be an array.");
  const sort: { columnId: string; direction: "asc" | "desc" }[] = [];
  for (const s of sortRaw as unknown[]) {
    if (
      !isRecord(s) ||
      typeof s.columnId !== "string" ||
      (s.direction !== "asc" && s.direction !== "desc")
    ) {
      return invalid("sort entries must be { columnId, direction: 'asc' | 'desc' }.");
    }
    sort.push({ columnId: s.columnId, direction: s.direction });
  }

  const groupRaw = value.groupBy ?? [];
  if (!Array.isArray(groupRaw)) return invalid("groupBy must be an array.");
  const groupBy: { columnId: string }[] = [];
  for (const g of groupRaw as unknown[]) {
    if (!isRecord(g) || typeof g.columnId !== "string") {
      return invalid("groupBy entries must be { columnId }.");
    }
    groupBy.push({ columnId: g.columnId });
  }

  const filtersRaw = value.filters ?? {};
  if (!isRecord(filtersRaw)) return invalid("filters must be an object.");
  const filters: Record<string, ColumnFilterModel> = {};
  for (const [id, model] of Object.entries(filtersRaw)) {
    const decoded = decodeFilterModel(model);
    if (!decoded) return invalid(`filters["${id}"] is not a valid column filter model.`);
    filters[id] = decoded;
  }

  return ok({
    state: {
      version: 1,
      columns: { order: [...order], widths, hidden: [...hidden], pinned },
      sort,
      groupBy,
      filters,
    },
    droppedKeys,
  });
};

// ─── GridState bridge (used by createGrid) ─────────────────────────────────────

/** Known ids in `order` (deduped) followed by every column id `order` omits, in column order. */
const completeOrder = (order: readonly string[], columnIds: readonly string[]): string[] => {
  const known = new Set(columnIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of order) {
    if (!known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  for (const id of columnIds) if (!seen.has(id)) out.push(id);
  return out;
};

const pickKnown = <V>(
  record: Readonly<Record<string, V>>,
  known: ReadonlySet<string>,
): Record<string, V> => {
  const out: Record<string, V> = {};
  for (const [k, v] of Object.entries(record)) if (known.has(k)) out[k] = v;
  return out;
};

/** @internal Project the view facets of a `GridState` onto a `ViewState`. */
export const viewStateFromGridState = <TRow>(
  state: Pick<GridState<TRow>, "columns" | "sort" | "groupBy" | "columnFilters">,
  columnIds: readonly string[],
): ViewState => {
  const known = new Set(columnIds);
  return {
    version: 1,
    columns: {
      order: completeOrder(state.columns.order, columnIds),
      widths: pickKnown(state.columns.widths, known),
      hidden: state.columns.hidden.filter((id) => known.has(id)),
      pinned: pickKnown(state.columns.pinned, known),
    },
    sort: (state.sort ?? []).map((c) => ({
      columnId: c.field as unknown as string,
      direction: c.direction,
    })),
    groupBy: (state.groupBy ?? []).map((c) => ({ columnId: c.field as unknown as string })),
    filters: { ...state.columnFilters },
  };
};

/**
 * @internal Resolve a view against the grid's column ids: collect every unknown column ref
 * across all facets and return the view with them removed (missing columns appended to order).
 */
export const resolveViewStateRefs = (
  view: ViewState,
  columnIds: readonly string[],
): { state: ViewState; dropped: readonly DroppedRef[] } => {
  const known = new Set(columnIds);
  const dropped: DroppedRef[] = [];
  const drop = (facet: ViewFacet, ref: string): void => {
    dropped.push({ facet, ref, widensResult: facet === "filters" });
  };
  for (const id of view.columns.order) if (!known.has(id)) drop("order", id);
  for (const id of Object.keys(view.columns.widths)) if (!known.has(id)) drop("widths", id);
  for (const id of view.columns.hidden) if (!known.has(id)) drop("hidden", id);
  for (const id of Object.keys(view.columns.pinned)) if (!known.has(id)) drop("pinned", id);
  for (const s of view.sort) if (!known.has(s.columnId)) drop("sort", s.columnId);
  for (const g of view.groupBy) if (!known.has(g.columnId)) drop("groupBy", g.columnId);
  for (const id of Object.keys(view.filters)) if (!known.has(id)) drop("filters", id);
  return {
    state: {
      version: 1,
      columns: {
        order: completeOrder(view.columns.order, columnIds),
        widths: pickKnown(view.columns.widths, known),
        hidden: [...new Set(view.columns.hidden.filter((id) => known.has(id)))],
        pinned: pickKnown(view.columns.pinned, known),
      },
      sort: view.sort.filter((s) => known.has(s.columnId)),
      groupBy: view.groupBy.filter((g) => known.has(g.columnId)),
      filters: pickKnown(view.filters, known),
    },
    dropped,
  };
};

/** @internal A minimal partial `applyState` patch carrying only the changed facets. */
export const viewStateToPatch = <TRow>(
  view: ViewState,
  facets: readonly ViewFacet[],
): ClearableGridStatePatch<TRow> => {
  const changed = new Set(facets);
  const patch: ClearableGridStatePatch<TRow> = {};
  const columns: NonNullable<ClearableGridStatePatch<TRow>["columns"]> = {};
  if (changed.has("order")) columns.order = [...view.columns.order];
  if (changed.has("widths")) columns.widths = { ...view.columns.widths };
  if (changed.has("hidden")) columns.hidden = [...view.columns.hidden];
  if (changed.has("pinned")) columns.pinned = { ...view.columns.pinned };
  if (Object.keys(columns).length > 0) patch.columns = columns;
  if (changed.has("sort")) {
    patch.sort = view.sort.map(
      (s): SortClause<TRow> => ({
        field: s.columnId as unknown as Field<TRow>,
        direction: s.direction,
      }),
    );
  }
  if (changed.has("groupBy")) {
    patch.groupBy = view.groupBy.map(
      (g): GroupClause<TRow> => ({ field: g.columnId as unknown as Field<TRow> }),
    );
  }
  if (changed.has("filters")) patch.columnFilters = { ...view.filters } as ColumnFiltersState;
  return patch;
};
