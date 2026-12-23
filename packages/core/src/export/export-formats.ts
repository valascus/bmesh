import type { AdapterCapabilities, ExportFormat } from "../adapter/capabilities";
import type { GridApi } from "../grid/grid-api";

/** The grids that write files themselves: with the `blockExport()` option. */
const exporters = new WeakSet<object>();

export const addExporter = (api: object): void => void exporters.add(api);

/**
 * The formats of `api.exportData` without a `buildContent`: those of the server, and `csv` with the
 * `blockExport()` option.
 */
export const exportFormatsOf = <TRow>(
  api: GridApi<TRow>,
  { exportFormats }: Pick<AdapterCapabilities, "exportFormats"> = api.getCapabilities(),
): readonly ExportFormat[] => {
  return exporters.has(api) && !exportFormats.includes("csv")
    ? ["csv", ...exportFormats]
    : exportFormats;
};
