import { getSelectedRowCount, type GridApi, type Selection } from "@bgrid/core";
import { useGridSnapshot } from "../hooks/use-grid-snapshot";

export interface SelectionBannerCopy {
  /** "Select all 1000" | "Select all ~1000" | "Select all matching rows" */
  selectAllLabel: string;
  /** Count of currently-selected rows for the summary line. */
  selectedCount: number | undefined;
  selectedCountPrecision: "exact" | "approximate" | "none";
}

export interface SelectionBannerContext extends SelectionBannerCopy {
  visible: boolean;
  isAllMatching: boolean;
  canSelectAll: boolean;
  selectAll: () => void;
  clear: () => void;
  /** Reserved; never a client-side partial sum (deferred-discipline). */
  selectedAggregates?: undefined;
}

const message = (
  messages: Readonly<Record<string, string>> | undefined,
  key: string,
  fallback: string,
): string => messages?.[key] ?? fallback;

const interpolate = (template: string, count: number): string =>
  template.replace(/\{count\}/g, String(count));

export const useSelectionBanner = <TRow>(api: GridApi<TRow>): SelectionBannerContext => {
  const snapshot = useGridSnapshot(api);
  const capabilities = api.getCapabilities();
  const precision = capabilities.totalCount; // TotalCountPrecision: "exact" | "approximate" | "none"
  const messages = snapshot.messages;
  const { count } = getSelectedRowCount(snapshot.selection, snapshot.totalCount, precision);

  const total = snapshot.totalCount;
  const selectAllLabel =
    precision === "exact" && total !== undefined
      ? interpolate(message(messages, "grid.selectAllExact", "Select all {count}"), total)
      : precision === "approximate" && total !== undefined
        ? interpolate(message(messages, "grid.selectAllApproximate", "Select all ~{count}"), total)
        : message(messages, "grid.selectAllMatching", "Select all matching rows");

  const isAllMatching = snapshot.selection.kind === "all-matching";
  const selectableLoaded = snapshot.rowIdByIndex.length;
  const hasMoreThanLoaded = total === undefined ? precision === "none" : total > selectableLoaded;
  const visible =
    capabilities.selectAllAcrossPages &&
    (isAllMatching ||
      (snapshot.selection.kind === "explicit" &&
        snapshot.selection.rowIds.size > 0 &&
        hasMoreThanLoaded));

  return {
    visible,
    isAllMatching,
    canSelectAll: capabilities.selectAllAcrossPages,
    selectAllLabel,
    selectedCount: count,
    selectedCountPrecision: precision,
    selectAll: () => {
      api.selectAllMatching();
    },
    clear: () => {
      const empty: Selection<TRow> = { kind: "explicit", rowIds: new Set<string>() };
      api.setSelection(empty);
    },
  };
};
