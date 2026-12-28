import { DirectionProvider } from "@base-ui/react/direction-provider";
import { Menu } from "@base-ui/react/menu";
import type {
  AdapterResult,
  ExportDataResult,
  ExportContentBuilder,
  ExportFormat,
  GridApi,
} from "@bmesh/core";
import { shellMessages } from "@bmesh/core/internal";
import { downloadBlob, printGrid, usePortalContainer } from "@bmesh/react";
import { useCallback, useRef, useState } from "react";
import { directionOf, themeOfGrid, type Direction, type PopupTheme } from "../use-header-menu";

export interface BMeshExportMenuProps<TRow> {
  api: GridApi<TRow>;
  /** Base file name (extension is added per format). Default "export". */
  fileName?: string;
  /** Export scope passed to `api.exportData`. Default "all-filtered". */
  scope?: "all-filtered" | "selection" | "loaded";
  /** Supply to enable an Excel item, with `buildExcelWorkbook` from @bmesh/export-excel for one. */
  xlsxBuilder?: ExportContentBuilder<TRow>;
  /**
   * After each export, whatever came of it. The menu itself only downloads a file that is ready: the app tells
   * the user that one was refused or failed, or where the file of a job will be.
   */
  onResult?: (result: AdapterResult<ExportDataResult>) => void;
}

const MIME: Record<ExportFormat, string> = {
  csv: "text/csv;charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

const EXT: Record<ExportFormat, string> = { csv: "csv", xlsx: "xlsx", pdf: "pdf" };

const exportMenuKey = {
  menuLabel: "bmesh.export.menuLabel",
  csv: "bmesh.export.csv",
  excel: "bmesh.export.excel",
  print: "bmesh.export.print",
} as const;

export const exportMenuMessageFallbacks = {
  menuLabel: shellMessages[exportMenuKey.menuLabel],
  csv: shellMessages[exportMenuKey.csv],
  excel: shellMessages[exportMenuKey.excel],
  print: shellMessages[exportMenuKey.print],
} as const;

export const BMeshExportMenu = <TRow,>({
  api,
  fileName,
  scope,
  xlsxBuilder,
  onResult,
}: BMeshExportMenuProps<TRow>) => {
  const portalContainer = usePortalContainer(api);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [direction, setDirection] = useState<Direction>("ltr");
  const [theme, setTheme] = useState<PopupTheme>({});
  const messages = api.getSnapshot().messages;
  const readLabel = (key: keyof typeof exportMenuMessageFallbacks): string => {
    const value = messages?.[exportMenuKey[key]];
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
      // A queued job has no file yet.
      if (result.ok && result.value.content !== undefined) {
        downloadBlob(result.value.content, `${fileName ?? "export"}.${EXT[format]}`, MIME[format]);
      }
      onResult?.(result);
    },
    [api, scope, xlsxBuilder, fileName, onResult],
  );

  const runPrint = useCallback(() => {
    printGrid(api);
  }, [api]);

  return (
    <DirectionProvider direction={direction}>
      <Menu.Root
        modal={false}
        onOpenChange={(open) => {
          if (!open) return;
          setDirection(directionOf(triggerRef.current));
          setTheme(themeOfGrid(api, portalContainer, triggerRef.current));
        }}
      >
        <Menu.Trigger ref={triggerRef} type="button" data-bmesh-export-menu-trigger="">
          {readLabel("menuLabel")}
        </Menu.Trigger>
        <Menu.Portal container={portalContainer} {...theme}>
          <Menu.Positioner side="bottom" align="start" dir={direction}>
            <Menu.Popup data-bmesh-export-menu="" dir={direction}>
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
    </DirectionProvider>
  );
};
