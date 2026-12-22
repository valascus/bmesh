/**
 * Child (tree) rows of a data row (master plan §7.2, §8.7, D-25): which parents are expanded, the
 * lines `adapter.getChildren` answered (an LRU per parent) and the render rows that sit under a
 * parent, inside its virtualizer slot. Child rows are outside the Query: not selectable, summed,
 * counted, filtered or sorted.
 */
import type { Adapter } from "../adapter/adapter";
import { err, gridError, ok, type AdapterResult, type GridError } from "../adapter/errors";
import { trackedRequest, type DiagnosticsController } from "../diagnostics/diagnostics";
import type { ResetKind } from "../grid/internal/seams";
import type { ChildRenderRow, TreeInfo } from "../grid/render-row";
import type { NodeStatus } from "../group-tree/group-tree";

/** Parents whose lines stay cached (D-25). Expanded parents are never dropped. */
export const CHILD_ROWS_CACHE_LIMIT = 50;

export interface ChildRowsState {
  readonly status: NodeStatus;
  readonly count: number;
}

export interface ChildRowsApi {
  /** Expands or collapses the child rows of a loaded parent; the first expand requests them. */
  toggleChildren(parentId: string, expanded?: boolean): AdapterResult<void>;
  retryChildren(parentId: string): void;
  /** Drops the cached child rows of a parent; requests them again if it is expanded. */
  invalidateRow(rowId: string): void;
  getChildRowsState(parentId: string): ChildRowsState | undefined;
  /**
   * @internal Child rows on display, for `aria-rowcount`: -1 while some are unknown, `undefined`
   * when the adapter has no child rows.
   */
  _childRowCount(): number | undefined;
}

interface Entry<TRow> {
  status: "loading" | "ready" | "error";
  rows: readonly TRow[];
  error?: GridError;
  abort?: AbortController;
  /** Render rows under the parent, built on demand. */
  below?: readonly ChildRenderRow<TRow>[] | undefined;
}

export interface ChildRowsDeps<TRow> {
  readonly adapter: () => Adapter<TRow>;
  readonly getRowId: (row: TRow) => string;
  readonly diagnostics: Pick<
    DiagnosticsController,
    "beginRequest" | "endRequest" | "noteEvicted"
  >;
  readonly queryKey: () => string;
  /** A loaded parent row. */
  readonly row: (rowId: string) => TRow | undefined;
  /** The rows under `parentId` changed: publish them. */
  readonly changed: (parentId: string) => void;
  readonly isDestroyed: () => boolean;
}

export interface ChildRows<TRow> {
  readonly api: ChildRowsApi;
  /** Changes whenever any row under any parent does (projection memo key). */
  version(): number;
  /** True once a parent was expanded: rows can appear above the viewport. */
  active(): boolean;
  /** Set for a parent row; the same object until it changes. */
  info(rowId: string, row: TRow): TreeInfo | undefined;
  /** The child rows, or the one status row, under a parent whose data row sits at `level`. */
  below(parentId: string, level: number): readonly ChildRenderRow<TRow>[];
  /** A child or status row on display. */
  find(rowId: string): { readonly row: ChildRenderRow<TRow>; readonly index: number } | undefined;
  /** True while the lines of this parent are being loaded. */
  loading(parentId: string): boolean;
  /** Ids of the expanded parents. */
  expanded(): ReadonlySet<string>;
  reset(kind: ResetKind): void;
  /** Stop / destroy: requests in flight are aborted and their parents collapse. */
  halt(): void;
}

