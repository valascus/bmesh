/**
 * The text of a range of cells for a clipboard (master plan §8.13.1, R-PRO-04): real values, also of rows
 * that are not loaded. No DOM: the react package writes it (`cellCopy`).
 */
import { gridError, type GridError } from "../adapter/errors";
import { attachedEditSeamsOf } from "../editing/edit-seams";
import type { NormalizedColumn } from "../grid/column-overlay";
import type { GridApi } from "../grid/grid-api";
import { rangeEndpoint, resolveOn } from "../selection/range-resolver";
import type { RangeSelection } from "../selection/selection";
import { rowReader } from "../selection/row-reader";
import {
  peekSelectionHost,
  rowsChanged,
  selectionHostOf,
  type SelectionHost,
} from "../selection/selection-host";
import { createBreath } from "./breath";
import { columnWriter, outputValue } from "./column-text";
import { copiedCell } from "./copied-text";
import { copiedColumn } from "./output-columns";
import { settleRows } from "./settle-rows";

export interface ReadCellsOptions {
  /** The most rows of a range. Default 5,000. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
  /** Rows that were not loaded, while they are read. */
  readonly onProgress?: (progress: { readonly read: number; readonly total: number }) => void;
}

export type ReadCellsResult =
  | {
      readonly status: "ready";
      readonly text: string;
      readonly rows: number;
      readonly cells: number;
      /** Rows of the range without cells of their own: groups, details. */
      readonly skippedRows: number;
      readonly newerThanScreen?: true;
      readonly unsavedCells?: number;
    }
  /** Nothing in the range has a value. */
  | { readonly status: "empty" }
  | { readonly status: "over-limit"; readonly limit: number }
  | { readonly status: "error"; readonly error: GridError };

/** Cells that are written in one go, so that the clipboard can be filled within the key press. */
const CELLS_AT_ONCE = 10_000;
/** Display rows looked at for each row that may be copied: closed groups may lie in between. */
const SLOTS_PER_ROW = 4;

const failed = (error: GridError) => ({ status: "error", error }) as const;
const aborted = () => failed(gridError("aborted", "The view changed, or the copy was given up."));

/** A row of the range: loaded, or known by its id only. */
interface Entry<TRow> {
  readonly id: string;
  row?: TRow | undefined;
  /** A line under a row: it is copied when it is on screen, and is no row of the query. */
  readonly isLine?: boolean;
}

/**
 * Those of the rows that were read before others of them: a refresh reads the rows on screen, and leaves
 * the blocks around them as they were. One copy is of one moment, so these are read again.
 */
const olderRows = <TRow>(
  { fetch, groupTree, query }: Pick<SelectionHost<TRow>, "fetch" | "groupTree" | "query">,
  ids: readonly string[],
): ReadonlySet<string> => {
  const queryKey = query.rowKey();
  const cache = query.isGrouped() ? groupTree.tree().cache : fetch.cache;
  const blocks = new Map(
    ids.map((id) => [
      id,
      cache
        .locate(id)
        .filter(({ block }) => block.key.queryKey === queryKey)
        .at(-1)?.block,
    ]),
  );
  // An epoch begins with each refresh or invalidate. A live patch keeps its blocks in the same one.
  const epochs = new Set([...blocks.values()].flatMap((block) => (block ? [block.epoch] : [])));
  if (epochs.size < 2) return new Set();
  return new Set(ids.filter((id) => (blocks.get(id)?.state ?? "ready") !== "ready"));
};

/** The grid as if these rows were not loaded: the resolver reads which rows are in their place. */
const withGapsFor = <TRow>(
  host: SelectionHost<TRow>,
  isGap: (rowId: string) => boolean,
): SelectionHost<TRow> => {
  const { groupTree, slotOf } = host;
  const tree = (): ReturnType<typeof groupTree.tree> => {
    const own = groupTree.tree();
    return {
      ...own,
      locate(index) {
        const at = own.locate(index);
        if (at?.kind !== "row" || at.childIndex > 0 || !isGap(at.rowId)) return at;
        const { scope, offset } = at;
        return { kind: "placeholder", scope, offset, isGroup: false } as never;
      },
    };
  };
  return {
    ...host,
    slotOf: (id) => (isGap(id) ? undefined : slotOf(id)),
    groupTree: { ...groupTree, tree },
  };
};

