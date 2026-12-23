/**
 * Pages that stop short of what was asked although the server says there is more: a server that
 * caps its page without declaring `capabilities.maxPageSize`. The last block of such a page is
 * completed with one more request; the blocks after it were not sent and are asked again.
 */
import type { GetRowsResponse, GetRowsResult } from "../adapter/adapter";
import { err, gridError, ok } from "../adapter/errors";
import type { Range } from "../adapter/query";

export const itemsOf = <TRow>(response: GetRowsResponse<TRow>): readonly unknown[] =>
  response.kind === "flat" ? response.rows : response.groups;

export const countOf = <TRow>(response: GetRowsResponse<TRow>): number | undefined =>
  response.kind === "flat" ? response.totalCount : response.groupCount;

/** `count` is the exact number of items the server says there are (`undefined`: it does not say). */
export const isCutShort = <TRow>(
  response: GetRowsResponse<TRow>,
  range: Range,
  count: number | undefined,
): boolean => {
  const got = itemsOf(response).length;
  if (got >= range.limit) return false;
  if (range.kind === "cursor") return got > 0 && response.nextCursor !== undefined;
  return count !== undefined && range.offset + got < count;
};

/** The same answer, ending where its items end. */
const endingHere = <TRow>(response: GetRowsResponse<TRow>, end: number): GetRowsResponse<TRow> => ({
  ...response,
  [response.kind === "flat" ? "totalCount" : "groupCount"]: end,
});

/**
 * Completes the last block of a page that was cut short. `ask` sends one more request, once: when
 * it brings nothing the data ends there; when it still stops short the answer is an error. When the
 * server counts otherwise by then, or a row is in both parts, a row at the seam may be missing or there
 * twice, and that one would never load: the page is asked for again, at most `tries` times.
 */
export const completePage = async <TRow>(
  response: GetRowsResponse<TRow>,
  range: Range,
  blockSize: number,
  count: number | undefined,
  ask: (rest: Range) => Promise<GetRowsResult<TRow>>,
  /** Not while live changes wait: for them such a row says that the list is another one. */
  idOf: false | ((row: TRow) => string),
  tries = 3,
): Promise<GetRowsResult<TRow>> => {
  const got = itemsOf(response).length;
  const start = range.kind === "offset" ? range.offset : 0;
  if (got === 0) return ok(endingHere(response, start));
  const block = Math.min(range.limit, Math.ceil(got / blockSize) * blockSize);
  const limit =
    (range.kind === "offset" ? Math.min(block, (count ?? Infinity) - start) : block) - got;
  if (limit <= 0) return ok(response);
  const rest: Range =
    range.kind === "offset"
      ? { ...range, offset: start + got, limit }
      : { ...range, cursor: response.nextCursor!, limit };
  const answer = await ask(rest);
  if (!answer.ok) return answer;
  const more = answer.value;
  const items = [...itemsOf(response), ...itemsOf(more)];
  // A row that moved from the one part to the other.
  const isTwice =
    idOf && more.kind === "flat" && new Set((items as TRow[]).map(idOf)).size < items.length;
  if (tries > 0 && (isTwice || (count !== undefined && (countOf(more) ?? count) !== count))) {
    const again = await ask(range);
    const now = again.ok ? countOf(again.value) : undefined;
    // The list may end in it by now: without a cursor "the rest" would be the start of the list.
    return again.ok && isCutShort(again.value, range, now)
      ? completePage(again.value, range, blockSize, now, ask, idOf, tries - 1)
      : again;
  }
  if (itemsOf(more).length === 0 && range.kind === "offset") {
    return ok(endingHere(response, start + got));
  }
  if (isCutShort(more, rest, count)) {
    return err(
      gridError(
        "validation",
        "The adapter returned too few rows, twice. Declare capabilities.maxPageSize.",
      ),
    );
  }
  // The second page decides what follows: without a cursor of its own, nothing does.
  const { nextCursor: _first, ...head } = response;
  return ok({
    ...head,
    ...more,
    ...(more.kind === "flat" ? { rows: items } : { groups: items }),
  } as GetRowsResponse<TRow>);
};
