import { decodeOffsetCursor, resolveCursorWindow } from "@hbfs-grid/adapter-kit";
import type { AggregationClause, AggregationFunction, Query } from "@hbfs-grid/core";
import type {
  GroupDescriptor,
  LoadOptions,
  SortDescriptor,
  SummaryDescriptor,
  SummaryType,
} from "./load-options";
import { translateFilter } from "./translate-filter";

// AggregationFunction and SummaryType are identical sets, so this is the
// identity — kept named so a future divergence is a one-line change.
const summaryTypeFor = (fn: AggregationFunction): SummaryType => fn;

const toSummaryDescriptor = <TRow>(clause: AggregationClause<TRow>): SummaryDescriptor => {
  const summaryType = summaryTypeFor(clause.function);
  if (clause.function === "count" || clause.field === undefined) {
    return { summaryType };
  }
  return { selector: String(clause.field), summaryType };
};

/**
 * Translate a core {@link Query} into DevExtreme {@link LoadOptions}: range →
 * skip/take, sort → `{selector, desc}` descriptors, filter → the array DSL,
 * groupBy → collapsed `group` descriptors, and aggregations → `groupSummary`
 * (when grouped) or `totalSummary` (when flat). `requireTotalCount` is always set;
 * `requireGroupCount` only when grouped. This adapter is offset-oriented, so a
 * cursor range is resolved into a `{ skip, take }` window via the kit's opaque
 * offset-cursor codec (a `next` page starts at the decoded offset; a `prev` page
 * walks back by the limit, clamped to zero). A malformed cursor throws, surfacing
 * as a `validation` error in the adapter.
 */
export const translateQuery = <TRow>(query: Query<TRow>): LoadOptions => {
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

  if (query.sort?.length) {
    options.sort = query.sort.map(
      (clause): SortDescriptor => ({
        selector: String(clause.field),
        desc: clause.direction === "desc",
      }),
    );
  }

  if (query.filter !== undefined) {
    const filter = translateFilter(query.filter);
    if (filter !== undefined) {
      options.filter = filter;
    }
  }

  const grouped = !!query.groupBy?.length;
  if (grouped && query.groupBy) {
    options.group = query.groupBy.map(
      (clause): GroupDescriptor => ({ selector: String(clause.field), isExpanded: false }),
    );
    options.requireGroupCount = true;
  }

  if (query.aggregations?.length) {
    const summaries = query.aggregations.map(toSummaryDescriptor);
    if (grouped) {
      options.groupSummary = summaries;
    } else {
      options.totalSummary = summaries;
    }
  }

  return options;
};
