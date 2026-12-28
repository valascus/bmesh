/**
 * Totals of the rows that match (master plan §7.10, §8.6, D-20).
 *
 * One request of its own (`aux: "totals"`) per query, without the order and the groups: a page of one
 * row with the aggregations.
 *
 * **The rule** (`judge`). Totals are `ready` only when they and all rows on screen were asked for after
 * the last thing that may have changed the data, and nothing waits that one of them has and the other
 * does not. A push may have, whatever it says and whatever query it names; so may a save, a refresh, a
 * start, and a query that was left and came back. A push that the list takes in place counts as read.
 * Otherwise they are `loading`, and asked for again when that can help.
 *
 * A push can come after the answer that has its change already. In apply mode it is asked about again. With
 * deferred changes nobody can know which answers have it, when one was read shortly before (`QUIET_MS`):
 * then there are no totals until the apply.
 *
 * Without pushes nobody tells that the data moved between two answers. The exact counts of the rows and
 * of the totals are compared then; a change that leaves the count alone is not noticed until a refresh.
 */
import type { GetRowsResponse } from "../adapter/adapter";
import type { AdapterResult } from "../adapter/errors";
import { invalid, ok } from "../adapter/errors";
import type { AggregationClause, ComputedColumnRequest, Query, Range } from "../adapter/query";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { pathKeyOf } from "../group-tree/path-key";
import type { AggregateValue } from "../aggregates/aggregates";
import { isFieldBackedColumn, type ColumnDef } from "../columns/column-def";
import { zoneOf } from "../query/computed-column-def";
import { fitClauses, type QueryMisfit } from "../query/check-query";
import { valueOrThrow } from "../grid/grid-config-error";
import { definedProps } from "../grid/internal/defined-props";
import { sameItems } from "../grid/internal/equality";
import { createOptionLock } from "../grid/internal/option-lock";
import { createTaskScope } from "../grid/internal/task-scope";
import { deepValueEquals } from "../grid/state-codec";
import { lifecycleErr } from "../lifecycle/lifecycle";
import { namedBy, queryNames, type QueryNames } from "../live/names-field";
import type { LivePatch } from "../live/patch";
import { queryKeyOf } from "../query/canonical-key";
import { programmaticFilterFieldIds } from "../query/state-refs";
import { formatTotalIn, markUnknown } from "./format-total";
import type { TotalsDeps, TotalsModel, TotalsSpec, TotalsState } from "./totals-model";

/** One query is summed at most this often, whatever happens. */
export const TOTALS_INTERVAL_MS = 500;
/** While changes keep coming the pause doubles up to this. */
const MAX_INTERVAL_MS = 5_000;
/**
 * A push says nothing about when it happened, and may be this late. So a change that comes sooner after a
 * read may be in its answer; and a stream of changes has ended when none came for so long.
 */
export const QUIET_MS = 1_000;

/** An answer. `asked` and `landed` are moments of the clock below. */
interface Totals extends Pick<TotalsState, "values" | "count" | "queryKey" | "error"> {
  readonly asked: number;
  readonly landed: number;
}

/** Requests that bring more of the list on screen. Any other reads the list again. */
const PAGING = new Set<FetchReason["kind"]>([
  "window",
  "group-window",
  "group-expand",
  "row-children",
]);

const list = (value: string | readonly string[] | undefined): readonly string[] =>
  value === undefined ? [] : typeof value === "string" ? [value] : value;

