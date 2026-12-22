import { definedProps } from "../grid/internal/defined-props";
import type { ViewQuery } from "../grid/internal/seams";

/** The facets of a view query that are set, copied off a state, a request or another query. */
export const viewFacets = <TRow>(source: {
  readonly filter?: ViewQuery<TRow>["filter"] | undefined;
  readonly sort?: ViewQuery<TRow>["sort"] | undefined;
  readonly groupBy?: ViewQuery<TRow>["groupBy"] | undefined;
  readonly aggregations?: ViewQuery<TRow>["aggregations"] | undefined;
}): Pick<ViewQuery<TRow>, "filter" | "sort" | "groupBy" | "aggregations"> => {
  const { filter, sort, groupBy, aggregations } = source;
  return definedProps({ filter, sort, groupBy, aggregations });
};
