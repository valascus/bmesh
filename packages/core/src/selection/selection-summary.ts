/**
 * Bulk-bar summary of the selection (master plan §7.1, §8.4.10, P-ACT-3).
 *
 * Ticked ids whose rows the grid holds are summed locally, exactly (decimal strings, INV-10), and a
 * toggle only adds or subtracts its row. Everything else is the server's answer; a sum over the
 * loaded part of a selection is never returned.
 */
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { AggregationClause } from "../adapter/query";
import type { SelectionSummary } from "../adapter/selection-filter";
import type { DecimalString, DimensionedAggregate } from "../aggregates/aggregates";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import type { GridApi } from "../grid/grid-api";
import { aggregateByDimension } from "../grouping/aggregate-by-dimension";
import { compareDimensions, DecimalAccumulator, parseDecimal } from "../values/money";
import { needsMaterialisation, toFilter, type Selection } from "./sel";
import { peekSelectionHost, selectionHostOf, type SelectionHost } from "./selection-host";

export interface SelectionSummaryOptions<TRow> {
  /**
   * What to aggregate, e.g. `{ field: "amount", function: "sum", as: "amount", by: ["side", "ccy"] }`.
   * `byDimension` lists the results of every clause, in clause order.
   */
  readonly aggregations: readonly AggregationClause<TRow>[];
  readonly signal?: AbortSignal;
}

/** Above this many changed rows a full pass is as cheap as the delta. */
const MAX_DELTA = 32;

interface Local<TRow> {
  readonly rows: ReadonlyMap<string, TRow>;
  readonly byClause: readonly (readonly DimensionedAggregate[])[];
}
interface Entry<TRow> {
  readonly selection: Selection<TRow>;
  readonly dataKey: string;
  readonly summary: SelectionSummary;
}
interface Cache<TRow> {
  /** The sums read the values its columns define, and its rows. */
  readonly adapter: unknown;
  /** Per aggregation set. */
  readonly last: Map<string, Entry<TRow>>;
  readonly local: Map<string, Local<TRow>>;
  /** Which ids match the query of `matchKey`. */
  matchKey: string;
  matches: Map<string, boolean>;
}

const caches = /* @__PURE__ */ new WeakMap<object, Cache<unknown>>();
const cacheOf = <TRow>(api: GridApi<TRow>, adapter: unknown): Cache<TRow> => {
  let cache = caches.get(api) as Cache<TRow> | undefined;
  if (cache?.adapter !== adapter) {
    cache = { adapter, last: new Map(), local: new Map(), matchKey: "", matches: new Map() };
    caches.set(api, cache as Cache<unknown>);
  }
  return cache as Cache<TRow>;
};

const keyOf = <TRow>(aggregations: readonly AggregationClause<TRow>[]): string =>
  JSON.stringify(aggregations.map((a) => [a.function, a.field, a.as, a.by]));

/**
 * Changes with the query and with the data: what a cached answer is valid for. Other rows that land,
 * as in a scroll, are no change.
 */
const dataKeyOf = <TRow>({ changedAt, heldAt, query }: SelectionHost<TRow>): string =>
  `${changedAt()}|${heldAt()}|${query.rowKey()}`;

