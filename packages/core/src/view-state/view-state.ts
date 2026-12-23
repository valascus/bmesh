import { deepValueEquals, reviveSpecialValues, tagSpecialValues } from "../grid/state-codec";
import { type AdapterResult, err, gridError, ok } from "../adapter/errors";
import type { FilterExpr, GroupClause, SortClause } from "../adapter/query";
import type { Field } from "../columns/column-def";
import {
  type ColumnFilterModel,
  type ColumnFiltersState,
  isColumnFilterOperator,
} from "../filtering/column-filter-model";
import { allOperators, type Operator } from "../filtering/operators";
import type { ClearableGridStatePatch, ColumnWidth, GridState } from "../grid/grid-state";
import type { ExpansionDefault } from "../group-tree/group-tree";
import type { ComputedColumnDef } from "../query/query-surface-model";

export type { ColumnWidth } from "../grid/grid-state";

/** Row density a view keeps (master plan §7.13 `Density`). */
export interface ViewDensity {
  readonly rowHeight: number;
  readonly headerHeight?: number;
  readonly groupRowHeight?: number;
}

/** A persisted filter-slot expression (`user` and persisted `quick:*` slots; master plan §7.13). */
export type SerializedFilterExpr = FilterExpr<unknown>;

/**
 * The part of a grid's state a saved view keeps (ADR-0023, master plan §7.13): column layout,
 * sort, grouping, expansion defaults, column filters and density. Session/app state (the
 * programmatic `filter`, aggregations, selection, expansion exceptions, scroll, focus) is
 * deliberately not here, nor are system columns, the search and the `scope` slot.
 *
 * An optional facet is left out where it is as the grid was created: `applyViewState` then takes the
 * grid's default. `diffViewState` and the codecs read a missing facet as empty.
 */
export interface ViewState {
  readonly version: 1;
  readonly columns: {
    /** User columns only (no system columns). Full order incl. hidden. */
    readonly order: readonly string[];
    readonly widths: Readonly<Record<string, ColumnWidth>>;
    readonly hidden: readonly string[];
    readonly pinned: Readonly<Record<string, "start" | "end">>;
    /**
     * Header labels by column id, for the app: the grid takes its labels from the `columns` option, so
     * `applyViewState` lists this facet in `ignored`. Not carried by the view token.
     */
    readonly labels?: Readonly<Record<string, string>>;
  };
  /** Computed (virtual) columns the view defines. Not carried by the view token. */
  readonly computedColumns?: readonly ComputedColumnDef[];
  readonly sort: readonly { readonly columnId: string; readonly direction: "asc" | "desc" }[];
  /** Group levels in order; a missing `direction` means `"asc"`. */
  readonly groupBy: readonly {
    readonly columnId: string;
    readonly direction?: "asc" | "desc";
  }[];
  /** Per level; the last value repeats. Exceptions are session state and not part of a view. */
  readonly expansionDefaults?: readonly ExpansionDefault[];
  /** Column filters by column id (= GridState.columnFilters). */
  readonly filters: Readonly<Record<string, ColumnFilterModel>>;
  /** Persisted filter slots: `user` and `quick:*` only. Not carried by the view token. */
  readonly filterSlots?: Readonly<Record<string, SerializedFilterExpr>>;
  readonly density?: ViewDensity;
}

export type ViewFacet =
  | "order"
  | "widths"
  | "hidden"
  | "pinned"
  | "labels"
  | "computedColumns"
  | "sort"
  | "groupBy"
  | "expansionDefaults"
  | "filters"
  | "filterSlots"
  | "density";

/** A part of a view that `applyViewState` left out: this grid cannot have it. */
export interface DroppedRef {
  readonly facet: ViewFacet;
  /** The column id, or the name of the filter slot. */
  readonly ref: string;
  /** A filter was dropped: the user sees more rows than the view promised. Say so. */
  readonly widensResult: boolean;
}

export interface ApplyViewStateOptions {
  /**
   * `'report'` (default): drop unknown column refs in every facet, apply the rest and return
   * them in `dropped`. `'error'`: reject the whole apply with a `validation` error.
   */
  onUnknownRef?: "error" | "report";
}

