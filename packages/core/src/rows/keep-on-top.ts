/**
 * Keep-on-top rows (master plan §7.11, §8.12.7, INV-17): created rows that show above the list until the
 * next query or refresh. They are put before the first row of the first block, on the seam that puts the
 * child rows into the list, so they are rows like all others: drawn, focused, selected, edited and copied
 * by the same code. No block holds them, and the place of a row in its own block is left out while it is
 * on top, so it shows once.
 *
 * Nothing here asks the server for rows. What is known of a row on top is the newest of three: the loaded
 * copy of a block, the live patches, and the object that was handed in.
 */
import { destroyedErr, invalid, ok } from "../adapter/errors";
import { insertDetailRows, type DataRenderRow, type RenderRow } from "../grid/render-row";
import {
  noChildRowsApi,
  type ChildRows,
  type ChildRowsDeps,
  type ChildRowsModel,
} from "./child-rows-model";
import type { InternalKeepOnTopApi, KeepOnTopApi, KeepOnTopModel } from "./keep-on-top-model";

const MAX_ROWS = 500;
const NO_IDS: readonly string[] = [];

type Change<TRow> = (row: TRow) => TRow;
/** What was said of a row that is not here: its last whole row, and the fields that changed after it. */
interface Said<TRow> {
  readonly row?: TRow;
  readonly fields: Record<string, unknown>;
}

