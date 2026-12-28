import {
  err,
  gridError,
  InMemoryAdapter,
  normalizeColumns,
  type Adapter,
  type AdapterResult,
  type GetRowsResponse,
  type GridError,
  type GroupChildrenRequest,
  type InMemoryAdapterOptions,
  type PatchObserver,
  type Query,
} from "@bmesh/core";
import { useLayoutEffect, useRef, useState } from "react";

/** The options of `InMemoryAdapter`. Only a change of `rows` is followed; the others are read once. */
export type UseLocalRowsOptions<TRow> = InMemoryAdapterOptions<TRow>;

/**
 * The in-memory adapter of a component. Rows that `setData` refuses are the error of the next reads, as rows
 * are that it was made with: the grid says what is wrong with them, and keeps the ones it has.
 */
class LocalRows<TRow> extends InMemoryAdapter<TRow> {
  #refused: GridError | undefined;
  readonly #grids = new Set<PatchObserver<TRow>>();

  /** Never throws: it runs in an effect, where a throw would take the page down. */
  show(rows: readonly TRow[]): void {
    const wasRefused = this.#refused;
    this.#refused = undefined;
    try {
      this.setData(rows);
    } catch (error) {
      this.#refused = gridError("validation", (error as Error).message, error);
    }
    // Read again to say the error, and to end it: nothing else tells the grid.
    if (wasRefused ?? this.#refused) for (const grid of [...this.#grids]) grid.onInvalidate?.();
  }

  override async getRows(
    query: Query<TRow>,
    ctx?: Parameters<Adapter<TRow>["getRows"]>[1],
  ): Promise<AdapterResult<GetRowsResponse<TRow>>> {
    // What is read next to the view, such as ticked rows, is about the rows that it still shows.
    return this.#refused && ctx?.reason?.kind !== "aux"
      ? err(this.#refused)
      : super.getRows(query, ctx);
  }

  override async getGroupChildren(
    request: GroupChildrenRequest<TRow>,
  ): Promise<AdapterResult<GetRowsResponse<TRow>>> {
    return this.#refused ? err(this.#refused) : super.getGroupChildren(request);
  }

  override subscribe(grid: PatchObserver<TRow>): () => void {
    this.#grids.add(grid);
    const stop = super.subscribe(grid);
    return () => {
      this.#grids.delete(grid);
      stop();
    };
  }
}

/**
 * Rows that the component holds, as an adapter: one for each mount. A new `rows` array is compared with the
 * one before, and the grid shows what changed; it is never a new source, so the selection, the open groups
 * and the scroll stay. Rows without an id of their own are refused: the grid shows the error and keeps the
 * rows it has, until good ones come.
 *
 * `columns`, `getRowId` and the other options are read once. For another schema give the component a `key`.
 */
export const useLocalRows = <TRow>(options: UseLocalRowsOptions<TRow>): Adapter<TRow> => {
  const { rows, columns } = options;
  const [first] = useState(() => ({ adapter: new LocalRows(options), columns }));
  const { adapter } = first;
  const shown = useRef(rows);
  const hasSaid = useRef(false);

  useLayoutEffect(() => {
    if (shown.current === rows) return;
    shown.current = rows;
    adapter.show(rows);
  }, [adapter, rows]);

  useLayoutEffect(() => {
    if (typeof process !== "undefined" && process.env.NODE_ENV !== "production") {
      if (hasSaid.current || columns === first.columns) return;
      // Both ways: a column or a fact may be new, or gone.
      const other = [
        normalizeColumns({ schema: first.columns, overlays: columns }),
        normalizeColumns({ schema: columns, overlays: first.columns }),
      ].find((result) => !result.ok);
      if (!other && columns.length === first.columns.length) return;
      hasSaid.current = true;
      const what = other && !other.ok ? `: ${other.error.message}` : ".";
      console.error(
        `[bmesh] useLocalRows reads its columns once, and now they are of another schema${what} Give the component a new \`key\` with them.`,
      );
    }
  }, [first, columns]);

  return adapter;
};
