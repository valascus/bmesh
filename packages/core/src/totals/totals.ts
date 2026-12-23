/**
 * Totals of the rows that match (master plan §7.10, §8.6, D-20).
 *
 * One request of its own (`aux: "totals"`) per query, without the order and the groups: a page of one
 * row with the aggregations. Sorting, paging and hiding a column ask for nothing. The values on screen
 * always belong to a query that is named (`queryKey`) and never to another one than the rows without
 * being marked: an answer waits until the rows of its query are there (E-120).
 *
 * With deferred live changes the totals are those of the list on screen. The server adds what waits, so
 * an answer that may contain such a change is not shown; the apply asks again.
 */
import type { AdapterResult } from "../adapter/errors";
import { err, gridError, ok } from "../adapter/errors";
import type { AggregationClause, ComputedColumnRequest, Query, Range } from "../adapter/query";
import type { GetRowsResponse } from "../adapter/adapter";
import type { AggregateValue } from "../aggregates/aggregates";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { validateAggregations } from "../grid/group-validation";
import { valueOrThrow } from "../grid/grid-config-error";
import { definedProps } from "../grid/internal/defined-props";
import { createTaskScope } from "../grid/internal/task-scope";
import { deepValueEquals } from "../grid/state-codec";
import { namesField } from "../live/names-field";
import { canonicalQueryKey } from "../query/canonical-key";
import { programmaticFilterFieldIds } from "../query/state-refs";
import { formatTotal } from "./format-total";
import type { TotalsDeps, TotalsModel, TotalsSpec, TotalsState } from "./totals-model";

/** Live changes are summed at most this often, however fast they come. */
export const LIVE_TOTALS_MS = 500;

interface Flight {
  readonly controller: AbortController;
  /** Something changed since it was sent: its answer may lack that. */
  again?: boolean;
  /** Live changes wait that its answer may have. */
  mixed?: boolean;
}

const list = (value: string | readonly string[] | undefined): readonly string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : value;

