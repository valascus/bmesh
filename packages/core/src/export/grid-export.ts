/**
 * Grid export (phase v2-01 stream d): `exportData` and the formatted-row helper. The scope
 * resolution (selection payload, committed query) and the guard stay owned by their regions and
 * are passed in.
 */
import type { ExportRequest, ExportSelectionPayload } from "../adapter/export-request";
import { err, gridError, ok, type AdapterResult } from "../adapter/errors";
import type { FilterExpr } from "../adapter/query";
import { trackedRequest } from "../diagnostics/diagnostics";
import type { FetchReason } from "../diagnostics/fetch-reason";
import { buildCsv } from "./build-csv";
import {
  extractColumnHeader,
  extractExportColumns,
  extractRowValuesRaw,
} from "./extract-row-values";
import type { ApiFragment, GridContext, ViewQuery } from "../grid/internal/seams";
import type { ExportResult } from "../grid/grid-api";

export interface GridExportDeps<TRow> {
  readonly ctx: GridContext<TRow>;
  /** `ensureNotDestroyed() ?? ensureRunning("exportData")`. */
  guard(): AdapterResult<void> | undefined;
  readonly query: { committed(): ViewQuery<TRow>; rowKey(): string; flush(): void };
  readonly loadedRows: () => readonly TRow[];
  /** `getFormattedCellValue` (looks the row up by id in the loaded rows). */
  readonly formattedCellValue: (rowId: string, columnId: string) => string;
  /** The selection region's export payload for the active view filter. */
  readonly selectionPayload: (
    effectiveFilter: FilterExpr<TRow> | undefined,
  ) => AdapterResult<ExportSelectionPayload>;
}

export interface GridExport<TRow> extends ApiFragment<TRow, "exportData"> {
  formatRowForExport(row: TRow): readonly string[];
}

export const createGridExport = <TRow>(deps: GridExportDeps<TRow>): GridExport<TRow> => {
  const { ctx, query } = deps;
  const diagnostics = ctx.diagnostics;

  const formatRowForExport = (row: TRow): readonly string[] => {
    const rowId = ctx.getRowId(row);
    return extractExportColumns(ctx.adapter().columns).map((column) =>
      deps.formattedCellValue(rowId, column.id),
    );
  };

  return {
    formatRowForExport,
    api: {
      async exportData(opts) {
        const guard = deps.guard();
        if (guard && !guard.ok) return guard;
        if (opts.signal?.aborted) {
          return err(gridError("aborted", "The export was aborted."));
        }
        // The export reads the committed query: a pending debounced filter commits first.
        query.flush();

        const currentAdapter = ctx.adapter();
        const scope = opts.scope ?? "all-filtered";
        const exportColumns = extractExportColumns(currentAdapter.columns);
        const header = exportColumns.map(extractColumnHeader);
        const values = opts.values ?? "raw";

        const finishWithRows = async (
          dataRows: readonly TRow[],
        ): Promise<AdapterResult<ExportResult>> => {
          if (opts.signal?.aborted) {
            return err(gridError("aborted", "The export was aborted."));
          }
          const rawValues = dataRows.map((row) => extractRowValuesRaw(row, exportColumns));
          opts.onProgress?.({ exported: dataRows.length, total: dataRows.length });

          if (opts.buildContent) {
            const formattedValues = values === "formatted" ? dataRows.map(formatRowForExport) : [];
            const content = await opts.buildContent({
              columns: exportColumns,
              header,
              rows: dataRows,
              rawValues,
              formattedValues,
            });
            return ok({ format: opts.format, content, rowCount: dataRows.length });
          }

          if (opts.format !== "csv") {
            return err(
              gridError("validation", `Export format "${opts.format}" requires a content builder.`),
            );
          }

          const csvRows = values === "formatted" ? dataRows.map(formatRowForExport) : rawValues;
          const content = buildCsv({
            header,
            rows: csvRows,
            ...(opts.csv !== undefined ? { options: opts.csv } : {}),
          });
          return ok({ format: opts.format, content, rowCount: dataRows.length });
        };

        if (scope === "loaded") {
          return finishWithRows(deps.loadedRows());
        }

        if (!currentAdapter.exportRows) {
          return err(gridError("validation", "Adapter does not support server-side export."));
        }

        const request: ExportRequest<TRow> = {
          scope: scope === "selection" ? "selection" : "all-filtered",
          format: opts.format,
          ...(query.committed().filter !== undefined ? { filter: query.committed().filter } : {}),
          ...(query.committed().sort !== undefined ? { sort: query.committed().sort } : {}),
          ...(query.committed().groupBy !== undefined
            ? { groupBy: query.committed().groupBy }
            : {}),
          ...(query.committed().aggregations !== undefined
            ? { aggregations: query.committed().aggregations }
            : {}),
          ...(opts.includePinned !== undefined ? { includePinned: opts.includePinned } : {}),
        };

        if (scope === "selection") {
          const selectionPayload = deps.selectionPayload(query.committed().filter);
          if (!selectionPayload.ok) return selectionPayload;
          request.selection = selectionPayload.value;
        }

        const exportReason: FetchReason = { kind: "aux", op: "export" };
        const exportRequest = trackedRequest({
          reason: exportReason,
          queryKey: query.rowKey(),
          scope: "root",
          block: null,
          priority: "aux",
          dedupeKey: `${query.rowKey()}|export`,
        });
        diagnostics.beginRequest(exportRequest);
        let exportResult: Awaited<ReturnType<typeof currentAdapter.exportRows>>;
        try {
          exportResult = await currentAdapter.exportRows(
            request,
            opts.signal !== undefined
              ? { signal: opts.signal, reason: exportReason }
              : { reason: exportReason },
          );
        } catch (e) {
          diagnostics.endRequest(exportRequest, "error");
          throw e;
        }
        diagnostics.endRequest(
          exportRequest,
          exportResult.ok ? "ok" : exportResult.error.kind === "aborted" ? "aborted" : "error",
        );
        if (!exportResult.ok) return exportResult;
        // Adapter returns serialized content directly; the client cannot know the server-side
        // row count, so report -1 (callers treat a negative count as "unknown").
        return ok({ format: opts.format, content: exportResult.value, rowCount: -1 });
      },
    },
  };
};
