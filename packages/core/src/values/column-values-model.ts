import type { SortClause } from "../adapter/query";
import { getColumnValue, isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { parseDecimal, rescaleMinor, MAX_DECIMAL_SCALE } from "./money";

/**
 * Column value model resolution (master plan §7.15, D-24, R-PRO-03). Each column role resolves to
 * an accessor with the §7.15 default:
 *
 * | role     | declared       | default                                                     |
 * |----------|----------------|-------------------------------------------------------------|
 * | sort     | `sortValue`    | field value (derived columns without one are not sortable)  |
 * | filter   | `filterValue`  | field value (derived columns without one are not filterable)|
 * | search   | `searchText`   | display string; `false` = not searchable                    |
 * | export   | `exportValue`  | raw value (field or `valueGetter`)                          |
 * | copy     | `copyValue`    | export value as text/number                                 |
 * | server   | `serverKey`    | field, or the column id of a computed column                |
 *
 * `valueGetter` stays display-only: it never drives sort or filter (D-24).
 */

/** A normalised in-memory sort key. `null` covers null, undefined, "" and NaN (D-23). */
export type SortKey = string | number | bigint | boolean | null;

/** A column's resolved value roles (master plan §7.15, D-24). */
export interface ResolvedColumnValues<TRow> {
  readonly id: string;
  readonly column: ColumnDef<TRow>;
  /** No backing field: the column's figure comes from callbacks only. */
  readonly derived: boolean;
  /** In-memory sort key; undefined = not sortable in memory. */
  readonly sortValue: ((row: TRow) => SortKey) | undefined;
  /** In-memory filter value; undefined = not filterable in memory. */
  readonly filterValue: ((row: TRow) => unknown) | undefined;
  /** Quick-search text; undefined = not searchable (`searchText: false`). */
  readonly searchText: ((row: TRow) => string | null) | undefined;
  /** Searched by default: a text/custom/progress column, or a declared `searchText` (§8.2). */
  readonly searchableByDefault: boolean;
  readonly exportValue: (row: TRow) => string | number | boolean | Date | null;
  readonly copyValue: (row: TRow) => string | number | null;
  /** Field or computed column id a remote adapter sorts/filters/searches on; undefined = none. */
  readonly serverKey: string | undefined;
}

/** Column types searched by default (master plan §8.2: text, custom, progress). */
const DEFAULT_SEARCHABLE_TYPES: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "string",
  "custom",
  "progress",
]);
/** Column types whose string values sort as exact decimals (money, INV-10). */
const DECIMAL_TYPES: ReadonlySet<string> = /* @__PURE__ */ new Set(["currency", "money"]);

const toSortKey = (value: unknown, decimal: boolean): SortKey => {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "bigint" || typeof value === "boolean") return value;
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : time;
  }
  if (typeof value === "string") {
    if (decimal) {
      const parsed = parseDecimal(value);
      if (parsed.ok) return rescaleMinor(parsed.value.minor, parsed.value.scale, MAX_DECIMAL_SCALE);
    }
    return value;
  }
  return String(value);
};

/** Normalises a raw value into a sort key: null/undefined/""/NaN → null; Date → epoch ms (D-23). */
export const normalizeSortKey = (value: unknown, options: { decimal?: boolean } = {}): SortKey =>
  toSortKey(value, options.decimal ?? false);

const fieldValue = <TRow>(column: ColumnDef<TRow>) =>
  isFieldBackedColumn(column) ? (row: TRow): unknown => row[column.field] : undefined;

const displayText = (value: unknown): string | null => {
  if (value == null || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
};

const toExport = (value: unknown): string | number | boolean | Date | null => {
  if (value == null) return null;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Date
  ) {
    return value;
  }
  return String(value);
};

const toCopy = (value: string | number | boolean | Date | null): string | number | null => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "boolean") return String(value);
  return value;
};

/** Resolves one column's value roles with the §7.15 defaults (master plan §7.15, D-24). */
export function resolveColumnValues<TRow>(column: ColumnDef<TRow>): ResolvedColumnValues<TRow> {
  const field = fieldValue(column);
  const decimal = DECIMAL_TYPES.has(column.type);
  const declaredSort = column.sortValue;
  const sortValue = declaredSort
    ? (row: TRow) => toSortKey(declaredSort(row), decimal)
    : field
      ? (row: TRow) => toSortKey(field(row), decimal)
      : undefined;
  const filterValue = column.filterValue ?? field;
  const declaredSearch = column.searchText;
  const searchText =
    declaredSearch === false
      ? undefined
      : (declaredSearch ?? ((row: TRow) => displayText(getColumnValue(column, row))));
  const exportValue = column.exportValue ?? ((row: TRow) => toExport(getColumnValue(column, row)));
  const copyValue = column.copyValue ?? ((row: TRow) => toCopy(exportValue(row)));
  const serverKey =
    column.serverKey ??
    (isFieldBackedColumn(column)
      ? column.field
      : column.source?.kind === "computed"
        ? column.id
        : undefined);
  return {
    id: column.id,
    column,
    derived: !isFieldBackedColumn(column),
    sortValue,
    filterValue,
    searchText,
    searchableByDefault:
      column.type !== "actions" &&
      declaredSearch !== false &&
      (typeof declaredSearch === "function" || DEFAULT_SEARCHABLE_TYPES.has(column.type)),
    exportValue,
    copyValue,
    serverKey,
  };
}

/** Resolved value roles for a column set, looked up by column id or field. */
export interface ColumnValuesModel<TRow> {
  readonly columns: readonly ResolvedColumnValues<TRow>[];
  /** Resolves a query field: a backing field first, as a filter does, then a column id. */
  get(key: string): ResolvedColumnValues<TRow> | undefined;
}