/** What `applyViewState` did; also the `viewApplied` event. */
export interface AppliedView {
  /**
   * The view as the grid has it now: new columns appended, what was dropped left out. The baseline of
   * a dirty marker: `diffViewState(applied, api.getViewState())`.
   */
  readonly applied: ViewState;
  readonly dropped: readonly DroppedRef[];
  /** Facets that an option of the grid decides (`density`, the `labels` of `columns`). */
  readonly ignored: readonly ViewFacet[];
}

export interface ViewStateChange {
  readonly facets: readonly ViewFacet[];
  /**
   * `'api'` for `applyViewState`/`resetViewState`, `'link'` for the copy of a linked grid's change
   * (`linkColumns`); `'user'` for every other writer.
   */
  readonly origin: "user" | "api" | "link";
}

export type ViewStateListener = (state: ViewState, change: ViewStateChange) => void;

export const VIEW_FACETS: readonly ViewFacet[] = [
  "order",
  "widths",
  "hidden",
  "pinned",
  "labels",
  "computedColumns",
  "sort",
  "groupBy",
  "expansionDefaults",
  "filters",
  "filterSlots",
  "density",
];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// ─── Equality ──────────────────────────────────────────────────────────────────

const byText = (values: readonly unknown[]): readonly string[] =>
  values.map((value) => JSON.stringify(value)).sort();

/**
 * A filter as text: JSON gives dates back as text, and a view token numbers too. Ticked values and the
 * parts of an `and` or `or` have no order.
 */
const plainFilter = (value: unknown): unknown => {
  if (value instanceof Date) return Number.isNaN(+value) ? "" : value.toISOString();
  if (Array.isArray(value)) return value.map(plainFilter);
  if (!isRecord(value)) return value == null ? value : String(value);
  const plain = Object.entries(value).map(([key, member]) => {
    const text = plainFilter(member);
    return [key, Array.isArray(text) && value.op !== "between" ? byText(text) : text] as const;
  });
  return Object.fromEntries(plain);
};

/** Without the levels that only repeat the one before; every level collapsed is no default at all. */
export const shortestDefaults = (
  defaults: readonly ExpansionDefault[] = [],
): readonly ExpansionDefault[] => {
  let end = defaults.length;
  while (end > 0 && defaults[end - 1] === (defaults[end - 2] ?? "collapsed")) end -= 1;
  return defaults.slice(0, end);
};

/**
 * What each facet compares: an absent optional facet reads as its empty value, `hidden` as a set,
 * and a missing groupBy direction as `asc`.
 */
const FACET_VALUES: Readonly<Record<ViewFacet, (s: ViewState) => unknown>> = {
  order: (s) => s.columns.order,
  widths: (s) => s.columns.widths,
  hidden: (s) => [...new Set(s.columns.hidden)].sort(),
  pinned: (s) => s.columns.pinned,
  labels: (s) => s.columns.labels ?? {},
  computedColumns: (s) =>
    byText((s.computedColumns ?? []).map((c) => [c.id, c.expression, c.dataType, c.header])),
  sort: (s) => s.sort,
  groupBy: (s) => s.groupBy.map((g) => ({ columnId: g.columnId, direction: g.direction ?? "asc" })),
  expansionDefaults: (s) => shortestDefaults(s.expansionDefaults),
  filters: (s) => plainFilter(s.filters),
  filterSlots: (s) => plainFilter(s.filterSlots ?? {}),
  density: (s) => s.density,
};

const facetEquals = (facet: ViewFacet, a: ViewState, b: ViewState): boolean =>
  deepValueEquals(FACET_VALUES[facet](a), FACET_VALUES[facet](b));