/** Adds (or subtracts) partial sums; `undefined` when only a full pass is exact. */
const merge = (
  into: readonly DimensionedAggregate[],
  part: readonly DimensionedAggregate[],
  sign: 1 | -1,
): readonly DimensionedAggregate[] | undefined => {
  const dims = (a: DimensionedAggregate) => a.dimensions ?? [a.dimension];
  const byKey = new Map(into.map((a) => [JSON.stringify(dims(a)), a]));
  for (const change of part) {
    const key = JSON.stringify(dims(change));
    const base = byKey.get(key);
    if (!base) {
      if (sign < 0) return undefined;
      byKey.set(key, change);
      continue;
    }
    const count = (base.count ?? 0) + sign * (change.count ?? 0);
    if (count === 0) {
      byKey.delete(key);
      continue;
    }
    let value: DecimalString | number;
    if (typeof base.value === "string" && typeof change.value === "string") {
      const a = parseDecimal(base.value);
      const b = parseDecimal(change.value);
      if (!a.ok || !b.ok) return undefined;
      const sum = new DecimalAccumulator();
      sum.add(a.value);
      sum.add({ minor: BigInt(sign) * b.value.minor, scale: b.value.scale });
      value = sum.value();
    } else if (typeof base.value === "number" && typeof change.value === "number") {
      value = base.value + sign * change.value;
      // Float sums depend on the order of the rows: only integers are exact.
      if (![base.value, change.value, value].every(Number.isSafeInteger)) return undefined;
    } else return undefined;
    byKey.set(key, { ...base, value, count });
  }
  return [...byKey.values()].sort((a, b) => compareDimensions(dims(a), dims(b)));
};

const localAggregates = <TRow>(
  previous: Local<TRow> | undefined,
  rows: ReadonlyMap<string, TRow>,
  aggregations: readonly AggregationClause<TRow>[],
  columns: readonly ColumnDef<TRow>[],
): Local<TRow>["byClause"] => {
  const all = [...rows.values()];
  if (!previous) return aggregations.map((clause) => aggregateByDimension(all, clause, columns));
  const added = [...rows].flatMap(([id, row]) => (previous.rows.get(id) === row ? [] : [row]));
  const removed = [...previous.rows].flatMap(([id, row]) => (rows.get(id) === row ? [] : [row]));
  const small = added.length + removed.length <= MAX_DELTA;
  return aggregations.map((clause, i) => {
    const additive = clause.function === "sum" || clause.function === "count";
    const base = small && additive ? previous.byClause[i] : undefined;
    const grown = base && merge(base, aggregateByDimension(added, clause, columns), 1);
    return (
      (grown && merge(grown, aggregateByDimension(removed, clause, columns), -1)) ??
      aggregateByDimension(all, clause, columns)
    );
  });
};

/** Derived columns aggregate their `sortValue` when they have no `valueGetter` (§7.15). */
const valueColumns = <TRow>(columns: readonly ColumnDef<TRow>[]): readonly ColumnDef<TRow>[] =>
  columns.map((column) =>
    isFieldBackedColumn(column) || column.valueGetter || !column.sortValue
      ? column
      : { ...column, valueGetter: column.sortValue },
  );

/** Ticked ids outside the current query; asks the adapter only about ids that are not loaded. */
const hiddenCountOf = async <TRow>(
  api: GridApi<TRow>,
  host: SelectionHost<TRow>,
  selection: Selection<TRow>,
  signal: AbortSignal,
): Promise<AdapterResult<number | undefined>> => {
  const adapter = host.ctx.adapter();
  if (!adapter.matches) return ok(undefined);
  const cache = cacheOf(api, adapter);
  // Not when a ticked row lands again: that row is known to match then, and the others are as before.
  const key = `${host.changedAt()}|${host.query.rowKey()}`;
  if (cache.matchKey !== key) {
    cache.matchKey = key;
    cache.matches = new Map();
  }
  const known = cache.matches;
  // Read for this query. While it loads, the rows of the one before are on screen, and say nothing.
  const queryKey = host.query.rowKey();
  const blocks = host.query.isGrouped() ? host.groupTree.tree().cache : host.fetch.cache;
  const visible = (id: string): boolean =>
    blocks
      .locate(id)
      .some(({ block }) => block.state === "ready" && block.key.queryKey === queryKey);
  const ids = [...selection.include.keys()].filter((id) => !visible(id) && !known.has(id));
  if (ids.length > 0) {
    const query = host.query.committed();
    const result = await host.fetch.aux("matches", "aux", signal, (s) =>
      adapter.matches!({ query, ids, signal: s }),
    );
    if (!result.ok) return result;
    for (const id of ids) known.set(id, result.value.has(id));
  }
  let hidden = 0;
  for (const id of selection.include.keys()) if (!visible(id) && !known.get(id)) hidden += 1;
  return ok(hidden);
};