/** Resolves every column once (master plan §7.15). */
export function createColumnValuesModel<TRow>(
  columns: readonly ColumnDef<TRow>[],
): ColumnValuesModel<TRow> {
  const resolved = columns.map((column) => resolveColumnValues(column));
  const byId = new Map(resolved.map((entry) => [entry.id, entry]));
  const byField = new Map<string, ResolvedColumnValues<TRow>>();
  for (const entry of resolved) {
    if (isFieldBackedColumn(entry.column) && !byField.has(entry.column.field)) {
      byField.set(entry.column.field, entry);
    }
  }
  return {
    columns: resolved,
    get: (key) => byField.get(key) ?? byId.get(key),
  };
}

/**
 * Searchable schema column ids, visible or hidden (master plan §8.2, OD-13): text, custom and
 * progress columns plus any column declaring `searchText`; never `searchText: false`.
 */
export function searchableColumnIds<TRow>(columns: readonly ColumnDef<TRow>[]): readonly string[] {
  return columns
    .map(resolveColumnValues)
    .filter((entry) => entry.searchableByDefault)
    .map((entry) => entry.id);
}

/** What a remote adapter can do with a column (master plan §7.15, §8.1.6, INV-23). */
export interface RemoteColumnCapability {
  /** The key sent to the server, or undefined when the column has none. */
  readonly serverKey: string | undefined;
  readonly sortable: boolean;
  readonly filterable: boolean;
  readonly searchable: boolean;
}

/**
 * Capability check for a remote adapter (master plan §7.15, R-PRO-03, INV-23): a derived column
 * without `serverKey` is neither sortable nor filterable nor searchable remotely; the grid offers no
 * sort/filter affordance for it.
 */
export function remoteColumnCapability<TRow>(column: ColumnDef<TRow>): RemoteColumnCapability {
  const resolved = resolveColumnValues(column);
  const hasKey = resolved.serverKey !== undefined && column.type !== "actions";
  return {
    serverKey: resolved.serverKey,
    sortable: hasKey,
    filterable: hasKey,
    searchable: hasKey && resolved.searchableByDefault,
  };
}

const typeRank = (key: Exclude<SortKey, null>): number => {
  switch (typeof key) {
    case "number":
    case "bigint":
      return 0;
    case "string":
      return 1;
    default:
      return 2;
  }
};

/**
 * Compares two sort keys (master plan §8.1.4, D-23): nulls last in both directions unless
 * `nulls: "first"`; the direction never moves nulls.
 */
export function compareSortKeys(
  left: SortKey,
  right: SortKey,
  direction: "asc" | "desc",
  nulls: "last" | "first" = "last",
): number {
  if (left === null || right === null) {
    if (left === right) return 0;
    const nullFirst = nulls === "first" ? -1 : 1;
    return left === null ? nullFirst : -nullFirst;
  }
  let comparison: number;
  const leftRank = typeRank(left);
  const rightRank = typeRank(right);
  if (leftRank !== rightRank) {
    comparison = leftRank - rightRank;
  } else {
    comparison = left < right ? -1 : left > right ? 1 : 0;
  }
  return direction === "asc" ? comparison : -comparison;
}

/** A sort clause bound to its resolved sort accessor. */
export interface ResolvedSortClause<TRow> {
  readonly sortValue: (row: TRow) => SortKey;
  readonly direction: "asc" | "desc";
  readonly nulls?: "last" | "first";
}

/** Binds query sort clauses to a values model; undefined entries are unknown or unsortable fields. */
export function resolveSortClauses<TRow>(
  model: ColumnValuesModel<TRow>,
  sort: readonly SortClause<TRow>[],
): readonly (ResolvedSortClause<TRow> | undefined)[] {
  return sort.map((clause) => {
    const sortValue = model.get(clause.field)?.sortValue;
    return sortValue
      ? { sortValue, direction: clause.direction, ...(clause.nulls ? { nulls: clause.nulls } : {}) }
      : undefined;
  });
}

/**
 * Sorts rows by precomputed keys (RK-16): each clause's `sortValue` runs once per row, then the
 * sort compares keys. Ties fall back to the row id (code-unit order), so the order is total and
 * stable (master plan §8.1.4, D-23, E-148).
 */
export function sortRowsByKeys<TRow>(
  rows: readonly TRow[],
  clauses: readonly ResolvedSortClause<TRow>[],
  getRowId: (row: TRow) => string,
): TRow[] {
  if (clauses.length === 0) return [...rows];
  const entries = rows.map((row) => ({
    row,
    id: getRowId(row),
    keys: clauses.map((clause) => clause.sortValue(row)),
  }));
  entries.sort((left, right) => {
    for (let index = 0; index < clauses.length; index++) {
      const clause = clauses[index] as ResolvedSortClause<TRow>;
      const comparison = compareSortKeys(
        left.keys[index] ?? null,
        right.keys[index] ?? null,
        clause.direction,
        clause.nulls ?? "last",
      );
      if (comparison !== 0) return comparison;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return entries.map((entry) => entry.row);
}

/**
 * Case-insensitive substring search after trim (master plan §8.2.3): true when any field's
 * `searchText` contains the text. An empty text matches every row.
 */
export function createSearchPredicate<TRow>(
  text: string,
  fields: readonly ((row: TRow) => string | null)[],
): (row: TRow) => boolean {
  const needle = text.trim().toLowerCase();
  if (needle === "") return () => true;
  return (row) =>
    fields.some((searchText) => {
      const haystack = searchText(row);
      return haystack != null && haystack.toLowerCase().includes(needle);
    });
}
