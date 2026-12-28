/**
 * Exports that the grid reads itself (master plan §8.13.2, §8.13.4, E-172): the `exporter` option.
 *
 * A file is of one moment, or there is none. The view is taken when the export starts; the rows are read
 * in blocks, one after the other, while a `RangeRun` of the selection listens to what the server tells:
 *
 * - A row came, went or moved, or a refresh: everything is read again, a few times at most.
 * - A value changed: that row is read again, until nothing was told since. So the file is of the moment
 *   of its last request.
 * - The sort, the filter, the groups or the adapter changed, or the grid stopped: `aborted`. From then on
 *   the grid does not hear any more what happens to the rows of the old view (DV-08-54).
 * - A block failed: the export fails, with the error of that block.
 *
 * What nobody told is found when two blocks do not fit together, by the row on their edge and the count.
 */
import { err, gridError, invalid, ok, type AdapterResult, type GridError } from "../adapter/errors";
import { attachedEditSeamsOf } from "../editing/edit-seams";
import type { ApiExtension, ExportDataOptions, GridApi, TextAmounts } from "../grid/grid-api";
import { encodePathKey } from "../group-tree/path-key";
import { defaultFormatValue } from "../grid/default-format-value";
import { groupKeyIn } from "../selection/path-of-row";
import { viewFacets } from "../query/view-facets";
import { rowReader, type Described } from "../selection/row-reader";
import { needsMaterialisation, toFilter } from "../selection/sel";
import {
  NO_ROW_SELECTED,
  noSelectionError,
  peekSelectionHost,
  rangePending,
  rowsChanged,
  type SelectionHost,
} from "../selection/selection-host";
import { readColumnValue } from "../values/column-values";
import {
  compareSortKeys,
  createColumnValuesModel,
  resolveSortClauses,
} from "../values/column-values-model";
import type { ExportDataResult } from "../adapter/export-request";
import { createBreath, type Breath } from "./breath";
import { EMPTY, quoteField } from "./build-csv";
import { withSheetMinus } from "../values/money";
import { cellText } from "./cell-text";
import { addExporter } from "./export-formats";
import { sanitizeFormula } from "./sanitize-formula";
import { columnWriter, outputTypeOf, outputValue, zoneOfColumn } from "./column-text";
import { inGroupOrder, mergeSorted } from "./order-rows";
import { missingColumn, outputColumns } from "./output-columns";
import { settleRows } from "./settle-rows";

export interface BlockExportOptions {
  /** Rows per request, at most the `maxPageSize` of the adapter. Default 1,000. */
  readonly blockSize?: number;
}

type ServerExport<TRow> = (
  opts: ExportDataOptions<TRow>,
  columnIds: readonly string[],
) => ReturnType<GridApi<TRow>["exportData"]>;

/** A number, or a decimal string. */
const isNumber = (value: unknown): boolean =>
  typeof value === "number" || (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value));

/** How often the rows are read from the start when they change meanwhile. */
const MAX_READS = 3;

const aborted = (message = "The export was aborted.") => err(gridError("aborted", message));

interface ReadRows<TRow> {
  readonly rows: readonly TRow[];
  readonly gone: readonly string[];
  readonly readAt: number;
}