export const createChildRows = <TRow>(deps: ChildRowsDeps<TRow>): ChildRows<TRow> => {
  const cache = new Map<string, Entry<TRow>>();
  const open = new Set<string>();
  const infos = new Map<string, TreeInfo>();
  let version = 0;
  let touched = false;

  const changed = (parentId: string): void => {
    version += 1;
    deps.changed(parentId);
  };

  const load = (parentId: string): void => {
    const adapter = deps.adapter();
    const previous = cache.get(parentId);
    previous?.abort?.abort();
    const abort = new AbortController();
    const entry: Entry<TRow> = { status: "loading", rows: previous?.rows ?? [], abort };
    cache.delete(parentId);
    cache.set(parentId, entry);
    for (const [id, other] of cache) {
      if (cache.size <= CHILD_ROWS_CACHE_LIMIT) break;
      if (open.has(id)) continue;
      other.abort?.abort();
      cache.delete(id);
      deps.diagnostics.noteEvicted(`children:${id}`);
    }
    const request = trackedRequest({
      reason: { kind: "row-children", parentId },
      queryKey: deps.queryKey(),
      scope: `children:${parentId}`,
      block: 0,
      priority: "interactive",
      dedupeKey: `children:${parentId}`,
    });
    deps.diagnostics.beginRequest(request);
    const settle = (result: AdapterResult<readonly TRow[]>): void => {
      if (abort.signal.aborted) {
        deps.diagnostics.endRequest(request, "aborted");
        return;
      }
      deps.diagnostics.endRequest(request, result.ok ? "ok" : "error");
      delete entry.abort;
      entry.below = undefined;
      if (result.ok) {
        entry.status = "ready";
        entry.rows = result.value;
      } else {
        entry.status = "error";
        entry.rows = [];
        entry.error = result.error;
      }
      changed(parentId);
    };
    void new Promise<AdapterResult<readonly TRow[]>>((resolve) =>
      resolve(adapter.getChildren!(parentId, { signal: abort.signal })),
    ).then(settle, (cause: unknown) =>
      settle(err(gridError("unknown", cause instanceof Error ? cause.message : String(cause)))),
    );
  };

  /** Aborts and forgets the lines of one parent. */
  const drop = (parentId: string): void => {
    cache.get(parentId)?.abort?.abort();
    cache.delete(parentId);
    deps.diagnostics.noteEvicted(`children:${parentId}`);
  };

  const countOf = (row: TRow): number => {
    const adapter = deps.adapter();
    if (adapter.getChildren === undefined) return 0;
    return adapter.childCount?.(row) ?? (row as { childCount?: number }).childCount ?? 0;
  };

  const below: ChildRows<TRow>["below"] = (parentId, level) => {
    const entry = open.has(parentId) ? cache.get(parentId) : undefined;
    if (entry === undefined) return [];
    if (entry.below !== undefined && entry.below[0]?.level === level + 1) return entry.below;
    const base = { kind: "child", parentRowId: parentId, level: level + 1 } as const;
    // While loading again (invalidateRow) the old lines give way to the status row.
    const status =
      entry.status !== "ready" ? entry.status : entry.rows.length === 0 ? "empty" : undefined;
    entry.below =
      status !== undefined
        ? [{ ...base, rowId: `children:${parentId}`, status }]
        : entry.rows.map((row, index) => ({
            ...base,
            rowId: deps.getRowId(row),
            row,
            posInSet: index + 1,
            setSize: entry.rows.length,
          }));
    return entry.below;
  };

  return {
    version: () => version,
    active: () => touched,
    info(rowId, row) {
      const count = countOf(row);
      if (count <= 0) return undefined;
      const expanded = open.has(rowId);
      let info = infos.get(rowId);
      if (info?.count !== count || info.expanded !== expanded) {
        info = { count, expanded };
        infos.set(rowId, info);
      }
      return info;
    },
    below,
    find(rowId) {
      for (const parentId of open) {
        // Level as last projected; a lookup never moves it.
        const rows = cache.get(parentId)?.below ?? [];
        const index = rows.findIndex((row) => row.rowId === rowId);
        if (index < 0) continue;
        // A parent filtered out or evicted takes its lines with it (E-139).
        return deps.row(parentId) === undefined ? undefined : { row: rows[index]!, index };
      }
      return undefined;
    },
    loading: (parentId) => open.has(parentId) && cache.get(parentId)?.status === "loading",
    expanded: () => open,
    reset(kind) {
      // Lines are not part of the Query: a sort or filter change keeps them.
      if (kind === "query") return;
      version += 1;
      infos.clear();
      for (const parentId of [...cache.keys()]) drop(parentId);
      if (kind === "adapter-swap") open.clear();
      else for (const parentId of open) load(parentId);
    },
    halt() {
      for (const [parentId, entry] of cache) {
        if (entry.status !== "loading") continue;
        drop(parentId);
        open.delete(parentId);
        version += 1;
      }
    },
    api: {
      toggleChildren(parentId, expanded) {
        if (deps.isDestroyed()) return err(gridError("lifecycle", "Grid has been destroyed."));
        const next = expanded ?? !open.has(parentId);
        if (next === open.has(parentId)) return ok(undefined);
        if (next) {
          const row = deps.row(parentId);
          if (row === undefined || countOf(row) <= 0) {
            return err(
              gridError("validation", `toggleChildren: "${parentId}" is not a loaded parent row.`),
            );
          }
          open.add(parentId);
          touched = true;
          const entry = cache.get(parentId);
          if (entry === undefined || entry.status === "error") load(parentId);
          else {
            // Most recently used.
            cache.delete(parentId);
            cache.set(parentId, entry);
          }
        } else open.delete(parentId);
        changed(parentId);
        return ok(undefined);
      },
      retryChildren(parentId) {
        if (deps.isDestroyed() || cache.get(parentId)?.status !== "error") return;
        load(parentId);
        changed(parentId);
      },
      invalidateRow(rowId) {
        if (deps.isDestroyed() || !cache.has(rowId)) return;
        drop(rowId);
        if (open.has(rowId)) load(rowId);
        changed(rowId);
      },
      getChildRowsState(parentId) {
        const entry = cache.get(parentId);
        return entry && { status: entry.status, count: entry.rows.length };
      },
      _childRowCount() {
        if (deps.adapter().getChildren === undefined) return undefined;
        let total = 0;
        for (const parentId of open) {
          if (deps.row(parentId) === undefined) continue;
          if (cache.get(parentId)?.status === "loading") return -1;
          const entry = cache.get(parentId);
          total += entry?.status === "ready" ? Math.max(1, entry.rows.length) : 1;
        }
        return total;
      },
    },
  };
};
