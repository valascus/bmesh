/**
 * What becomes of the open row on the server (master plan §7.7 `rowRemoved`, §8.17.6, INV-8): the
 * `openRow` option. A grid without it keeps the row object of the open row, and does not bundle this.
 *
 * A revalidation (`refresh()`, an `applyPending()` that reads the rows again, a query change) may leave
 * the open row outside of the blocks that it read. Once it has settled, one request asks for that row.
 */
import type { GetRowsResult } from "../adapter/adapter";
import { err, gridError } from "../adapter/errors";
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
  readonly fetch: Pick<GridFetchScheduler<TRow>, "aux" | "blockCache" | "noteReason" | "refresh">;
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
  /** The query changed: an adapter that cannot be asked for one row says nothing about it any more. */
  readonly isQuery: boolean;
  readonly adapter: unknown;
  /** The first answer said nothing about the row as it is now. */
  readonly isAgain?: boolean;
}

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
    // One at a time: the next one goes out when it is answered.
    if (!cause || flight || !ctx.isLive()) return;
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
    const own = { cause: of, controller: new AbortController(), patches: [] };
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
    take(rowId, own, answer);
    checkSoon();
  };

  const take = (
    rowId: string,
    { cause: of, patches }: NonNullable<typeof flight>,
    answer: GetRowsResult<TRow>,
  ): void => {
    if (ctx.deferred?.doubtsRow(rowId)) {
      cause ??= of;
      return;
    }
    if (!answer.ok) {
      const { kind, status } = answer.error;
      // The adapter has no way to ask for a row by its id. (A status is of a server that refused.)
      if (kind === "validation" && status === undefined && of.isQuery) tellMissing(rowId);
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
      if (!of.isAgain) cause ??= { ...of, isAgain: true };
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
      drop();
      seen = false;
      gone = undefined;
      isOther =
        rowId !== undefined &&
        api.getRow(rowId) !== undefined &&
        blocksNow().locate(rowId).length === 0;
      setOpenRow(rowId, source);
    },
    noteRows(rows) {
      noteRows(rows);
      const row = host.getOpenRowData();
      if (row === undefined || !rows.includes(row)) return;
      seen = true;
      isOther = false;
      gone = undefined;
      drop();
    },
    notePatch(patch) {
      notePatch(patch);
      if (patch.kind === "group-update") return;
      const isOpen = patch.rowId === host.getOpenRow();
      if (patch.kind === "row-delete") {
        // After the flush: the row may come back in it, and the list is up to date by then.
        if (deleted.size === 0) queueMicrotask(tellDeleted);
        deleted.add(patch.rowId);
        if (!isOpen) return;
        gone = "deleted";
        drop();
        return;
      }
      if (patch.kind === "row-insert") {
        deleted.delete(patch.rowId);
        if (isOpen) gone = undefined;
      }
      if (isOpen) flight?.patches.push(patch);
    },
  } satisfies Partial<typeof host>);

  const { noteReason, refresh } = fetch;
  const { halt } = selection;
  const read = (isQuery: boolean): void => {
    const adapter = ctx.adapter();
    cause = { isQuery: isQuery || (cause?.isQuery === true && cause.adapter === adapter), adapter };
  };
  fetch.refresh = (mode, reason) => {
    // Without a reason it is the one of the app.
    if (reason === undefined || reason.kind === "apply-pending") read(false);
    seen = false;
    uncheck();
    refresh(mode, reason);
  };
  fetch.noteReason = (reason) => {
    if (reason.kind === "query-changed") {
      drop(); // it was asked with the old filter
      read(true);
      seen = false;
      uncheck();
    }
    noteReason(reason);
  };
  selection.halt = () => {
    halt();
    // What a stop leaves open is asked again after the next start.
    cause ??= flight?.cause;
    drop();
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