/** The rows of the scope, all of one moment, in the order of the view. */
const readScope = async <TRow>(
  api: GridApi<TRow>,
  host: SelectionHost<TRow>,
  { scope, onProgress }: ExportDataOptions<TRow>,
  signal: AbortSignal,
  blockSize: number,
  breath: Breath,
): Promise<AdapterResult<ReadRows<TRow>>> => {
  const { ctx, query } = host;
  const adapter = ctx.adapter();
  const view = viewFacets(query.committed());
  const { groupBy = [], sort = [] } = view;
  const viewKey = query.rowKey();
  const schema = ctx.schema(true);
  const selection = scope === "selection" ? api.getSelection() : undefined;
  if (selection && api.getSnapshot().rangeResolving) return err(rangePending());
  if (selection && toFilter(selection).kind === "false") return invalid(NO_ROW_SELECTED);

  let described: Described<TRow> | undefined;
  if (!selection) {
    const { filter, search, params, computedColumns } = view;
    described = { expr: filter, search, params, computedColumns };
  } else if (needsMaterialisation(selection)) {
    const filter = toFilter({ ...selection, include: new Map() });
    if (filter.kind === "expr") described = { ...filter, params: selection.scope.params };
  }
  const ids = [...(selection?.include.keys() ?? [])];

  const placeOf = (path: Parameters<typeof encodePathKey>[0]): number | undefined => {
    const key = encodePathKey(path);
    const block = host.groupTree.isListed(key) ? host.groupTree.tree().listOf(key) : undefined;
    const index = block?.ids.indexOf(key) ?? -1;
    return index < 0 ? undefined : block!.start + index;
  };
  const count = selection && api.getSelectionCount();
  const expected = count?.precision === "exact" ? count.value : undefined;

  let lastError: GridError | undefined;
  const readOnce = async (): Promise<AdapterResult<ReadRows<TRow>> | undefined> => {
    const run = host.startRange(false, signal);
    const since = host.now();
    let before = 0;
    let pages = 0;
    const reader = rowReader(host, {
      limit: Infinity,
      signal: run.signal,
      op: "export",
      priority: "aux",
      pageSize: blockSize,
      sort: sort.length > 0 ? sort : undefined,
      async onPage(read, total = expected) {
        pages += 1;
        onProgress?.({ exported: before + read, ...(total !== undefined && { total }) });
        if (breath.due()) await breath.take();
      },
    });
    /** Undefined: read it all again. */
    const failed = (answer?: { readonly ok: false; readonly error: GridError }) => {
      if (signal.aborted) return aborted();
      if (ctx.adapter() !== adapter || query.rowKey() !== viewKey || !ctx.isLive()) {
        return aborted("The view changed during the export.");
      }
      if (run.error || !answer) return undefined;
      // A cursor is outdated when the rows changed, and each adapter says that in its own way.
      const isCursor = pages > 0 && adapter.capabilities.pagination === "cursor";
      if (!isCursor || !["adapter", "aborted"].includes(answer.error.kind)) return answer;
      lastError = answer.error;
      return undefined;
    };
    try {
      const rows = new Map<string, TRow>();
      if (described) {
        const answer = await reader.walk(described);
        if (!answer.ok) return failed(answer);
        if (!answer.value.fits) return failed();
        for (const [id, row] of answer.value.rows!) rows.set(id, row);
        before = rows.size;
      }
      let idPages = 0;
      const gone: string[] = [];
      const lists = [[...rows.values()]];
      if (ids.length > 0) {
        const answer = await reader.byId(ids, gone);
        if (!answer.ok) return failed(answer);
        idPages = described ? Infinity : pages;
        for (const [id, row] of answer.value!) {
          if (!rows.has(id)) lists.push([row]);
          rows.set(id, row);
        }
      }
      const settled = await settleRows(run, rows, reader);
      if (!settled.ok) return failed(settled);
      if (!settled.value || run.error || failed()) return failed();
      host.prune(gone, since);
      run.end();

      // One answer has the order of the server. Rows from several are put in order here.
      const readAt = Date.now();
      const isWhole = ids.length === 0 || idPages < 2;
      let all: readonly TRow[] = [...rows.values()];
      if (!isWhole && sort.length > 0) {
        const model = createColumnValuesModel(schema);
        const clauses = resolveSortClauses(model, sort);
        const keyed = lists.map((list) =>
          list.map((old) => {
            const id = ctx.getRowId(old);
            const row = rows.get(id)!;
            return { id, row, keys: clauses.map((clause) => clause?.sortValue(row) ?? null) };
          }),
        );
        const sorted = await mergeSorted(
          keyed,
          (a, b) => {
            for (const [i, clause] of clauses.entries()) {
              if (!clause) continue;
              const { direction, nulls } = clause;
              const by = compareSortKeys(a.keys[i]!, b.keys[i]!, direction, nulls);
              if (by !== 0) return by;
            }
            return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
          },
          breath,
        );
        all = sorted.map(({ row }) => row);
      }
      const keyOf = (row: TRow, field: string): unknown => groupKeyIn(adapter, row, field);
      // Groups of rows in memory are in the order of what they show; of a server only the keys are known.
      const labelOf = (row: TRow, field: string, key: unknown): unknown =>
        adapter.local ? (row as Record<string, unknown>)[field] : key;
      const ordered = await inGroupOrder(all, groupBy, keyOf, labelOf, placeOf as never, breath);
      return ok({ rows: ordered, gone, readAt });
    } finally {
      run.end();
    }
  };

  for (let reads = 0; reads < MAX_READS; reads += 1) {
    const answer = await readOnce();
    if (answer) return answer;
  }
  return err(lastError ?? rowsChanged());
};