const createTotals = <TRow>(deps: TotalsDeps<TRow>, initial: TotalsSpec | undefined): void => {
  const { api, ctx, store, fetch, groupTree, query, selection } = deps;
  const tasks = createTaskScope(ctx.scheduler);

  let spec: TotalsSpec | undefined;
  let clauses: readonly AggregationClause<TRow>[] = [];
  const refusal = createOptionLock("totals", "it");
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
  let wanted:
    | {
        readonly key: string;
        readonly query: Omit<Query<TRow>, "range">;
        readonly names: QueryNames;
      }
    | undefined;
  /** The last answer; also of the query before this one, which may come back. */
  let last: Totals | undefined;
  let flight: AbortController | undefined;
  let cancelAsk: (() => void) | undefined;
  /** The last request, by the scheduler. */
  let sent = { key: "", at: 0 };
  /** The number of rows for which the totals were asked again because they counted others. */
  let doubted: number | undefined;

  // ─── The clock: what happened before what ───────────────────────────────────
  let clock = 0;
  const tick = (): number => (clock += 1);
  /** The last change that the list has: a push it took, a save, a refresh. */
  let changed = 0;
  let pushed = 0;
  /** The first push that may still wait (deferred live changes). */
  let waiting = Infinity;
  /** When anything was last read, by the scheduler. */
  let readAt = -Infinity;
  /** The last push that counts, and the first of its stream. */
  let pushedAt = -Infinity;
  let streamAt = -Infinity;
  let pause = TOTALS_INTERVAL_MS;
  /** The list was last read again. */
  let read = 0;
  /** The last push for the list as it is, and the last of them that it has taken. */
  let told = 0;
  let taken = 0;
  let isDirty = true;
  let wasStale = false;
  const push = (): void => {
    const now = ctx.scheduler.now();
    pushed = tick();
    // Before everything, when an answer may have it that is here already.
    if (waiting === Infinity) waiting = now - readAt < QUIET_MS ? 0 : pushed;
    if (now - pushedAt >= QUIET_MS) streamAt = now;
    pushedAt = now;
    isDirty = true;
  };
  const change = (): void => {
    changed = tick();
    isDirty = true;
  };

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
  const clear = (next: Pick<TotalsState, "status"> & Partial<TotalsState>, isOwed = false): void =>
    publish(
      { ...next, values: {}, count: undefined, countPrecision: "none", queryKey: "" },
      isOwed,
    );

  // ─── The query ──────────────────────────────────────────────────────────────
  const clausesOf = (
    of: TotalsSpec | undefined,
    from: readonly ColumnDef<TRow>[],
  ): AdapterResult<readonly AggregationClause<TRow>[]> => {
    const made: AggregationClause<TRow>[] = [];
    for (const id of of?.columns ?? []) {
      const column = from.find((candidate) => candidate.id === id);
      if (!column || !isFieldBackedColumn(column)) {
        return invalid(`Totals: "${id}" is not a column with a field.`);
      }
      const by = of?.by;
      made.push({ function: "sum", field: column.field, as: id, ...(by && { by }) });
    }
    return ok(made);
  };
  const supports = (made: readonly AggregationClause<TRow>[]): boolean => {
    const misfits: QueryMisfit[] = [];
    const { capabilities, local = false } = ctx.adapter();
    fitClauses({ aggregations: made }, { columns: ctx.schema(), capabilities, local }, misfits);
    return made.length > 0 && misfits.length === 0;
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
      .map((column) => ({
        id: column.id,
        dataType: column.type,
        expression: column.source!.expression,
        ...zoneOf(column),
      })) as ComputedColumnRequest[];
    return used.length > 0 ? used : undefined;
  };
  const readQuery = (): typeof wanted => {
    if (!supports(clauses)) return undefined;
    const view = query.committed();
    const { filter, search, params } = view;
    const of = {
      ...definedProps({ filter, search, params, computedColumns: computedFor(view) }),
      aggregations: clauses,
    } as Omit<Query<TRow>, "range">;
    const key = queryKeyOf(of, "totals");
    if (!key.ok) return undefined;
    // The sums, and the columns they are split by, which may be named by their id.
    const summed = clauses.flatMap(({ field, by }) => [
      String(field),
      ...list(by).map((name) => {
        const fields = ctx.schema().filter(isFieldBackedColumn);
        const isField = fields.some(({ field }) => field === name);
        return (!isField && fields.find(({ id }) => id === name)?.field) || name;
      }),
    ]);
    const names: QueryNames = new Map([
      ...summed.map((field) => [field, "aggregations"] as const),
      ...queryNames(of, ctx.schema()),
    ]);
    return { key: key.value, query: of, names };
  };

  // ─── The rule ───────────────────────────────────────────────────────────────
  /** Every row on screen was read, or patched, since the last refresh. */
  const isSettled = (): boolean => {
    const { queryState, rows } = store.getSnapshot();
    if (queryState.kind !== "success" || fetch.isOutdated() || taken < told) return false;
    const tree = query.isGrouped() ? groupTree.tree() : undefined;
    const { locate } = tree?.cache ?? fetch.blockCache;
    return rows.every((row) => {
      if (row.kind === "data") return locate(row.rowId).at(-1)?.block.state === "ready";
      if (row.kind !== "group") return true;
      return tree?.listOf(pathKeyOf(row.group))?.state === "ready";
    });
  };
  const judge = (isOwed = false): void => {
    if (!wanted || !ctx.isLive()) return;
    isDirty = false;
    const { live, totalCount } = store.getSnapshot();
    if (!live?.stale) waiting = Infinity;
    /** Something waits that may be in a total. */
    const isHeld = waiting < Infinity;
    // Otherwise the list has all that was told.
    if (!isHeld) changed = Math.max(changed, pushed);
    const own = last?.queryKey === wanted.key ? last : undefined;
    const isSure = isSettled();
    let asks = !own || own.asked < changed;
    if (own && !own.error && !asks && isSure && waiting > Math.max(own.landed, read)) {
      const isExact = ctx.capabilities().totalCount === "exact";
      if (isExact && own.count !== undefined && own.count !== (totalCount ?? 0)) {
        asks = doubted !== totalCount;
        doubted = totalCount;
      } else if (Object.keys(own.values).length > 0) {
        doubted = undefined;
        // Asked for on a snapshot that did not have the new count of the rows yet.
        cancel();
        publish({ status: "ready", ...shownOf(own) }, isOwed);
        return;
      }
    }
    if (flight) asks = false;
    else if (own?.error && !asks) {
      clear({ status: "error", error: own.error });
      return;
    } else if (isSure && (isHeld || !asks)) {
      // The server adds what waits, and counts what it counts: another answer is no better.
      clear({ status: "unavailable" }, isOwed);
      return;
    }
    // Not the sums of a list that is not here, or that has what waits.
    const isHere =
      own && !own.error && !isHeld && store.getSnapshot().queryState.kind === "success";
    publish({ status: "loading", ...(isHere && shownOf(own)) }, isOwed);
    if (asks) ask();
  };
  const shownOf = ({ values, count, queryKey }: Totals): Partial<TotalsState> => ({
    values,
    count,
    queryKey,
    countPrecision: count === undefined ? "none" : ctx.capabilities().totalCount,
  });
  /** The request that is planned is not needed any more. */
  const cancel = (): void => {
    cancelAsk?.();
    cancelAsk = undefined;
  };
  let isSoon = false;
  /** After what is happening now: a refresh marks its rows next. */
  const judgeSoon = (): void => {
    if (isSoon) return;
    isSoon = true;
    tasks.microtask(() => {
      isSoon = false;
      judge();
    });
  };

  // ─── Requests ───────────────────────────────────────────────────────────────
  const drop = (): void => {
    flight?.abort();
    flight = undefined;
    cancel();
  };
  /** Within a frame, once for everything that happens in it; later when it was asked just now. */
  const ask = (): void => {
    if (cancelAsk) return;
    const now = ctx.scheduler.now();
    const quietIn = pushedAt + QUIET_MS - now;
    if (quietIn <= 0) pause = TOTALS_INTERVAL_MS;
    const wait = sent.key === wanted?.key ? sent.at + pause - now : 0;
    if (wait <= 0) cancelAsk = tasks.frame(send);
    else if (quietIn <= 0 || wait <= quietIn) cancelAsk = tasks.after(wait, send);
    else {
      // The pause is shorter when the stream has ended by then.
      cancelAsk = tasks.after(quietIn, () => {
        cancelAsk = undefined;
        ask();
      });
    }
  };
  const send = (): void => {
    cancelAsk = undefined;
    if (!ctx.isLive() || !wanted) return;
    const { key, query: of } = wanted;
    const asked = tick();
    const own = new AbortController();
    flight = own;
    const now = ctx.scheduler.now();
    const isStream = sent.key === key && sent.at >= streamAt && now - pushedAt < QUIET_MS;
    pause = isStream ? Math.min(pause * 2, MAX_INTERVAL_MS) : TOTALS_INTERVAL_MS;
    sent = { key, at: now };
    readAt = now;
    const range: Range =
      ctx.capabilities().pagination === "cursor"
        ? { kind: "cursor", direction: "next", limit: 1 }
        : { kind: "offset", offset: 0, limit: 1 };
    void fetch
      .aux("totals", "group-expand", own.signal, (signal, reason) =>
        ctx.adapter().getRows({ range, ...of }, { signal, reason }),
      )
      .then((answer) => {
        if (flight !== own) return; // another query, a stop or another adapter
        flight = undefined;
        const { aggregates = {}, totalCount }: Partial<GetRowsResponse<TRow>> = answer.ok
          ? answer.value
          : {};
        const values: Record<string, AggregateValue> = {};
        for (const { as } of clauses) {
          const value = aggregates[as];
          if (value !== undefined) values[as] = markUnknown(value);
        }
        const error = answer.ok ? undefined : answer.error;
        readAt = ctx.scheduler.now();
        last = { queryKey: key, asked, landed: tick(), values, count: totalCount, error };
        judge();
      });
  };

  // ─── What the grid hears ────────────────────────────────────────────────────
  let counted: number | undefined;
  /** After each publication: another query or adapter, rows that landed, changes that were applied. */
  const settle = (): void => {
    const isOther = adapter !== ctx.adapter();
    const columns = ctx.schema();
    const { live, totalCount } = store.getSnapshot();
    const isStale = live?.stale === true;
    // The app or the grid says so, and no push did.
    if (isStale && live.reason !== "patches" && waiting === Infinity) push();
    isDirty ||= isStale !== wasStale || counted !== totalCount;
    wasStale = isStale;
    counted = totalCount;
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
    } else if (isDirty || state.status !== "ready") judge();
  };
  /** The query, the columns or the adapter changed: other totals, unless they are the same after all. */
  const renew = (isOther = false): void => {
    const before = wanted?.key;
    wanted = readQuery();
    const columns = spec?.columns ?? [];
    if (isOther) last = undefined;
    else if (before !== undefined && wanted?.key === before) {
      judge();
      return;
    }
    drop();
    doubted = undefined;
    if (!wanted) clear({ status: columns.length > 0 ? "unavailable" : "idle", columns });
    else {
      if (isOther || !ctx.isLive()) (isOther ? clear : publish)({ status: "loading", columns });
      else state = { ...state, columns };
      judge(true);
    }
  };

  ctx.diagnostics.api.subscribe((event) => {
    if (!("phase" in event) || event.reason.kind === "aux") return;
    readAt = ctx.scheduler.now();
    const hasLanded = event.phase === "end" && event.outcome === "ok";
    if (hasLanded && !PAGING.has(event.reason.kind)) read = tick();
    // Rows of another query were asked for. What an adapter tells is about that one now (D-P3-35);
    // without pushes the rows of before stay as they were until others are here.
    const isLeft = ctx.adapter().subscribe ? event.phase === "start" : hasLanded;
    if (isLeft && last && last.queryKey !== wanted?.key) last = undefined;
    judgeSoon();
  });

  const { announced, countsStale, start, halt } = selection;
  const { shows } = query;
  /** The selection tells itself that all may be different: that is no push. */
  let isCounting = false;
  /** A push has come, and no patch of it yet. */
  let isEmpty = false;
  // Asked with every push before anything is done with it. A reset asks it too, of the query before.
  query.shows = (of) => {
    if (rowKey === query.rowKey()) {
      isEmpty = true;
      tasks.microtask(() => {
        // Rows changed that the view does not show.
        if (isEmpty) push();
        isEmpty = false;
        judge();
      });
    }
    return shows(of);
  };
  /** A new value changes a total when the query or the sums name its field. */
  const counts = (patch: LivePatch<TRow> | undefined): boolean =>
    !patch || !wanted || namedBy(patch, wanted.names, api.getRow) !== undefined;
  Object.assign(selection, {
    announced(patch, waits) {
      announced(patch, waits);
      isEmpty = false;
      if (isCounting || !counts(patch)) return;
      // The list has the user's own save at once, also while other changes wait.
      if (patch && "origin" in patch && patch.origin !== undefined) change();
      else push();
      if (waits) return;
      judge();
      // The list takes it with the next frame, and that may still be to come in this one.
      const own = (told = clock);
      tasks.frame(() =>
        tasks.frame(() => {
          taken = Math.max(taken, own);
          judge();
        }),
      );
    },
    countsStale(heard) {
      isCounting = true;
      countsStale(heard);
      isCounting = false;
      if (heard) return;
      change();
      judgeSoon();
    },
    start() {
      start();
      // No change was heard while the grid did not run.
      if (ctx.adapter().subscribe) change();
      judge();
    },
    halt() {
      halt();
      drop();
      tasks.cancelAll();
      isSoon = false;
      taken = told;
      store.flushOwed();
    },
  } satisfies TotalsDeps<TRow>["selection"]);

  const { toQuery, names } = query;
  const hasSubtotals = (): boolean =>
    query.isGrouped() && spec?.groupSubtotals !== false && wanted !== undefined;
  // The group rows have these sums, so a new value of one of their fields has the groups read again.
  let merged: { readonly from: readonly QueryNames[]; readonly names: QueryNames } | undefined;
  query.names = () => {
    const own = names();
    if (!hasSubtotals()) return own;
    const from = [own, wanted!.names];
    if (!merged || !sameItems(merged.from, from)) {
      merged = { from, names: new Map([...wanted!.names, ...own]) };
    }
    return merged.names;
  };
  query.toQuery = (range) => {
    const own = toQuery(range);
    if (!hasSubtotals()) return own;
    const asked = own.aggregations ?? [];
    const more = clauses.filter(({ as }) => !asked.some((clause) => clause.as === as));
    return { ...own, aggregations: [...asked, ...more] };
  };

  // ─── API ────────────────────────────────────────────────────────────────────
  const { retry } = api;
  Object.assign(api, {
    setTotals(next, byOption = false) {
      if (api.status === "destroyed") {
        return lifecycleErr(api.status);
      }
      const refused = refusal(byOption);
      if (deepValueEquals(next, spec)) return ok(undefined);
      if (refused) return refused;
      const made = clausesOf(next, ctx.schema());
      if (!made.ok) return made;
      const showsSubtotals = query.isGrouped() && ctx.isLive();
      spec = next && structuredClone(next);
      clauses = made.value;
      renew();
      // The groups bring their sums with them.
      if (showsSubtotals) return api.refresh();
      return ok(undefined);
    },
    retry() {
      const result = retry();
      if (result.ok && state.status === "error") {
        change();
        judge();
      }
      return result;
    },
    _totalText(columnId, value) {
      const isOwn = ({ as }: AggregationClause<TRow>): boolean => as === columnId;
      // The app's own aggregation of the column has its place in the group rows. A count is no amount.
      const theirs = (query.committed().aggregations ?? []).find(isOwn);
      if (!clauses.some(isOwn) || theirs?.function === "count") return undefined;
      const { locale, messages } = store.getSnapshot();
      const column = api.getNormalizedColumns().find(({ id }) => id === columnId);
      return formatTotalIn(messages, value, locale, true, column).join(", ");
    },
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
