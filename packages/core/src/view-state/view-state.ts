import { deepValueEquals, reviveSpecialValues, tagSpecialValues } from "../grid/state-codec";
import { type AdapterResult, err, type GridError, gridError, ok } from "../adapter/errors";
import type { FilterExpr, GroupClause, SortClause } from "../adapter/query";
import type { Field } from "../columns/column-def";
import {
  type ColumnFilterModel,
  type ColumnFiltersState,
  isColumnFilterOperator,
} from "../filtering/column-filter-model";
import { allOperators, type Operator } from "../filtering/operators";
import type { ClearableGridStatePatch, ColumnWidth, GridState } from "../grid/grid-state";
import { definedProps } from "../grid/internal/defined-props";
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
  /** `unknown`: something that no view has, e.g. the selection of a saved `GridState`. */
  readonly facet: ViewFacet | "unknown";
  /** The column id, the name of the filter slot, or the key in the saved view. */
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
   * (`linkColumns`), `'columns'` when the grid got other columns (another adapter, other overlays) and
   * nobody changed the view; `'user'` for every other writer.
   */
  readonly origin: "user" | "api" | "link" | "columns";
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

/**
 * What a number in a view, or a list of filter values, may be. Outside of it is no view that somebody
 * made, but the page would mount every row, or stand still: that part is dropped and reported.
 */
const LIMITS = { height: [8, 1_000], width: [8, 10_000], filterValues: [0, 10_000] } as const;
export const isWithin = (limit: keyof typeof LIMITS, value: number): boolean =>
  value >= LIMITS[limit][0] && value <= LIMITS[limit][1];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// ─── What to store ─────────────────────────────────────────────────────────────

const stored = /* @__PURE__ */ new WeakMap<ViewState, ViewState>();

/**
 * The view to store in place of `view`. It is `view` itself once the user changed something. Until
 * then, a view that lost a part when it was applied, or that only got the columns of another adapter,
 * stands for the one before it, and storing it would lose what the user had.
 */
export const viewToStore = (view: ViewState): ViewState => stored.get(view) ?? view;

/** @internal */
export const storeInstead = (view: ViewState, instead: ViewState): void => {
  if (view !== instead) stored.set(view, instead);
};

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

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

const isFilterValue = (v: unknown): v is string | number | boolean =>
  v instanceof Date
    ? !Number.isNaN(+v)
    : typeof v === "number"
      ? Number.isFinite(v)
      : ["string", "boolean", "bigint"].includes(typeof v);

const isPositive = (v: unknown): v is number => isFilterValue(v) && typeof v === "number" && v > 0;

/** Leaves the decoder; the message is the end of "Invalid view state: ". */
const refuse = (message: string): never => {
  throw gridError("validation", `Invalid view state: ${message}`);
};

const recordAt = (raw: unknown, path: string): Record<string, unknown> =>
  isRecord(raw) ? raw : refuse(`${path} must be an object.`);

const listAt = (raw: unknown, path: string): readonly unknown[] =>
  Array.isArray(raw) ? raw : refuse(`${path} must be an array.`);

const idsAt = (raw: unknown, path: string): readonly string[] =>
  isStringArray(raw) ? [...raw] : refuse(`${path} must be a string array.`);

/** Every entry of the object at `path` as it is, if `isValid`. */
const entriesAt = <T>(
  raw: unknown,
  path: string,
  expected: string,
  isValid: (entry: unknown) => entry is T,
): Record<string, T> => {
  const entries = recordAt(raw, path);
  for (const [id, entry] of Object.entries(entries)) {
    if (!isValid(entry)) refuse(`${path}["${id}"] ${expected}`);
  }
  return entries as Record<string, T>;
};

const isDirection = (v: unknown): v is "asc" | "desc" => v === "asc" || v === "desc";
const isWidth = (v: unknown): v is ColumnWidth => v === "auto" || isPositive(v);
const isSide = (v: unknown): v is "start" | "end" => v === "start" || v === "end";
const isText = (v: unknown): v is string => typeof v === "string";

