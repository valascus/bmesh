import { useCallback, useSyncExternalStore } from "react";
import {
  type AdapterResult,
  type AppliedView,
  type ApplyViewStateOptions,
  type GridApi,
  type ViewState,
  diffViewState,
} from "@bmesh/core";

export interface UseViewStateResult {
  /**
   * The current view; referentially stable until a view facet changes. Undefined without the
   * `viewState` option, as `defaultViewState` is.
   */
  viewState: ViewState | undefined;
  /** The view of a freshly configured grid, derived from its columns. */
  defaultViewState: ViewState | undefined;
  /** True when the view differs from the default in any facet. */
  isDirty: boolean;
  apply(state: ViewState | unknown, options?: ApplyViewStateOptions): AdapterResult<AppliedView>;
  reset(): AdapterResult<AppliedView>;
}

/**
 * Saved-view state for one grid (ADR-0023). Re-renders only when a view facet (column layout,
 * sort, groupBy, column filters) changes; never on scroll, selection, focus or data.
 */
export const useViewState = <TRow>(api: GridApi<TRow>): UseViewStateResult => {
  const viewState = useSyncExternalStore(
    api.subscribeViewState,
    api.getViewState,
    api.getViewState,
  );
  const defaultViewState = api.getDefaultViewState();
  const apply = useCallback(
    (state: ViewState | unknown, options?: ApplyViewStateOptions) =>
      api.applyViewState(state, options),
    [api],
  );
  const reset = useCallback(() => api.resetViewState(), [api]);
  return {
    viewState,
    defaultViewState,
    isDirty:
      !!viewState && !!defaultViewState && diffViewState(viewState, defaultViewState).length > 0,
    apply,
    reset,
  };
};
