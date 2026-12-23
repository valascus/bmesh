import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Predicate } from "../adapter/query";
import { isFieldBackedColumn, type Field } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { ColumnFilterModel, ColumnFiltersState } from "./column-filter-model";
import { getColumnFilterOperators, normalizeColumnFilterModel } from "./column-filter-model";

export interface ColumnFilterWarning {
  /** `single-sort`: not of a filter. The adapter takes one sort, and this one came after it. */
  kind: "missing-column" | "unsupported-operator" | "single-sort";
  columnId: string;
  message: string;
}

export interface ProcessColumnFiltersInput<TRow> {
  columnFilters: ColumnFiltersState | undefined;
  programmaticFilter: FilterExpr<TRow> | undefined;
  columns: readonly NormalizedColumn<TRow>[];
  capabilities: AdapterCapabilities;
}

export interface ProcessColumnFiltersOutput<TRow> {
  filter?: FilterExpr<TRow>;
  columnFilters: ColumnFiltersState | undefined;
  /** Made for this answer: the caller may add what else is lost. */
  warnings: ColumnFilterWarning[];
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
}: ProcessColumnFiltersInput<TRow>): AdapterResult<ProcessColumnFiltersOutput<TRow>> => {
  const byId = new Map(columns.map((column) => [column.id, column]));
  const normalizedFilters: Record<string, ColumnFilterModel> = {};
  const expressions: FilterExpr<TRow>[] = [];
  const warnings: ColumnFilterWarning[] = [];

  for (const [columnId, model] of Object.entries(columnFilters ?? {})) {
    const column = byId.get(columnId);
    if (!column) {
      warnings.push({
        kind: "missing-column",
        columnId,
        message: `Column filter for missing column "${columnId}" was dropped.`,
      });
      continue;
    }

    if (column.kind === "view-only" || !isFieldBackedColumn(column.column)) {
      return err(
        gridError("validation", `Column filter references non-queryable column "${columnId}".`),
      );
    }

    const normalized = normalizeColumnFilterModel(model);
    if (!normalized) continue;

    const operators = getColumnFilterOperators({ column, capabilities });
    if (!operators.includes(normalized.op)) {
      warnings.push({
        kind: "unsupported-operator",
        columnId,
        message: `Column filter operator "${normalized.op}" is not supported for column "${columnId}" and was dropped.`,
      });
      continue;
    }

    normalizedFilters[columnId] = normalized;
    expressions.push(predicateExpression(column.column.field as Field<TRow>, normalized));
  }

  const filter = allOf([programmaticFilter, allOf(expressions)]);
  return ok({
    columnFilters: expressions.length > 0 ? normalizedFilters : undefined,
    warnings,
    ...(filter && { filter }),
  });
};
