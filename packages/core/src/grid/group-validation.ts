import type {
  AdapterCapabilities,
  AggregationCapabilities,
  GroupingCapabilities,
} from "../adapter/capabilities";
import { invalid, ok, type AdapterResult } from "../adapter/errors";
import type { AggregationClause, GroupClause } from "../adapter/query";
import type { ColumnDef, Field } from "../columns/column-def";
import { isFieldBackedColumn } from "../columns/column-def";

const fieldBackedSchemaFields = <TRow>(
  columns: readonly ColumnDef<TRow>[],
): ReadonlySet<Field<TRow>> => {
  const fields = new Set<Field<TRow>>();
  for (const column of columns) {
    if (isFieldBackedColumn(column)) fields.add(column.field);
  }
  return fields;
};

export const validateGroupBy = <TRow>(
  groupBy: readonly GroupClause<TRow>[] | undefined,
  columns: readonly ColumnDef<TRow>[],
  grouping: GroupingCapabilities,
): AdapterResult<void> => {
  if (!groupBy?.length) return ok(undefined);

  if (!grouping.enabled) {
    return invalid("Grouping is not supported by this adapter.");
  }

  if (grouping.maxDepth !== undefined && groupBy.length > grouping.maxDepth) {
    return invalid("Grouping depth exceeds adapter capabilities.");
  }

  const fields = fieldBackedSchemaFields(columns);
  for (const clause of groupBy) {
    if (!fields.has(clause.field)) {
      return invalid(`Unknown group field "${clause.field}".`);
    }
  }

  return ok(undefined);
};

export const validateAggregations = <TRow>(
  aggregations: readonly AggregationClause<TRow>[] | undefined,
  columns: readonly ColumnDef<TRow>[],
  aggregationCapabilities: AggregationCapabilities,
): AdapterResult<void> => {
  if (!aggregations?.length) return ok(undefined);

  if (!aggregationCapabilities.enabled) {
    return invalid("Aggregations are not supported by this adapter.");
  }

  const fields = fieldBackedSchemaFields(columns);
  for (const aggregation of aggregations) {
    if (!aggregationCapabilities.functions.includes(aggregation.function)) {
      return invalid(`Aggregation "${aggregation.function}" is not supported.`);
    }
    if (
      aggregation.function !== "count" &&
      (!aggregation.field || !fields.has(aggregation.field))
    ) {
      return invalid(`Unknown aggregation field "${aggregation.field ?? ""}".`);
    }
  }

  return ok(undefined);
};

/** Whether these columns and this adapter can group and aggregate so. */
export const validateGrouping = <TRow>(
  state:
    | {
        readonly groupBy?: readonly GroupClause<TRow>[] | undefined;
        readonly aggregations?: readonly AggregationClause<TRow>[] | undefined;
      }
    | undefined,
  columns: readonly ColumnDef<TRow>[],
  { grouping, aggregations }: Pick<AdapterCapabilities, "grouping" | "aggregations">,
): AdapterResult<void> => {
  const grouped = validateGroupBy(state?.groupBy, columns, grouping);
  return grouped.ok ? validateAggregations(state?.aggregations, columns, aggregations) : grouped;
};