/**
 * Pure. The facets that differ between `a` and `b`, in {@link VIEW_FACETS} order. Object key
 * order is irrelevant; `hidden` compares as a set; `order`, `sort` and `groupBy` are ordered.
 * `"auto"` widths equal only `"auto"`; an absent optional facet equals its empty value, and a
 * missing groupBy `direction` equals `"asc"`. Filter values compare as text, so a view equals its
 * JSON. For a dirty marker, `a` is what `applyViewState` returned as `applied`.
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
      ...(state.columns.labels ? { labels: state.columns.labels } : {}),
    },
    ...(state.computedColumns ? { computedColumns: state.computedColumns } : {}),
    sort: state.sort.map((s) => ({ columnId: s.columnId, direction: s.direction })),
    groupBy: state.groupBy.map((g) =>
      g.direction === "desc"
        ? { columnId: g.columnId, direction: "desc" }
        : { columnId: g.columnId },
    ),
    ...(state.expansionDefaults ? { expansionDefaults: state.expansionDefaults } : {}),
    filters: tagSpecialValues(state.filters),
    ...(state.filterSlots ? { filterSlots: tagSpecialValues(state.filterSlots) } : {}),
    ...(state.density ? { density: state.density } : {}),
  });

const KNOWN_TOP_LEVEL_KEYS = /* @__PURE__ */ new Set([
  "version",
  "columns",
  "computedColumns",
  "sort",
  "groupBy",
  "expansionDefaults",
  "filters",
  "filterSlots",
  "density",
]);

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

const isFilterValue = (v: unknown): v is string | number | boolean =>
  typeof v === "string" ||
  typeof v === "boolean" ||
  typeof v === "bigint" ||
  (typeof v === "number" && Number.isFinite(v)) ||
  (v instanceof Date && !Number.isNaN(+v));

const isPositiveFinite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0;

/** A `density` object (`rowHeight` required); anything else is not a density. */
const decodeDensity = (raw: unknown): ViewDensity | undefined => {
  if (!isRecord(raw) || !isPositiveFinite(raw.rowHeight)) return undefined;
  const out: { rowHeight: number; headerHeight?: number; groupRowHeight?: number } = {
    rowHeight: raw.rowHeight,
  };
  if (raw.headerHeight !== undefined) {
    if (!isPositiveFinite(raw.headerHeight)) return undefined;
    out.headerHeight = raw.headerHeight;
  }
  if (raw.groupRowHeight !== undefined) {
    if (!isPositiveFinite(raw.groupRowHeight)) return undefined;
    out.groupRowHeight = raw.groupRowHeight;
  }
  return out;
};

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

/** Deeper filters are not a view that somebody made, and would end the recursion with a throw. */
const MAX_FILTER_DEPTH = 64;

const isFilterExpr = (expr: unknown, depth = 0): expr is SerializedFilterExpr => {
  if (!isRecord(expr) || depth > MAX_FILTER_DEPTH) return false;
  const { kind, children, child, ids, predicate } = expr;
  if (kind === "false") return true;
  if (kind === "id-in") return isStringArray(ids);
  if (kind === "not") return isFilterExpr(child, depth + 1);
  if (kind === "and" || kind === "or") {
    return Array.isArray(children) && children.every((part) => isFilterExpr(part, depth + 1));
  }
  if (kind !== "predicate" || !isRecord(predicate)) return false;
  const { field, op, value } = predicate;
  return (
    typeof field === "string" &&
    allOperators.includes(op as Operator) &&
    [value].flat().every((v) => v == null || isFilterValue(v))
  );
};

const invalid = (message: string): AdapterResult<never> =>
  err(gridError("validation", `Invalid view state: ${message}`));

/** Decodes every entry of the object at `path`; an entry that does not decode is an error. */
const decodeRecord = <T>(
  raw: unknown,
  path: string,
  expected: string,
  decode: (entry: unknown) => T | undefined,
): AdapterResult<Record<string, T>> => {
  if (!isRecord(raw)) return invalid(`${path} must be an object.`);
  const out: [string, T][] = [];
  for (const [id, entry] of Object.entries(raw)) {
    const decoded = decode(entry);
    if (decoded === undefined) return invalid(`${path}["${id}"] ${expected}`);
    out.push([id, decoded]);
  }
  return ok(Object.fromEntries(out));
};

const VERSION = 1;

