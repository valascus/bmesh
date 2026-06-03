import type { GridError, GridQueryState } from "@hbfs-grid/core";
import type { HBFSGridSlots } from "../types/hbfs-grid-props";

export const LoadingSkeleton = () => (
  <div className="hbfs-grid-loading-skeleton" aria-hidden="true">
    {Array.from({ length: 10 }, (_, index) => (
      <div key={index} className="hbfs-grid-loading-skeleton-row" />
    ))}
  </div>
);

export const ErrorBanner = ({ error }: { error: GridError }) => (
  <div role="alert" className="hbfs-grid-error-banner">
    {error.message}
  </div>
);

export const EmptyState = () => (
  <div role="status" className="hbfs-grid-empty-state">
    No rows match.
  </div>
);

export const isGridBusy = <TRow,>(queryState: GridQueryState<TRow>): boolean =>
  queryState.kind === "loading" || queryState.kind === "refreshing";

export const renderGridOverlay = <TRow,>(input: {
  queryState: GridQueryState<TRow>;
  rowCount: number;
  slots?: HBFSGridSlots<TRow>;
}) => {
  const { queryState, rowCount, slots } = input;
  if (queryState.kind === "loading" && rowCount === 0) {
    return slots?.renderLoading ? slots.renderLoading() : <LoadingSkeleton />;
  }
  if (queryState.kind === "error") {
    return slots?.renderError ? (
      slots.renderError(queryState.error)
    ) : (
      <ErrorBanner error={queryState.error} />
    );
  }
  if (queryState.kind === "success" && rowCount === 0) {
    return slots?.renderEmpty ? slots.renderEmpty() : <EmptyState />;
  }
  return null;
};
