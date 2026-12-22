import { definedProps } from "../grid/internal/defined-props";
import type { ViewQuery } from "../grid/internal/seams";

type Facet =
  | "filter"
  | "sort"
  | "groupBy"
  | "aggregations"
  | "search"
  | "params"
  | "computedColumns";

/** What a request for rows by id needs of a query, so that they come as the view shows them. */
export const rowShape = <TRow>({
  params,
  computedColumns,
}: Pick<ViewQuery<TRow>, "params" | "computedColumns">): Pick<
  ViewQuery<TRow>,
  "params" | "computedColumns"
> => definedProps({ params, computedColumns });

/** The facets of a view query that are set, copied off a state, a request or another query. */
export const viewFacets = <TRow>(source: {
  readonly filter?: ViewQuery<TRow>["filter"] | undefined;
  readonly sort?: ViewQuery<TRow>["sort"] | undefined;
  readonly groupBy?: ViewQuery<TRow>["groupBy"] | undefined;
  readonly aggregations?: ViewQuery<TRow>["aggregations"] | undefined;
  readonly search?: ViewQuery<TRow>["search"] | undefined;
  readonly params?: ViewQuery<TRow>["params"] | undefined;
  readonly computedColumns?: ViewQuery<TRow>["computedColumns"] | undefined;
}): Pick<ViewQuery<TRow>, Facet> => {
  const { filter, sort, groupBy, aggregations, search, params, computedColumns } = source;
  return definedProps({ filter, sort, groupBy, aggregations, search, params, computedColumns });
};