/** The server makes the file, when it can make the one that was asked for. */
const isForServer = <TRow>(
  api: GridApi<TRow>,
  host: SelectionHost<TRow>,
  { format, scope, values, buildContent }: ExportDataOptions<TRow>,
): boolean => {
  const { exportRows, local, capabilities } = host.ctx.adapter();
  if (!exportRows || local || buildContent || values === "formatted") return false;
  const { base, rules, include } = api.getSelection();
  const isPlain = rules.size === 0 && (base === "none" || include.size === 0);
  return (
    capabilities.exportFormats.includes(format) &&
    (scope !== "selection" || isPlain || capabilities.exportSelectionFilter === true)
  );
};

const exportBlocks = async <TRow>(
  api: GridApi<TRow>,
  host: SelectionHost<TRow>,
  opts: ExportDataOptions<TRow>,
  blockSize: number,
): Promise<AdapterResult<ExportDataResult>> => {
  const { format, scope = "all-filtered", buildContent, onProgress } = opts;
  const { signal = new AbortController().signal } = opts;
  const guard = host.guard("exportData");
  if (guard && !guard.ok) return guard;
  if (signal.aborted) return aborted();
  if (!buildContent && format !== "csv") {
    return invalid(`Export format "${format}" needs buildContent.`);
  }
  host.query.flush();
  const start = api.getSnapshot();
  const columns = outputColumns(start.columnLayout, host.ctx.schema(true), opts.columns);
  const missing = missingColumn(columns, opts.columns);
  if (missing) return err(missing);

  const breath = createBreath();
  const pinned = opts.includePinned === true;
  const { pinnedTop, pinnedBottom } = start;
  let rows = api.getLoadedRows();
  let gone: readonly string[] = [];
  let readAt = Date.now();
  if (scope !== "loaded") {
    const read = await readScope(api, host, opts, signal, blockSize, breath);
    if (!read.ok) return read;
    ({ rows, gone, readAt } = read.value);
  }
  const isNewer =
    scope !== "loaded" && (start.live?.stale === true || api.getSnapshot().live?.stale === true);
  if (pinned) rows = [...pinnedTop, ...rows, ...pinnedBottom];

  const { locale = "en-US", messages = {} } = start;
  const now = () => host.ctx.scheduler.now();
  const isFormatted = opts.values === "formatted";
  const formatted = (row: TRow): string[] =>
    columns.map(({ of }, i) => {
      const value = readColumnValue(of, row);
      const text = defaultFormatValue(value, row, of, { locale, messages, now });
      // What is shown of a number is an amount, also in a `custom` column.
      return withSheetMinus(text, types[i] === "custom" && isNumber(value) ? "number" : types[i]!);
    });
  const header = columns.map((column) => column.header);
  const values = columns.map(outputValue);
  const types = columns.map(outputTypeOf);

  const edit = attachedEditSeamsOf(api);
  let unsavedCells = 0;
  const countUnsaved = (row: TRow): void => {
    if (!edit?.hasController()) return;
    const rowId = host.ctx.getRowId(row);
    for (const { id } of columns) if (edit.getCellEditState(rowId, id)) unsavedCells += 1;
  };

  let content: string | Blob | Uint8Array;
  if (buildContent) {
    const rawValues: (readonly unknown[])[] = [];
    const formattedValues: (readonly string[])[] = [];
    for (const row of rows) {
      rawValues.push(values.map((value) => value(row)));
      countUnsaved(row);
      if (isFormatted) formattedValues.push(formatted(row));
      if (!breath.due()) continue;
      await breath.take();
      if (signal.aborted) return aborted();
    }
    const defs = columns.map(({ column }) => column);
    content = await buildContent({
      columns: defs,
      columnTypes: types,
      timeZones: columns.map(zoneOfColumn),
      header,
      rows,
      rawValues,
      formattedValues,
    });
  } else {
    const { delimiter = ",", newline = "\r\n", bom } = opts.csv ?? {};
    const writers = columns.map(columnWriter);
    const line = (cells: readonly string[]) =>
      cells.map((cell) => quoteField(cell, delimiter)).join(delimiter) || EMPTY;
    const parts: string[] = [`${bom ? "\uFEFF" : ""}${line(header.map(sanitizeFormula))}`];
    for (const row of rows) {
      const raw = values.map((value) => value(row));
      countUnsaved(row);
      const shown = isFormatted ? formatted(row) : undefined;
      parts.push(
        line(
          raw.map((value, i) =>
            // What is shown of a number is an amount, also in a `custom` column.
            shown
              ? cellText(shown[i], types[i] === "custom" && isNumber(value) ? "number" : types[i])
              : writers[i]!(value),
          ),
        ),
      );
      if (!breath.due()) continue;
      await breath.take();
      if (signal.aborted) return aborted();
    }
    content = parts.join(newline);
  }
  if (signal.aborted) return aborted();
  // A builder says it on the bytes it returns, by the places in `rawValues`.
  const textAmounts = (content as Partial<TextAmounts>).textAmounts?.map(([row, column]) => ({
    rowId: host.ctx.getRowId(rows[row]!),
    columnId: columns[column]!.id,
  }));
  if (scope === "loaded") onProgress?.({ exported: rows.length, total: rows.length });
  return ok({
    kind: "download",
    format,
    content,
    rowCount: rows.length,
    readAt,
    columnIds: columns.map(({ id }) => id),
    ...(isNewer && { newerThanScreen: true as const }),
    ...(gone.length > 0 && { missingRowIds: gone }),
    ...(unsavedCells > 0 && { unsavedCells }),
    ...(textAmounts && textAmounts.length > 0 && { textAmounts }),
  });
};

