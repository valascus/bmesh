/** The rules by which a list learns its length (D-P3-13, D-P3-22), for flat and grouped views alike. */
import { describe, expect, it } from "vitest";
import { createExtent, knownEnd, notePage, reopenExtent, shiftExtent, type Extent } from "./extent";

const LIMIT = 50;
/** The answer of a server that holds `rows` items to one page. */
const page = (
  extent: Extent,
  issued: number,
  offset: number,
  rows: number,
  o: { count?: number; exact?: boolean; limit?: number } = {},
): void => {
  const limit = o.limit ?? LIMIT;
  const got = Math.max(0, Math.min(limit, rows - offset));
  notePage(extent, {
    issued,
    offset,
    got,
    limit,
    last: got < limit,
    count: o.count,
    exact: o.exact === true,
  });
};

describe("extent", () => {
  it("T-BC-27 an answer never takes back the count of a request issued after it", () => {
    const x = createExtent();
    page(x, 2, 250, 301, { count: 301, exact: true });
    page(x, 1, 0, 300, { count: 300, exact: true });
    expect(knownEnd(x)).toBe(301);
    page(x, 3, 0, 299, { count: 299, exact: true });
    expect(knownEnd(x)).toBe(299);
  });

  it("T-BC-27 nor what a live patch has told since, nor an end seen since", () => {
    const x = createExtent();
    page(x, 1, 0, 300, { count: 300, exact: true });
    shiftExtent(x, 0, 1, 3);
    page(x, 2, 50, 300, { count: 300, exact: true });
    expect(knownEnd(x)).toBe(301);

    const y = createExtent();
    page(y, 2, 50, 70);
    page(y, 1, 50, 60);
    expect(knownEnd(y)).toBe(70);
  });

  it("a short page is the end, and a later full one past it opens it again", () => {
    const x = createExtent();
    page(x, 1, 50, 70);
    expect(x).toMatchObject({ end: 70, reached: 70 });
    page(x, 2, 50, 500);
    expect(x).toMatchObject({ end: undefined, reached: 100 });
  });

  it("the end after a deleted row is seen again", () => {
    const x = createExtent();
    page(x, 1, 50, 100, { limit: 60 });
    expect(x.end).toBe(100);
    shiftExtent(x, 0, -1, 2);
    expect(knownEnd(x)).toBe(99); // still shown
    page(x, 3, 50, 100, { limit: 49 }); // the answer had left the row out already
    expect(x).toMatchObject({ end: undefined, reached: 99 });
  });

  it("T-BC-34 a page before a guessed end does not settle it, the page that holds it does", () => {
    const x = createExtent();
    page(x, 1, 50, 64, { count: 71 });
    expect(x.guess).toBeUndefined();
    shiftExtent(x, 0, 1, 2); // the answer had counted the row already
    page(x, 3, 0, 64, { count: 71 });
    expect(knownEnd(x)).toBe(65);
    expect(x.guess).toBe(65);
    page(x, 4, 50, 64, { count: 71 });
    expect(x.end).toBe(64);
    expect(x.guess).toBeUndefined();
  });

  it("T-BC-34 a patch widens what bounds the end, whether or not it was counted", () => {
    const x = createExtent();
    page(x, 1, 50, 100, { count: 110 });
    page(x, 2, 100, 100, { count: 110 });
    expect(x.end).toBe(100);
    shiftExtent(x, 0, 1, 3);
    expect(x).toMatchObject({ found: 100, empty: 101 });
    shiftExtent(x, 0, -1, 4);
    expect(x).toMatchObject({ found: 99, empty: 101 });
    // A page elsewhere is newer, and still the page that reaches the end is heard.
    page(x, 6, 0, 101, { count: 111 });
    page(x, 5, 50, 101, { count: 111 });
    expect(knownEnd(x)).toBe(101);
    page(x, 7, 100, 101, { count: 111 });
    expect(x.end).toBe(101);
  });

  it("T-BC-32 the end is found in a logarithmic number of pages, from any estimate", () => {
    for (const rows of [1, 7, 49, 50, 51, 990, 4999, 100_000]) {
      for (const estimate of [undefined, 1_000_000]) {
        const x = createExtent();
        let at = 1_000_000;
        let asked = 0;
        for (; asked < 60 && x.end === undefined; asked += 1) {
          // The window sits at the end of the content: what a scroller clamped to it asks for.
          const size = Math.min(at, knownEnd(x) ?? at);
          at = Math.max(0, Math.floor((size - 1) / LIMIT) * LIMIT);
          const before = x.found;
          page(x, asked + 1, at, rows, estimate === undefined ? {} : { count: estimate });
          if (x.found > before && x.end === undefined) break; // rows on screen: the search is over
        }
        expect(x.found, `${rows} of ${String(estimate)}`).toBeGreaterThan(0);
        expect(asked, `${rows} of ${String(estimate)}`).toBeLessThanOrEqual(18);
      }
    }
  });

  it("a refresh keeps what is shown and forgets the end", () => {
    const x = createExtent();
    page(x, 1, 50, 70);
    reopenExtent(x);
    expect(x).toMatchObject({ end: undefined, reached: 70, found: 0 });
  });

  it("T-BC-36 a patch makes the end that an exact count told a guess, until the next count", () => {
    const x = createExtent();
    page(x, 1, 350, 401, { count: 401, exact: true });
    shiftExtent(x, 0, -1, 2); // the answer had counted it already
    expect(x).toMatchObject({ end: undefined, guess: 400 });
    page(x, 3, 400, 401, { count: 401, exact: true });
    expect(x).toMatchObject({ end: 401, guess: undefined });
  });

  it("T-BC-37 an empty page tells of the end, so a patch it did not know takes it back", () => {
    const x = createExtent();
    page(x, 1, 350, 400, { count: 440 });
    shiftExtent(x, 0, 1, 3);
    page(x, 2, 400, 400, { count: 440 });
    expect(x.told).toBe(2); // the scheduler asks this of an answer that a patch has overtaken
    shiftExtent(x, 0);
    page(x, 4, 350, 401, { count: 441 });
    expect(knownEnd(x)).toBe(441);
    page(x, 5, 400, 401, { count: 441 });
    expect(x.end).toBe(401);
  });

  it("T-BC-38 an estimate that is too low: one slot after a full last page, until the end is seen", () => {
    const x = createExtent();
    page(x, 1, 0, 200, { count: 120 });
    expect([knownEnd(x), knownEnd(x, 1)]).toEqual([120, 120]);
    page(x, 2, 100, 200, { count: 120 });
    expect([knownEnd(x), knownEnd(x, 1)]).toEqual([150, 151]);
    page(x, 3, 150, 200, { count: 120 });
    expect([knownEnd(x), knownEnd(x, 1)]).toEqual([200, 201]);
    page(x, 4, 200, 200, { count: 120 });
    expect([knownEnd(x), knownEnd(x, 1)]).toEqual([200, 200]);
    // A refresh keeps what is on display until its first answer; then the estimate counts again.
    reopenExtent(x);
    expect(knownEnd(x, 1)).toBe(200);
    page(x, 5, 0, 60, { count: 60 });
    expect(knownEnd(x, 1)).toBe(60);
  });

  it("T-BC-38 a patch that was counted already does not take back the rows before it", () => {
    const x = createExtent();
    page(x, 1, 100, 151, { count: 120 });
    page(x, 2, 150, 151, { count: 120 });
    shiftExtent(x, 150);
    page(x, 3, 150, 150, { count: 120 });
    expect(knownEnd(x)).toBe(150);
  });

  it("T-BC-38 a row deleted past what was seen takes nothing from it", () => {
    const x = createExtent();
    page(x, 1, 100, 200, { count: 120 });
    shiftExtent(x, 150, -1, 2);
    expect(x.found).toBe(150);
    expect(knownEnd(x, 1)).toBe(151); // the slot is in the next block, not in the last one
    shiftExtent(x, 149, -1, 3);
    expect(x.found).toBe(149);
  });

  it("T-BC-38 an empty page: the row before it is looked at first, then where the estimate says", () => {
    const x = createExtent();
    page(x, 1, 300, 130, { count: 120 });
    expect(x.guess).toBe(299);
    page(x, 2, 250, 130, { count: 120 });
    expect(x.guess).toBe(120);
    page(x, 3, 100, 130, { count: 120 });
    expect(x).toMatchObject({ end: 130, guess: undefined });
  });
});