/** From one version to the next, by the version it starts from. */
const MIGRATIONS: readonly ((view: Record<string, unknown>) => Record<string, unknown>)[] = [
  // 0: the view part of a saved `GridState`, which names fields and `columnFilters`.
  ({ columnFilters, ...view }) => {
    const named = (clauses: unknown): unknown =>
      Array.isArray(clauses)
        ? clauses.map((clause: unknown) =>
            isRecord(clause) ? { columnId: clause.field, ...clause } : clause,
          )
        : clauses;
    return {
      ...view,
      sort: named(view.sort),
      groupBy: named(view.groupBy),
      filters: view.filters ?? columnFilters,
    };
  },
];

/** The view in today's version, or why it cannot be read. */
const migrated = (view: Record<string, unknown>): AdapterResult<Record<string, unknown>> => {
  const { version } = view;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return invalid("it has no version.");
  }
  if (version > VERSION) return invalid(`version ${version} is newer than this grid reads.`);
  let next = view;
  for (const migrate of MIGRATIONS.slice(version)) next = migrate(next);
  return ok(next);
};

/**
 * Decode a persisted view state (JSON string or already-parsed object). Never throws. An older version
 * is migrated; a newer one is an error. Missing facets decode to their empty value; unknown top-level keys (e.g. other-grid's `density`,
 * `quickFilterValues`) are dropped and reported in `droppedKeys`, not treated as errors.
 */
export const decodeViewState = (
  raw: string | unknown,
): AdapterResult<{ state: ViewState; droppedKeys: readonly string[] }> => {
  try {
    return decode(raw);
  } catch (cause) {
    return err(gridError("validation", "Invalid view state: it cannot be read.", cause));
  }
};

