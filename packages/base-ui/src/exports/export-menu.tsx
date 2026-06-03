import { Menu } from "@base-ui/react/menu";
import type { ExportContentBuilder, ExportFormat, GridApi } from "@hbfs-grid/core";
import { downloadBlob, printGrid } from "@hbfs-grid/react";
import { useCallback } from "react";

export interface HBFSGridExportMenuProps<TRow> {
  api: GridApi<TRow>;
  /** Base file name (extension is added per format). Default "export". */
  fileName?: string;
  /** Export scope passed to `api.exportData`. Default "all-filtered". */
  scope?: "all-filtered" | "selection" | "loaded";
  /** Supply to enable an Excel item; e.g. `buildExcelWorkbook` from @hbfs-grid/export-excel. */
  xlsxBuilder?: ExportContentBuilder<TRow>;
}

const MIME: Record<ExportFormat, string> = {
  csv: "text/csv;charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

const EXT: Record<ExportFormat, string> = { csv: "csv", xlsx: "xlsx", pdf: "pdf" };

export const exportMenuMessageFallbacks = {
  menuLabel: "Export",
  csv: "Export CSV",
  excel: "Export Excel",
  print: "Print",
} as const;

export const HBFSGridExportMenu = <TRow,>({
  api,
  fileName,
  scope,
  xlsxBuilder,
}: HBFSGridExportMenuProps<TRow>) => {
  const messages = api.getSnapshot().messages;
  const readLabel = (key: keyof typeof exportMenuMessageFallbacks): string => {
    const value = messages?.[`hbfs-grid.export.${key}`];
    if (value === undefined) return exportMenuMessageFallbacks[key];
    return typeof value === "string" ? value : value.other;
  };

  const runExport = useCallback(
    async (format: ExportFormat) => {
      const result = await api.exportData({
        format,
        scope: scope ?? "all-filtered",
        ...(format === "xlsx" && xlsxBuilder ? { buildContent: xlsxBuilder } : {}),
      });
      if (result.ok) {
        downloadBlob(result.value.content, `${fileName ?? "export"}.${EXT[format]}`, MIME[format]);
      }
    },
    [api, scope, xlsxBuilder, fileName],
  );

  const runPrint = useCallback(() => {
    printGrid(api);
  }, [api]);

  return (
    <Menu.Root modal={false}>
      <Menu.Trigger type="button" data-hbfs-grid-export-menu-trigger="">
        {readLabel("menuLabel")}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="start">
          <Menu.Popup data-hbfs-grid-export-menu="">
            <Menu.Item onClick={() => void runExport("csv")}>{readLabel("csv")}</Menu.Item>
            {xlsxBuilder ? (
              <Menu.Item onClick={() => void runExport("xlsx")}>{readLabel("excel")}</Menu.Item>
            ) : null}
            <Menu.Separator />
            <Menu.Item onClick={runPrint}>{readLabel("print")}</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
};
