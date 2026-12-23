/**
 * `exportData` of every grid: a file of the loaded rows, or one that the server makes. The
 * `blockExport()` option puts one in its place that reads the rows itself (`block-export.ts`).
 */
import { viewFacets } from "../query/view-facets";
import type {
  AdapterExportResult,
  ExportDataResult,
  ExportRequest,
} from "../adapter/export-request";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import { definedProps } from "../grid/internal/defined-props";
import { missingOption } from "../grid/internal/missing-option";
import { buildCsv } from "./build-csv";
import { getColumnValue } from "../columns/column-def";
import { extractColumnHeader, extractExportColumns } from "./extract-row-values";
import type { FetchScheduler, GridContext, ViewQuery } from "../grid/internal/seams";
import type { ExportDataOptions } from "../grid/grid-api";

export interface GridExportDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  /** `ensureNotDestroyed() ?? ensureRunning("exportData")`. */
  guard(): AdapterResult<void> | undefined;
  readonly query: { committed(): ViewQuery<TRow>; flush(): void };
  readonly fetch: Pick<FetchScheduler<TRow>, "aux">;
  readonly loadedRows: () => readonly TRow[];
  /** The text of a row's value on screen. */
  readonly textOf: (row: TRow, columnId: string) => string;
  /** The selection part of the request. */
  readonly selectionPayload: () => AdapterResult<
    Pick<ExportRequest<TRow>, "selection" | "selectionFilter">
  >;
}

export const createGridExport =
  <TRow>({
    ctx,
    guard,
    query,
    fetch,
    loadedRows,
    textOf,
    selectionPayload,
  }: GridExportDeps<TRow>) =>
  async (
    opts: ExportDataOptions<TRow>,
    /** From the `exporter` option: the columns that the server is asked for. */
    columnIds?: readonly string[],
  ): Promise<AdapterResult<ExportDataResult>> => {
    const { format, scope = "all-filtered", signal = new AbortController().signal } = opts;
    const { buildContent, includePinned } = opts;
    const refused = guard();
    if (refused && !refused.ok) return refused;
    if (signal.aborted) return err(gridError("aborted", "The export was aborted."));
    // The export reads the committed query: a pending debounced filter commits first.
    query.flush();

    const adapter = ctx.adapter();
    const isLoaded = scope === "loaded";
    if (!columnIds && (opts.columns || !(isLoaded || adapter.exportRows))) {
      return err(missingOption("exporter", "blockExport"));
    }
    if (isLoaded) {
      const columns = extractExportColumns(ctx.schema(true));
      const header = columns.map(extractColumnHeader);
      const rows = loadedRows();
      const rawValues = rows.map((row) => columns.map((column) => getColumnValue(column, row)));
      const isFormatted = opts.values === "formatted";
      const formattedValues = isFormatted
        ? rows.map((row) => columns.map(({ id }) => textOf(row, id)))
        : [];
      opts.onProgress?.({ exported: rows.length, total: rows.length });
      if (!buildContent && format !== "csv") {
        return err(gridError("validation", `Export format "${format}" is not supported.`));
      }
      const content = buildContent
        ? await buildContent({ columns, header, rows, rawValues, formattedValues })
        : buildCsv({
            header,
            rows: isFormatted ? formattedValues : rawValues,
            columnTypes: columns.map(({ type }) => type),
            ...(opts.csv && { options: opts.csv }),
          });
      return ok({ kind: "download", format, content, rowCount: rows.length });
    }

    const payload = scope === "selection" ? selectionPayload() : ok({});
    if (!payload.ok) return payload;
    const selected: Pick<ExportRequest<TRow>, "selection"> = payload.value;
    // A ticked row is exported whether or not the filter shows it: the count counts it (§7.17).
    const { filter, search, params, ...shape } = viewFacets(query.committed());
    const request = definedProps({
      scope,
      format,
      columns: columnIds,
      csv: opts.csv,
      includePinned,
      ...shape,
      ...(selected.selection?.kind !== "explicit" && { filter, search, params }),
      ...selected,
    }) as ExportRequest<TRow>;
    const answer = await fetch.aux("export", "aux", signal, (s, reason) =>
      adapter.exportRows!(request, { signal: s, reason }),
    );
    if (!answer.ok) return answer;
    const { value } = answer;
    // A bare file, or what the server says of it. The client cannot count its rows: -1 is unknown.
    const isBare = typeof value === "string" || !("kind" in value);
    const { data: content, ...file } = (
      isBare ? { kind: "download", data: value } : value
    ) as Extract<AdapterExportResult, { kind: "download" }>;
    return ok({ rowCount: -1, ...file, format, content });
  };
