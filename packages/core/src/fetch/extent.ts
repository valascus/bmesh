/**
 * How many items a list has, as its answers tell (a flat view, or the children of a group). One set
 * of rules for every kind of view (D-P3-13, D-P3-22):
 *
 * - An exact count wins. Otherwise a count is an estimate, corrected by where pages really end: a
 *   short page is the end, an empty page only bounds it.
 * - An answer never takes back what a request issued after it, or a live patch, has told.
 */
export interface Extent {
  /** The count the server last reported. */
  count?: number | undefined;
  /** The end of the data, as seen. */
  end?: number | undefined;
  /** `end` is the offset of an empty page: the end is there or before. */
  bound?: boolean;
  /** Items known to exist. */
  reached: number;
  /** Number of the request (or of the live patch) this comes from. */
  asOf: number;
}

export const createExtent = (): Extent => ({ reached: 0, asOf: 0 });

export interface PageFacts {
  /** Issue number of the request, see `Flights.stamp`. */
  readonly issued: number;
  readonly offset: number;
  readonly got: number;
  /** Nothing follows this page. */
  readonly last: boolean;
  readonly count: number | undefined;
  /** `count` is exact. */
  readonly exact: boolean;
}

export const notePage = (extent: Extent, page: PageFacts): void => {
  const { offset, got, count } = page;
  const newest = page.issued >= extent.asOf;
  const past = offset + got;
  if (newest) {
    extent.asOf = page.issued;
    if (count !== undefined) extent.count = count;
  }
  const { end } = extent;
  if (page.exact && count !== undefined) {
    if (newest) extent.end = undefined;
  } else if (got === 0 && offset > 0) {
    if (end === undefined || offset < end) {
      extent.end = offset;
      extent.bound = true;
    }
  } else if (page.last) {
    if (newest || end === undefined || extent.bound) {
      extent.end = past;
      extent.bound = false;
    }
  } else if (newest && end !== undefined && past > end) extent.end = undefined;
  // An estimate that ends before an empty page is the better guess.
  if (extent.bound && (extent.count ?? Infinity) <= (extent.end ?? 0)) extent.end = undefined;
  extent.reached = extent.end ?? Math.max(extent.reached, past);
};

/** The end of the data, when it is known or estimated. */
export const knownEnd = (extent: Extent): number | undefined => extent.end ?? extent.count;

/** A live patch added or removed one item. */
export const shiftExtent = (extent: Extent, by: number, issued: number): void => {
  for (const field of ["count", "end", "reached"] as const) {
    const value = extent[field];
    if (value !== undefined) extent[field] = Math.max(0, value + by);
  }
  extent.asOf = issued;
};

/** A refresh: the count is only a hint now, and the old end must not hold up a change. */
export const reopenExtent = (extent: Extent): void => {
  extent.end = undefined;
};
