/**
 * What becomes of the open row on the server (master plan §7.7 `rowRemoved`, §8.17.6, INV-8): the
 * `openRow` option. A grid without it keeps the row object of the open row, and does not bundle this.
 *
 * A revalidation (`refresh()`, `invalidate()`, an `applyPending()` that reads the rows again, a query
 * change) may leave the open row outside of the blocks that it read. Once it has settled, one request
 * asks for that row.
 */
import type { GetRowsResult } from "../adapter/adapter";
import { err, gridError } from "../adapter/errors";
import type { QueryFacet } from "../diagnostics/fetch-reason";
import { pageRange } from "../fetch/cursor-walk";
import type { GridFetchScheduler } from "../fetch/fetch-scheduler";
import { createChannel, type Observable } from "../grid/events";
import type { GridApi } from "../grid/grid-api";
import { definedProps } from "../grid/internal/defined-props";
import { changedFields } from "../grid/internal/equality";
import type { GridContext, GridStore, QueryController } from "../grid/internal/seams";
import { createTaskScope } from "../grid/internal/task-scope";
import { deepValueEquals } from "../grid/state-codec";
import type { GroupTreeController } from "../group-tree/group-tree-controller";
import { namesField } from "../live/names-field";
import type { LivePatch } from "../live/patch";
import { interactionOf } from "./open-row";

export interface RowRemovedEvent {
  readonly rowIds: readonly string[];
}

/** The modules it listens to: it stands in front of the methods named here, as the totals do. */
export interface OpenRowDeps<TRow> {
  readonly api: GridApi<TRow>;
  readonly ctx: GridContext<TRow>;
  readonly store: Pick<GridStore<TRow>, "getSnapshot" | "notifyCell" | "notifyRow">;
  readonly fetch: Pick<
    GridFetchScheduler<TRow>,
    "aux" | "blockCache" | "invalidate" | "noteReason" | "refresh"
  >;
  readonly groupTree: Pick<GroupTreeController<TRow>, "patchRow" | "tree">;
  readonly query: Pick<QueryController<TRow>, "isGrouped" | "rowKey" | "toQuery">;
  readonly selection: { halt(): void };
}

/** The value of the `openRow` option; made by `trackOpenRow()`. */
export interface OpenRowModel {
  /** @internal */
  create<TRow>(deps: OpenRowDeps<TRow>): void;
}

/** Why the row may have gone. */
interface Cause {
  /**
   * The filter, the search or the params changed, so the row may not match any more. An adapter that
   * cannot be asked for one row says nothing about it then. A sort and groups cannot take a row away.
   */
  readonly isFilter: boolean;
  readonly adapter: unknown;
  /** The first answer said nothing about the row as it is now. */
  readonly isAgain?: boolean;
}

const FILTERS: readonly QueryFacet[] = ["filter", "search", "params"];
/** A question that is not answered after this time is given up for the next one. */
const ANSWER_MS = 10_000;