const decode = (raw: unknown): ReturnType<typeof decodeViewState> => {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch (cause) {
      return err(gridError("validation", "Invalid view state: not valid JSON.", cause));
    }
  }
  if (!isRecord(value)) return invalid("expected an object.");
  const current = migrated(value);
  if (!current.ok) return current;
  value = current.value;
  if (!isRecord(value)) return invalid("expected an object.");

  // A `density` that is not a { rowHeight } object (e.g. other-grid's "Comfortable") is dropped, not an error.
  const density = decodeDensity(value.density);
  const droppedKeys = Object.keys(value).filter(
    (k) => !KNOWN_TOP_LEVEL_KEYS.has(k) || (k === "density" && density === undefined),
  );

  const columnsRaw = value.columns ?? {};
  if (!isRecord(columnsRaw)) return invalid("columns must be an object.");
  const order = columnsRaw.order ?? [];
  if (!isStringArray(order)) return invalid("columns.order must be a string array.");
  const hidden = columnsRaw.hidden ?? [];
  if (!isStringArray(hidden)) return invalid("columns.hidden must be a string array.");
  const widths = decodeRecord<ColumnWidth>(
    columnsRaw.widths ?? {},
    "columns.widths",
    'must be a positive number or "auto".',
    (w) => (w === "auto" || isPositiveFinite(w) ? w : undefined),
  );
  if (!widths.ok) return widths;
  const pinned = decodeRecord(
    columnsRaw.pinned ?? {},
    "columns.pinned",
    'must be "start" or "end".',
    (side) => (side === "start" || side === "end" ? side : undefined),
  );
  if (!pinned.ok) return pinned;
  const labels = decodeRecord(
    columnsRaw.labels === undefined ? {} : columnsRaw.labels,
    "columns.labels",
    "must be a string.",
    (label) => (typeof label === "string" ? label : undefined),
  );
  if (!labels.ok) return labels;

  let computedColumns: ComputedColumnDef[] | undefined;
  if (value.computedColumns !== undefined) {
    if (!Array.isArray(value.computedColumns)) return invalid("computedColumns must be an array.");
    computedColumns = [];
    for (const c of value.computedColumns as unknown[]) {
      if (
        !isRecord(c) ||
        typeof c.id !== "string" ||
        typeof c.expression !== "string" ||
        typeof c.dataType !== "string"
      ) {
        return invalid("computedColumns entries must be { id, expression, dataType }.");
      }
      computedColumns.push({
        id: c.id,
        expression: c.expression,
        dataType: c.dataType as ComputedColumnDef["dataType"],
        ...(typeof c.header === "string" ? { header: c.header } : {}),
      });
    }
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
  const groupBy: { columnId: string; direction?: "asc" | "desc" }[] = [];
  for (const g of groupRaw as unknown[]) {
    if (
      !isRecord(g) ||
      typeof g.columnId !== "string" ||
      (g.direction !== undefined && g.direction !== "asc" && g.direction !== "desc")
    ) {
      return invalid("groupBy entries must be { columnId, direction?: 'asc' | 'desc' }.");
    }
    groupBy.push(
      g.direction === undefined
        ? { columnId: g.columnId }
        : { columnId: g.columnId, direction: g.direction },
    );
  }

  let expansionDefaults: ExpansionDefault[] | undefined;
  if (value.expansionDefaults !== undefined) {
    const raw = value.expansionDefaults;
    if (!Array.isArray(raw) || !raw.every((d) => d === "collapsed" || d === "expanded")) {
      return invalid("expansionDefaults must be an array of 'collapsed' | 'expanded'.");
    }
    expansionDefaults = [...(raw as ExpansionDefault[])];
  }

  const filters = decodeRecord(
    reviveSpecialValues(value.filters ?? {}),
    "filters",
    "is not a valid column filter model.",
    decodeFilterModel,
  );
  if (!filters.ok) return filters;
  const filterSlots = decodeRecord(
    value.filterSlots === undefined ? {} : reviveSpecialValues(value.filterSlots),
    "filterSlots",
    "is not a filter expression.",
    (expr) => (isFilterExpr(expr) ? expr : undefined),
  );
  if (!filterSlots.ok) return filterSlots;

  return ok({
    state: {
      version: 1,
      columns: {
        order: [...order],
        widths: widths.value,
        hidden: [...hidden],
        pinned: pinned.value,
        ...(columnsRaw.labels !== undefined ? { labels: labels.value } : {}),
      },
      ...(computedColumns ? { computedColumns } : {}),
      sort,
      groupBy,
      ...(expansionDefaults ? { expansionDefaults } : {}),
      filters: filters.value,
      ...(value.filterSlots !== undefined ? { filterSlots: filterSlots.value } : {}),
      ...(density ? { density } : {}),
    },
    droppedKeys,
  });
};

// ─── GridState bridge (used by the `viewState` option) ─────────────────────────

/** Known ids in `order` (deduped) followed by every column id `order` omits, in column order. */
export const completeOrder = (
  order: readonly string[],
  columnIds: readonly string[],
): readonly string[] => {
  const known = new Set(columnIds);
  return [...new Set([...order.filter((id) => known.has(id)), ...columnIds])];
};

/** The entries whose key passes. */
export const pick = <V>(
  record: Readonly<Record<string, V>>,
  keep: (id: string) => boolean,
): Record<string, V> => Object.fromEntries(Object.entries(record).filter(([id]) => keep(id)));

/** What the grid can do with a reference to one of its columns. Without a check: everything. */
export interface ViewRefChecks {
  /** A column that no view has (selection, actions, markers). Where it is only laid out: not reported. */
  isSystem?(id: string): boolean;
  isLocked?(id: string): boolean;
  canSort?(id: string): boolean;
  canGroup?(id: string, level: number): boolean;
  /** The filter as this column takes it; undefined when it cannot. */
  filter?(id: string, model: ColumnFilterModel): ColumnFilterModel | undefined;
}

/**
 * @internal Resolve a view against the column ids of a grid: what the grid cannot have, across all
 * facets, and the view without it (missing columns appended to the order).
 */
