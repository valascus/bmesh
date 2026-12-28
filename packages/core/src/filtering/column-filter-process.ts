import type { AdapterCapabilities } from "../adapter/capabilities";
import type { FilterExpr, Predicate } from "../adapter/query";
import { isFieldBackedColumn, type Field } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { QueryMisfit } from "../query/check-query";
import type { ColumnFilterModel, ColumnFiltersState } from "./column-filter-model";
import { getColumnFilterOperators, normalizeColumnFilterModel } from "./column-filter-model";

export interface ProcessColumnFiltersInput<TRow> {
  columnFilters: ColumnFiltersState | undefined;
  programmaticFilter: FilterExpr<TRow> | undefined;
  columns: readonly NormalizedColumn<TRow>[];
  capabilities: AdapterCapabilities;
}

export interface ProcessColumnFiltersOutput<TRow> {
  filter?: FilterExpr<TRow>;
  columnFilters: ColumnFiltersState | undefined;
  warnings: readonly QueryMisfit[];
}

const predicateExpression = <TRow>(
  field: Field<TRow>,
  { op, ...operand }: ColumnFilterModel,
): FilterExpr<TRow> => {
  // `value`, `values` or nothing.
  const [value] = Object.values(operand) as unknown[];
  const predicate: Predicate<TRow> = { field, op };
  if (value !== undefined) predicate.value = value;
  return { kind: "predicate", predicate };
};

const allOf = <TRow>(
  children: readonly (FilterExpr<TRow> | undefined)[],
): FilterExpr<TRow> | undefined => {
  const present = children.filter((child) => child !== undefined);
  return present.length > 1 ? { kind: "and", children: present } : present[0];
};

export const processColumnFilters = <TRow>({
  columnFilters,
  programmaticFilter,
  columns,
  capabilities,
}: ProcessColumnFiltersInput<TRow>): ProcessColumnFiltersOutput<TRow> => {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const normalizedFilters: Record<string, ColumnFilterModel> = {};
  const expressions: FilterExpr<TRow>[] = [];
  const warnings: QueryMisfit[] = [];
  const drop = (kind: QueryMisfit["kind"], columnId: string, message: string): void =>
    void warnings.push({ facet: "columnFilters", kind, columnId, message });

  for (const [columnId, model] of Object.entries(columnFilters ?? {})) {
    const column = byId.get(columnId);
    if (!column) {
      drop(
        "missing-column",
        columnId,
        `Column filter for missing column "${columnId}" was dropped.`,
      );
      continue;
    }

    if (column.kind === "view-only" || !isFieldBackedColumn(column.column)) {
      drop(
        "unsupported",
        columnId,
        `Column filter for non-queryable column "${columnId}" was dropped.`,
      );
      continue;
    }

    const normalized = normalizeColumnFilterModel(model);
    if (!normalized) continue;

    const operators = getColumnFilterOperators({ column, capabilities });
    if (!operators.includes(normalized.op)) {
      drop(
        "unsupported-operator",
        columnId,
        `Column filter operator "${normalized.op}" is not supported for column "${columnId}" and was dropped.`,
      );
      continue;
    }

    normalizedFilters[columnId] = normalized;
    expressions.push(predicateExpression(column.column.field as Field<TRow>, normalized));
  }

  const filter = allOf([programmaticFilter, allOf(expressions)]);
  return {
    columnFilters: expressions.length > 0 ? normalizedFilters : undefined,
    warnings,
    ...(filter && { filter }),
  };
};
