import type { FilterExpr } from "../adapter/query";
import type { AllMatchingScope } from "./selection";

export interface AllMatchingScopeInput<TRow> {
  /** Programmatic AND column filters already merged — the effective active view filter. */
  getEffectiveFilter: () => FilterExpr<TRow> | undefined;
}

/**
 * Produces the filter-only matched-set descriptor for an all-matching selection. No range,
 * sort, groupBy, or aggregations participate — only the effective filter.
 */
export const buildAllMatchingScope = <TRow>(
  input: AllMatchingScopeInput<TRow>,
): AllMatchingScope<TRow> => {
  const filter = input.getEffectiveFilter();
  return filter === undefined ? {} : { filter };
};