/** A `density` object (`rowHeight` required) within the limits; anything else is not a density. */
const decodeDensity = (raw: unknown): ViewDensity | undefined => {
  if (!isRecord(raw)) return undefined;
  const { rowHeight, headerHeight, groupRowHeight } = raw;
  return [rowHeight, headerHeight ?? 32, groupRowHeight ?? 32].every(
    (v) => isPositive(v) && isWithin("height", v),
  )
    ? (definedProps({ rowHeight, headerHeight, groupRowHeight }) as unknown as ViewDensity)
    : undefined;
};

const decodeFilterModel = (raw: unknown, id: string): ColumnFilterModel => {
  const { op, value, values } = isRecord(raw) ? raw : {};
  const isList = (v: unknown): boolean => Array.isArray(v) && v.every(isFilterValue);
  let model: object | undefined;
  if (op === "isNull" || op === "isNotNull") model = { op };
  else if (op === "in" || op === "notIn") model = isList(values) ? { op, values } : undefined;
  else if (op === "between") {
    model = isList(value) && (value as unknown[]).length === 2 ? { op, value } : undefined;
  } else if (isColumnFilterOperator(op as Operator) && isFilterValue(value)) model = { op, value };
  return (model as ColumnFilterModel) ?? refuse(`filters["${id}"] is not a column filter.`);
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
    isText(field) &&
    allOperators.includes(op as Operator) &&
    [value].flat().every((v) => v == null || isFilterValue(v))
  );
};

const VERSION = 1;

/** From one version to the next, by the version it starts from. */
const MIGRATIONS: readonly ((view: Record<string, unknown>) => Record<string, unknown>)[] = [
  // 0: the view part of a saved `GridState`, which names fields and `columnFilters`.
  ({ columnFilters, ...view }) => {
    const named = (clauses: unknown): unknown =>
      clauses &&
      listAt(clauses, "sort and groupBy").map((clause) => {
        const { field, ...others } = isRecord(clause) ? clause : {};
        return { columnId: field, ...others };
      });
    return {
      filters: columnFilters,
      ...view,
      sort: named(view.sort),
      groupBy: named(view.groupBy),
    };
  },
];

/** A key that may have made the list shorter. */
const FILTER_KEY = /filter|search|quer|param|scope|where/i;

const isNothing = (v: unknown): boolean =>
  v == null || v === "" || (typeof v === "object" && Object.keys(v).length === 0);

interface DecodedView {
  readonly state: ViewState;
  /** The top-level keys that no view has. */
  readonly droppedKeys: readonly string[];
  /** Whatever was left out. */
  readonly dropped: readonly DroppedRef[];
}