export const resolveViewStateRefs = (
  view: ViewState,
  columnIds: readonly string[],
  checks: ViewRefChecks = {},
): { state: ViewState; dropped: readonly DroppedRef[] } => {
  const known = new Set(columnIds);
  const dropped: DroppedRef[] = [];
  /** Keeps what passes and reports the rest; a system column is no part of a layout, and no loss. */
  const keep =
    (facet: ViewFacet, passes: (id: string, index: number) => boolean = () => true) =>
    (ref: string, index = 0): boolean => {
      if (known.has(ref) && passes(ref, index)) return true;
      const query = facet === "sort" || facet === "groupBy";
      if (query || !checks.isSystem?.(ref)) dropped.push({ facet, ref, widensResult: false });
      return false;
    };
  const { columns } = view;
  const order = completeOrder(columns.order.filter(keep("order")), columnIds);
  const widths = pick(columns.widths, keep("widths"));
  const hidden = [...new Set(columns.hidden)].filter(
    keep("hidden", (id) => !checks.isLocked?.(id)),
  );
  const pinned = pick(columns.pinned, keep("pinned"));
  const clauses = <T extends { readonly columnId: string }>(
    list: readonly T[],
    passes: (id: string, index: number) => boolean,
  ): readonly T[] => {
    const ids = list.map(({ columnId }) => columnId);
    return list.filter(({ columnId }, i) => ids.indexOf(columnId) === i && passes(columnId, i));
  };
  const sort = clauses(view.sort, keep("sort", checks.canSort));
  const groupBy = clauses(view.groupBy, keep("groupBy", checks.canGroup));
  const filters: [string, ColumnFilterModel][] = [];
  for (const [ref, model] of Object.entries(view.filters)) {
    const fit = known.has(ref) ? (checks.filter ? checks.filter(ref, model) : model) : undefined;
    if (fit) filters.push([ref, fit]);
    else dropped.push({ facet: "filters", ref, widensResult: true });
  }
  return {
    state: {
      ...view,
      columns: { order, widths, hidden, pinned },
      sort,
      groupBy,
      filters: Object.fromEntries(filters),
    },
    dropped,
  };
};

/**
 * @internal A partial `applyState` patch with only the changed facets. `current` is what the system
 * columns keep: their place, width, pin and visibility. `fieldOf`: what a query calls a column.
 */
export const viewStateToPatch = <TRow>(
  view: ViewState,
  facets: readonly ViewFacet[],
  current: GridState<TRow>["columns"],
  allIds: readonly string[],
  fieldOf: (columnId: string) => Field<TRow>,
): ClearableGridStatePatch<TRow> => {
  const changed = new Set(facets);
  const patch: ClearableGridStatePatch<TRow> = {};
  const columns: NonNullable<ClearableGridStatePatch<TRow>["columns"]> = {};
  const { order, widths, hidden, pinned } = view.columns;
  const inView = new Set(order);
  const isOther = (id: string): boolean => !inView.has(id);
  if (changed.has("order")) {
    let next = 0;
    columns.order = completeOrder(current.order, allIds).map((id) =>
      isOther(id) ? id : order[next++]!,
    );
  }
  if (changed.has("widths")) columns.widths = { ...pick(current.widths, isOther), ...widths };
  if (changed.has("hidden")) columns.hidden = [...current.hidden.filter(isOther), ...hidden];
  if (changed.has("pinned")) columns.pinned = { ...pick(current.pinned, isOther), ...pinned };
  if (Object.keys(columns).length > 0) patch.columns = columns;
  if (changed.has("sort")) {
    patch.sort = view.sort.map(
      ({ columnId, direction }): SortClause<TRow> => ({ field: fieldOf(columnId), direction }),
    );
  }
  if (changed.has("groupBy")) {
    patch.groupBy = view.groupBy.map(
      ({ columnId, ...direction }): GroupClause<TRow> => ({ field: fieldOf(columnId), ...direction }),
    );
  }
  if (changed.has("groupBy") || changed.has("expansionDefaults")) {
    // The groups that the user opened or closed belong to the levels and defaults of before.
    patch.expansionDefaults = view.expansionDefaults;
    patch.expandedGroups = [];
    patch.collapsedGroups = undefined;
  }
  if (changed.has("filters")) patch.columnFilters = view.filters as ColumnFiltersState;
  return patch;
};
