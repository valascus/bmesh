import { decodeOffsetCursor, resolveCursorWindow, UnsupportedQueryError } from "@bmesh/adapter-kit";
import type { AggregationClause, AggregationFunction, Query } from "@bmesh/core";
import type {
  GroupDescriptor,
  LoadOptions,
  SortDescriptor,
  SummaryDescriptor,
  SummaryType,
} from "./load-options";
import { translateFilter, type LoadFilterDialect } from "./translate-filter";

// AggregationFunction and SummaryType are identical sets, so this is the
// identity — kept named so a future divergence is a one-line change.
const summaryTypeFor = (fn: AggregationFunction): SummaryType => fn;

const toSummaryDescriptor = <TRow>(clause: AggregationClause<TRow>): SummaryDescriptor => {
  const summaryType = summaryTypeFor(clause.function);
  if (clause.by !== undefined && clause.by.length > 0) {
    throw new UnsupportedQueryError("Load options have no sums by a dimension.", clause);
  }
  // A count is of rows, whatever its field.
  if (clause.function === "count") {
    return { summaryType };
  }
  if (clause.field === undefined) {
    throw new UnsupportedQueryError(`The aggregation "${clause.as}" names no field.`, clause);
  }
  return { selector: String(clause.field), summaryType };
};

/**
 * Translate a core {@link Query} into DevExtreme {@link LoadOptions}: range →
 * skip/take, sort → `{selector, desc}` descriptors, filter → the array DSL,
 * groupBy → collapsed `group` descriptors, and aggregations → `totalSummary`,
 * and `groupSummary` when grouped. `requireTotalCount` is always set;
 * `requireGroupCount` only when grouped. This adapter is offset-oriented, so a
 * cursor range is resolved into a `{ skip, take }` window via the kit's opaque
 * offset-cursor codec (a `next` page starts at the decoded offset; a `prev` page
 * walks back by the limit, clamped to zero). A malformed cursor throws, surfacing
 * as a `validation` error in the adapter.
 *
 * What load options cannot say throws an `UnsupportedQueryError` instead of being left out (INV-5):
 * `nulls: "first"`, sums by a dimension, computed columns, and the filters that `translateFilter` refuses.
 * `dialect`: how the server says a filter, default the stock one.
 */
export const translateQuery = <TRow>(
  query: Query<TRow>,
  dialect?: LoadFilterDialect,
): LoadOptions => {
  const options: LoadOptions = { requireTotalCount: true };

  if (query.range.kind === "offset") {
    options.skip = query.range.offset;
    options.take = query.range.limit;
  } else {
    const window = resolveCursorWindow(query.range, decodeOffsetCursor);
    if (!window.ok) {
      throw new Error(window.error.message);
    }
    options.skip = window.value.skip;
    options.take = window.value.take;
  }

  if (query.computedColumns?.length) {
    throw new UnsupportedQueryError(
      "Load options have no computed columns.",
      query.computedColumns,
    );
  }

  if (query.sort?.length) {
    if (query.sort.some(({ nulls }) => nulls === "first")) {
      throw new UnsupportedQueryError("Load options cannot place nulls in a sort.", query.sort);
    }
    options.sort = query.sort.map((clause): SortDescriptor => ({
      selector: String(clause.field),
      desc: clause.direction === "desc",
    }));
  }

  if (query.filter !== undefined) {
    const filter = translateFilter(query.filter, dialect);
    if (filter !== undefined) {
      options.filter = filter;
    }
  }

  const grouped = !!query.groupBy?.length;
  if (grouped && query.groupBy) {
    options.group = query.groupBy.map(({ field, direction }): GroupDescriptor => ({
      selector: String(field),
      ...(direction === "desc" ? { desc: true } : {}),
      isExpanded: false,
    }));
    options.requireGroupCount = true;
  }

  if (query.aggregations?.length) {
    const summaries = query.aggregations.map(toSummaryDescriptor);
    // The sums over all rows come beside those of the groups.
    options.totalSummary = summaries;
    if (grouped) options.groupSummary = summaries;
  }

  return options;
};