/**
 * Count, hidden count and aggregates of the grid's selection. `source: "loaded"` when every selected
 * row is held by the grid and was read since the last refresh, else the adapter's
 * `summariseSelection`. Without that capability, sums over rows from before the refresh are
 * `approximate`, and a selection that is not held is a `validation` error, never a partial sum
 * (R-APP-09). While it loads, show
 * {@link peekSelectionSummary}.
 */
export const getSelectionSummary = async <TRow>(
  api: GridApi<TRow>,
  { aggregations, signal }: SelectionSummaryOptions<TRow>,
): Promise<AdapterResult<SelectionSummary>> => {
  const found = selectionHostOf(api, "getSelectionSummary");
  if (!found.ok) return found;
  const host = found.value;
  const adapter = host.ctx.adapter();
  const cache = cacheOf(api, adapter);
  const key = keyOf(aggregations);
  const selection = api.getSelection();
  const dataKey = dataKeyOf(host);
  const since = host.now();
  const abort = signal ?? new AbortController().signal;

  const rows = new Map<string, TRow>();
  if (!needsMaterialisation(selection)) {
    for (const id of selection.include.keys()) {
      const row = host.row(id);
      if (row !== undefined) rows.set(id, row);
    }
  }
  const isLoaded = !needsMaterialisation(selection) && rows.size === selection.include.size;
  // A row that a refresh did not read again may have another amount by now.
  const isCertain = isLoaded && [...rows.keys()].every(host.isCertain);
  const isLocal = isCertain || (isLoaded && !adapter.summariseSelection);
  let base: Omit<SelectionSummary, "hiddenCount">;
  if (isLocal) {
    const previous = cache.local.get(key);
    const columns = valueColumns(host.ctx.schema());
    const byClause = localAggregates(previous, rows, aggregations, columns);
    cache.local.set(key, { rows, byClause });
    base = {
      count: rows.size,
      precision: isCertain ? "exact" : "approximate",
      byDimension: byClause.flat(),
      source: "loaded",
    };
  } else {
    const last = cache.last.get(key);
    if (last?.selection === selection && last.dataKey === dataKey) return ok(last.summary);
    if (!adapter.summariseSelection) {
      return err(
        gridError("validation", "Adapter cannot summarise a selection that is not loaded."),
      );
    }
    const result = await host.fetch.aux("selection-summary", "aux", abort, (s) =>
      adapter.summariseSelection!({
        filter: toFilter(selection),
        dimensions: aggregations,
        signal: s,
      }),
    );
    if (!result.ok) return result;
    base = result.value;
  }
  const hidden = await hiddenCountOf(api, host, selection, abort);
  if (!hidden.ok) return hidden;
  const summary: SelectionSummary = { ...base, hiddenCount: hidden.value };
  // A slow answer never replaces the summary of a newer selection.
  if (api.getSelection() === selection && dataKeyOf(host) === dataKey) {
    cache.last.set(key, { selection, dataKey, summary });
  }
  // The answer is about the data before the last change (DV-05-23).
  return host.changedAt() > since && summary.precision === "exact"
    ? ok({ ...summary, precision: "approximate" })
    : ok(summary);
};

/**
 * The last summary for these aggregations, without computing or requesting anything. `stale` when
 * the selection or the data changed since: show it dimmed while `getSelectionSummary` runs.
 */
export const peekSelectionSummary = <TRow>(
  api: GridApi<TRow>,
  { aggregations }: Pick<SelectionSummaryOptions<TRow>, "aggregations">,
): { readonly summary: SelectionSummary; readonly stale: boolean } | undefined => {
  const host = peekSelectionHost(api);
  const last = host && cacheOf(api, host.ctx.adapter()).last.get(keyOf(aggregations));
  if (!last) return undefined;
  const stale = last.selection !== api.getSelection() || last.dataKey !== dataKeyOf(host);
  return { summary: last.summary, stale };
};
