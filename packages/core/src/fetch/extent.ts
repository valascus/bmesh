/**
 * How many items a list has, as its answers tell (a flat view, or the children of a group). One set
 * of rules for every kind of view (D-P3-13, D-P3-22):
 *
 * - An exact count wins. Otherwise a count is an estimate, corrected by where pages really end: a
 *   short page is the end, an empty page only says that the end is before it.
 * - An answer never takes back what a request issued after it, or a live patch, has told.
 */
export interface Extent {
  /** The count the server last reported. */
  count?: number | undefined;
  /** The end of the data, as seen. */
  end?: number | undefined;
  /** Lowest offset at which a page came back empty: the end is there or before. */
  empty?: number | undefined;
  /** Where to look for the end next, after pages that came back empty. */
  guess?: number | undefined;
  /** Rows the next guess goes back; doubles, so the end is found in a few requests. */
  back: number;
  /** Items seen since the last refresh. */
  found: number;
  /** Items seen before it: the first place to look for the end. */
  before: number;
  /** Items the view shows as existing, while neither a count nor an end says more. */
  reached: number;
  /** Number of the request (or of the live patch) this comes from. */
  asOf: number;
}

export const createExtent = (): Extent => ({ back: 0, found: 0, before: 0, reached: 0, asOf: 0 });

/** The end of the data as seen, or the place to look for it. */
export const seenEnd = (extent: Extent): number | undefined => extent.end ?? extent.guess;

export interface PageFacts {
  /** Issue number of the request, see `Flights.stamp`. */
  readonly issued: number;
  readonly offset: number;
  readonly got: number;
  readonly limit: number;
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
  if (page.exact && count !== undefined) {
    if (newest) extent.end = extent.empty = extent.guess = undefined;
  } else if (got === 0 && offset > 0) {
    if (extent.end === undefined || offset < extent.end) {
      const { found, back } = extent;
      extent.empty = Math.min(offset, extent.empty ?? offset);
      // The row before it was seen: this is the end. An estimate that ends earlier is tried first.
      extent.end = found >= offset ? offset : undefined;
      if (extent.before >= extent.empty) extent.before = 0;
      // At least one item: only an empty first page says that there is none.
      extent.guess =
        (extent.count ?? Infinity) <= offset
          ? undefined
          : Math.max(1, found, extent.before, extent.empty - back);
      extent.back = Math.max(page.limit, back * 2);
    }
  } else {
    if (page.last) {
      if (newest || extent.end === undefined) extent.end = past;
    } else if (newest && past > (extent.end ?? Infinity)) extent.end = undefined;
    if (newest && past > (extent.empty ?? Infinity)) extent.empty = undefined;
    extent.guess = undefined;
    extent.back = 0;
    extent.found = page.last && newest ? past : Math.max(extent.found, past);
  }
  extent.reached =
    seenEnd(extent) ??
    (got > 0 ? Math.max(extent.reached, past) : Math.min(extent.reached, offset));
};

/** The end of the data, when it is known or estimated. */
export const knownEnd = (extent: Extent): number | undefined =>
  seenEnd(extent) ??
  (extent.count === undefined ? undefined : Math.min(extent.count, extent.empty ?? Infinity));

/**
 * A live patch added or removed one item (`by` 0: it moved nothing here, but the end was told by an
 * answer that may not have known of it). An answer may have counted the change before the patch came,
 * so the end has to be seen again.
 */
export const shiftExtent = (extent: Extent, by: number, issued: number): void => {
  for (const field of ["count", "end", "empty", "guess", "found", "before", "reached"] as const) {
    const value = extent[field];
    if (value !== undefined) extent[field] = Math.max(0, value + by);
  }
  extent.asOf = issued;
  if (extent.end !== undefined) {
    extent.guess = extent.end;
    extent.end = undefined;
  }
};

/** A refresh: the count is only a hint now, and the old end must not hold up a change. */
export const reopenExtent = (extent: Extent): void => {
  extent.end = extent.empty = extent.guess = undefined;
  extent.before = Math.max(extent.before, extent.found);
  extent.back = extent.found = 0;
};
