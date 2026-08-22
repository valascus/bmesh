import type { GridError, GridQueryState } from "@bmesh/core";
import type { BMeshSlots } from "../types/bmesh-props";

export const LoadingSkeleton = () => (
  <div className="bmesh-loading-skeleton" aria-hidden="true">
    {Array.from({ length: 10 }, (_, index) => (
      <div key={index} className="bmesh-loading-skeleton-row" />
    ))}
  </div>
);

export const ErrorBanner = ({ error }: { error: GridError }) => (
  <div role="alert" className="bmesh-error-banner">
    {error.message}
  </div>
);

export const EmptyState = () => (
  <div role="status" className="bmesh-empty-state">
    No rows match.
  </div>
);

export const isGridBusy = <TRow,>(queryState: GridQueryState<TRow>): boolean =>
  queryState.kind === "loading" || queryState.kind === "refreshing";

export const renderGridOverlay = <TRow,>(input: {
  queryState: GridQueryState<TRow>;
  rowCount: number;
  slots?: BMeshSlots<TRow>;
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
