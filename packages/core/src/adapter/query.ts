import type { AggregationFunction } from "./capabilities";
import type { Field } from "../columns/column-def";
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

export type FilterExpr<TRow> =
  | { kind: "and"; children: readonly FilterExpr<TRow>[] }
  | { kind: "or"; children: readonly FilterExpr<TRow>[] }
  | { kind: "not"; child: FilterExpr<TRow> }
  | { kind: "predicate"; predicate: Predicate<TRow> };

export interface SortClause<TRow> {
  field: Field<TRow>;
  direction: "asc" | "desc";
}

export interface GroupClause<TRow> {
  field: Field<TRow>;
}

export interface AggregationClause<TRow> {
  field?: Field<TRow>;
  function: AggregationFunction;
  as: string;
}

export interface Query<TRow> {
  range: Range;
  filter?: FilterExpr<TRow>;
  sort?: readonly SortClause<TRow>[];
  groupBy?: readonly GroupClause<TRow>[];
  aggregations?: readonly AggregationClause<TRow>[];
}
