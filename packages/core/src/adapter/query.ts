import type { AggregationFunction } from "./capabilities";
import type { ColumnType, Field } from "../columns/column-def";
import type { Operator } from "../filtering/operators";

export type OffsetRange = {
  kind: "offset";
  offset: number;
  limit: number;
};

export type CursorRange = {
  kind: "cursor";
  cursor?: string;
  direction: "next" | "prev";
  limit: number;
};

export type Range = OffsetRange | CursorRange;

export interface Predicate<TRow> {
  field: Field<TRow>;
  op: Operator;
  value?: unknown;
}

/** Matches no row. Produced by an empty selection's `toFilter` (master plan §7.1). */
export interface FalseFilterExpr {
  kind: "false";
}

/** Matches rows whose row id is in `ids` (master plan §7.1; server lowering R-SRV-08). */
export interface IdInFilterExpr {
  kind: "id-in";
  ids: readonly string[];
}

export type FilterExpr<TRow> =
  | { kind: "and"; children: readonly FilterExpr<TRow>[] }
  | { kind: "or"; children: readonly FilterExpr<TRow>[] }
  | { kind: "not"; child: FilterExpr<TRow> }
  | { kind: "predicate"; predicate: Predicate<TRow> }
  | FalseFilterExpr
  | IdInFilterExpr;

/** JSON-serialisable value used by `Query.params` (master plan §7.11). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Quick-search request, kept separate from `filter` (master plan §7.11, D-16). */
export interface SearchSpec {
  /** Trimmed search text; an empty string means no search (master plan §7.11). */
  readonly text: string;
  /** Resolved searchable schema column ids, visible or hidden (master plan §7.11, OD-13). */
  readonly fields: readonly string[];
  /** Case-insensitive substring match (master plan §7.11). */
  readonly mode: "contains";
}

/** Computed (virtual) column the server must evaluate for this query (master plan §7.11, D-17). */
export interface ComputedColumnRequest {
  /** Schema column id of the computed column (master plan §7.11, D-17). */
  readonly id: string;
  /** Server-side expression, opaque to core (master plan §7.11, D-17). */
  readonly expression: string;
  /** Value type of the expression result (master plan §7.11, D-17). */
  readonly dataType: ColumnType;
  /** Of a `date` column: the time zone of its moments, see `timeZone` of the column definition. */
  readonly timeZone?: string;
}

/** Named filter slots AND-merged into `Query.filter` (master plan §7.11, D-16). */
export type FilterSlotName = "scope" | "view" | "user" | "search" | `quick:${string}`;

export interface SortClause<TRow> {
  field: Field<TRow>;
  direction: "asc" | "desc";
  /** Null placement; default "last" in both directions (master plan §7.11, D-23). */
  nulls?: "last" | "first";
}

export interface GroupClause<TRow> {
  field: Field<TRow>;
  /** Group key order; default "asc" (master plan §7.11, server `group: [{ selector, desc }]`). */
  direction?: "asc" | "desc";
}

export interface AggregationClause<TRow> {
  field?: Field<TRow>;
  function: AggregationFunction;
  as: string;
  /** Dimension field(s), e.g. "currency"; the result is a `DimensionedAggregate` list (master plan §7.10, D-20). */
  by?: string | readonly string[];
}

export interface Query<TRow> {
  range: Range;
  /** All filter slots AND-merged, including lowered search when needed (master plan §7.11). */
  filter?: FilterExpr<TRow>;
  /** Present only when the adapter declares `capabilities.search` (master plan §7.11, D-16). */
  search?: SearchSpec;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
  /** Query-shaping parameters, e.g. `{ viewMode: 2 }` (master plan §7.11). */
  params?: Readonly<Record<string, JsonValue>>;
  /** Visible plus referenced computed columns, sorted by id (master plan §7.11, D-17). */
  computedColumns?: readonly ComputedColumnRequest[];
  /** Requested field ids; only when `capabilities.projection === "visible"` (master plan §7.11, D-17). */
  projection?: readonly string[];
}