const decode = (raw: unknown): DecodedView => {
  const dropped: DroppedRef[] = [];
  const leaveOut = (facet: ViewFacet | "unknown", others: object, path = ""): void => {
    for (const [key, value] of Object.entries(others)) {
      if (isNothing(value)) continue;
      const widensResult = FILTER_KEY.test(key);
      dropped.push({ facet: widensResult ? "filters" : facet, ref: path + key, widensResult });
    }
  };
  let view = recordAt(isText(raw) ? JSON.parse(raw) : raw, "a view");
  const { version } = view;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    return refuse("it has no version.");
  }
  if (version > VERSION) refuse(`version ${version} is newer than this grid reads.`);
  for (const migrate of MIGRATIONS.slice(version)) view = migrate(view);

  // What is left is not part of a view, e.g. other-grid's `quickFilterValues`.
  const {
    version: _version,
    columns = {},
    computedColumns,
    sort = [],
    groupBy = [],
    expansionDefaults,
    filters = {},
    filterSlots,
    density,
    ...others
  } = view;
  const { order, widths, hidden, pinned, labels, ...otherLayout } = recordAt(columns, "columns");
  // A `density` that is not a { rowHeight } object (e.g. other-grid's "Comfortable") is dropped.
  const heights = decodeDensity(density);
  const droppedKeys = Object.keys(others);
  if (density != null && !heights) {
    droppedKeys.unshift("density");
    dropped.push({ facet: "density", ref: "density", widensResult: false });
  }
  leaveOut("unknown", others);
  leaveOut("unknown", otherLayout, "columns.");

  const clauses = <T>(list: unknown, path: "sort" | "groupBy", isOptional: boolean): readonly T[] =>
    listAt(list, path).map((clause) => {
      const { columnId, direction, ...more } = isRecord(clause) ? clause : {};
      if (!isText(columnId) || !(isDirection(direction) || (isOptional && direction == null))) {
        refuse(`${path} must have a columnId and a direction.`);
      }
      if (more.nulls === "last") delete more.nulls; // the default
      leaveOut(path, more, `${columnId}.`);
      return definedProps({ columnId, direction: direction ?? undefined }) as T;
    });
  const state: ViewState = {
    version: VERSION,
    columns: {
      order: idsAt(order ?? [], "columns.order"),
      widths: entriesAt(widths ?? {}, "columns.widths", "must be > 0 or auto.", isWidth),
      hidden: idsAt(hidden ?? [], "columns.hidden"),
      pinned: entriesAt(pinned ?? {}, "columns.pinned", "must be start or end.", isSide),
      ...(labels !== undefined && {
        labels: entriesAt(labels, "columns.labels", "must be a string.", isText),
      }),
    },
    ...(computedColumns !== undefined && {
      computedColumns: listAt(computedColumns, "computedColumns").map((column) => {
        const { id, expression, dataType, header } = isRecord(column) ? column : {};
        if (![id, expression, dataType, header ?? ""].every(isText)) {
          refuse("computedColumns must have an id, expression and dataType.");
        }
        return definedProps({ id, expression, dataType, header }) as unknown as ComputedColumnDef;
      }),
    }),
    sort: clauses(sort, "sort", false),
    groupBy: clauses(groupBy, "groupBy", true),
    ...(expansionDefaults !== undefined && {
      expansionDefaults: listAt(expansionDefaults, "expansionDefaults").map((level) =>
        level === "collapsed" || level === "expanded"
          ? level
          : refuse("expansionDefaults must be collapsed or expanded."),
      ),
    }),
    filters: Object.fromEntries(
      Object.entries(recordAt(reviveSpecialValues(filters), "filters")).map(([id, model]) => [
        id,
        decodeFilterModel(model, id),
      ]),
    ),
    ...(filterSlots !== undefined && {
      filterSlots: entriesAt(
        reviveSpecialValues(filterSlots),
        "filterSlots",
        "is not a filter expression.",
        (expr): expr is SerializedFilterExpr => isFilterExpr(expr),
      ),
    }),
    ...(heights && { density: heights }),
  };
  return { state, droppedKeys, dropped };
};

/**
 * Decode a persisted view state (JSON string or already-parsed object). Never throws. An older version
 * is migrated; a newer one is an error. Missing facets decode to their empty value; unknown top-level
 * keys (e.g. other-grid's `density`, `quickFilterValues`) are dropped, not treated as errors. `droppedKeys`
 * has them, and `dropped` everything that was left out, as `applyViewState` reports it.
 */
export const decodeViewState = (raw: string | unknown): AdapterResult<DecodedView> => {
  try {
    return ok(decode(raw));
  } catch (cause) {
    const isOurs = isRecord(cause) && cause.kind === "validation";
    return err(
      isOurs
        ? (cause as unknown as GridError)
        : gridError("validation", "Invalid view state: it cannot be read.", cause),
    );
  }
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
  const widths = pick(
    columns.widths,
    keep("widths", (id) => {
      const width = columns.widths[id]!;
      return width === "auto" || isWithin("width", width);
    }),
  );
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
  // Not those of columns that are gone: they would come back with the column.
  const isOther = (id: string): boolean => !inView.has(id) && allIds.includes(id);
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
      ({ columnId, ...direction }): GroupClause<TRow> => ({
        field: fieldOf(columnId),
        ...direction,
      }),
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
