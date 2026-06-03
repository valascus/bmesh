import type { GroupNode } from "@hbfs-grid/adapter-kit";
import { err, gridError, ok, type AdapterResult, type Query } from "@hbfs-grid/core";

/**
 * Normalized REST envelope the adapter feeds into the kit's `buildGroupRows` /
 * flat-row projection. A flat query expects `rows`; a grouped query expects
 * `groups` (each a {@link GroupNode}). Mirrors the `@hbfs-grid/core/testing` fixture's
 * `POST /rest/rows` response shape: `{ rows | groups, totalCount?, groupCount? }`.
 */
export interface RestResponseEnvelope<TRow> {
  rows?: readonly TRow[];
  groups?: readonly GroupNode[];
  totalCount?: number;
  groupCount?: number;
  nextCursor?: string;
  prevCursor?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * Default response normalizer: accept either a flat `{ rows }` or grouped
 * `{ groups }` envelope plus optional totalCount/groupCount/cursors. A grouped
 * query expects `groups`; a flat query expects `rows`. Anything else is an
 * adapter contract violation.
 */
export const defaultMapResponse = <TRow>(
  raw: unknown,
  query: Query<TRow>,
): AdapterResult<RestResponseEnvelope<TRow>> => {
  if (!isRecord(raw)) {
    return err(gridError("adapter", "REST response was not an object.", raw));
  }

  const grouped = !!query.groupBy?.length;
  const envelope: RestResponseEnvelope<TRow> = {};

  if (typeof raw.totalCount === "number") envelope.totalCount = raw.totalCount;
  if (typeof raw.groupCount === "number") envelope.groupCount = raw.groupCount;
  if (typeof raw.nextCursor === "string") envelope.nextCursor = raw.nextCursor;
  if (typeof raw.prevCursor === "string") envelope.prevCursor = raw.prevCursor;

  if (grouped) {
    if (!Array.isArray(raw.groups)) {
      return err(gridError("adapter", "Grouped REST response is missing `groups`.", raw));
    }
    envelope.groups = raw.groups as readonly GroupNode[];
    return ok(envelope);
  }

  if (!Array.isArray(raw.rows)) {
    return err(gridError("adapter", "Flat REST response is missing `rows`.", raw));
  }
  envelope.rows = raw.rows as readonly TRow[];
  return ok(envelope);
};
