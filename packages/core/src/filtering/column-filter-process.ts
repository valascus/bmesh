import type { AdapterCapabilities } from "../adapter/capabilities";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr, Predicate } from "../adapter/query";
import { isFieldBackedColumn, type Field } from "../columns/column-def";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { ColumnFilterModel, ColumnFiltersState } from "./column-filter-model";
import { getColumnFilterOperators, normalizeColumnFilterModel } from "./column-filter-model";

export interface ColumnFilterWarning {
  kind: "missing-column" | "unsupported-operator";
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
  warnings: readonly ColumnFilterWarning[];
}

const filterValueForPredicate = (model: ColumnFilterModel): unknown => {
  switch (model.op) {
    case "in":
    case "notIn":
      return model.values;
    case "isNull":
    case "isNotNull":
      return undefined;
    default:
      return model.value;
  }
};

const predicateExpression = <TRow>(
  field: Field<TRow>,
  model: ColumnFilterModel,
): FilterExpr<TRow> => {
  const predicate: Predicate<TRow> = {
    field,
    op: model.op,
  };
  const value = filterValueForPredicate(model);
  if (value !== undefined) predicate.value = value;
  return { kind: "predicate", predicate };
};

const mergeFilters = <TRow>(
  columnExpressions: readonly FilterExpr<TRow>[],
  programmaticFilter: FilterExpr<TRow> | undefined,
): FilterExpr<TRow> | undefined => {
  const columnFilter =
    columnExpressions.length === 0
      ? undefined
      : columnExpressions.length === 1
        ? columnExpressions[0]
        : ({ kind: "and", children: columnExpressions } satisfies FilterExpr<TRow>);

  if (columnFilter && programmaticFilter) {
    return { kind: "and", children: [programmaticFilter, columnFilter] };
  }
  return columnFilter ?? programmaticFilter;
};

export const processColumnFilters = <TRow>({
  columnFilters,
  programmaticFilter,
  columns,
  capabilities,
}: ProcessColumnFiltersInput<TRow>): AdapterResult<ProcessColumnFiltersOutput<TRow>> => {
  const entries = Object.entries(columnFilters ?? {}) as [string, ColumnFilterModel][];
  if (entries.length === 0) {
    const output: ProcessColumnFiltersOutput<TRow> = {
      columnFilters: undefined,
      warnings: [],
    };
    if (programmaticFilter !== undefined) output.filter = programmaticFilter;
    return ok(output);
  }

  const byId = new Map(columns.map((column) => [column.id, column]));
  const normalizedFilters: Record<string, ColumnFilterModel> = {};
  const expressions: FilterExpr<TRow>[] = [];
  const warnings: ColumnFilterWarning[] = [];

  for (const [columnId, model] of entries) {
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

  const nextColumnFilters =
    Object.keys(normalizedFilters).length > 0 ? normalizedFilters : undefined;
  const output: ProcessColumnFiltersOutput<TRow> = {
    columnFilters: nextColumnFilters,
    warnings,
  };
  const filter = mergeFilters(expressions, programmaticFilter);
  if (filter !== undefined) output.filter = filter;
  return ok(output);
};
