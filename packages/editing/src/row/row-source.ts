/**
 * The rows of a form as the rows of a grid: an adapter over a `DraftSource`. A change of the form is a live
 * patch, so nothing is ever read again. It offers no sort, filter or group: the order is that of the form.
 */
import {
  gridError,
  type Adapter,
  type AdapterCapabilities,
  type ColumnDef,
  type LivePatch,
  type PatchObserver,
} from "@bmesh/core";
import type { DraftSource } from "../types";

export interface RowSource<TRow> {
  readonly source: DraftSource<TRow>;
  readonly adapter: Adapter<TRow>;
  /** Give it to the grid as `getRowId`: a row of a form needs no id of its own. */
  getRowId(row: TRow): string;
  /** @internal The session says which changes of a row only its fields show. */
  _hold(isHeld: (rowId: string, before: TRow, after: TRow) => boolean): void;
  /** @internal Shows what the source has now. */
  _sync(): void;
  /** @internal Many changes of the source, shown at the end. */
  _batch(run: () => void): void;
}

export interface ConnectRowsOptions<TRow> {
  readonly source: DraftSource<TRow>;
  readonly columns: readonly ColumnDef<TRow>[];
}

const CAPABILITIES: AdapterCapabilities = {
  pagination: "offset",
  filtering: { enabled: false, operators: [] },
  sorting: { enabled: false, multi: false },
  grouping: { enabled: false },
  aggregations: { enabled: false, functions: [] },
  totalCount: "exact",
  dottedPaths: false,
  liveUpdates: true,
  mutations: { writeCells: false, insertRows: false, deleteRows: false },
  pinnedRows: false,
  exportFormats: [],
  selectAllAcrossPages: false,
};

export const connectRows = <TRow extends object>({
  source,
  columns,
}: ConnectRowsOptions<TRow>): RowSource<TRow> => {
  const ids = new WeakMap<object, string>();
  /** What the grid was told last. */
  let shown: { readonly id: string; row: TRow }[] = [];
  let observer: PatchObserver<TRow> | undefined;
  let isHeld: (rowId: string, before: TRow, after: TRow) => boolean = () => false;
  let isPaused = false;

  const read = (id: string): TRow => {
    const row = source.getRow(id);
    ids.set(row, id);
    return row;
  };
  const readAll = (): void => {
    shown = source.getRowIds().map((id) => ({ id, row: read(id) }));
  };
  const sync = (): void => {
    if (observer === undefined || isPaused) return;
    const patches: LivePatch<TRow>[] = [];
    const wanted = source.getRowIds();
    const left = new Set(wanted);
    for (let index = shown.length - 1; index >= 0; index -= 1) {
      const { id, row } = shown[index]!;
      if (left.has(id)) continue;
      shown.splice(index, 1);
      patches.push({ kind: "row-delete", rowId: id, row, index });
    }
    for (const [index, id] of wanted.entries()) {
      const row = read(id);
      if (shown[index]?.id !== id) {
        const from = shown.findIndex((each) => each.id === id);
        if (from < 0) {
          shown.splice(index, 0, { id, row });
          patches.push({ kind: "row-insert", rowId: id, row, index });
          continue;
        }
        shown.splice(index, 0, ...shown.splice(from, 1));
        patches.push({ kind: "row-move", rowId: id, fromIndex: from, toIndex: index });
      }
      const known = shown[index]!;
      const previousRow = known.row;
      if (row === previousRow || isHeld(id, previousRow, row)) continue;
      known.row = row;
      patches.push({ kind: "row-update", rowId: id, row, previousRow, origin: "save" });
    }
    if (patches.length > 0) observer.onPatches?.(patches);
  };

  return {
    source,
    adapter: {
      capabilities: CAPABILITIES,
      columns,
      local: true,
      async getRows({ range }) {
        if (range.kind !== "offset") {
          return { ok: false, error: gridError("adapter", "Only offsets are known.") };
        }
        if (observer === undefined) readAll();
        const rows = shown.slice(range.offset, range.offset + range.limit).map(({ row }) => row);
        return { ok: true, value: { kind: "flat", rows, totalCount: shown.length } };
      },
      subscribe(next) {
        observer = next;
        readAll();
        const off = source.subscribe(sync);
        return () => {
          off();
          if (observer === next) observer = undefined;
        };
      },
    },
    getRowId: (row) => ids.get(row) ?? "",
    _hold(next) {
      isHeld = next;
    },
    _sync: sync,
    _batch(run) {
      isPaused = true;
      try {
        if (source.batch) source.batch(run);
        else run();
      } finally {
        isPaused = false;
        sync();
      }
    },
  };
};