export const readCells = <TRow>(
  api: GridApi<TRow>,
  range: RangeSelection,
  options: ReadCellsOptions = {},
): ReadCellsResult | Promise<ReadCellsResult> => {
  const { limit = 5_000, signal, onProgress } = options;
  const { visibleStart, visibleMain, visibleEnd } = api.getSnapshot().columnLayout;
  const shown = [...visibleStart, ...visibleMain, ...visibleEnd];
  const [left = -1, right = -1] = [range.anchor, range.focus]
    .map(({ columnId }) => shown.findIndex((column) => column.id === columnId))
    .sort((a, b) => a - b);
  // As many as on screen, but for the checkboxes: the cells of a sheet have to be under each other.
  const isCell = (of: NormalizedColumn<TRow>) => of.overlay?.type !== "selection";
  const columns =
    left < 0
      ? []
      : shown
          .slice(left, right + 1)
          .filter(isCell)
          .map(copiedColumn);
  if (columns.every(({ isEmpty }) => isEmpty)) return { status: "empty" };

  // What is on display at the gesture, in one step.
  const display = api._displayRows();
  const [from, to] = [range.anchor.rowId, range.focus.rowId]
    .map((rowId) => display.indexOf(rowId) ?? -1)
    .sort((a, b) => a - b) as [number, number];
  const entries: Entry<TRow>[] = [];
  let skipped = 0;
  let gaps = 0;
  /** Gaps before the first row that is loaded, and after the last one: there is nothing to count from. */
  let isLeading = false;
  let isTrailing = false;
  let hasRow = false;
  if (from >= 0) {
    for (let i = from; i <= to; i += 1) {
      const row = display.rowAt(i);
      if (!row || row.kind === "placeholder") {
        gaps += 1;
        isLeading ||= !hasRow;
        isTrailing = true;
      } else if (row.kind === "data" || (row.kind === "child" && row.row !== undefined)) {
        if (row.kind === "data") {
          hasRow = true;
          isTrailing = false;
        }
        entries.push({ id: row.rowId, row: row.row, isLine: row.kind === "child" });
      } else skipped += 1;
      if (entries.length + gaps > limit || i - from > limit * SLOTS_PER_ROW) {
        return { status: "over-limit", limit };
      }
    }
  }

  const edit = attachedEditSeamsOf(api);
  let unsavedCells = 0;
  const writers = columns.map((column) => {
    const valueOf = outputValue(column);
    const write = columnWriter(column);
    return ({ id, row }: Entry<TRow>) => {
      if (edit?.getCellEditState(id, column.id)) unsavedCells += 1;
      const value = valueOf(row!);
      return copiedCell(write(value), value);
    };
  });
  const line = (entry: Entry<TRow>): string => writers.map((write) => write(entry)).join("\t");
  const ready = (lines: readonly string[], isNewer: boolean): ReadCellsResult =>
    lines.length === 0
      ? { status: "empty" }
      : {
          status: "ready",
          text: lines.join("\r\n"),
          rows: lines.length,
          cells: lines.length * columns.length,
          skippedRows: skipped,
          ...(isNewer && { newerThanScreen: true as const }),
          ...(unsavedCells > 0 && { unsavedCells }),
        };
  const write = async (all: readonly Entry<TRow>[], isNewer: boolean): Promise<ReadCellsResult> => {
    const breath = createBreath();
    const lines: string[] = [];
    for (const entry of all) {
      lines.push(line(entry));
      if (!breath.due()) continue;
      await breath.take();
      if (signal?.aborted) return aborted();
    }
    return ready(lines, isNewer);
  };
  const rowIds = entries.flatMap(({ id, isLine }) => (isLine ? [] : [id]));
  const own = peekSelectionHost(api);
  if (from >= 0 && gaps === 0 && !(own && olderRows(own, rowIds).size > 0)) {
    return entries.length * columns.length > CELLS_AT_ONCE
      ? write(entries, false)
      : ready(entries.map(line), false);
  }

  // ── Rows that are not loaded: which they are, then their values ──
  const found = selectionHostOf(api, "copyCells");
  if (!found.ok) return failed(found.error);
  const host = found.value;
  const loaded = entries.filter(({ isLine }) => !isLine);
  const ends =
    from >= 0
      ? [loaded[0]?.id, loaded.at(-1)?.id].map((id) => (id ? rangeEndpoint(api, id) : undefined))
      : [rangeEndpoint(api, range.anchor.rowId), rangeEndpoint(api, range.focus.rowId)];
  const [first, last] = ends;
  if (isLeading || isTrailing || !first || !last) {
    return failed(gridError("not-found", "The rows at the end of the range are not loaded."));
  }
  if (first.scope === last.scope && Math.abs(first.offset - last.offset) >= limit) {
    return { status: "over-limit", limit };
  }

  const read = async (): Promise<ReadCellsResult | undefined> => {
    const key = host.query.rowKey();
    const epoch = host.ctx.diagnostics.epoch();
    const run = host.startRange(false, signal);
    /** The view is another one, or the caller gave up. */
    const isOver = () =>
      signal?.aborted || host.query.rowKey() !== key || !host.ctx.isLive() ? aborted() : undefined;
    try {
      // The far end may have gone out of the cache: then the range is in the order of the gesture.
      // The pages of a cursor lead to no place in the middle: there the values are read again, by id.
      const older = host.ctx.capabilities().pagination === "cursor" ? [] : olderRows(host, rowIds);
      const gapIds = new Set(older);
      for (const { rowId } of [first, last]) gapIds.delete(rowId);
      const seen = gapIds.size > 0 ? withGapsFor(host, (id) => gapIds.has(id)) : host;
      const answer = await resolveOn(seen, first, last, { limit, signal: run.signal });
      if (answer.status === "stale-anchor") return isOver() ?? failed(rowsChanged());
      if (answer.status === "error") return isOver() ?? failed(answer.error);
      if (answer.reason === "limit") return { status: "over-limit", limit };
      if (answer.capped) {
        return failed(gridError("not-found", "The rows of the range cannot be read."));
      }
      // Lines on screen stay under their row.
      const ids = answer.ids.map(({ id }) => id);
      const places = new Map(ids.map((id, i) => [id, i]));
      const all: Entry<TRow>[] = [];
      let next = 0;
      for (const entry of entries) {
        const place = entry.isLine ? next - 1 : (places.get(entry.id) ?? -1);
        for (; next <= place; next += 1) all.push({ id: ids[next]! });
        if (entry.isLine) all.push(entry);
      }
      for (; next < ids.length; next += 1) all.push({ id: ids[next]! });

      const listed = new Set(ids);
      const rows = new Map<string, TRow>();
      // A loaded row that waiting changes may have is read as well: else the copy had old rows and new ones.
      const missing = (): string[] => {
        const older = olderRows(host, ids);
        return ids.filter(
          (id) =>
            !rows.has(id) &&
            (api.getRow(id) === undefined || older.has(id) || host.ctx.deferred?.doubtsRow(id)),
        );
      };
      const total = missing().length;
      const breath = createBreath();
      const reader = rowReader(host, {
        limit: Infinity,
        signal: run.signal,
        op: "export",
        priority: "interactive",
        async onPage(count) {
          onProgress?.({ read: Math.min(total, rows.size + count), total });
          if (breath.due()) await breath.take();
        },
      });
      const stopped = (error: GridError) => isOver() ?? (run.error ? undefined : failed(error));
      do {
        const gone: string[] = [];
        const got = await reader.byId(missing(), gone);
        if (!got.ok) return stopped(got.error);
        if (gone.length > 0) return undefined;
        for (const [id, row] of got.value!) rows.set(id, row);
        // Which rows they are is settled; a value that changed meanwhile, of a loaded row too, is read again.
        const settled = await settleRows(run, rows, reader, listed);
        if (!settled.ok) return stopped(settled.error);
        const over = isOver();
        if (over) return over;
        if (!settled.value) return undefined;
      } while (missing().length > 0);
      // The rows were read again meanwhile, and some of these are from before that.
      if (host.ctx.diagnostics.epoch() !== epoch) return undefined;
      const isNewer = rows.size > 0 && api.getSnapshot().live?.stale === true;
      return write(
        all.map(({ id, row }) => ({ id, row: row ?? rows.get(id) ?? api.getRow(id)! })),
        isNewer,
      );
    } finally {
      run.end();
    }
  };
  return read()
    .then((answer) => answer ?? read())
    .then((answer) => answer ?? failed(rowsChanged()));
};