const createTotals = <TRow>(deps: TotalsDeps<TRow>, initial: TotalsSpec | undefined): void => {
  const { api, ctx, store, fetch, query, selection } = deps;
  const tasks = createTaskScope(ctx.scheduler);

  let spec: TotalsSpec | undefined;
  let clauses: readonly AggregationClause<TRow>[] = [];
  let controlled = false;
  let state: TotalsState = {
    status: "idle",
    columns: [],
    values: {},
    count: undefined,
    countPrecision: "none",
    queryKey: "",
  };

  let adapter = ctx.adapter();
  let schema: readonly ColumnDef<TRow>[] | undefined;
  let rowKey: string | undefined;
  /** What the totals of the committed query are asked with; undefined when they cannot be. */
  let wanted: { readonly key: string; readonly query: Omit<Query<TRow>, "range"> } | undefined;
  /** `state.values` are the sums of this query, and nothing changed since. */
  let current: string | undefined;
  let flight: Flight | undefined;
  let cancelAsk: (() => void) | undefined;
  /** An answer that waits for the rows of its query. */
  let held: (() => void) | undefined;
  /** A change waits that the next list has and these totals do not. */
  let owed = false;
  let wasStale = false;

  // ─── State ──────────────────────────────────────────────────────────────────
  const publish = (next: Partial<TotalsState>, isOwed = false): void => {
    const merged = { ...state, error: undefined, ...next };
    if (deepValueEquals(state, merged)) return;
    state = merged;
    const write = isOwed ? store.updateOwed : store.update;
    write((s) => ({ ...s, totals: state }));
    // The rows of the new query may come in this task: one render for both.
    if (isOwed) tasks.frame(store.flushOwed);
  };
  /** Without values: there is nothing left to come back to either. */
  const clear = (
    next: Pick<TotalsState, "status"> & Partial<TotalsState>,
    isOwed = false,
  ): void => {
    current = undefined;
    publish(
      { ...next, values: {}, count: undefined, countPrecision: "none", queryKey: "" },
      isOwed,
    );
  };
  const isStale = (): boolean => store.getSnapshot().live?.stale === true;
  const isDeferred = (): boolean => store.getSnapshot().live?.mode === "defer";

  // ─── The query ──────────────────────────────────────────────────────────────
  const clausesOf = (
    of: TotalsSpec | undefined,
    from: readonly ColumnDef<TRow>[],
  ): AdapterResult<readonly AggregationClause<TRow>[]> => {
    const made: AggregationClause<TRow>[] = [];
    for (const id of of?.columns ?? []) {
      const column = from.find((candidate) => candidate.id === id);
      if (!column || !isFieldBackedColumn(column)) {
        return err(gridError("validation", `Totals: "${id}" is not a column with a field.`));
      }
      const by = of?.by;
      made.push({ function: "sum", field: column.field, as: id, ...(by ? { by } : {}) });
    }
    return ok(made);
  };
  const supports = (made: readonly AggregationClause<TRow>[]): boolean => {
    const { aggregations } = ctx.capabilities();
    return (
      made.length > 0 &&
      (aggregations.byDimension === true || made.every(({ by }) => !list(by).length)) &&
      validateAggregations(made, ctx.schema(), aggregations).ok
    );
  };
  /** The computed columns that the sums or the filter read. Showing another one changes no sum. */
  const computedFor = (
    of: Omit<Query<TRow>, "range">,
  ): readonly ComputedColumnRequest[] | undefined => {
    if (!ctx.capabilities().computedColumns) return undefined;
    const read = new Set<string>([
      ...clauses.flatMap(({ field, by }) => [String(field), ...list(by)]),
      ...programmaticFilterFieldIds(of.filter),
      ...(of.search?.fields ?? []),
    ]);
    const used = ctx
      .schema()
      .filter(
        (column) =>
          column.source?.kind === "computed" &&
          [column.id, column.serverKey, isFieldBackedColumn(column) ? column.field : ""].some(
            (name) => name && read.has(name),
          ),
      )
      .map(({ id, type, source }) => ({
        id,
        dataType: type,
        expression: source!.expression,
      })) as ComputedColumnRequest[];
    return used.length > 0 ? used.sort((a, b) => (a.id < b.id ? -1 : 1)) : undefined;
  };
  const readQuery = (): typeof wanted => {
    if (!supports(clauses)) return undefined;
    const view = query.committed();
    const { filter, search, params } = view;
    const of = {
      ...definedProps({ filter, search, params, computedColumns: computedFor(view) }),
      aggregations: clauses,
    } as Omit<Query<TRow>, "range">;
    const key = canonicalQueryKey(of, { for: "totals" });
    return key.ok ? { key: key.value, query: of } : undefined;
  };

  // ─── Requests ───────────────────────────────────────────────────────────────
  const drop = (): void => {
    flight?.controller.abort();
    flight = held = undefined;
    cancelAsk?.();
    cancelAsk = undefined;
  };
  /** Asks within a frame, once for everything that changed in it, or `wait` ms after the first change. */
  const ask = (wait = 0): void => {
    if (!ctx.isLive() || !wanted) return;
    if (wait > 0 && cancelAsk) return;
    cancelAsk?.();
    cancelAsk = wait > 0 ? tasks.after(wait, send) : tasks.frame(send);
  };
  /** The values are not those of the rows any more. */
  const outdate = (wait = 0): void => {
    current = undefined;
    if (!wanted) return;
    if (!ctx.isLive()) return;
    publish({ status: "loading" });
    ask(wait);
  };
  /** Live changes wait and nothing is being read: an answer now would have them. */
  const wait = (): void => {
    drop();
    owed = true;
    clear({ status: "unavailable" });
  };
  /** Rows of the query are on screen, and none that the server has yet are kept from it. */
  const isShown = (): boolean => store.getSnapshot().queryState.kind === "success" && !isStale();
  const land = (key: string, response: GetRowsResponse<TRow>, isLast: boolean): void => {
    const { aggregates = {}, totalCount } = response;
    const given = clauses.filter(({ as }) => aggregates[as] !== undefined);
    if (given.length === 0) {
      clear({ status: "unavailable" });
      return;
    }
    if (isLast) current = key;
    publish({
      status: isLast ? "ready" : "loading",
      values: Object.fromEntries(
        given.map(({ as }) => [as, aggregates[as]] as [string, AggregateValue]),
      ),
      count: totalCount,
      countPrecision: totalCount === undefined ? "none" : ctx.capabilities().totalCount,
      queryKey: key,
    });
  };
  const send = (): void => {
    cancelAsk = undefined;
    if (!ctx.isLive() || !wanted) return;
    if (flight) {
      flight.again = true;
      return;
    }
    const { key, query: of } = wanted;
    const own: Flight = { controller: new AbortController() };
    flight = own;
    held = undefined;
    // What waits until now is in this answer; the rows that are being read have it too.
    owed = false;
    const range: Range =
      ctx.capabilities().pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: 1 }
        : { kind: "offset", offset: 0, limit: 1 };
    void fetch
      .aux("totals", "group-expand", own.controller.signal, (signal, reason) =>
        ctx.adapter().getRows({ range, ...of }, { signal, reason }),
      )
      .then((answer) => {
        if (flight !== own) return; // another query, a stop or another adapter
        flight = undefined;
        // When they do not wait any more, the totals are being asked for again (`settle`).
        if (own.mixed && isStale()) wait();
        else if (answer.ok) {
          held = () => land(key, answer.value, !own.again && !cancelAsk);
          settle();
        } else if (!own.again) {
          clear({ status: "error", error: answer.error });
        }
        if (own.again) ask();
      });
  };

  // ─── What the grid hears ────────────────────────────────────────────────────
  /** After each publication: another query or adapter, rows that landed, changes that were applied. */
  const settle = (): void => {
    const isOther = adapter !== ctx.adapter();
    const columns = ctx.schema();
    if (isOther || schema !== columns || rowKey !== query.rowKey()) {
      // A computed column may be another one now, or gone, also while no row has it.
      if (schema !== columns) {
        const next = clausesOf(spec, columns);
        clauses = next.ok ? next.value : [];
      }
      adapter = ctx.adapter();
      schema = columns;
      rowKey = query.rowKey();
      renew(isOther);
    }
    const stale = isStale();
    const applied = wasStale && !stale;
    wasStale = stale;
    if (applied && owed) {
      owed = false;
      outdate();
    }
    if (held && isShown()) {
      const show = held;
      held = undefined;
      show();
    }
  };
  /** The query, the columns or the adapter changed: other totals, unless they are the same after all. */
  const renew = (isOther = false): void => {
    const before = wanted?.key;
    wanted = readQuery();
    if (isOther) current = undefined;
    else if (before !== undefined && wanted?.key === before) return;
    drop();
    owed = false;
    const columns = spec?.columns ?? [];
    if (!wanted) {
      clear({ status: columns.length > 0 ? "unavailable" : "idle", columns });
    } else if (current === wanted.key) publish({ status: "ready", columns }, true);
    else {
      (isOther ? clear : publish)({ status: "loading", columns }, true);
      ask();
    }
  };

  const { announced, countsStale, start, halt } = selection;
  Object.assign(selection, {
    announced(patch, waits) {
      announced(patch, waits);
      // The order of the rows is no matter, and neither is a field that no sum or filter reads.
      if (!wanted || (patch && (patch.kind === "row-move" || !namesField(patch, wanted.key)))) {
        return;
      }
      if (waits) {
        owed = true;
        if (flight) flight.mixed = true;
        return;
      }
      const isSaved = patch && "origin" in patch && patch.origin !== undefined;
      outdate(!patch || isSaved || isDeferred() ? 0 : LIVE_TOTALS_MS);
    },
    countsStale(heard) {
      countsStale(heard);
      if (!heard) outdate();
    },
    start() {
      start();
      // No change was heard while the grid did not run.
      if (ctx.adapter().subscribe) current = undefined;
      if (wanted && current !== wanted.key) outdate();
    },
    halt() {
      halt();
      drop();
      tasks.cancelAll();
      store.flushOwed();
    },
  } satisfies TotalsDeps<TRow>["selection"]);

  const { toQuery } = query;
  query.toQuery = (range) => {
    const own = toQuery(range);
    if (!query.isGrouped() || spec?.groupSubtotals === false || !wanted) return own;
    const asked = own.aggregations ?? [];
    const more = clauses.filter(({ as }) => !asked.some((clause) => clause.as === as));
    return { ...own, aggregations: [...asked, ...more] };
  };

  // ─── API ────────────────────────────────────────────────────────────────────
  const { retry } = api;
  Object.assign(api, {
    setTotals(next, byOption = false) {
      if (api.status === "destroyed") {
        return err(gridError("lifecycle", "Grid has been destroyed."));
      }
      controlled ||= byOption;
      if (deepValueEquals(next, spec)) return ok(undefined);
      if (controlled && !byOption) {
        const message = '"totals" is controlled by the useGridApi option; change it there.';
        return err({ ...gridError("validation", message), code: "controlled-option" });
      }
      const made = clausesOf(next, ctx.schema());
      if (!made.ok) return made;
      const showsSubtotals = query.isGrouped() && ctx.isLive();
      spec = next && structuredClone(next);
      clauses = made.value;
      renew();
      // The groups bring their sums with them.
      if (showsSubtotals) return api.refresh();
      if (isStale() && wanted && current !== wanted.key) wait();
      return ok(undefined);
    },
    retry() {
      const result = retry();
      if (result.ok && state.status === "error") {
        if (isStale()) wait();
        else outdate();
      }
      return result;
    },
    _totalText: (value) => formatTotal(value, { locale: store.getSnapshot().locale }).join(", "),
  } satisfies Partial<TotalsDeps<TRow>["api"]>);

  clauses = valueOrThrow(clausesOf(initial, ctx.schema()));
  spec = initial;
  store.subscribe(settle);
  settle();
};

/**
 * The option that sums columns over all rows that match the query, one total per currency:
 * `createGrid({ totals: totals({ columns: ["amount"], by: "currency" }) })`, or the same option of
 * `useGridApi`. The state is `snapshot.totals`; `<TotalsFooter>` of `@bmesh/react` shows it.
 */
export const totals = (spec?: TotalsSpec): TotalsModel => ({
  spec,
  create: (deps) => createTotals(deps, spec),
});
