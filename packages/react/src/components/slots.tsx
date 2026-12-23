/**
 * Body state rows (master plan §6.3, §8.16). The Body is always mounted; skeleton, empty,
 * no-results, error and banner content render inside a `role="row"` > `role="gridcell"` wrapper
 * with `aria-colspan`, so the Grid never has a non-row child. Skeleton rows are `aria-hidden`.
 */
import type { ReactNode } from "react";
import type { GridError, GridQueryState } from "@bmesh/core";
import { useOwnMessages } from "../i18n/use-grid-messages";
import type {
  BMeshSlots,
  GridEmptyRenderContext,
  GridErrorRenderContext,
} from "../types/bmesh-props";

export type GridStateKind = "loading" | "empty" | "no-results" | "error" | "banner";

/** One-cell row in the Grid: `row` > `gridcell` with `aria-colspan` = column count. */
export const StateRow = ({
  kind,
  colCount,
  children,
}: {
  kind: GridStateKind;
  colCount: number;
  children: ReactNode;
}) => (
  <div
    role="row"
    className={kind === "banner" ? "bmesh-banner-row" : "bmesh-state-row"}
    data-bmesh-state={kind}
    aria-hidden={kind === "loading" ? true : undefined}
  >
    <div
      role="gridcell"
      className="bmesh-state-cell"
      aria-colspan={Math.max(1, colCount)}
      data-bmesh-state-cell=""
      tabIndex={-1}
    >
      {children}
    </div>
  </div>
);

export const LoadingSkeleton = () => (
  <div className="bmesh-loading-skeleton">
    {Array.from({ length: 12 }, (_, index) => (
      <div key={index} className="bmesh-loading-skeleton-row" />
    ))}
  </div>
);

export const ErrorBanner = ({ error, retry }: { error: GridError; retry: () => void }) => {
  const format = useOwnMessages();
  return (
    <div role="alert" className="bmesh-error-banner">
      <span>{error.message}</span>
      <button type="button" className="bmesh-state-action" tabIndex={-1} onClick={retry}>
        {format("bmesh.state.retry")}
      </button>
    </div>
  );
};

export const EmptyState = ({ context }: { context: GridEmptyRenderContext }) => {
  const format = useOwnMessages();
  return (
    <div role="status" className="bmesh-empty-state">
      {context.reason === "no-results" ? (
        <>
          <span>{format("bmesh.state.noMatch")}</span>
          <button
            type="button"
            className="bmesh-state-action"
            tabIndex={-1}
            onClick={context.clearFilters}
          >
            {format("bmesh.state.clearFilters")}
          </button>
        </>
      ) : (
        format("bmesh.state.noRows")
      )}
    </div>
  );
};

export const isGridBusy = <TRow,>(queryState: GridQueryState<TRow>): boolean =>
  queryState.kind === "loading" || queryState.kind === "refreshing";

export interface GridStateInput<TRow> {
  queryState: GridQueryState<TRow>;
  rowCount: number;
  slots: BMeshSlots<TRow>;
  retry: () => void;
  empty: Omit<GridEmptyRenderContext, "reason">;
}

/** Which state (if any) the Body shows, and its content. */
export const resolveGridState = <TRow,>(
  input: GridStateInput<TRow>,
): { kind: GridStateKind; content: ReactNode } | undefined => {
  const { queryState, rowCount, slots, retry } = input;
  if (queryState.kind === "loading" && rowCount === 0) {
    return { kind: "loading", content: slots.renderLoading?.() ?? <LoadingSkeleton /> };
  }
  const isError = queryState.kind === "error";
  // INV-15: some window blocks failed while rows are on screen: an inline "Try again" row.
  const error = isError
    ? queryState.error
    : queryState.kind === "loading" || queryState.kind === "idle"
      ? undefined
      : queryState.blockError;
  if (error !== undefined) {
    const context: GridErrorRenderContext = {
      error,
      retry,
      hasRows: !isError || rowCount > 0,
    };
    return {
      kind: "error",
      content: slots.renderError?.(context) ?? <ErrorBanner error={error} retry={retry} />,
    };
  }
  if (queryState.kind === "success" && rowCount === 0) {
    const { hasFilter } = input.empty;
    const context: GridEmptyRenderContext = {
      ...input.empty,
      reason: hasFilter ? "no-results" : "no-data",
    };
    return {
      kind: hasFilter ? "no-results" : "empty",
      content: slots.renderEmpty?.(context) ?? <EmptyState context={context} />,
    };
  }
  return undefined;
};