const create = <TRow>(deps: OpenRowDeps<TRow>): void => {
  const { api, ctx, fetch, groupTree, query, selection, store } = deps;
  const host = interactionOf(api);
  const tasks = createTaskScope(ctx.scheduler);
  const rowRemoved = createChannel<RowRemovedEvent>();
  (api.events as { rowRemoved?: Observable<RowRemovedEvent> }).rowRemoved = rowRemoved.observable;

  /** A revalidation that has not settled, or whose question about the open row is not answered. */
  let cause: Cause | undefined;
  /** It brought the row. */
  let seen = false;
  /** The app was told; `deleted`: by the server itself, so there is nothing to ask. */
  let gone: "deleted" | "missing" | undefined;
  /** A line of a parent, or a pinned row: no row of the query, so the query cannot be asked for it. */
  let isOther = false;
  let cancelCheck: (() => void) | undefined;
  let flight:
    | {
        readonly rowId: string;
        readonly sentAt: number;
        readonly cause: Cause;
        readonly controller: AbortController;
        /** What was heard of the row since. */
        readonly patches: LivePatch<TRow>[];
      }
    | undefined;

  const blocksNow = () => (query.isGrouped() ? groupTree.tree().cache : fetch.blockCache);
  const drop = (): void => {
    flight?.controller.abort();
    flight = undefined;
  };
  /** A filter stays one, whatever came after it. */
  const addCause = (more: Cause): void => {
    const isSame = cause?.adapter === more.adapter;
    cause = { ...more, ...(isSame && { isFilter: more.isFilter || cause!.isFilter }) };
  };
  /** The question of `of` stays open, next to what came since. */
  const reopen = (of: Cause): void => {
    cause = cause ? { ...cause, isFilter: cause.isFilter || of.isFilter } : of;
  };
  const giveBack = (): void => {
    if (flight) reopen(flight.cause);
    drop();
  };
  const uncheck = (): void => {
    cancelCheck?.();
    cancelCheck = undefined;
  };
  const checkSoon = (): void => {
    // A frame later: what settles one refresh may begin another one.
    if (cause) cancelCheck ??= tasks.frame(check);
  };

  // ─── The event ───────────────────────────────────────────────────────────────
  const deleted = new Set<string>();
  const tellDeleted = (): void => {
    const rowIds = [...deleted];
    deleted.clear();
    if (rowIds.length > 0 && api.status !== "destroyed") rowRemoved.emit({ rowIds });
  };
  const tellMissing = (rowId: string): void => {
    if (gone) return;
    gone = "missing";
    rowRemoved.emit({ rowIds: [rowId] });
  };

  // ─── The question ────────────────────────────────────────────────────────────
  const check = (): void => {
    cancelCheck = undefined;
    if (!cause || !ctx.isLive()) return;
    if (flight) {
      // One at a time: the next one goes out when it is answered, or when nobody answers it.
      const left = flight.sentAt + ANSWER_MS - ctx.scheduler.now();
      if (left > 0) {
        cancelCheck = tasks.after(left, check);
        return;
      }
      giveBack();
    }
    if (cause.adapter !== ctx.adapter()) {
      cause = undefined;
      return;
    }
    const queryKey = query.rowKey();
    const blocks = blocksNow();
    if (blocks.blocks(queryKey).some(({ state }) => state === "loading")) return;
    const { queryState } = store.getSnapshot();
    // It failed: a retry may bring the row.
    if (queryState.kind === "error" || ("blockError" in queryState && queryState.blockError))
      return;
    const rowId = host.getOpenRow();
    // The list keeps what it shows until the changes that wait are applied, and so does the panel.
    if (rowId !== undefined && ctx.deferred?.doubtsRow(rowId)) return;
    const of = cause;
    cause = undefined;
    const isHere = (): boolean =>
      blocks
        .locate(rowId!)
        .some(({ block }) => block.state === "ready" && block.key.queryKey === queryKey);
    if (rowId === undefined || seen || isOther || gone === "deleted" || isHere()) return;
    void ask(rowId, of);
  };

  const ask = async (rowId: string, of: Cause): Promise<void> => {
    const sentAt = ctx.scheduler.now();
    const own = { rowId, sentAt, cause: of, controller: new AbortController(), patches: [] };
    flight = own;
    const adapter = ctx.adapter();
    const { range, filter, search, params, computedColumns } = query.toQuery(
      pageRange(ctx.capabilities(), 0, 1),
    );
    const named = { kind: "id-in", ids: [rowId] } as const;
    const answer = ctx.capabilities().filtering.enabled
      ? await fetch.aux("resolve-row", "aux", own.controller.signal, (signal, reason) =>
          adapter.getRows(
            {
              range,
              filter: filter ? { kind: "and", children: [named, filter] } : named,
              ...definedProps({ search, params, computedColumns }),
            },
            { signal, reason },
          ),
        )
      : err(gridError("validation", "The adapter does not filter."));
    if (flight !== own) return; // dropped
    flight = undefined;
    if (host.getOpenRow() === rowId) take(rowId, own, answer);
    uncheck();
    checkSoon();
  };

  const take = (
    rowId: string,
    { cause: of, patches }: NonNullable<typeof flight>,
    answer: GetRowsResult<TRow>,
  ): void => {
    if (ctx.deferred?.doubtsRow(rowId)) {
      reopen(of);
      return;
    }
    if (!answer.ok) {
      const { kind, status } = answer.error;
      // The adapter has no way to ask for a row by its id. (A status is of a server that refused.)
      if (kind === "validation" && status === undefined && of.isFilter) tellMissing(rowId);
      return;
    }
    const rows = answer.value.kind === "flat" ? answer.value.rows : undefined;
    const row = rows?.find((candidate) => ctx.getRowId(candidate) === rowId);
    if (row !== undefined) {
      gone = undefined;
      replace(rowId, row, patches);
    } else if (rows?.length !== 0) {
      return; // other rows than asked for: that says nothing
    } else if (patches.some((patch) => namesField(patch, query.rowKey()))) {
      // It may match since the server looked.
      if (!of.isAgain) reopen({ ...of, isAgain: true });
    } else tellMissing(rowId);
  };

  /** A newer version of the row, also for its copies in blocks that are out of date. */
  const replace = (rowId: string, answered: TRow, patches: readonly LivePatch<TRow>[]): void => {
    const before = host.getOpenRowData();
    base.noteRows([answered]);
    for (const patch of patches) base.notePatch(patch);
    const row = host.getOpenRowData()!;
    const fields = changedFields(before, row, deepValueEquals);
    if (fields.length === 0) return;
    fetch.blockCache.writeRow(rowId, row);
    if (query.isGrouped()) groupTree.patchRow(rowId, () => row);
    for (const field of fields) store.notifyCell(rowId, field);
    store.notifyRow(rowId);
  };

  // ─── What it hears ───────────────────────────────────────────────────────────
  const { noteRows, notePatch, setOpenRow } = host;
  const base = { noteRows, notePatch };
  Object.assign(host, {
    setOpenRow(rowId, source) {
      if (rowId === host.getOpenRow()) return;
      // Closed and opened again: the answer that is on its way counts.
      if (rowId !== undefined && rowId !== flight?.rowId) drop();
      seen = false;
      gone = undefined;
      const { pinnedTop, pinnedBottom } = store.getSnapshot();
      isOther =
        rowId !== undefined &&
        (api.getRenderRow(rowId)?.kind === "child" ||
          [...pinnedTop, ...pinnedBottom].some((row) => ctx.getRowId(row) === rowId));
      setOpenRow(rowId, source);
    },
    noteRows(rows) {
      noteRows(rows);
      const isIn = (rowId: string): boolean => rows.some((row) => ctx.getRowId(row) === rowId);
      if (flight && isIn(flight.rowId)) drop();
      const rowId = host.getOpenRow();
      if (rowId === undefined || !isIn(rowId)) return;
      seen = true;
      isOther = false;
      gone = undefined;
    },
    notePatch(patch) {
      notePatch(patch);
      if (patch.kind === "group-update") return;
      const isOpen = patch.rowId === host.getOpenRow();
      const isAsked = patch.rowId === flight?.rowId;
      if (patch.kind === "row-delete") {
        // After the flush: the row may come back in it, and the list is up to date by then.
        if (deleted.size === 0) queueMicrotask(tellDeleted);
        deleted.add(patch.rowId);
        if (isAsked) drop();
        if (isOpen) gone = "deleted";
        return;
      }
      if (patch.kind === "row-insert") {
        deleted.delete(patch.rowId);
        if (isOpen) gone = undefined;
      }
      if (isAsked) flight!.patches.push(patch);
    },
  } satisfies Partial<typeof host>);

  const { invalidate, noteReason, refresh } = fetch;
  const { halt } = selection;
  /** The rows are about to be read again. */
  const reads = (isFilter: boolean): void => {
    addCause({ isFilter, adapter: ctx.adapter() });
    rereads();
  };
  const rereads = (): void => {
    seen = false;
    uncheck();
  };
  fetch.refresh = (mode, reason) => {
    // Without a reason it is the one of the app.
    if (reason === undefined || reason.kind === "apply-pending") reads(false);
    else rereads();
    refresh(mode, reason);
  };
  fetch.invalidate = (reason, source) => {
    // A live patch in a grouped view says itself what it deletes.
    if (source !== "grouped-row-move" && source !== "row") reads(false);
    invalidate(reason, source);
  };
  fetch.noteReason = (reason) => {
    if (reason.kind === "query-changed") {
      const isFilter = reason.facets.some((facet) => FILTERS.includes(facet));
      if (isFilter) drop(); // it was asked with the old one
      reads(isFilter);
    }
    noteReason(reason);
  };
  selection.halt = () => {
    halt();
    // What a stop leaves open is asked again after the next start.
    giveBack();
    tasks.cancelAll();
    cancelCheck = undefined;
  };
  ctx.settled = checkSoon;
};

/**
 * Tells the app when the row in its panel is gone, and keeps the row object of the panel up to date:
 * `createGrid({ openRow: trackOpenRow() })`, or the same option of `useGridApi`. It adds
 * `api.events.rowRemoved`.
 */
export const trackOpenRow = (): OpenRowModel => ({ create });
