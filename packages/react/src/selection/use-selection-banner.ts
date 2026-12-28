import { canSelectAllMatching, type GridApi, type GridSnapshot } from "@bmesh/core";
import { readMessage } from "../i18n/read-message";
import { isWholeMatch, shownCount } from "./shown-count";
import { shallowEqual, useSnapshotSelector } from "../hooks/use-grid-selector";

export interface SelectionBannerCopy {
  /** "Select all 1000" | "Select all ~1000" | "Select all matching rows" */
  selectAllLabel: string;
  /** Count of currently-selected rows for the summary line. */
  selectedCount: number | undefined;
  selectedCountPrecision: "exact" | "approximate" | "none";
}

export interface SelectionBannerContext extends SelectionBannerCopy {
  /** The grid, which gets the focus of a banner that goes away with its own act. */
  api: GridApi<unknown>;
  visible: boolean;
  /** Every matching row is selected; false once one was unticked: show `selectedCount` then. */
  isAllMatching: boolean;
  canSelectAll: boolean;
  /** Why not, for developers (not translated): e.g. the adapter runs a search. */
  cannotSelectAllReason?: string | undefined;
  selectAll: () => void;
  clear: () => void;
  /** Reserved; never a client-side partial sum (deferred-discipline). */
  selectedAggregates?: undefined;
}

const interpolate = (template: string, count: number): string =>
  template.replace(/\{count\}/g, String(count));

/** What the banner says of a publication: plain values, so that an equal one renders nothing. */
const bannerOf = <TRow>(api: GridApi<TRow>, snapshot: GridSnapshot<TRow>) => {
  const capabilities = api.getCapabilities();
  const precision = capabilities.totalCount; // TotalCountPrecision: "exact" | "approximate" | "none"
  const messages = snapshot.messages;
  const counted = shownCount(api, snapshot);
  const { base, rules, include } = snapshot.selection;

  const total = snapshot.totalCount;
  const selectAllLabel =
    precision === "exact" && total !== undefined
      ? interpolate(readMessage(messages, "grid.selectAllExact", "Select all {count}"), total)
      : precision === "approximate" && total !== undefined
        ? interpolate(
            readMessage(messages, "grid.selectAllApproximate", "Select all ~{count}"),
            total,
          )
        : readMessage(messages, "grid.selectAllMatching", "Select all matching rows");

  const isAllMatching = isWholeMatch(snapshot.selection);
  const offered = canSelectAllMatching(api);
  const selectableLoaded = snapshot.rowIdByIndex.length;
  const hasMoreThanLoaded = total === undefined ? precision === "none" : total > selectableLoaded;
  const visible =
    capabilities.selectAllAcrossPages &&
    (base === "all" || (rules.size + include.size > 0 && hasMoreThanLoaded));

  return {
    visible,
    isAllMatching,
    canSelectAll: offered.ok,
    cannotSelectAllReason: offered.ok ? undefined : offered.error.message,
    selectAllLabel,
    selectedCount: counted.count,
    selectedCountPrecision: counted.precision,
  };
};

export const useSelectionBanner = <TRow>(api: GridApi<TRow>): SelectionBannerContext => ({
  ...useSnapshotSelector(
    api,
    (snapshot: GridSnapshot<TRow>) => bannerOf(api, snapshot),
    shallowEqual,
  ),
  api: api as GridApi<unknown>,
  selectAll: () => {
    api.selectAllMatching();
  },
  clear: () => api.clearSelection(),
});
