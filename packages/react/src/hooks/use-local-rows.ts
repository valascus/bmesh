import {
  err,
  gridError,
  InMemoryAdapter,
  type Adapter,
  type AdapterResult,
  type GetRowsResponse,
  type GridError,
  type GroupChildrenRequest,
  type InMemoryAdapterOptions,
  type Query,
} from "@bmesh/core";
import { differingFacts } from "@bmesh/core/internal";
import { useLayoutEffect, useRef, useState } from "react";

/** The options of `InMemoryAdapter`. Only a change of `rows` is followed; the others are read once. */
export type UseLocalRowsOptions<TRow> = InMemoryAdapterOptions<TRow>;

/**
 * The in-memory adapter of a component. Rows that `setData` refuses are the error of the next reads, as rows
 * are that it was made with: the grid says what is wrong with them, and keeps the ones it has.
 */
class LocalRows<TRow> extends InMemoryAdapter<TRow> {
  #refused: GridError | undefined;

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
    if (wasRefused ?? this.#refused) for (const grid of this._observers) grid.onInvalidate?.();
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
}

/**
 * In development, once: the columns are now of another schema than the ones that were read. No hook:
 * the React Compiler takes no `try` in one.
 */
const warnOfOtherSchema = <TRow>(
  first: { readonly columns: UseLocalRowsOptions<TRow>["columns"] },
  columns: UseLocalRowsOptions<TRow>["columns"],
  hasSaid: { current: boolean },
): void => {
  try {
    if (process.env.NODE_ENV !== "production") {
      if (hasSaid.current || columns === first.columns) return;
      const old = new Map(first.columns.map((column) => [column.id, column]));
      const other = columns.flatMap((column) => {
        const own = old.get(column.id);
        // Both ways: a fact may be new, or gone.
        const facts = own && [...differingFacts(column, own), ...differingFacts(own, column)];
        return (facts ?? ["id"]).map((fact) => `"${fact}" of column "${column.id}"`);
      })[0];
      if (!other && columns.length === first.columns.length) return;
      hasSaid.current = true;
      console.error(
        `[bmesh] useLocalRows reads its columns once, and now they are of another schema (${other ?? "a column is gone"}). Give the component a new \`key\` with them.`,
      );
    }
  } catch {
    // Neither a bundler nor Node: nothing to say.
  }
};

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

  useLayoutEffect(() => warnOfOtherSchema(first, columns, hasSaid), [first, columns]);

  return adapter;
};
