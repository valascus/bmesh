/**
 * The two requests a query change may need (master plan §8.4.4b, §8.4.6): one `count-selection` for
 * an exact count when a filter-described selection follows a new filter, and `resolve-paths` for
 * ticked ids whose rows were never loaded when the grouping changes.
 */
import type { Range } from "../adapter/query";
import type { GridContext, TaskScope } from "../grid/internal/seams";
import type { PathKey } from "../group-tree/path-key";
import { needsMaterialisation, toFilter, type Selection } from "./sel";
import type { AuxRequest } from "./selection-host";

/** Delay before the exact re-count after a `follow` re-scope (§8.4.6). */
const RECOUNT_DELAY_MS = 150;
/** Ids per `aux:resolve-paths` request (the server `maxIdIn`). */
const IDS_PER_REQUEST = 500;

export interface SelectionRequestsHost<TRow> {
  readonly ctx: Pick<GridContext<TRow>, "adapter" | "getRowId" | "isLive">;
  readonly tasks: TaskScope;
  readonly aux: AuxRequest;
  selection(): Selection<TRow>;
  count(): { readonly precision: string };
  /** The retained rows of the selection's ids (writable: a request brings missing ones). */
  readonly rows: Map<string, TRow>;
  pathOfRow(row: TRow): PathKey;
  /** Changes whenever the data may have changed under a running count. */
  dataVersion(): number;
  /** The server counted exactly this selection. */
  counted(selection: Selection<TRow>, value: number): void;
  repathed(paths: ReadonlyMap<string, PathKey | null>): void;
  resolving(on: boolean): void;
}

export interface SelectionRequests {
  /** Re-counts a filter-described selection whose count is not exact, after a short delay. */
  recount(): void;
  /** Finds the groups of ids whose rows are not loaded. */
  resolvePaths(): void;
  cancel(): void;
}

export const createSelectionRequests = <TRow>(
  host: SelectionRequestsHost<TRow>,
): SelectionRequests => {
  let requests = new AbortController();
  let cancelTimer: (() => void) | undefined;

  const recount = (): void => {
    cancelTimer?.();
    cancelTimer = host.tasks.after(RECOUNT_DELAY_MS, () => {
      cancelTimer = undefined;
      const selection = host.selection();
      const adapter = host.ctx.adapter();
      if (!host.ctx.isLive() || !adapter.countSelection || !needsMaterialisation(selection)) return;
      if (host.count().precision === "exact") return;
      const { signal } = requests;
      const version = host.dataVersion();
      void host
        .aux("count-selection", "aux", signal, (s) =>
          adapter.countSelection!({ filter: toFilter(selection), signal: s }),
        )
        .then((result) => {
          if (signal.aborted || !result.ok || host.selection() !== selection) return;
          if (version === host.dataVersion()) host.counted(selection, result.value);
          else recount();
        });
    });
  };

  const resolvePaths = (): void => {
    const { groupBy, include, exclude } = host.selection();
    if (groupBy.length === 0) return;
    const ids = [...include, ...exclude].flatMap(([id, path]) =>
      path === null && !host.rows.has(id) ? [id] : [],
    );
    if (ids.length === 0) return;
    host.resolving(true);
    if (!host.ctx.isLive()) return; // asked again by start()
    const adapter = host.ctx.adapter();
    const { signal } = requests;
    const pages: Promise<void>[] = [];
    for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
      const page = ids.slice(i, i + IDS_PER_REQUEST);
      const limit = page.length;
      const range: Range =
        adapter.capabilities.pagination === "cursor"
          ? { kind: "cursor", direction: "next", limit }
          : { kind: "offset", offset: 0, limit };
      pages.push(
        host
          .aux("resolve-paths", "aux", signal, (s, reason) =>
            adapter.getRows({ filter: { kind: "id-in", ids: page }, range }, { signal: s, reason }),
          )
          .then((result) => {
            if (signal.aborted || !result.ok || result.value.kind !== "flat") return;
            for (const row of result.value.rows) host.rows.set(host.ctx.getRowId(row), row);
          }),
      );
    }
    void Promise.all(pages).then(() => {
      if (signal.aborted) return;
      const paths = new Map<string, PathKey | null>();
      for (const id of ids) {
        const row = host.rows.get(id);
        if (row !== undefined) paths.set(id, host.pathOfRow(row));
      }
      host.repathed(paths);
    });
  };

  return {
    recount,
    resolvePaths,
    cancel() {
      requests.abort();
      requests = new AbortController();
      cancelTimer?.();
      cancelTimer = undefined;
      host.resolving(false);
    },
  };
};
