/**
 * How many items a list has, as its answers tell (a flat view, or the children of a group). One set
 * of rules for every kind of view (D-P3-13, D-P3-22):
 *
 * - An exact count wins. Otherwise a count is an estimate, corrected by where pages really end: a
 *   short page is the end, an empty page only says that the end is before it, and a full page at the
 *   estimate says that there may be more (D-P3-34).
 * - An answer never takes back what a request issued after it, or a live patch, has told.
 */
export interface Extent {
  /** The count the server last reported. */
  count?: number | undefined;
  /** The end of the data, as seen. */
  end?: number | undefined;
  /** Lowest offset at which a page came back empty: the end is there or before. */
  empty?: number | undefined;
  /** Where to look for the end while it was not seen: after an empty page or a live patch. */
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
  /** The same for the end alone: a page that says nothing about it does not make it any newer. */
  told: number;
}

export const createExtent = (): Extent => ({
  back: 0,
  found: 0,
  before: 0,
  reached: 0,
  asOf: 0,
  told: 0,
});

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

// A comparison with a number that is not known (`undefined`) is false.
export const notePage = (extent: Extent, page: PageFacts): void => {
  const { offset, got, count } = page;
  const newest = page.issued >= extent.asOf;
  const newer = page.issued >= extent.told;
  const past = offset + got;
  if (newest) {
    extent.asOf = page.issued;
    if (count !== undefined) extent.count = count;
  }
  if (page.exact && count !== undefined) {
    // The end is told, so a patch makes it a guess like any other (D-P3-33).
    if (newest) {
      extent.end = count;
      extent.empty = extent.guess = undefined;
    }
  } else if (got === 0 && offset > 0) {
    if (extent.end === undefined || (newer && offset < extent.end)) {
      const { found, back } = extent;
      extent.told = page.issued;
      extent.empty = Math.min(offset, extent.empty ?? offset);
      // The row before it was seen: this is the end.
      extent.end = found >= offset ? offset : undefined;
      if (extent.before >= extent.empty) extent.before = 0;
      // Right before the empty page first; then where an estimate says, which is a hint as well.
      const at =
        back > 0 && extent.count! < extent.empty ? extent.count! : extent.empty - (back || 1);
      // At least one item: only an empty first page says that there is none.
      extent.guess = extent.end === undefined ? Math.max(1, found, extent.before, at) : undefined;
      extent.back = extent.end === undefined ? Math.max(page.limit, back * 2) : 0;
    }
  } else {
    if (page.last) {
      if (newer || extent.end === undefined) {
        extent.end = past;
        extent.told = page.issued;
      }
    } else if (newer && past > extent.end!) extent.end = undefined;
    if (newer && past > extent.empty!) extent.empty = undefined;
    // Rows before the guess say nothing about it.
    if (page.last || past >= extent.guess!) extent.guess = undefined;
    extent.back = 0;
    extent.found = page.last && newer ? past : Math.max(extent.found, past);
  }
  extent.reached = seenEnd(extent) ?? (got > 0 ? Math.max(extent.reached, past) : extent.found);
};

/**
 * The end of the data, when it is known or estimated. Never less than what was seen; until the first
 * answer after a refresh that is what was on display before it, so the rows on screen stay in place.
 * With `slot` 1, one more after a full last page: the estimate says nothing about what follows, so
 * the window asks for the next block when it gets there (D-P3-34).
 */
export const knownEnd = (extent: Extent, slot = 0): number | undefined =>
  seenEnd(extent) ??
  (extent.count === undefined
    ? undefined
    : Math.min(
        Math.max(extent.count, extent.found ? extent.found + slot : extent.reached),
        extent.empty ?? Infinity,
      ));

/**
 * A live patch at the place `from`, numbered `issued`, added or removed one item. Without a number it
 * moved nothing here, but what is known of the items from there on, and of the end, may be older.
 *
 * An answer may have counted the change before the patch came, so the end is a guess until it is seen
 * again (D-P3-30), and its bounds move only the safe way: `found` never up, `empty` never down. The
 * items before `from` stay seen (D-P3-34).
 */
export const shiftExtent = (extent: Extent, from: number, by = 0, issued?: number): void => {
  const { found } = extent;
  const bound = by > 0 ? (["empty"] as const) : [];
  for (const field of ["count", "end", "guess", "before", "reached", ...bound] as const) {
    const value = extent[field];
    if (value !== undefined) extent[field] = Math.max(0, value + by);
  }
  if (issued) extent.asOf = extent.told = issued;
  else extent.empty = undefined;
  if (by < 1 && from < found) extent.found = issued ? found - 1 : from;
  extent.guess = extent.end ?? extent.guess;
  extent.end = undefined;
};

/** A refresh: the count is only a hint now, and the old end must not hold up a change. */
export const reopenExtent = (extent: Extent): void => {
  extent.end = extent.empty = extent.guess = undefined;
  extent.before = Math.max(extent.before, extent.found);
  extent.back = extent.found = 0;
};