const createKeepOnTop = <TRow>(
  deps: ChildRowsDeps<TRow>,
  inner: ChildRows<TRow> | undefined,
): ChildRows<TRow> => {
  const { ctx, fetch, groupTree, query } = deps;
  /** In display order. */
  let kept = new Map<string, DataRenderRow<TRow>>();
  let ids = NO_IDS;
  let version = 0;
  let touched = false;
  /** A refresh was asked for: its first rows let the rows go. */
  let isLeaving = false;
  let awaiting = 0;
  /**
   * What was said about rows that are not here, while some are being created. One entry for each row,
   * however often it changes: nothing is left out, and it grows with the rows and not with the patches.
   */
  const missed = new Map<string, Said<TRow> | "gone">();

  const set = (next: Map<string, DataRenderRow<TRow>>): void => {
    kept = next;
    ids = [...next.keys()];
    version += 1;
  };
  const release = (): boolean => {
    isLeaving = false;
    if (kept.size === 0) return false;
    set(new Map());
    return true;
  };
  const write = (rowId: string, row: TRow): void => {
    kept.set(rowId, { kind: "data", rowId, row });
    version += 1;
  };
  const patch = (rowId: string, change: Change<TRow>): TRow | undefined => {
    const row = kept.get(rowId)?.row;
    if (row === undefined) return undefined;
    const next = change(row);
    write(rowId, next);
    return next;
  };
  const publish = (): void => {
    deps.projection().republish();
    fetch.demand();
  };
  /** Of a detail row or a line too: they go where their row goes. */
  const ownerOf = (row: RenderRow<TRow>): string =>
    ("parentRowId" in row ? row.parentRowId : undefined) ?? row.rowId ?? "";

  let top: { readonly key: string; readonly rows: readonly RenderRow<TRow>[] } | undefined;
  const topRows = (): readonly RenderRow<TRow>[] => {
    const expanded = deps.projection().expandedDetail();
    const key = JSON.stringify([version, inner?.version(), expanded]);
    if (top?.key !== key) {
      const rows = insertDetailRows([...kept.values()], new Set(expanded));
      top = { key, rows: inner?.place(rows, 0) ?? rows };
    }
    return top.rows;
  };
  const firstBlock = () => fetch.cache.blocks().find(({ start }) => start === 0);

  const api: KeepOnTopApi<TRow> & InternalKeepOnTopApi = {
    keepOnTop(rows) {
      if (deps.isDestroyed()) return destroyedErr();
      const refuse = (message: string) => invalid(`keepOnTop: ${message}`);
      if (query.isGrouped()) return refuse("the view is grouped.");
      const next = new Map<string, DataRenderRow<TRow>>();
      for (const each of rows) {
        const rowId = typeof each === "string" ? each : ctx.getRowId(each);
        const said = missed.get(rowId);
        if (said === "gone") continue;
        // A loaded copy has every change already.
        const loaded = fetch.cache.row(rowId);
        const row = loaded ?? (typeof each === "string" ? kept.get(each)?.row : each);
        if (row === undefined) return refuse(`"${rowId}" is not loaded.`);
        const latest = loaded || !said ? row : { ...(said.row ?? row), ...said.fields };
        next.set(rowId, { kind: "data", rowId, row: latest });
        // The count that the grid has may be older than this row (INV-7).
        if (loaded === undefined && !kept.has(rowId)) {
          const patch = { kind: "row-insert", rowId, row: latest, index: 0 } as const;
          fetch.announced(patch);
          deps.news(patch);
        }
      }
      if (next.size === 0) return ok(undefined);
      for (const [rowId, row] of kept) if (!next.has(rowId)) next.set(rowId, row);
      touched = true;
      isLeaving = false;
      set(new Map([...next].slice(0, MAX_ROWS)));
      publish();
      return ok(undefined);
    },
    releaseKeepOnTop() {
      if (release()) publish();
      return ok(undefined);
    },
    getKeepOnTopIds: () => ids,
    _awaitRows() {
      awaiting += 1;
      let isOpen = true;
      return () => {
        if (!isOpen) return;
        isOpen = false;
        awaiting -= 1;
        if (awaiting === 0) missed.clear();
      };
    },
    async _countHidden(created, signal) {
      const asked = query.committed();
      if (created.length === 0 || (asked.filter === undefined && !asked.search)) return 0;
      const adapter = ctx.adapter();
      if (!adapter.matches || !ctx.isLive()) return undefined;
      const answer = await fetch.aux("matches", "aux", signal, (s) =>
        adapter.matches!({ query: asked, ids: created, signal: s }),
      );
      return answer?.ok ? created.filter((id) => !answer.value.has(id)).length : undefined;
    },
    _hasUnplacedRows: () => ids.some((id) => fetch.cache.row(id) === undefined),
  };

  return {
    version: () => version + (inner?.version() ?? 0),
    active: () => touched || inner?.active() === true,
    mark: (row) => inner?.mark(row) ?? row,
    place(rows, start) {
      if (kept.size === 0) return inner?.place(rows, start) ?? [...rows];
      const own = rows.filter((row) => !kept.has(ownerOf(row)));
      const placed = inner?.place(own, start) ?? own;
      return start === 0 ? [...topRows(), ...placed] : placed;
    },
    below: (parentId, level) => inner?.below(parentId, level) ?? [],
    parentOf: (rowId) => inner?.parentOf(rowId),
    row: (rowId) => kept.get(rowId)?.row ?? inner?.row(rowId),
    top(rowId) {
      if (kept.size === 0 || !firstBlock()) return undefined;
      const index = topRows().findIndex((row) => row.rowId === rowId);
      return index < 0 ? undefined : { index, row: topRows()[index]! };
    },
    serverRange(range, walk) {
      if (kept.size === 0) return inner?.serverRange(range, walk) ?? range;
      const offsetOf = (index: number): number => {
        let offset = index;
        walk((block, rows, start) => {
          if (index < start) return false;
          const beyond = index - (start + rows.length);
          if (beyond >= 0) {
            offset = block.start + block.rows.length + beyond;
            return true;
          }
          // The last row of the block itself up to here; none among the rows on top.
          let at = index - start;
          while (at >= 0 && (rows[at]!.kind !== "data" || kept.has(rows[at]!.rowId!))) at -= 1;
          offset = block.start + (at < 0 ? 0 : block.ids.indexOf(rows[at]!.rowId!));
          return false;
        });
        return offset;
      };
      return {
        firstIndex: offsetOf(range.firstIndex),
        lastIndex: offsetOf(range.lastIndex),
        firstVisibleIndex: offsetOf(range.firstVisibleIndex),
        lastVisibleIndex: offsetOf(range.lastVisibleIndex),
      };
    },
    topIds: () => ids,
    retains: (rowId) => kept.size > 0 && firstBlock()?.ids[0] === rowId,
    patch,
    heard(each) {
      if (each.kind === "row-delete") {
        if (awaiting > 0) missed.set(each.rowId, "gone");
        if (!kept.delete(each.rowId)) return;
        set(kept);
      } else if (each.kind === "row-update" || each.kind === "cell-update") {
        const before = kept.get(each.rowId)?.row;
        if (before === undefined) {
          const said = missed.get(each.rowId);
          if (awaiting === 0 || said === "gone") return;
          if (each.kind === "row-update") missed.set(each.rowId, { row: each.row, fields: {} });
          else if (said) said.fields[each.field] = each.value;
          else missed.set(each.rowId, { fields: { [each.field]: each.value } });
          return;
        }
        const next =
          each.kind === "row-update" ? each.row : { ...before, [each.field]: each.value };
        const id = ctx.getRowId(next);
        // It got another id, and stays in its place.
        if (id !== each.rowId) {
          set(new Map([...kept].map(([key, own]) => [key === each.rowId ? id : key, own])));
        }
        write(id, next);
        deps.rowReplaced(each.rowId, before, next);
      } else return;
      fetch.demand(); // the patch itself may never come to publish it
    },
    landed(rows) {
      // Not while a part of the refresh has failed: then this may be another request, for a scroll.
      if (isLeaving && !fetch.cache.blocks().some(({ state }) => state === "error")) release();
      for (const row of rows) {
        const rowId = ctx.getRowId(row);
        if (kept.has(rowId)) write(rowId, row);
        if (missed.get(rowId) === "gone") missed.delete(rowId); // it is there again
      }
    },
    refreshed() {
      isLeaving = kept.size > 0;
    },
    published: () => inner?.published(),
    patched: (rowId, row) => inner?.patched(rowId, row),
    outdate: () => inner?.outdate(),
    restarting: () => inner?.restarting() === true,
    reset(kind) {
      if (kind !== "invalidate") release();
      if (kind === "adapter-swap") missed.clear();
      inner?.reset(kind);
    },
    halt: () => inner?.halt(),
    api: {
      ...(inner?.api ?? {
        ...noChildRowsApi(ctx),
        _groupedRowCount: groupTree.api._groupedRowCount,
        _parentGroupId: groupTree.api._parentGroupId,
      }),
      ...api,
    },
  };
};

/**
 * Rows that stay on top of the list until the next query or refresh, for items that were just created:
 * `createGrid({ keepOnTop: keepOnTop() })`, then `api.keepOnTop(rows)`.
 */
export const keepOnTop = (): KeepOnTopModel => ({
  over: (childRows): ChildRowsModel => ({
    create: (deps) => createKeepOnTop(deps, childRows?.create(deps)),
  }),
});