/**
 * Lets `exportData` read every row that matches, or that is selected, when the adapter cannot make the
 * file: `createGrid({ exporter: blockExport() })`. It works in pieces of a few milliseconds, tells its
 * progress, and `signal` stops its requests. A file has the values of the server: what a user typed and
 * did not save is not in it, and `unsavedCells` says how many cells that are (`@bmesh/editing`).
 */
export const blockExport = ({ blockSize = 1_000 }: BlockExportOptions = {}): ApiExtension => ({
  extend<TRow>(api: GridApi<TRow>): void {
    const { exportData } = api;
    addExporter(api);
    api.exportData = async (opts) => {
      const host = peekSelectionHost(api);
      if (!host) return opts.scope === "loaded" ? exportData(opts) : err(noSelectionError());
      if (opts.scope !== "loaded" && isForServer(api, host, opts)) {
        const start = api.getSnapshot();
        const columns = outputColumns(start.columnLayout, host.ctx.schema(true), opts.columns);
        const missing = missingColumn(columns, opts.columns);
        if (missing) return err(missing);
        const columnIds = columns.map(({ id }) => id);
        const answer = await (exportData as ServerExport<TRow>)(opts, columnIds);
        const isNewer = start.live?.stale || api.getSnapshot().live?.stale;
        if (!answer.ok || answer.value.kind === "job") return answer;
        const readAt = Date.now();
        return ok({ readAt, ...answer.value, ...(isNewer && { newerThanScreen: true as const }) });
      }
      try {
        return await exportBlocks(api, host, opts, Math.max(2, Math.floor(blockSize)));
      } catch (error) {
        // A callback of a column, or `buildContent`, threw: there is no file.
        return err(gridError("validation", String(error), error));
      }
    };
  },
});
